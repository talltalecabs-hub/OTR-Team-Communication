-- Shared bin counts. Additive only: no inventory reseed or automatic count changes.
-- Apply after V2 auth. Public inventory browsing and Use Part remain unchanged.
create table if not exists public.inventory_count_sessions (
  id uuid primary key,
  bin_id uuid not null references public.inventory_bins(id) on delete restrict,
  status text not null default 'open' check(status in ('open','applied','cancelled')),
  revision bigint not null default 1 check(revision>0),
  baseline jsonb not null check(jsonb_typeof(baseline)='array'),
  bin_snapshot jsonb not null check(jsonb_typeof(bin_snapshot)='object'),
  created_by uuid not null references auth.users(id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_request_id uuid,
  last_request_data jsonb,
  apply_request_id uuid unique,
  apply_result jsonb
);
create unique index if not exists inventory_count_one_open_bin_idx
  on public.inventory_count_sessions(bin_id) where status='open';
create index if not exists inventory_count_bin_created_idx
  on public.inventory_count_sessions(bin_id,created_at desc);

create table if not exists public.inventory_count_observations (
  session_id uuid not null references public.inventory_count_sessions(id) on delete restrict,
  observation_key text not null check(char_length(observation_key) between 1 and 300),
  item_id uuid references public.inventory_items(id) on delete restrict,
  raw_code text not null check(char_length(raw_code)<=256),
  counted_quantity integer check(counted_quantity>=0),
  excluded boolean not null default false,
  needs_recount boolean not null default false,
  request_id uuid not null unique,
  observed_by uuid not null references auth.users(id) on delete restrict,
  updated_at timestamptz not null default now(),
  primary key(session_id,observation_key),
  check(item_id is null or counted_quantity is not null or excluded),
  check((item_id is null and observation_key='unknown:'||raw_code) or (item_id is not null and observation_key=item_id::text))
);
create index if not exists inventory_count_observation_item_idx
  on public.inventory_count_observations(item_id) where item_id is not null;

alter table public.inventory_count_sessions enable row level security;
alter table public.inventory_count_observations enable row level security;
revoke all on public.inventory_count_sessions,public.inventory_count_observations from public,anon,authenticated;
grant select on public.inventory_count_sessions,public.inventory_count_observations to authenticated;
create policy "Staff read bin counts" on public.inventory_count_sessions for select to authenticated
  using((select otr_portal_internal.portal_role()) in ('staff','admin'));
create policy "Staff read count observations" on public.inventory_count_observations for select to authenticated
  using((select otr_portal_internal.portal_role()) in ('staff','admin'));

-- Authoritative baselines, revisions and observations cannot be forged through
-- table writes. Narrow private workers own only these operations; every worker
-- verifies the current Auth role before using its owner privileges.
create or replace function otr_portal_internal.bin_count_state(p_id uuid)
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('session',to_jsonb(s),'observations',coalesce((
    select jsonb_agg(to_jsonb(o) order by observation_key)
    from public.inventory_count_observations o where o.session_id=s.id),'[]'::jsonb))
  from public.inventory_count_sessions s where s.id=p_id;
$$;
revoke all on function otr_portal_internal.bin_count_state(uuid) from public,anon,authenticated;

create or replace function otr_portal_internal.inventory_count_start_worker(p_bin_id uuid,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_session public.inventory_count_sessions%rowtype;v_bin jsonb;v_items jsonb;
begin
  if auth.uid() is null then raise exception using errcode='42501',message='Sign in to start a bin count';end if;
  perform otr_portal_internal.require_role('staff');
  if p_bin_id is null or p_request_id is null then raise exception 'Bin and request ID are required';end if;
  perform pg_advisory_xact_lock(hashtextextended('otr-count-bin:'||p_bin_id::text,0));
  select * into v_session from public.inventory_count_sessions where id=p_request_id;
  if found then
    if v_session.bin_id<>p_bin_id then raise exception 'Count request ID was already used for another bin';end if;
    return otr_portal_internal.bin_count_state(v_session.id);
  end if;
  select * into v_session from public.inventory_count_sessions where bin_id=p_bin_id and status='open';
  if found then return otr_portal_internal.bin_count_state(v_session.id);end if;
  -- One statement gives the bin and its exact direct membership one snapshot.
  select to_jsonb(b),coalesce((select jsonb_agg(to_jsonb(i) order by i.id)
    from public.inventory_items i where i.inventory_bin_id=b.id),'[]'::jsonb)
    into v_bin,v_items from public.inventory_bins b where b.id=p_bin_id;
  if v_bin is null or v_bin->>'status'='Archived' then raise exception 'Open an active bin to start a count';end if;
  insert into public.inventory_count_sessions(id,bin_id,baseline,bin_snapshot,created_by)
    values(p_request_id,p_bin_id,v_items,v_bin,auth.uid());
  return otr_portal_internal.bin_count_state(p_request_id);
end;
$$;

create or replace function otr_portal_internal.inventory_count_observe_worker(
  p_session_id uuid,p_expected_revision bigint,p_item_id uuid,p_raw_code text,
  p_quantity integer,p_excluded boolean,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_session public.inventory_count_sessions%rowtype;v_key text;v_prior public.inventory_count_observations%rowtype;v_data jsonb;
begin
  if auth.uid() is null then raise exception using errcode='42501',message='Sign in to save a bin count';end if;
  perform otr_portal_internal.require_role('staff');
  if p_request_id is null or p_excluded is null or p_raw_code is null or char_length(p_raw_code)>256 or p_raw_code ~ '[[:cntrl:]]'
    or (p_item_id is null and btrim(p_raw_code)='') then raise exception 'A valid barcode or part is required';end if;
  if (p_quantity is not null and p_quantity<0) or (p_item_id is not null and p_quantity is null and not p_excluded) then raise exception 'Confirm a whole count of zero or more';end if;
  if p_item_id is not null and not exists(select 1 from public.inventory_items where id=p_item_id) then raise exception 'Part not found';end if;
  v_key:=case when p_item_id is null then 'unknown:'||p_raw_code else p_item_id::text end;
  select * into v_session from public.inventory_count_sessions where id=p_session_id for update;
  if not found then raise exception 'Count session not found';end if;
  select * into v_prior from public.inventory_count_observations where request_id=p_request_id;
  if found then
    if v_prior.session_id<>p_session_id or v_prior.observation_key<>v_key or v_prior.counted_quantity is distinct from p_quantity
      or v_prior.excluded<>p_excluded or v_prior.raw_code<>p_raw_code then raise exception 'Count request ID was already used for another observation';end if;
    return otr_portal_internal.bin_count_state(p_session_id);
  end if;
  if v_session.status<>'open' then raise exception 'This count is closed';end if;
  if v_session.revision is distinct from p_expected_revision then raise exception using errcode='40001',message='Another crew member updated this count. Reload it before saving your observation.';end if;
  if (select count(*) from public.inventory_count_observations where session_id=p_session_id)>=2000
    and not exists(select 1 from public.inventory_count_observations where session_id=p_session_id and observation_key=v_key) then raise exception 'Count has too many observations';end if;
  insert into public.inventory_count_observations(session_id,observation_key,item_id,raw_code,counted_quantity,excluded,needs_recount,request_id,observed_by)
    values(p_session_id,v_key,p_item_id,p_raw_code,p_quantity,p_excluded,false,p_request_id,auth.uid())
    on conflict(session_id,observation_key) do update set item_id=excluded.item_id,raw_code=excluded.raw_code,
      counted_quantity=excluded.counted_quantity,excluded=excluded.excluded,needs_recount=false,
      request_id=excluded.request_id,observed_by=excluded.observed_by,updated_at=now();
  update public.inventory_count_sessions set revision=revision+1,updated_at=now() where id=p_session_id;
  return otr_portal_internal.bin_count_state(p_session_id);
end;
$$;

create or replace function otr_portal_internal.inventory_count_rebase_worker(p_session_id uuid,p_expected_revision bigint,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_session public.inventory_count_sessions%rowtype;v_bin jsonb;v_items jsonb;v_data jsonb:=jsonb_build_object('type','rebase','revision',p_expected_revision);
begin
  if auth.uid() is null then raise exception using errcode='42501',message='Sign in to refresh a count';end if;
  perform otr_portal_internal.require_role('staff');
  if p_request_id is null then raise exception 'Request ID is required';end if;
  select * into v_session from public.inventory_count_sessions where id=p_session_id for update;
  if not found then raise exception 'Count session not found';end if;
  if v_session.last_request_id=p_request_id then
    if v_session.last_request_data is distinct from v_data then raise exception 'Count request ID was reused';end if;
    return otr_portal_internal.bin_count_state(p_session_id);
  end if;
  if v_session.status<>'open' then raise exception 'This count is closed';end if;
  if v_session.revision is distinct from p_expected_revision then raise exception using errcode='40001',message='Another crew member updated this count. Reload it first.';end if;
  select to_jsonb(b),coalesce((select jsonb_agg(to_jsonb(i) order by i.id) from public.inventory_items i where i.inventory_bin_id=b.id),'[]'::jsonb)
    into v_bin,v_items from public.inventory_bins b where b.id=v_session.bin_id;
  if v_bin is null or v_bin->>'status'='Archived' then raise exception 'This bin is no longer active. Cancel the count.';end if;
  update public.inventory_count_observations o set needs_recount=true
    where o.session_id=p_session_id and o.item_id is not null and not o.excluded and
      ((select e from jsonb_array_elements(v_session.baseline) e where e->>'id'=o.item_id::text)
        is distinct from (select e from jsonb_array_elements(v_items) e where e->>'id'=o.item_id::text));
  update public.inventory_count_sessions set baseline=v_items,bin_snapshot=v_bin,revision=revision+1,updated_at=now(),
    last_request_id=p_request_id,last_request_data=v_data where id=p_session_id;
  return otr_portal_internal.bin_count_state(p_session_id);
end;
$$;

create or replace function otr_portal_internal.inventory_count_apply_worker(p_session_id uuid,p_expected_revision bigint,p_request_id uuid,p_actor_initials text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  v_session public.inventory_count_sessions%rowtype;v_bin jsonb;v_items jsonb;v_actor text:=upper(btrim(coalesce(p_actor_initials,'')));
  v_row record;v_changed integer:=0;v_counted integer:=0;v_previous jsonb:='{}';v_setting text;v_data jsonb;v_result jsonb;
begin
  if auth.uid() is null then raise exception using errcode='42501',message='Sign in to apply a count';end if;
  perform otr_portal_internal.require_role('staff');
  if p_request_id is null or char_length(v_actor) not between 1 and 8 or v_actor ~ '[[:cntrl:]]' then raise exception 'Request ID and initials (1–8 characters) are required';end if;
  select * into v_session from public.inventory_count_sessions where id=p_session_id for update;
  if not found then raise exception 'Count session not found';end if;
  v_data:=jsonb_build_object('revision',p_expected_revision,'actor_initials',v_actor);
  if v_session.status='applied' and v_session.apply_request_id=p_request_id then
    if v_session.last_request_data is distinct from v_data then raise exception 'Apply request ID was reused';end if;
    return otr_portal_internal.bin_count_state(p_session_id);
  end if;
  if v_session.status<>'open' then raise exception 'This count is closed';end if;
  if v_session.revision is distinct from p_expected_revision then raise exception using errcode='40001',message='Another crew member updated this count. Reload it before applying.';end if;
  -- Prevent membership phantoms and row changes while validating/applying. NOWAIT
  -- avoids deadlocks with existing use/move workers that already hold row locks.
  begin
    lock table public.inventory_items,public.inventory_bins in exclusive mode nowait;
  exception when lock_not_available then
    raise exception using errcode='40001',message='Inventory is busy. Retry this same count after the current stock action finishes.';
  end;
  select to_jsonb(b),coalesce((select jsonb_agg(to_jsonb(i) order by i.id) from public.inventory_items i where i.inventory_bin_id=b.id),'[]'::jsonb)
    into v_bin,v_items from public.inventory_bins b where b.id=v_session.bin_id;
  if v_bin is null or v_bin->>'status'='Archived' then raise exception 'This bin is no longer active. Cancel the count.';end if;
  if v_items is distinct from v_session.baseline or v_bin is distinct from v_session.bin_snapshot then
    raise exception using errcode='40001',message='Stock or bin placement changed after this count started. Refresh the comparison and recount changed parts before applying.';
  end if;
  if exists(select 1 from public.inventory_count_observations o where o.session_id=p_session_id and not o.excluded and
    (o.item_id is null or o.needs_recount or o.counted_quantity is null or not exists(select 1 from jsonb_array_elements(v_items) e where e->>'id'=o.item_id::text))) then
    raise exception 'Resolve or exclude unknown/unexpected barcodes and confirm all required recounts before applying';
  end if;
  select count(*) into v_counted from public.inventory_count_observations where session_id=p_session_id and not excluded;
  if v_counted=0 then raise exception 'Confirm at least one part count before applying';end if;
  foreach v_setting in array array['otr.actor_initials','otr.inventory_request_id','otr.inventory_operation_data','otr.inventory_event_type','otr.inventory_operation_item_id'] loop
    v_previous:=v_previous||jsonb_build_object(v_setting,coalesce(current_setting(v_setting,true),''));
  end loop;
  perform set_config('otr.actor_initials',v_actor,true);perform set_config('otr.inventory_request_id',p_request_id::text,true);
  perform set_config('otr.inventory_event_type','',true);perform set_config('otr.inventory_operation_item_id','',true);
  perform set_config('otr.inventory_operation_data',jsonb_build_object('type','bin_count','session_id',p_session_id,'bin_id',v_session.bin_id,'actor_user_id',auth.uid())::text,true);
  for v_row in select o.item_id,o.counted_quantity from public.inventory_count_observations o
    join public.inventory_items i on i.id=o.item_id
    where o.session_id=p_session_id and not o.excluded and i.quantity is distinct from o.counted_quantity order by o.item_id loop
    update public.inventory_items set quantity=v_row.counted_quantity,
      status=case when v_row.counted_quantity=0 then 'Out of Stock' else 'In Stock' end,updated_at=now()
      where id=v_row.item_id;
    v_changed:=v_changed+1;
  end loop;
  foreach v_setting in array array['otr.actor_initials','otr.inventory_request_id','otr.inventory_operation_data','otr.inventory_event_type','otr.inventory_operation_item_id'] loop
    perform set_config(v_setting,v_previous->>v_setting,true);
  end loop;
  v_result:=jsonb_build_object('session_id',p_session_id,'changed_count',v_changed,'counted_count',v_counted,'not_counted_count',jsonb_array_length(v_items)-v_counted,'applied_by',auth.uid(),'actor_initials',v_actor,'applied_at',now());
  update public.inventory_count_sessions set status='applied',revision=revision+1,updated_at=now(),apply_request_id=p_request_id,
    apply_result=v_result,last_request_id=p_request_id,last_request_data=v_data where id=p_session_id;
  return otr_portal_internal.bin_count_state(p_session_id);
end;
$$;

create or replace function otr_portal_internal.inventory_count_cancel_worker(p_session_id uuid,p_expected_revision bigint,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_session public.inventory_count_sessions%rowtype;v_data jsonb:=jsonb_build_object('type','cancel','revision',p_expected_revision);
begin
  if auth.uid() is null then raise exception using errcode='42501',message='Sign in to cancel a count';end if;
  perform otr_portal_internal.require_role('staff');
  if p_request_id is null then raise exception 'Request ID is required';end if;
  select * into v_session from public.inventory_count_sessions where id=p_session_id for update;
  if not found then raise exception 'Count session not found';end if;
  if v_session.status='cancelled' and v_session.last_request_id=p_request_id then
    if v_session.last_request_data is distinct from v_data then raise exception 'Count request ID was reused';end if;
    return otr_portal_internal.bin_count_state(p_session_id);
  end if;
  if v_session.status<>'open' then raise exception 'This count is closed';end if;
  if v_session.revision is distinct from p_expected_revision then raise exception using errcode='40001',message='Another crew member updated this count. Reload it first.';end if;
  update public.inventory_count_sessions set status='cancelled',revision=revision+1,updated_at=now(),last_request_id=p_request_id,last_request_data=v_data where id=p_session_id;
  return otr_portal_internal.bin_count_state(p_session_id);
end;
$$;

create or replace function public.inventory_count_start(p_bin_id uuid,p_request_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
begin perform otr_portal_internal.require_role('staff');return otr_portal_internal.inventory_count_start_worker(p_bin_id,p_request_id);end;$$;
create or replace function public.inventory_count_observe(p_session_id uuid,p_expected_revision bigint,p_item_id uuid,p_raw_code text,p_quantity integer,p_excluded boolean,p_request_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
begin perform otr_portal_internal.require_role('staff');return otr_portal_internal.inventory_count_observe_worker(p_session_id,p_expected_revision,p_item_id,p_raw_code,p_quantity,p_excluded,p_request_id);end;$$;
create or replace function public.inventory_count_rebase(p_session_id uuid,p_expected_revision bigint,p_request_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
begin perform otr_portal_internal.require_role('staff');return otr_portal_internal.inventory_count_rebase_worker(p_session_id,p_expected_revision,p_request_id);end;$$;
create or replace function public.inventory_count_apply(p_session_id uuid,p_expected_revision bigint,p_request_id uuid,p_actor_initials text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
begin perform otr_portal_internal.require_role('staff');return otr_portal_internal.inventory_count_apply_worker(p_session_id,p_expected_revision,p_request_id,p_actor_initials);end;$$;
create or replace function public.inventory_count_cancel(p_session_id uuid,p_expected_revision bigint,p_request_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
begin perform otr_portal_internal.require_role('staff');return otr_portal_internal.inventory_count_cancel_worker(p_session_id,p_expected_revision,p_request_id);end;$$;

revoke all on function public.inventory_count_start(uuid,uuid),otr_portal_internal.inventory_count_start_worker(uuid,uuid),
  public.inventory_count_observe(uuid,bigint,uuid,text,integer,boolean,uuid),otr_portal_internal.inventory_count_observe_worker(uuid,bigint,uuid,text,integer,boolean,uuid),
  public.inventory_count_rebase(uuid,bigint,uuid),otr_portal_internal.inventory_count_rebase_worker(uuid,bigint,uuid),
  public.inventory_count_apply(uuid,bigint,uuid,text),otr_portal_internal.inventory_count_apply_worker(uuid,bigint,uuid,text),
  public.inventory_count_cancel(uuid,bigint,uuid),otr_portal_internal.inventory_count_cancel_worker(uuid,bigint,uuid)
  from public,anon,authenticated;
grant execute on function public.inventory_count_start(uuid,uuid),otr_portal_internal.inventory_count_start_worker(uuid,uuid),
  public.inventory_count_observe(uuid,bigint,uuid,text,integer,boolean,uuid),otr_portal_internal.inventory_count_observe_worker(uuid,bigint,uuid,text,integer,boolean,uuid),
  public.inventory_count_rebase(uuid,bigint,uuid),otr_portal_internal.inventory_count_rebase_worker(uuid,bigint,uuid),
  public.inventory_count_apply(uuid,bigint,uuid,text),otr_portal_internal.inventory_count_apply_worker(uuid,bigint,uuid,text),
  public.inventory_count_cancel(uuid,bigint,uuid),otr_portal_internal.inventory_count_cancel_worker(uuid,bigint,uuid)
  to authenticated;
notify pgrst,'reload schema';
