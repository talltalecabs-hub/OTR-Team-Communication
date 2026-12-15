// Isolated database checks; never connects to Supabase production.
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {randomUUID} from 'node:crypto';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const root=new URL('../',import.meta.url);
const name=readdirSync(new URL('supabase/migrations/',root)).find(file=>file.endsWith('_label_templates.sql'));
const sql=readFileSync(process.env.LABEL_TEMPLATES_SQL||new URL(name?'supabase/migrations/'+name:'supabase/label_templates_schema.sql',root),'utf8');
const db=new PGlite();const staff=randomUUID(),other=randomUUID(),outsider=randomUUID();
async function asActor(id,query,args=[]){
  await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify(id?{sub:id,role:'authenticated'}:{role:'anon'})]);
  await db.exec(id?'set role authenticated':'set role anon');
  try{return await db.query(query,args);}finally{await db.exec('reset role');}
}
async function save(id,key,expected,request,changes={}){
  return (await asActor(id,'select public.save_label_template($1,$2,$3,$4,$5,$6,$7,$8) result',[key,expected,request,changes.name||'Mobile part',changes.type||'part',changes.width??50.8,changes.height??25.4,changes.config||{}])).rows[0].result;
}
try{
  await db.exec(`create role anon;create role authenticated;create schema auth;create schema otr_portal_internal;
    create table auth.users(id uuid primary key,portal_role text);
    create function auth.uid() returns uuid language sql stable as $$select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid$$;
    create function otr_portal_internal.portal_role() returns text language sql stable security definer set search_path=pg_catalog as $$select coalesce((select portal_role from auth.users where id=auth.uid()),'public')$$;
    create function otr_portal_internal.require_role(text) returns void language plpgsql security invoker set search_path=pg_catalog as $$begin if auth.uid() is null or otr_portal_internal.portal_role() not in ('staff','admin') then raise exception using errcode='42501',message='Unauthorized';end if;end$$;
    grant usage on schema auth,otr_portal_internal to anon,authenticated;
    grant execute on function auth.uid(),otr_portal_internal.portal_role(),otr_portal_internal.require_role(text) to anon,authenticated;`);
  await db.query("insert into auth.users values($1,'staff'),($2,'admin'),($3,'public')",[staff,other,outsider]);
  await db.exec(sql);
  const optimization=readdirSync(new URL('supabase/migrations/',root)).find(file=>file.endsWith('_label_template_policy_initplan.sql'));
  assert.ok(optimization,'Expected the template policy optimization migration');
  await db.exec(readFileSync(new URL('supabase/migrations/'+optimization,root),'utf8'));
  const policy=(await db.query("select with_check from pg_policies where schemaname='public' and tablename='label_templates' and policyname='Staff create label template versions'")).rows[0];
  assert.match(policy.with_check,/select\s+auth\.uid\(\)/i);
  const key=randomUUID(),request=randomUUID();
  await assert.rejects(()=>save(null,key,0,request));await assert.rejects(()=>save(outsider,key,0,request));
  const saved=await save(staff,key,0,request);assert.equal(saved.revision,1);assert.equal(Number(saved.width_mm),50.8);assert.equal(saved.config.margin_mm,1.5);
  const again=await save(staff,key,0,request);assert.equal(again.id,saved.id);
  await assert.rejects(()=>save(staff,key,0,request,{name:'Changed request'}));
  await assert.rejects(()=>save(other,key,0,request));
  await assert.rejects(()=>save(staff,key,0,randomUUID()));
  const second=await save(other,key,1,randomUUID(),{name:'Large box',type:'bin',width:101.6,height:152.4,config:{heading:'SUPPORT',show_location:false}});
  assert.equal(second.revision,2);assert.equal(second.config.heading,'SUPPORT');assert.equal(second.config.show_location,false);
  for(const changes of [{width:10},{height:500},{config:{barcode:'INJECTED'}},{config:{show_location:'yes'}},{config:{font_scale:5}},{config:{margin_mm:0}},{config:{footer:'a'.repeat(81)}}])await assert.rejects(()=>save(staff,randomUUID(),0,randomUUID(),changes));
  assert.equal((await asActor(staff,'select * from public.label_templates')).rows.length,2);
  assert.equal((await asActor(outsider,'select * from public.label_templates')).rows.length,0);
  await assert.rejects(()=>asActor(null,'select * from public.label_templates'));
  await assert.rejects(()=>asActor(staff,"update public.label_templates set name='Edited history'"));
  await assert.rejects(()=>asActor(staff,'delete from public.label_templates'));
  await assert.rejects(()=>asActor(staff,"insert into public.label_templates(template_key,revision,request_id,name,label_type,width_mm,height_mm,config) values($1,99,$2,'Skipped revision','part',50.8,25.4,'{}')",[key,randomUUID()]));
  await assert.rejects(()=>asActor(staff,"insert into public.label_templates(template_key,revision,request_id,name,label_type,width_mm,height_mm,config,created_by) values($1,1,$2,'Forged author','part',50.8,25.4,'{}',$3)",[randomUUID(),randomUUID(),other]));
  assert.equal((await db.query('select count(*)::int count from public.label_templates')).rows[0].count,2);
  console.log('PASS staff authorization, append-only versions, optimistic conflicts, idempotent retry, exact dimensions, bounded config, immutable identity, direct API validation and public denial');
}finally{await db.close();}
