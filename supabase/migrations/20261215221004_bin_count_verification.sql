-- Reviewed bin counts verify only explicitly confirmed rows, even when quantity matches.
-- Keep existing role, revision, retry, baseline and transaction checks.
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
  for v_row in select o.item_id,o.counted_quantity,i.quantity previous_quantity from public.inventory_count_observations o
    join public.inventory_items i on i.id=o.item_id
    where o.session_id=p_session_id and not o.excluded order by o.item_id loop
    update public.inventory_items set quantity=v_row.counted_quantity,
      status=case when v_row.counted_quantity=0 then 'Out of Stock' else 'In Stock' end,
      verification_status='Verified',verified_at=now(),verified_by=v_actor,updated_at=now()
      where id=v_row.item_id;
    if v_row.previous_quantity is distinct from v_row.counted_quantity then v_changed:=v_changed+1;end if;
  end loop;
  foreach v_setting in array array['otr.actor_initials','otr.inventory_request_id','otr.inventory_operation_data','otr.inventory_event_type','otr.inventory_operation_item_id'] loop
    perform set_config(v_setting,v_previous->>v_setting,true);
  end loop;
  v_result:=jsonb_build_object('session_id',p_session_id,'changed_count',v_changed,'counted_count',v_counted,'verified_count',v_counted,'not_counted_count',jsonb_array_length(v_items)-v_counted,'applied_by',auth.uid(),'actor_initials',v_actor,'applied_at',now());
  update public.inventory_count_sessions set status='applied',revision=revision+1,updated_at=now(),apply_request_id=p_request_id,
    apply_result=v_result,last_request_id=p_request_id,last_request_data=v_data where id=p_session_id;
  return otr_portal_internal.bin_count_state(p_session_id);
end;
$$;

revoke all on function otr_portal_internal.inventory_count_apply_worker(uuid,bigint,uuid,text) from public,anon,authenticated;
grant execute on function otr_portal_internal.inventory_count_apply_worker(uuid,bigint,uuid,text) to authenticated;
notify pgrst,'reload schema';
