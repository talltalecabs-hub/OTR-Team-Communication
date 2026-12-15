-- Initials identify ledger authors; they never grant a portal role.
create or replace function otr_portal_internal.account_initials()
returns text language sql stable security definer set search_path=pg_catalog as $$
  select case when char_length(upper(btrim(raw_user_meta_data->>'otr_initials'))) between 1 and 8
      and raw_user_meta_data->>'otr_initials' !~ '[[:cntrl:]]'
    then upper(btrim(raw_user_meta_data->>'otr_initials')) end
  from auth.users where id=auth.uid() and deleted_at is null
    and email_confirmed_at is not null and (banned_until is null or banned_until<=now());
$$;
revoke all on function otr_portal_internal.account_initials() from public,anon,authenticated;
grant execute on function otr_portal_internal.account_initials() to anon,authenticated;

-- NPH was explicitly supplied by the owner. Preserve credentials and all other metadata.
update auth.users set raw_user_meta_data=coalesce(raw_user_meta_data,'{}')||jsonb_build_object('otr_initials','NPH')
where lower(email)='nicholas.hawks@yahoo.com' and nullif(btrim(raw_user_meta_data->>'otr_initials'),'') is null;

create or replace function public.portal_access()
returns jsonb language sql stable security invoker set search_path=pg_catalog as $$
  select jsonb_build_object('role',otr_portal_internal.portal_role(),'user_id',auth.uid(),
    'password_change_required',otr_portal_internal.password_change_required(),
    'initials',otr_portal_internal.account_initials());
$$;
revoke all on function public.portal_access() from public,anon,authenticated;
grant execute on function public.portal_access() to anon,authenticated;

-- Canonicalize the actor before legacy retry checks compare the audit event.
-- Missing profiles preserve the existing manual/public initials behavior.
do $account_actors$
declare v_proc record;v_body text;v_definition text;
begin
  for v_proc in select p.oid,p.prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and 'p_actor_initials'=any(p.proargnames)
      and position('otr_portal_internal.' in p.prosrc)>0 loop
    v_body:=regexp_replace(v_proc.prosrc,'\mp_actor_initials\M','coalesce(otr_portal_internal.account_initials(),p_actor_initials)','g');
    v_definition:=replace(pg_get_functiondef(v_proc.oid),v_proc.prosrc,v_body);
    execute v_definition;
  end loop;
end $account_actors$;

-- Old events stay unchanged. New signed-in changes retain the Auth UUID even
-- if initials later change or the account is removed.
alter table public.inventory_events add column if not exists actor_user_id uuid;
create or replace function otr_portal_internal.attribute_inventory_event()
returns trigger language plpgsql security definer set search_path=pg_catalog as $$
begin
  new.actor_user_id:=auth.uid();
  new.actor_initials:=coalesce(otr_portal_internal.account_initials(),new.actor_initials);
  return new;
end;
$$;
revoke all on function otr_portal_internal.attribute_inventory_event() from public,anon,authenticated;
create trigger inventory_events_account_author before insert on public.inventory_events
  for each row execute function otr_portal_internal.attribute_inventory_event();
notify pgrst,'reload schema';
