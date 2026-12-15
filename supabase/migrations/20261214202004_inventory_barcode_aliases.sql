-- Additional label identities. Stock, bins, counts and the existing ledger are untouched.
-- Apply after V2 Auth. Client writes use narrow, role-checked RPCs only.
create table if not exists otr_portal_internal.inventory_barcode_aliases(
  barcode text primary key check(char_length(barcode) between 1 and 200 and barcode !~ '[[:cntrl:]]'),
  inventory_item_id uuid references public.inventory_items(id) on delete restrict,
  inventory_bin_id uuid references public.inventory_bins(id) on delete restrict,
  actor_user_id uuid not null,
  actor_initials text not null check(char_length(actor_initials) between 1 and 8 and actor_initials=upper(btrim(actor_initials)) and actor_initials !~ '[[:cntrl:]]'),
  created_at timestamptz not null default now(),
  check((inventory_item_id is not null)::integer+(inventory_bin_id is not null)::integer=1)
);
create table if not exists otr_portal_internal.inventory_barcode_requests(
  request_id uuid primary key,
  barcode text not null,
  inventory_item_id uuid references public.inventory_items(id) on delete restrict,
  inventory_bin_id uuid references public.inventory_bins(id) on delete restrict,
  actor_user_id uuid not null,
  actor_initials text not null,
  created_at timestamptz not null default now(),
  check((inventory_item_id is not null)::integer+(inventory_bin_id is not null)::integer=1)
);
alter table otr_portal_internal.inventory_barcode_aliases enable row level security;
alter table otr_portal_internal.inventory_barcode_requests enable row level security;
revoke all on table otr_portal_internal.inventory_barcode_aliases,otr_portal_internal.inventory_barcode_requests from public,anon,authenticated;
create index if not exists inventory_barcode_alias_item_idx on otr_portal_internal.inventory_barcode_aliases(inventory_item_id) where inventory_item_id is not null;
create index if not exists inventory_barcode_alias_bin_idx on otr_portal_internal.inventory_barcode_aliases(inventory_bin_id) where inventory_bin_id is not null;

create or replace function otr_portal_internal.normalize_barcode(p_value text)
returns text language plpgsql immutable security invoker set search_path=pg_catalog as $$
declare v_code text:=btrim(coalesce(p_value,''));
begin
  if p_value is null or p_value ~ '[[:cntrl:]]' then return null;end if;
  if left(v_code,1)=']' and substring(v_code from 2 for 2) ~ '^[A-Za-z][0-9]$' then v_code:=btrim(substring(v_code from 4));end if;
  if v_code ~* '^OTR:(BIN|PART|ITEM):' then v_code:=btrim(regexp_replace(v_code,'^OTR:(BIN|PART|ITEM):','','i'));end if;
  if char_length(v_code) not between 1 and 200 then return null;end if;
  if v_code ~* '^(E92|F22|F30|986)-[0-9]{3,}(-[A-Z]+)?$' then return upper(v_code);end if;
  if v_code ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then return lower(v_code);end if;
  return v_code;
end;
$$;
revoke all on function otr_portal_internal.normalize_barcode(text) from public,anon,authenticated;

-- One namespace lock serializes identity changes and alias creation. A statement
-- trigger takes it before native UPDATE row locks, avoiding opposite lock order.
create or replace function otr_portal_internal.lock_barcode_namespace()
returns trigger language plpgsql security invoker set search_path=pg_catalog as $$
begin perform pg_advisory_xact_lock(701492851);return null;end;
$$;
revoke all on function otr_portal_internal.lock_barcode_namespace() from public,anon,authenticated;

create or replace function otr_portal_internal.assert_barcode_available(p_code text,p_item_id uuid,p_bin_id uuid,p_exclude_draft uuid default null)
returns void language plpgsql security definer set search_path=pg_catalog as $$
begin
  if p_code is null then raise exception 'Enter a valid barcode';end if;
  if exists(select 1 from otr_portal_internal.inventory_barcode_aliases a where a.barcode=p_code and
    (a.inventory_item_id is distinct from p_item_id or a.inventory_bin_id is distinct from p_bin_id)) or
    exists(select 1 from public.inventory_items i where i.id is distinct from p_item_id and
      (otr_portal_internal.normalize_barcode(i.id::text)=p_code or otr_portal_internal.normalize_barcode(i.inventory_code)=p_code or otr_portal_internal.normalize_barcode(i.tag_id)=p_code)) or
    exists(select 1 from public.inventory_bins b where b.id is distinct from p_bin_id and
      (otr_portal_internal.normalize_barcode(b.id::text)=p_code or otr_portal_internal.normalize_barcode(b.bin_code)=p_code or otr_portal_internal.normalize_barcode(b.qr_value)=p_code)) or
    exists(select 1 from public.inventory_workspace_drafts d where d.id is distinct from p_exclude_draft and
      otr_portal_internal.normalize_barcode(d.tag_id)=p_code and coalesce(d.inventory_item_id,d.id) is distinct from p_item_id) then
    raise exception using errcode='23505',message='This barcode already identifies another record';
  end if;
