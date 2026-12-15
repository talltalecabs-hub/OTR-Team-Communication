-- Accountable edits, reversible deletion, empty-bin reuse and condition-safe intake.
-- No existing inventory/bin/vehicle row is rewritten during installation.
create table otr_portal_internal.inventory_management_requests(
  request_id uuid primary key,
  actor_user_id uuid not null,
  operation text not null,
  record_id uuid not null,
  request_data jsonb not null,
  result jsonb,
  created_at timestamptz not null default now()
);
alter table otr_portal_internal.inventory_management_requests enable row level security;
revoke all on table otr_portal_internal.inventory_management_requests from public,anon,authenticated;

-- Lifecycle transitions require an in-progress, private request owned by this account.
create or replace function otr_portal_internal.management_transition(p_operation text,p_record uuid)
returns boolean language sql stable security definer set search_path=pg_catalog as $$
  select exists(select 1 from otr_portal_internal.inventory_management_requests
    where request_id=nullif(current_setting('otr.inventory_request_id',true),'')::uuid
      and actor_user_id=auth.uid() and operation=p_operation and record_id=p_record and result is null);
$$;
revoke all on function otr_portal_internal.management_transition(text,uuid) from public,anon,authenticated;

create or replace function otr_portal_internal.guard_part_lifecycle()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  if tg_op='UPDATE' and old.status='Archived' then
    if not otr_portal_internal.management_transition('restore_part',old.id) then
      raise exception 'This part has been deleted. Restore it in Inventory Management before changing or using it.';
    end if;
  elsif new.status='Archived' then
    if tg_op='INSERT' or not otr_portal_internal.management_transition('delete_part',new.id) then
      raise exception 'Delete parts through Inventory Management to preserve their history';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function otr_portal_internal.guard_part_lifecycle() from public,anon,authenticated;
create trigger inventory_items_01_lifecycle before insert or update on public.inventory_items
  for each row execute function otr_portal_internal.guard_part_lifecycle();

create or replace function otr_portal_internal.manage_part(
  p_item_id uuid,p_operation text,p_patch jsonb,p_expected_updated_at timestamptz,p_request_id uuid,p_actor_initials text
) returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  v_item public.inventory_items%rowtype;v_next public.inventory_items%rowtype;
  v_request otr_portal_internal.inventory_management_requests%rowtype;
  v_actor text:=coalesce(otr_portal_internal.account_initials(),upper(btrim(coalesce(p_actor_initials,''))));
  v_data jsonb;v_patch jsonb:=coalesce(p_patch,'{}');v_key text;v_setting text;v_previous jsonb:='{}';
