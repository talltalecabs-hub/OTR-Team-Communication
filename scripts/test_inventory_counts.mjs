// Isolated PostgreSQL regression suite. Never connects to production.
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const root=join(dirname(fileURLToPath(import.meta.url)),'..');
const read=p=>readFileSync(join(root,p),'utf8');
const migration=suffix=>{
  const name=readdirSync(join(root,'supabase/migrations')).find(file=>file.endsWith(suffix));
  return name?read('supabase/migrations/'+name):suffix==='_inventory_bin_counts.sql'?read('supabase/inventory_bin_counts_schema.sql'):(()=>{throw new Error('Missing migration '+suffix);})();
};
const db=new PGlite();
const one=async(q,p=[])=>(await db.query(q,p)).rows[0];
const rows=async(q,p=[])=>(await db.query(q,p)).rows;
const actor={staff:randomUUID(),admin:randomUUID(),unassigned:randomUUID(),disabled:randomUUID()};
async function call(who,q,p=[],initials='QA'){
  await db.query("select set_config('request.jwt.claims',$1,false),set_config('request.headers',$2,false)",[
    JSON.stringify({role:who==='public'?'anon':'authenticated',...(who==='public'?{}:{sub:actor[who]})}),JSON.stringify(initials?{'x-otr-initials':initials}:{})]);
  await db.exec(who==='public'?'set role anon':'set role authenticated');
  try{return await db.query(q,p);}finally{await db.exec('reset role');}
}
const rpc=async(who,name,args,initials='QA')=>(await call(who,`select ${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) as result`,args,initials)).rows[0].result;
const snapshot=async()=>rows('select id,quantity,inventory_bin_id,item_name,tag_id from inventory_items order by id');
const item=async id=>one('select * from inventory_items where id=$1',[id]);
const saved=async id=>one('select * from inventory_count_sessions where id=$1',[id]);
const observed=async id=>rows('select * from inventory_count_observations where session_id=$1 order by observation_key',[id]);
const isConflict=error=>error.code==='40001';
let session;
async function observe(id,quantity,{code=id,excluded=false,who='staff',request=randomUUID()}={}){
  const args=[session.session.id,session.session.revision,id,code,quantity,excluded,request];
  session=await rpc(who,'inventory_count_observe',args);
  return args;
}
try{
  await db.exec(`create role anon;create role authenticated;create schema auth;
    create table auth.users(id uuid primary key,raw_app_meta_data jsonb default '{}',raw_user_meta_data jsonb default '{}',encrypted_password text default 'initial-auth-hash',email_confirmed_at timestamptz,deleted_at timestamptz,banned_until timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}')$$;
    grant usage on schema auth to anon,authenticated;
    create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,unique(bucket_id,name));alter table storage.objects enable row level security;
    grant usage on schema storage to anon,authenticated;grant select,insert on storage.objects to anon,authenticated;`);
  for(const f of ['schema.sql','vehicles_schema.sql','submissions_schema.sql','seed_inventory.sql','label_assistant_schema.sql','inventory_count_schema.sql','inventory_stock_category_schema.sql','update_inventory_f22_e92_20261108.sql','e92_cart_assignments.sql'])await db.exec(read('supabase/'+f));
  for(const suffix of ['_inventory_crew_workflow.sql','_admin_vehicle_registry.sql','_inventory_creation_workspace.sql','_inventory_bin_retirement_and_stock_intake.sql'])await db.exec(migration(suffix));
  for(const [who,id] of Object.entries(actor))await db.query('insert into auth.users(id,raw_app_meta_data,email_confirmed_at,banned_until) values($1,$2,now(),$3)',[id,{otr_portal_role:who==='unassigned'?null:who==='disabled'?'staff':who},who==='disabled'?'2099-01-01':null]);
  await db.exec(migration('_portal_v2_auth_access.sql'));
  await db.exec("update auth.users set encrypted_password='chosen-auth-hash'");
  const beforeMigration=await snapshot();
  for(const suffix of ['_inventory_barcode_aliases.sql','_label_templates.sql','_team_library.sql'])await db.exec(migration(suffix));
  await db.exec(migration('_inventory_bin_counts.sql'));
  assert.deepEqual(await snapshot(),beforeMigration,'Installing counts never changes inventory');

  const binId=randomUUID(),otherBinId=randomUUID();
  await call('staff',"insert into inventory_bins(id,bin_code,make,make_prefix,model,system) values($1,'E92-990','BMW','B','E92','Count fixture'),($2,'E92-991','BMW','B','E92','Other count fixture')",[binId,otherBinId]);
  const A='00000000-0000-4000-8000-00000000ca01',B='00000000-0000-4000-8000-00000000ca02',C='00000000-0000-4000-8000-00000000ca03',U='00000000-0000-4000-8000-00000000ca04',D='00000000-0000-4000-8000-00000000ca05';
  for(const [id,code,quantity,physicalBin] of [[A,'CNT-A',6,binId],[B,'CNT-B',2,binId],[C,'CNT-C',5,binId],[U,'CNT-U',null,binId],[D,'CNT-D',3,otherBinId]]){
    await call('staff',"insert into inventory_items(id,inventory_code,platform,item_name,quantity,inventory_bin_id,stock_category,tag_id) values($1,$2,'E92',$2,$3,$4,'Mobile',$2)",[id,code,quantity,physicalBin]);
  }
  const baseline=await snapshot();
  const startId=randomUUID();session=await rpc('staff','inventory_count_start',[binId,startId],'');
  assert.equal(session.session.id,startId);assert.equal(session.session.baseline.length,4);
  assert.deepEqual(await snapshot(),baseline,'Starting a count is read-only for stock');
  assert.deepEqual(await rpc('staff','inventory_count_start',[binId,startId]),session);
  assert.equal((await rpc('admin','inventory_count_start',[binId,randomUUID()])).session.id,startId,'Crew resumes the same open bin count');
  await assert.rejects(rpc('staff','inventory_count_start',[otherBinId,startId]),/another bin/);
  for(const who of ['public','unassigned','disabled']){
    await assert.rejects(rpc(who,'inventory_count_start',[binId,randomUUID()]),/permission denied|authorized team|Sign in/);
    await assert.rejects(rpc(who,'inventory_count_apply',[startId,1,randomUUID(),'QA']),/permission denied|authorized team|Sign in/);
    if(who!=='public')await assert.rejects(call(who,'select otr_portal_internal.inventory_count_start_worker($1,$2)',[binId,randomUUID()]),/authorized team|Sign in/);
  }
  await assert.rejects(call('public','select * from inventory_count_sessions'),/permission denied/);
  assert.equal((await call('unassigned','select * from inventory_count_sessions')).rows.length,0);
  assert.equal((await call('staff','select * from inventory_count_sessions')).rows.length,1);
  await assert.rejects(call('staff',"update inventory_count_sessions set baseline='[]' where id=$1",[startId]),/permission denied/);
  await assert.rejects(call('staff',"delete from inventory_count_observations where session_id=$1",[startId]),/permission denied/);

  const observationArgs=await observe(A,7,{code:'CNT-A'});
  assert.equal(session.observations[0].observed_by,actor.staff);
  assert.deepEqual(await rpc('staff','inventory_count_observe',observationArgs),session,'Lost observation response retries do not duplicate counts');
  await assert.rejects(rpc('staff','inventory_count_observe',[startId,session.session.revision,A,'CNT-A',99,false,observationArgs.at(-1)]),/another observation/);
  const revision=session.session.revision;
  await observe(B,0,{code:'CNT-B'});
  await assert.rejects(rpc('staff','inventory_count_observe',[startId,revision,C,'CNT-C',1,false,randomUUID()]),isConflict);
  await assert.rejects(rpc('staff','inventory_count_observe',[startId,session.session.revision,C,'CNT-C',null,false,randomUUID()]),/whole count/);
  await observe(null,null,{code:'UNKNOWN-OEM-123'});
  await assert.rejects(rpc('staff','inventory_count_apply',[startId,session.session.revision,randomUUID(),'NP']),/unknown\/unexpected/);
  assert.deepEqual(await snapshot(),baseline);
  await observe(null,null,{code:'UNKNOWN-OEM-123',excluded:true});
  await observe(D,3,{code:'CNT-D'});
  await assert.rejects(rpc('staff','inventory_count_apply',[startId,session.session.revision,randomUUID(),'NP']),/unknown\/unexpected/);
  await observe(D,3,{code:'CNT-D',excluded:true});
  await assert.rejects(rpc('staff','inventory_count_apply',[startId,session.session.revision,randomUUID(),'']),/initials/);
  assert.deepEqual(await snapshot(),baseline,'Observations never mutate stock');

  // Force the second ledger insert to fail. The first update/event must roll back.
  await db.exec(`create function public.reject_test_count_event() returns trigger language plpgsql as $$begin if new.inventory_code='CNT-B' and new.operation_data->>'type'='bin_count' then raise exception 'forced count ledger failure';end if;return new;end;$$;
    create trigger test_count_ledger_failure before insert on inventory_events for each row execute function public.reject_test_count_event();`);
  const applyId=randomUUID(),applyArgs=[startId,session.session.revision,applyId,'NP'];
  await assert.rejects(rpc('staff','inventory_count_apply',applyArgs),/forced count ledger failure/);
  assert.deepEqual(await snapshot(),baseline,'Count updates and audit events roll back together');
  assert.equal((await saved(startId)).status,'open');
  assert.equal((await one('select count(*)::int n from inventory_events where request_id=$1',[applyId])).n,0);
  await db.exec('drop trigger test_count_ledger_failure on inventory_events;drop function public.reject_test_count_event()');
  session=await rpc('staff','inventory_count_apply',applyArgs);
  assert.equal(session.session.status,'applied');assert.equal(session.session.apply_result.changed_count,2);assert.equal(session.session.apply_result.not_counted_count,2);
  assert.equal((await item(A)).quantity,7);assert.equal((await item(B)).quantity,0);assert.equal((await item(C)).quantity,5);assert.equal((await item(U)).quantity,null);assert.equal((await item(D)).quantity,3);
  const events=await rows('select * from inventory_events where request_id=$1 order by inventory_code',[applyId]);
  assert.equal(events.length,2);assert(events.every(row=>row.event_type==='quantity_corrected'&&row.actor_initials==='NP'&&row.operation_data.session_id===startId));
  assert.deepEqual(await rpc('staff','inventory_count_apply',applyArgs),session,'Apply retries return the committed result');
  assert.equal((await one('select count(*)::int n from inventory_events where request_id=$1',[applyId])).n,2);
  await assert.rejects(rpc('staff','inventory_count_apply',[startId,applyArgs[1],applyId,'XX']),/reused/);
  await assert.rejects(rpc('staff','inventory_count_apply',[startId,applyArgs[1],randomUUID(),'NP']),/closed/);

  // Consumption after the baseline blocks apply, even if its new quantity equals
  // the physical observation. Refresh explicitly requires reconfirming that row.
  session=await rpc('staff','inventory_count_start',[binId,randomUUID()]);
  await observe(A,6);await observe(B,0);
  const consumptionCountId=session.session.id;
  await rpc('public','use_inventory_part',[A,'E92-HULK',1,'US',randomUUID()]);
  const observationsBefore=await observed(consumptionCountId);
  await assert.rejects(rpc('staff','inventory_count_apply',[consumptionCountId,session.session.revision,randomUUID(),'NP']),isConflict);
  assert.deepEqual(await observed(consumptionCountId),observationsBefore,'Failed apply preserves physical observations');
  const rebaseId=randomUUID(),rebaseArgs=[consumptionCountId,session.session.revision,rebaseId];
  session=await rpc('staff','inventory_count_rebase',rebaseArgs);
  assert.equal(session.observations.find(row=>row.item_id===A).needs_recount,true);
  assert.equal(session.observations.find(row=>row.item_id===B).needs_recount,false);
  assert.deepEqual(await rpc('staff','inventory_count_rebase',rebaseArgs),session,'Rebase retries do not silently refresh a later baseline');
  await assert.rejects(rpc('staff','inventory_count_apply',[consumptionCountId,session.session.revision,randomUUID(),'NP']),/recounts/);
  await observe(A,6);
  session=await rpc('staff','inventory_count_apply',[consumptionCountId,session.session.revision,randomUUID(),'NP']);
  assert.equal(session.session.apply_result.changed_count,0,'Matching counts close successfully without invented ledger corrections');

  // Membership changes with unchanged quantities are also conflicts.
  session=await rpc('staff','inventory_count_start',[binId,randomUUID()]);await observe(A,6);
  const membershipId=session.session.id;
  await call('staff','update inventory_items set inventory_bin_id=$1 where id=$2',[binId,D]);
  await assert.rejects(rpc('staff','inventory_count_apply',[membershipId,session.session.revision,randomUUID(),'NP']),isConflict);
  assert.equal((await saved(membershipId)).status,'open');assert.equal((await observed(membershipId)).length,1);
  session=await rpc('staff','inventory_count_rebase',[membershipId,session.session.revision,randomUUID()]);
  assert.equal(session.session.baseline.length,5);assert(!session.observations.find(row=>row.item_id===D),'New members are not automatically counted');
  await call('staff',"update inventory_bins set name='Renamed during count' where id=$1",[binId]);
  await assert.rejects(rpc('staff','inventory_count_apply',[membershipId,session.session.revision,randomUUID(),'NP']),isConflict);
  const cancelId=randomUUID(),cancelArgs=[membershipId,session.session.revision,cancelId];
  session=await rpc('staff','inventory_count_cancel',cancelArgs);
  assert.equal(session.session.status,'cancelled');assert.deepEqual(await rpc('staff','inventory_count_cancel',cancelArgs),session);
  assert.equal((await item(C)).quantity,5);assert.equal((await item(U)).quantity,null);

  // Auth changes take effect immediately, including calls to private workers.
  await db.query("update auth.users set raw_app_meta_data='{}' where id=$1",[actor.staff]);
  await assert.rejects(rpc('staff','inventory_count_start',[binId,randomUUID()]),/authorized team/);
  await assert.rejects(call('staff','select otr_portal_internal.inventory_count_start_worker($1,$2)',[binId,randomUUID()]),/authorized team/);
  const privileges=await rows("select p.proname,has_function_privilege('anon',p.oid,'EXECUTE') allowed,p.prosecdef from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'inventory_count_%'");
  assert.equal(privileges.length,5);assert(privileges.every(row=>!row.allowed&&!row.prosecdef));
  console.log('PASS bin counts: additive install, server snapshots, shared sessions, strict staff access, direct table tampering denied, shared-code explicit quantities, retries, zero/unknown/unscanned semantics, unknown/unexpected review, atomic stock+ledger apply, consumption/membership/bin-change conflicts, preserved observations, explicit recounts, cancellation and current-role enforcement');
}finally{await db.close();}