end;
$$;
revoke all on function otr_portal_internal.assert_barcode_available(text,uuid,uuid,uuid) from public,anon,authenticated;

create or replace function otr_portal_internal.guard_native_barcode()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare v_code text;v_codes text[];v_item uuid;v_bin uuid;v_draft uuid;
begin
  if tg_table_name='inventory_items' then
    v_item:=new.id;v_codes:=array[new.id::text,new.inventory_code,new.tag_id];
  elsif tg_table_name='inventory_bins' then
    v_bin:=new.id;v_codes:=array[new.id::text,new.bin_code,new.qr_value];
  else
    v_item:=coalesce(new.inventory_item_id,new.id);v_draft:=new.id;
    -- Generated columns are populated after BEFORE row triggers.
    v_codes:=array['TAG-D-'||upper(replace(new.id::text,'-',''))];
  end if;
  foreach v_code in array v_codes loop
    if v_code is not null then perform otr_portal_internal.assert_barcode_available(otr_portal_internal.normalize_barcode(v_code),v_item,v_bin,v_draft);end if;
  end loop;
  return new;
end;
$$;
revoke all on function otr_portal_internal.guard_native_barcode() from public,anon,authenticated;
drop trigger if exists otr_barcode_namespace_items_lock on public.inventory_items;
create trigger otr_barcode_namespace_items_lock before insert or update of id,inventory_code,tag_id on public.inventory_items for each statement execute function otr_portal_internal.lock_barcode_namespace();
drop trigger if exists otr_barcode_namespace_items_guard on public.inventory_items;
create trigger otr_barcode_namespace_items_guard before insert or update of id,inventory_code,tag_id on public.inventory_items for each row execute function otr_portal_internal.guard_native_barcode();
drop trigger if exists otr_barcode_namespace_bins_lock on public.inventory_bins;
create trigger otr_barcode_namespace_bins_lock before insert or update of id,bin_code,qr_value on public.inventory_bins for each statement execute function otr_portal_internal.lock_barcode_namespace();
drop trigger if exists otr_barcode_namespace_bins_guard on public.inventory_bins;
create trigger otr_barcode_namespace_bins_guard before insert or update of id,bin_code,qr_value on public.inventory_bins for each row execute function otr_portal_internal.guard_native_barcode();
drop trigger if exists otr_barcode_namespace_drafts_lock on public.inventory_workspace_drafts;
create trigger otr_barcode_namespace_drafts_lock before insert or update of id,inventory_item_id on public.inventory_workspace_drafts for each statement execute function otr_portal_internal.lock_barcode_namespace();
drop trigger if exists otr_barcode_namespace_drafts_guard on public.inventory_workspace_drafts;
create trigger otr_barcode_namespace_drafts_guard before insert or update of id,inventory_item_id on public.inventory_workspace_drafts for each row execute function otr_portal_internal.guard_native_barcode();

-- Splits and legacy draft commits can lock a source row before inserting a new
-- identity. Take the same namespace lock in their existing checked wrappers
-- before invoking those implementations, so FK checks cannot invert lock order.
-- CREATE OR REPLACE preserves arguments, defaults, invoker security and ACLs.
do $barcode_rpc_lock_order$
declare v_name text;v_oid oid;v_definition text;v_updated text;
begin
  foreach v_name in array array['move_inventory_part','assign_inventory_to_bin','commit_inventory_workspace_draft','save_inventory_workspace_draft','duplicate_inventory_workspace_draft','create_inventory_stock'] loop
    select p.oid into strict v_oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=v_name;
    v_definition:=pg_get_functiondef(v_oid);
    if position('pg_advisory_xact_lock(701492851)' in v_definition)=0 then
      if position('otr_portal_internal.require_role' in v_definition)=0 then raise exception 'Barcode migration requires the V2 checked management wrappers';end if;
      v_updated:=regexp_replace(v_definition,'return[[:space:]]+otr_portal_internal[.]','perform pg_advisory_xact_lock(701492851); return otr_portal_internal.','i');
      if v_updated=v_definition then raise exception 'Could not preserve the checked management wrapper for %',v_name;end if;
      execute v_updated;
    end if;
  end loop;
end;
$barcode_rpc_lock_order$;

