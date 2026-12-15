-- Shared label layouts only. Existing inventory, quantities and identities are untouched.
create table if not exists public.label_templates(
  id uuid primary key default gen_random_uuid(),
  template_key uuid not null,
  revision integer not null check(revision>0),
  request_id uuid not null unique,
  name text not null check(length(name) between 1 and 80),
  label_type text not null check(label_type in ('part','bin')),
  width_mm numeric not null check(width_mm between 40 and 200),
  height_mm numeric not null check(height_mm between 25 and 250),
  config jsonb not null check(jsonb_typeof(config)='object'),
  request_config jsonb not null default '{}'::jsonb,
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default clock_timestamp(),
  unique(template_key,revision)
);
alter table public.label_templates enable row level security;
revoke all on public.label_templates from public,anon,authenticated;
grant select,insert on public.label_templates to authenticated;
create policy "Staff read label templates" on public.label_templates for select to authenticated
using((select otr_portal_internal.portal_role()) in ('staff','admin'));
-- Writes use the invoker RPC; table constraints and this trigger enforce the same contract
-- for direct API inserts, without granting UPDATE or DELETE on historical versions.
create policy "Staff create label template versions" on public.label_templates for insert to authenticated
with check((select otr_portal_internal.portal_role()) in ('staff','admin') and created_by=auth.uid());

create or replace function otr_portal_internal.validate_label_template()
returns trigger language plpgsql security invoker set search_path=pg_catalog as $$
declare v_key text;v_config jsonb;v_revision integer;
begin
  perform otr_portal_internal.require_role('staff');
  if new.created_by is distinct from auth.uid() then raise exception using errcode='42501',message='Template author must match signed-in account';end if;
  perform pg_advisory_xact_lock(hashtextextended('label-template:'||new.template_key::text,0));
  select coalesce(max(revision),0) into v_revision from public.label_templates where template_key=new.template_key;
  if new.revision<>v_revision+1 then raise exception using errcode='40001',message='Template revision must follow the current version';end if;
  new.name:=btrim(new.name);
  if length(new.name) not between 1 and 80 or new.label_type not in ('part','bin')
    or new.width_mm not between 40 and 200 or new.height_mm not between 25 and 250 then
    raise exception using errcode='22023',message='Invalid template name, record type or dimensions';
  end if;
  v_config:=new.config;
  if jsonb_typeof(v_config)<>'object' or v_config-array['heading','footer','font_scale','margin_mm','show_location','show_condition','show_part_number','show_category']<>'{}'::jsonb then
    raise exception using errcode='22023',message='Unsupported template fields';
  end if;
  if v_config?'heading' and jsonb_typeof(v_config->'heading')<>'string'
    or v_config?'footer' and jsonb_typeof(v_config->'footer')<>'string'
    or length(coalesce(v_config->>'heading',''))>48 or length(coalesce(v_config->>'footer',''))>80 then
    raise exception using errcode='22023',message='Invalid heading or footer';
  end if;
  foreach v_key in array array['show_location','show_condition','show_part_number','show_category'] loop
    if v_config?v_key and jsonb_typeof(v_config->v_key)<>'boolean' then raise exception using errcode='22023',message='Template fields must be boolean';end if;
  end loop;
  if v_config?'font_scale' and (jsonb_typeof(v_config->'font_scale')<>'number' or (v_config->>'font_scale')::numeric not in (.85,1,1.15))
    or v_config?'margin_mm' and (jsonb_typeof(v_config->'margin_mm')<>'number' or (v_config->>'margin_mm')::numeric<>1.5) then
    raise exception using errcode='22023',message='Invalid font size or scan margin';
  end if;
  new.request_config:=v_config;
  new.config:=jsonb_build_object('heading',coalesce(v_config->>'heading',''),'footer',coalesce(v_config->>'footer',''),
    'font_scale',coalesce((v_config->>'font_scale')::numeric,1),'margin_mm',1.5,
    'show_location',coalesce((v_config->>'show_location')::boolean,true),'show_condition',coalesce((v_config->>'show_condition')::boolean,true),
    'show_part_number',coalesce((v_config->>'show_part_number')::boolean,true),'show_category',coalesce((v_config->>'show_category')::boolean,false));
  new.created_at:=clock_timestamp();
  return new;
end;
$$;
revoke all on function otr_portal_internal.validate_label_template() from public,anon,authenticated;
create trigger validate_label_template before insert on public.label_templates for each row execute function otr_portal_internal.validate_label_template();

create or replace function public.save_label_template(
  p_template_key uuid,p_expected_revision integer,p_request_id uuid,p_name text,p_label_type text,
  p_width_mm numeric,p_height_mm numeric,p_config jsonb
) returns jsonb language plpgsql security invoker set search_path=pg_catalog as $$
declare v_existing public.label_templates%rowtype;v_saved public.label_templates%rowtype;v_revision integer;
begin
  perform otr_portal_internal.require_role('staff');
  if p_template_key is null or p_request_id is null or p_expected_revision is null or p_expected_revision<0 then
    raise exception using errcode='22023',message='Template identity, expected version and request ID are required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('label-template:'||p_template_key::text,0));
  select * into v_existing from public.label_templates where request_id=p_request_id;
  if found then
    if v_existing.template_key is distinct from p_template_key or v_existing.revision is distinct from p_expected_revision+1
      or v_existing.created_by is distinct from auth.uid() or v_existing.name is distinct from btrim(p_name) or v_existing.label_type is distinct from p_label_type
      or v_existing.width_mm is distinct from p_width_mm or v_existing.height_mm is distinct from p_height_mm
      or v_existing.request_config is distinct from p_config then
      raise exception using errcode='22023',message='Request ID was already used for another template change';
    end if;
    return to_jsonb(v_existing);
  end if;
  select coalesce(max(revision),0) into v_revision from public.label_templates where template_key=p_template_key;
  if v_revision<>p_expected_revision then raise exception using errcode='40001',message='Template changed. Reload the current version before saving';end if;
  insert into public.label_templates(template_key,revision,request_id,name,label_type,width_mm,height_mm,config,created_by)
  values(p_template_key,v_revision+1,p_request_id,p_name,p_label_type,p_width_mm,p_height_mm,p_config,auth.uid()) returning * into v_saved;
  return to_jsonb(v_saved);
end;
$$;
revoke all on function public.save_label_template(uuid,integer,uuid,text,text,numeric,numeric,jsonb) from public,anon,authenticated;
grant execute on function public.save_label_template(uuid,integer,uuid,text,text,numeric,numeric,jsonb) to authenticated;