begin
  perform otr_portal_internal.require_role('staff');
  if p_item_id is null or p_request_id is null or p_expected_updated_at is null or p_operation is null
    or p_operation not in ('edit_part','delete_part','restore_part') then raise exception 'Choose a valid part operation and reload the current record';end if;
  if char_length(v_actor) not between 1 and 8 or v_actor ~ '[[:cntrl:]]' then raise exception 'Set your account initials before making changes';end if;
  if jsonb_typeof(v_patch)<>'object' then raise exception 'Part fields must be an object';end if;
  v_data:=jsonb_build_object('patch',v_patch,'expected_updated_at',p_expected_updated_at);
  -- Namespace first, request second, physical rows last: same order as barcode identity operations.
  perform pg_advisory_xact_lock(701492851);
  perform pg_advisory_xact_lock(hashtextextended('otr.management:'||p_request_id::text,0));
  select * into v_request from otr_portal_internal.inventory_management_requests where request_id=p_request_id;
  if found then
    if v_request.actor_user_id<>auth.uid() or v_request.operation<>p_operation or v_request.record_id<>p_item_id or v_request.request_data<>v_data then
      raise exception 'This request belongs to a different inventory change';end if;
    return v_request.result;
  end if;
  select * into strict v_item from public.inventory_items where id=p_item_id for update;
  if v_item.updated_at is distinct from p_expected_updated_at then raise exception using errcode='40001',message='This part changed while you were editing. Reopen it to review the latest entry.';end if;
  if v_item.status='Merged' then raise exception 'This record was merged. Open the current part';end if;
  if p_operation='edit_part' then
    if v_item.status='Archived' then raise exception 'Restore this deleted part before editing it';end if;
    for v_key in select jsonb_object_keys(v_patch) loop
      if v_key<>all(array['item_name','platform','category','condition','quantity','part_number','assignment_type','assigned_vehicle','use_case','notes','compatibility','stock_category','inventory_bin_id','cart_code','location']) then
        raise exception 'This field cannot be edited: %',v_key;end if;
    end loop;
    if v_patch='{}' then raise exception 'No changes to save';end if;
    if exists(select 1 from jsonb_each(v_patch) e where e.key<>all(array['quantity','compatibility']) and jsonb_typeof(e.value) not in ('string','null')) then raise exception 'Text fields must contain text';end if;
    if v_patch ? 'quantity' and (jsonb_typeof(v_patch->'quantity')<>'number' or (v_patch->>'quantity') !~ '^\d+$') then
      raise exception 'Enter a whole-number quantity of zero or more';end if;
    if v_patch ? 'condition' and coalesce(v_patch->>'condition','') not in ('New','Used','Mixed') then raise exception 'Choose New, Used or Mixed';end if;
    if v_patch ? 'compatibility' and (jsonb_typeof(v_patch->'compatibility')<>'array' or exists(select 1 from jsonb_array_elements(v_patch->'compatibility') c where jsonb_typeof(c)<>'string')) then raise exception 'Choose compatible chassis';end if;
    v_next:=jsonb_populate_record(v_item,v_patch);
    if v_next.item_name is null or char_length(btrim(v_next.item_name)) not between 1 and 200 then raise exception 'Enter a part name from 1 to 200 characters';end if;
    if v_next.stock_category not in ('Mobile','Backstock') or v_next.stock_category is null then raise exception 'Choose Mobile or Backstock';end if;
    if v_patch ? 'quantity' then v_next.status:=case when v_next.quantity=0 then 'Out of Stock' else 'In Stock' end;end if;
  else
    if v_patch<>'{}' then raise exception 'Delete and restore do not accept editable fields';end if;
    if p_operation='delete_part' and v_item.status='Archived' then raise exception 'This part is already deleted';end if;
    if p_operation='restore_part' and v_item.status is distinct from 'Archived' then raise exception 'This part is already active';end if;
    v_next:=v_item;
    v_next.inventory_bin_id:=null;v_next.cart_code:=null;
    v_next.location:=case when v_next.stock_category='Backstock' then 'Backstock' else 'Unassigned' end;
    v_next.status:=case when p_operation='delete_part' then 'Archived' when v_item.quantity=0 then 'Out of Stock' else 'In Stock' end;
  end if;
  insert into otr_portal_internal.inventory_management_requests(request_id,actor_user_id,operation,record_id,request_data)
    values(p_request_id,auth.uid(),p_operation,p_item_id,v_data);
  foreach v_setting in array array['otr.actor_initials','otr.inventory_request_id','otr.inventory_operation_data','otr.inventory_event_type'] loop
    v_previous:=v_previous||jsonb_build_object(v_setting,coalesce(current_setting(v_setting,true),''));end loop;
  perform set_config('otr.actor_initials',v_actor,true);perform set_config('otr.inventory_request_id',p_request_id::text,true);
  perform set_config('otr.inventory_operation_data',jsonb_build_object('type',p_operation,'fields',v_patch)::text,true);
  perform set_config('otr.inventory_event_type','',true);
  update public.inventory_items set item_name=case when v_patch ? 'item_name' then btrim(v_next.item_name) else v_next.item_name end,platform=v_next.platform,category=v_next.category,
    condition=v_next.condition,quantity=v_next.quantity,status=v_next.status,part_number=v_next.part_number,
    assignment_type=v_next.assignment_type,assigned_vehicle=v_next.assigned_vehicle,use_case=v_next.use_case,notes=v_next.notes,
    compatibility=v_next.compatibility,stock_category=v_next.stock_category,inventory_bin_id=v_next.inventory_bin_id,
    cart_code=v_next.cart_code,location=v_next.location,updated_at=now() where id=p_item_id returning * into v_item;
  foreach v_setting in array array['otr.actor_initials','otr.inventory_request_id','otr.inventory_operation_data','otr.inventory_event_type'] loop
    perform set_config(v_setting,v_previous->>v_setting,true);end loop;
  update otr_portal_internal.inventory_management_requests set result=to_jsonb(v_item) where request_id=p_request_id;
  return to_jsonb(v_item);