create or replace function otr_portal_internal.link_barcode(p_code text,p_item_id uuid,p_bin_id uuid,p_actor_initials text,p_request_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_code text:=otr_portal_internal.normalize_barcode(p_code);v_actor text:=upper(btrim(coalesce(p_actor_initials,'')));
  v_user uuid:=auth.uid();v_request otr_portal_internal.inventory_barcode_requests%rowtype;v_status text;
begin
  perform otr_portal_internal.require_role('staff');
  if v_code is null then raise exception 'Enter a barcode from 1 to 200 characters without control characters';end if;
  if v_user is null or char_length(v_actor) not between 1 and 8 or v_actor ~ '[[:cntrl:]]' then raise exception 'Initials are required';end if;
  if p_request_id is null or (p_item_id is not null)::integer+(p_bin_id is not null)::integer<>1 then raise exception 'Choose one target record and a request ID';end if;
  perform pg_advisory_xact_lock(701492851);
  select * into v_request from otr_portal_internal.inventory_barcode_requests where request_id=p_request_id;
  if found then
    if v_request.barcode<>v_code or v_request.inventory_item_id is distinct from p_item_id or v_request.inventory_bin_id is distinct from p_bin_id or
      v_request.actor_user_id<>v_user or v_request.actor_initials<>v_actor then raise exception 'This request belongs to a different barcode link';end if;
    return jsonb_build_object('barcode',v_code,'inventory_item_id',p_item_id,'inventory_bin_id',p_bin_id);
  end if;
  if p_item_id is not null then
    select status into v_status from public.inventory_items where id=p_item_id;
    if not found or v_status='Merged' then raise exception 'The target part record was not found';end if;
  else
    select status into v_status from public.inventory_bins where id=p_bin_id;
    if not found or v_status='Archived' then raise exception 'Choose an active target bin record';end if;
  end if;
  perform otr_portal_internal.assert_barcode_available(v_code,p_item_id,p_bin_id);
  insert into otr_portal_internal.inventory_barcode_aliases(barcode,inventory_item_id,inventory_bin_id,actor_user_id,actor_initials)
    values(v_code,p_item_id,p_bin_id,v_user,v_actor) on conflict(barcode) do nothing;
  insert into otr_portal_internal.inventory_barcode_requests(request_id,barcode,inventory_item_id,inventory_bin_id,actor_user_id,actor_initials)
    values(p_request_id,v_code,p_item_id,p_bin_id,v_user,v_actor);
  return jsonb_build_object('barcode',v_code,'inventory_item_id',p_item_id,'inventory_bin_id',p_bin_id);
end;
$$;
revoke all on function otr_portal_internal.link_barcode(text,uuid,uuid,text,uuid) from public,anon,authenticated;
grant execute on function otr_portal_internal.link_barcode(text,uuid,uuid,text,uuid) to authenticated;

create or replace function public.link_inventory_barcode(p_code text,p_item_id uuid,p_actor_initials text,p_request_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
begin perform otr_portal_internal.require_role('staff');return otr_portal_internal.link_barcode(p_code,p_item_id,null,p_actor_initials,p_request_id);end;
$$;
create or replace function public.link_inventory_bin_barcode(p_code text,p_bin_id uuid,p_actor_initials text,p_request_id uuid)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
begin perform otr_portal_internal.require_role('staff');return otr_portal_internal.link_barcode(p_code,null,p_bin_id,p_actor_initials,p_request_id);end;
$$;
revoke all on function public.link_inventory_barcode(text,uuid,text,uuid),public.link_inventory_bin_barcode(text,uuid,text,uuid) from public,anon,authenticated;
grant execute on function public.link_inventory_barcode(text,uuid,text,uuid),public.link_inventory_bin_barcode(text,uuid,text,uuid) to authenticated;

create or replace function otr_portal_internal.public_barcode_links()
returns table(barcode text,inventory_item_id uuid,inventory_bin_id uuid) language sql stable security definer set search_path=pg_catalog as $$
  select a.barcode,a.inventory_item_id,a.inventory_bin_id from otr_portal_internal.inventory_barcode_aliases a order by a.barcode;
$$;
revoke all on function otr_portal_internal.public_barcode_links() from public,anon,authenticated;
grant execute on function otr_portal_internal.public_barcode_links() to anon,authenticated;
create or replace function public.inventory_barcode_links()
returns table(barcode text,inventory_item_id uuid,inventory_bin_id uuid) language sql stable security invoker set search_path=pg_catalog as $$
  select * from otr_portal_internal.public_barcode_links();
$$;
revoke all on function public.inventory_barcode_links() from public,anon,authenticated;
grant execute on function public.inventory_barcode_links() to anon,authenticated;

-- Aliases and request attribution are append-only, including for trusted clients.
drop trigger if exists otr_barcode_alias_immutable on otr_portal_internal.inventory_barcode_aliases;
create trigger otr_barcode_alias_immutable before update or delete on otr_portal_internal.inventory_barcode_aliases for each row execute function otr_inventory_internal.reject_event_mutation();
drop trigger if exists otr_barcode_request_immutable on otr_portal_internal.inventory_barcode_requests;
create trigger otr_barcode_request_immutable before update or delete on otr_portal_internal.inventory_barcode_requests for each row execute function otr_inventory_internal.reject_event_mutation();
