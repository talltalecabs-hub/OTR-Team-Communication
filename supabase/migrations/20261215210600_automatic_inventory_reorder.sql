-- Every successful Use Part requests replenishment, including uncounted stock.
-- Known zero counts also need replenishment regardless of the client write path.
-- Set the flag in the original write so the existing ledger remains atomic.
create or replace function otr_inventory_internal.flag_inventory_reorder()
returns trigger language plpgsql security invoker set search_path=pg_catalog as $$
begin
  if new.status in ('Archived','Merged') then return new;end if;
  if new.quantity=0 or (tg_op='UPDATE' and current_setting('otr.inventory_event_type',true)='use_part') then
    new.reorder_flag:=true;
  end if;
  return new;
end;
$$;
revoke all on function otr_inventory_internal.flag_inventory_reorder() from public,anon,authenticated;
create trigger inventory_items_02_automatic_reorder before insert or update on public.inventory_items
  for each row execute function otr_inventory_internal.flag_inventory_reorder();

-- Bring existing active empty stock into this policy without changing any
-- quantity, identity or placement. These are explicit SYSTEM flag events.
do $flag_existing_empty_stock$
declare v_setting text;v_previous jsonb:='{}';
begin
  foreach v_setting in array array['otr.actor_initials','otr.inventory_request_id','otr.inventory_operation_data','otr.inventory_event_type'] loop
    v_previous:=v_previous||jsonb_build_object(v_setting,coalesce(current_setting(v_setting,true),''));end loop;
  perform set_config('otr.actor_initials','SYSTEM',true);
  perform set_config('otr.inventory_request_id',gen_random_uuid()::text,true);
  perform set_config('otr.inventory_operation_data','{"type":"automatic_reorder_initialization","reason":"Existing zero count"}',true);
  perform set_config('otr.inventory_event_type','',true);
  update public.inventory_items set reorder_flag=true
    where quantity=0 and status is distinct from 'Archived' and status is distinct from 'Merged' and not coalesce(reorder_flag,false);
  foreach v_setting in array array['otr.actor_initials','otr.inventory_request_id','otr.inventory_operation_data','otr.inventory_event_type'] loop
    perform set_config(v_setting,v_previous->>v_setting,true);end loop;
end $flag_existing_empty_stock$;
notify pgrst,'reload schema';