end;
$$;
revoke all on function otr_portal_internal.manage_part(uuid,text,jsonb,timestamptz,uuid,text) from public,anon,authenticated;
grant execute on function otr_portal_internal.manage_part(uuid,text,jsonb,timestamptz,uuid,text) to authenticated;
create or replace function public.manage_inventory_part(p_item_id uuid,p_operation text,p_patch jsonb,p_expected_updated_at timestamptz,p_request_id uuid,p_actor_initials text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
begin
  perform otr_portal_internal.require_role('staff');
  return otr_portal_internal.manage_part(p_item_id,p_operation,p_patch,p_expected_updated_at,p_request_id,p_actor_initials);
end;
$$;
revoke all on function public.manage_inventory_part(uuid,text,jsonb,timestamptz,uuid,text) from public,anon,authenticated;
grant execute on function public.manage_inventory_part(uuid,text,jsonb,timestamptz,uuid,text) to authenticated;

-- Retired codes keep their original UUID/QR history. Only empty rows can reopen.
create or replace function otr_inventory_internal.guard_active_bin_placement()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
declare v_status text;
begin
  if tg_table_name='inventory_items' then
    if new.inventory_bin_id is not null and (tg_op='INSERT' or new.inventory_bin_id is distinct from old.inventory_bin_id) then
      select status into strict v_status from public.inventory_bins where id=new.inventory_bin_id for share;
      if v_status='Archived' then raise exception 'This bin has been deleted. Choose an available bin.';end if;
    end if;
  else
    if tg_op='UPDATE' and old.status='Archived' then
      if not otr_portal_internal.management_transition('reuse_bin',old.id) or new.status<>'Active'
        or row(new.id,new.bin_code,new.model,new.qr_value) is distinct from row(old.id,old.bin_code,old.model,old.qr_value)
        or exists(select 1 from public.inventory_items where inventory_bin_id=old.id)
        or exists(select 1 from public.inventory_bins where parent_bin_id=old.id and status<>'Archived') then
        raise exception 'Reuse an empty deleted Bin ID through Create Bin';end if;
    end if;
    if new.parent_bin_id is not null and (tg_op='INSERT' or new.parent_bin_id is distinct from old.parent_bin_id or old.status='Archived') then
      select status into strict v_status from public.inventory_bins where id=new.parent_bin_id for share;
      if v_status='Archived' then raise exception 'The parent bin has been deleted';end if;
    end if;
    if new.status='Archived' and (tg_op='INSERT' or old.status is distinct from new.status) then
      if new.bin_code ~ '-000$' then raise exception 'Bin 000 is the reserved loose-stock location';end if;
      if exists(select 1 from public.inventory_items where inventory_bin_id=new.id) or exists(select 1 from public.inventory_bins where parent_bin_id=new.id and status<>'Archived') then raise exception 'Move all contents and remove sub-bins before deleting this bin';end if;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function otr_inventory_internal.guard_active_bin_placement() from public,anon,authenticated;

create or replace function otr_portal_internal.create_or_reuse_bin(p_bin jsonb,p_request_id uuid,p_actor_initials text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare
  v_bin public.inventory_bins%rowtype;v_request otr_portal_internal.inventory_management_requests%rowtype;
  v_actor text:=coalesce(otr_portal_internal.account_initials(),upper(btrim(coalesce(p_actor_initials,''))));
  v_code text:=upper(btrim(p_bin->>'bin_code'));v_prefix text;v_parent uuid;v_operation text;v_id uuid;
  v_setting text;v_previous jsonb:='{}';
begin
  perform otr_portal_internal.require_role('staff');
  if p_request_id is null or jsonb_typeof(p_bin) is distinct from 'object' then raise exception 'Enter bin details and a request ID';end if;
  if char_length(v_actor) not between 1 and 8 or v_actor ~ '[[:cntrl:]]' then raise exception 'Set your account initials before making changes';end if;
  v_prefix:=case p_bin->>'model'
    when '986 Boxster' then '986' when 'M235 / M235iR' then 'F22'
    when 'Other BMW' then 'BMW' when 'Other Porsche' then 'POR'
    when 'Other support' then 'SUP' when 'Other Ford' then 'FORD' when 'Other Chevrolet' then 'CHEV'
    else coalesce(nullif(left(btrim(regexp_replace(replace(upper(btrim(p_bin->>'model')),'&','AND'),'[^A-Z0-9]+','-','g'),'-'),7),''),'GEN') end;
  if v_prefix is null or v_code is null or v_code !~ ('^'||v_prefix||'-[0-9]{3,}(-[A-Z]+)?$')
    or (substring(v_code from '-([0-9]+)')::integer)<1 then raise exception 'Use the established chassis-NNN Bin ID format; 000 is reserved';end if;
  if nullif(btrim(p_bin->>'make'),'') is null or nullif(btrim(p_bin->>'make_prefix'),'') is null or nullif(btrim(p_bin->>'system'),'') is null then raise exception 'Choose make, chassis and system';end if;
  perform pg_advisory_xact_lock(701492851);
  perform pg_advisory_xact_lock(hashtextextended('otr.management:'||p_request_id::text,0));
  select * into v_request from otr_portal_internal.inventory_management_requests where request_id=p_request_id;
  if found then
    if v_request.actor_user_id<>auth.uid() or v_request.operation not in ('create_bin','reuse_bin') or v_request.request_data<>p_bin then raise exception 'This request belongs to a different bin';end if;
    return v_request.result;
  end if;
  if v_code ~ '-[A-Z]+$' then
    select id into v_parent from public.inventory_bins where bin_code=regexp_replace(v_code,'-[A-Z]+$','') and status='Active' for share;
    if v_parent is null then raise exception 'Create the numbered parent bin before adding a sub-bin';end if;
  end if;
  select * into v_bin from public.inventory_bins where upper(bin_code)=v_code for update;
  if found then
    if v_bin.status<>'Archived' then raise exception using errcode='23505',message='That Bin ID is already active. Choose another ID or use the next available number.';end if;
    if v_bin.model is distinct from p_bin->>'model' then raise exception 'The Bin ID belongs to a different chassis';end if;
    if exists(select 1 from public.inventory_items where inventory_bin_id=v_bin.id) or exists(select 1 from public.inventory_bins where parent_bin_id=v_bin.id and status<>'Archived') then raise exception 'This deleted bin still has contents or active sub-bins';end if;
    v_operation:='reuse_bin';v_id:=v_bin.id;
  else v_operation:='create_bin';v_id:=p_request_id;end if;
  insert into otr_portal_internal.inventory_management_requests(request_id,actor_user_id,operation,record_id,request_data)
    values(p_request_id,auth.uid(),v_operation,v_id,p_bin);
  foreach v_setting in array array['otr.actor_initials','otr.inventory_request_id','otr.inventory_operation_data','otr.inventory_event_type'] loop
    v_previous:=v_previous||jsonb_build_object(v_setting,coalesce(current_setting(v_setting,true),''));end loop;
  perform set_config('otr.actor_initials',v_actor,true);perform set_config('otr.inventory_request_id',p_request_id::text,true);
  perform set_config('otr.inventory_operation_data',jsonb_build_object('type',v_operation)::text,true);perform set_config('otr.inventory_event_type','',true);
  if v_operation='reuse_bin' then
    update public.inventory_bins set status='Active',make=p_bin->>'make',make_prefix=p_bin->>'make_prefix',system=p_bin->>'system',
      subsystem=p_bin->>'subsystem',location=p_bin->>'location',description=p_bin->>'description',name=p_bin->>'name',
      cart_location=case when v_parent is not null then (select cart_location from public.inventory_bins where id=v_parent) else p_bin->>'cart_location' end,
      parent_bin_id=v_parent,label_format='4x6',updated_at=now() where id=v_id returning * into v_bin;
  else
    insert into public.inventory_bins(id,bin_code,make,make_prefix,model,system,subsystem,location,description,name,cart_location,parent_bin_id,qr_value,label_format,status)
    values(v_id,v_code,p_bin->>'make',p_bin->>'make_prefix',p_bin->>'model',p_bin->>'system',p_bin->>'subsystem',p_bin->>'location',p_bin->>'description',p_bin->>'name',
      p_bin->>'cart_location',v_parent,'OTR:BIN:'||v_code,'4x6','Active') returning * into v_bin;
  end if;
  foreach v_setting in array array['otr.actor_initials','otr.inventory_request_id','otr.inventory_operation_data','otr.inventory_event_type'] loop
    perform set_config(v_setting,v_previous->>v_setting,true);end loop;
  update otr_portal_internal.inventory_management_requests set result=to_jsonb(v_bin) where request_id=p_request_id;
  return to_jsonb(v_bin);
end;
$$;
revoke all on function otr_portal_internal.create_or_reuse_bin(jsonb,uuid,text) from public,anon,authenticated;
grant execute on function otr_portal_internal.create_or_reuse_bin(jsonb,uuid,text) to authenticated;
create or replace function public.create_or_reuse_inventory_bin(p_bin jsonb,p_request_id uuid,p_actor_initials text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
begin perform otr_portal_internal.require_role('staff');return otr_portal_internal.create_or_reuse_bin(p_bin,p_request_id,p_actor_initials);end;
$$;
revoke all on function public.create_or_reuse_inventory_bin(jsonb,uuid,text) from public,anon,authenticated;
grant execute on function public.create_or_reuse_inventory_bin(jsonb,uuid,text) to authenticated;

create or replace function otr_portal_internal.condition_group(p_condition text)
returns text language sql immutable security invoker set search_path=pg_catalog as $$
  select case when btrim(p_condition) ~* '^new($|[ -])' then 'New'
    when btrim(p_condition) ~* '^used($|[ -])' then 'Used'
    when btrim(p_condition) ~* '^mixed$' then 'Mixed' end;
$$;
revoke all on function otr_portal_internal.condition_group(text) from public,anon,authenticated;

-- Required seventh parameter avoids ambiguity with the legacy six-argument RPC.
create or replace function otr_portal_internal.reconcile_condition_stock(p_item_id uuid,p_mode text,p_quantity integer,p_expected_quantity integer,p_request_id uuid,p_actor_initials text,p_condition text)
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_item public.inventory_items%rowtype;v_request otr_portal_internal.inventory_management_requests%rowtype;
  v_data jsonb;v_result jsonb;v_actor text:=coalesce(otr_portal_internal.account_initials(),p_actor_initials);
begin
  perform otr_portal_internal.require_role('staff');
  if p_request_id is null or p_item_id is null then raise exception 'Choose the existing part and a request ID';end if;
  v_data:=jsonb_build_object('mode',p_mode,'quantity',p_quantity,'expected_quantity',p_expected_quantity,'condition',p_condition);
  perform pg_advisory_xact_lock(701492851);
  perform pg_advisory_xact_lock(hashtextextended('otr.management:'||p_request_id::text,0));
  perform pg_advisory_xact_lock(hashtextextended('otr.intake:'||p_request_id::text,0));
  select * into v_request from otr_portal_internal.inventory_management_requests where request_id=p_request_id;
  if found then
    if v_request.actor_user_id<>auth.uid() or v_request.operation<>'stock_condition_intake' or v_request.record_id<>p_item_id or v_request.request_data<>v_data then raise exception 'This request belongs to a different stock change';end if;
    return v_request.result;
  end if;
  if exists(select 1 from public.inventory_events where request_id=p_request_id) then raise exception 'This request ID was already used';end if;
  select * into strict v_item from public.inventory_items where id=p_item_id for update;
  if v_item.status in ('Archived','Merged') then raise exception 'Choose an active inventory record';end if;
  if otr_portal_internal.condition_group(p_condition) is null or otr_portal_internal.condition_group(p_condition) is distinct from otr_portal_internal.condition_group(v_item.condition) then
    raise exception 'New, Used and Mixed stock must stay separate. Choose a record with the same condition or create a separate record.';end if;
  v_result:=otr_portal_internal.reconcile_inventory_stock_v2_impl(p_item_id,p_mode,p_quantity,p_expected_quantity,p_request_id,v_actor);
  insert into otr_portal_internal.inventory_management_requests(request_id,actor_user_id,operation,record_id,request_data,result)
    values(p_request_id,auth.uid(),'stock_condition_intake',p_item_id,v_data,v_result);
  return v_result;
end;
$$;
revoke all on function otr_portal_internal.reconcile_condition_stock(uuid,text,integer,integer,uuid,text,text) from public,anon,authenticated;
grant execute on function otr_portal_internal.reconcile_condition_stock(uuid,text,integer,integer,uuid,text,text) to authenticated;
create or replace function public.reconcile_inventory_stock(p_item_id uuid,p_mode text,p_quantity integer,p_expected_quantity integer,p_request_id uuid,p_actor_initials text,p_condition text)
returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
begin perform otr_portal_internal.require_role('staff');return otr_portal_internal.reconcile_condition_stock(p_item_id,p_mode,p_quantity,p_expected_quantity,p_request_id,p_actor_initials,p_condition);end;
$$;
revoke all on function public.reconcile_inventory_stock(uuid,text,integer,integer,uuid,text,text) from public,anon,authenticated;
grant execute on function public.reconcile_inventory_stock(uuid,text,integer,integer,uuid,text,text) to authenticated;
notify pgrst,'reload schema';

-- Retirement locks bins before stock. Serialize it with lifecycle/identity work
-- before taking those row locks; ordinary public consumption stays independent.
do $retirement_lock_order$
declare v_oid oid;v_definition text;
begin
  select p.oid into strict v_oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname='retire_inventory_bin';
  v_definition:=pg_get_functiondef(v_oid);
  if position('pg_advisory_xact_lock(701492851)' in v_definition)=0 then
    execute regexp_replace(v_definition,'return[[:space:]]+otr_portal_internal[.]',
      'perform pg_advisory_xact_lock(701492851); return otr_portal_internal.','i');
  end if;
end $retirement_lock_order$;
