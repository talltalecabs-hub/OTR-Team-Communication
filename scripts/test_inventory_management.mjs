// Barcode alias boundaries and retry behavior against an isolated PostgreSQL engine.
// This suite never connects to production or uses real account credentials.
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const root=join(dirname(fileURLToPath(import.meta.url)),'..');
const read=p=>readFileSync(join(root,p),'utf8');
const migration=suffix=>read('supabase/migrations/'+readdirSync(join(root,'supabase/migrations')).find(n=>n.endsWith(suffix)));
const db=new PGlite();
const one=async(q,p=[])=>(await db.query(q,p)).rows[0];
const rows=async(q,p=[])=>(await db.query(q,p)).rows;
const actor={admin:randomUUID(),staff:randomUUID(),outsider:randomUUID(),banned:randomUUID()};
async function call(who,q,p=[],initials='QA',extraClaims={}){
  await db.query("select set_config('request.jwt.claims',$1,false),set_config('request.headers',$2,false)",[JSON.stringify({role:who==='public'?'anon':'authenticated',...(who==='public'?{}:{sub:actor[who]}),...extraClaims}),JSON.stringify(initials?{'x-otr-initials':initials}:{})]);
  await db.exec(who==='public'?'set role anon':'set role authenticated');
  try{return await db.query(q,p);}finally{await db.exec('reset role');}
}
const rpc=async(who,name,args,initials='QA')=>(await call(who,`select ${name}(${args.map((_,i)=>'$'+(i+1)).join(',')}) as result`,args,initials)).rows[0].result;
const linkPart=(who,code,itemId,initials='QA',request=randomUUID())=>rpc(who,'link_inventory_barcode',[code,itemId,initials,request],initials);
const linkBin=(who,code,binId,initials='QA',request=randomUUID())=>rpc(who,'link_inventory_bin_barcode',[code,binId,initials,request],initials);
const lookup=async()=>(await call('public','select * from inventory_barcode_links()')).rows;
const inventorySnapshot=()=>one("select (select md5(string_agg(to_jsonb(i)::text,'' order by id)) from inventory_items i) items,(select md5(string_agg(to_jsonb(b)::text,'' order by id)) from inventory_bins b) bins,(select md5(string_agg(to_jsonb(v)::text,'' order by vehicle_code)) from vehicles v) vehicles,(select count(*) from inventory_events) ledger");
const privateSnapshot=()=>one("select (select count(*)::int from otr_portal_internal.inventory_barcode_aliases) aliases,(select count(*)::int from otr_portal_internal.inventory_barcode_requests) requests");
const expectRejected=async(action,pattern=/permission denied|authorized team|barcode|code|conflict|already|request|Initials|initials|invalid|not found|does not exist|record|target/i)=>assert.rejects(action,pattern);

try{
  await db.exec(`create role anon;create role authenticated;create schema auth;
    create table auth.users(id uuid primary key,email text,raw_app_meta_data jsonb default '{}',raw_user_meta_data jsonb default '{}',encrypted_password text default 'initial-password-hash',email_confirmed_at timestamptz,deleted_at timestamptz,banned_until timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}')$$;
    grant usage on schema auth to anon,authenticated;
    create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,unique(bucket_id,name));alter table storage.objects enable row level security;
    grant usage on schema storage to anon,authenticated;grant select,insert on storage.objects to anon,authenticated;`);
  for(const f of ['schema.sql','vehicles_schema.sql','submissions_schema.sql','seed_inventory.sql','label_assistant_schema.sql','inventory_count_schema.sql','inventory_stock_category_schema.sql','update_inventory_f22_e92_20261108.sql','e92_cart_assignments.sql'])await db.exec(read('supabase/'+f));
  for(const suffix of ['_inventory_crew_workflow.sql','_admin_vehicle_registry.sql','_inventory_creation_workspace.sql','_inventory_bin_retirement_and_stock_intake.sql'])await db.exec(migration(suffix));
  for(const [who,id] of Object.entries(actor))await db.query('insert into auth.users(id,raw_app_meta_data,email_confirmed_at,banned_until) values($1,$2,now(),$3)',[id,{otr_portal_role:who==='banned'?'staff':who==='outsider'?null:who},who==='banned'?'2099-01-01':null]);
  await db.exec(migration('_portal_v2_auth_access.sql'));
  for(const who of ['admin','staff'])await db.query("update auth.users set encrypted_password='chosen-password-hash' where id=$1",[actor[who]]);
  await db.query("update auth.users set email='Nicholas.hawks@yahoo.com' where id=$1",[actor.admin]);
  const before=await inventorySnapshot();
  await db.exec(migration('_inventory_barcode_aliases.sql'));
  await db.exec(migration('_portal_account_initials.sql'));
  await db.exec(migration('_inventory_management_controls.sql'));
  assert.deepEqual(await inventorySnapshot(),before,'Installing management controls never rewrites stock, bins, registry or historical events.');
  assert.equal((await rpc('admin','portal_access',[])).initials,'NPH');
  assert.equal((await rpc('staff','portal_access',[])).initials,null);
  assert.equal((await rpc('public','portal_access',[])).initials,null);
  await db.query("update auth.users set raw_user_meta_data=$1 where id=$2",[{otr_initials:'ab',otr_portal_role:'admin'},actor.staff]);
  assert.equal((await rpc('staff','portal_access',[])).role,'staff','Initials metadata cannot elevate access.');
  assert.equal((await rpc('staff','portal_access',[])).initials,'AB');
  const item=await one("select * from inventory_items where platform='E92' and quantity>=3 order by inventory_code limit 1");
  const change=(who,row,operation,patch={},request=randomUUID())=>rpc(who,'manage_inventory_part',[row.id,operation,patch,row.updated_at,request,'FAKE']);
  for(const who of ['public','outsider','banned'])await expectRejected(change(who,item,'edit_part',{item_name:'Unauthorized'}));
  for(const who of ['public','staff'])await expectRejected(call(who,'select * from otr_portal_internal.inventory_management_requests'),/permission denied/);
  await call('staff',"update inventory_items set tag_id='STABLE-TAG' where id=$1",[item.id]);
  let current=await one('select * from inventory_items where id=$1',[item.id]);
  const request=randomUUID();
  let edited=await change('staff',current,'edit_part',{item_name:'Corrected actual part name',notes:'Crew notes'},request);
  for(const key of ['id','inventory_code','tag_id','quantity','quantity_unit','source_metadata','verification_status','verified_at','verified_by','inventory_bin_id','cart_code'])assert.deepEqual(edited[key],current[key],key+' preserved on metadata correction');
  const event=await one('select * from inventory_events where request_id=$1',[request]);
  assert.equal(event.actor_user_id,actor.staff);assert.equal(event.actor_initials,'AB');
  assert.equal(event.from_state.item_name,current.item_name);assert.equal(event.to_state.item_name,'Corrected actual part name');
  const eventsAfter=await one('select count(*)::int n from inventory_events');
  assert.deepEqual(await change('staff',current,'edit_part',{item_name:'Corrected actual part name',notes:'Crew notes'},request),edited);
  assert.deepEqual(await one('select count(*)::int n from inventory_events'),eventsAfter,'Lost-response retry creates one event.');
  await expectRejected(change('admin',current,'edit_part',{item_name:'Corrected actual part name',notes:'Crew notes'},request));
  await expectRejected(change('staff',current,'edit_part',{item_name:'Stale overwrite'}),/changed/);
  await expectRejected(change('staff',edited,'edit_part',{inventory_code:'FORGED'}),/cannot be edited/);
  await expectRejected(change('staff',edited,'edit_part',{quantity:-1}),/whole/);
  await expectRejected(change('staff',edited,'edit_part',{quantity:null}),/whole/);
  await expectRejected(change('staff',edited,'edit_part',{compatibility:[1]}),/chassis/);
  await expectRejected(change('staff',edited,'edit_part',{condition:'anything'}),/condition|Choose/);
  let counted=await change('staff',edited,'edit_part',{quantity:8,condition:'Used',compatibility:['E92','F22']});
  assert.equal(counted.quantity,8);assert.equal(counted.status,'In Stock');assert.equal(counted.verification_status,current.verification_status);
  const deletion=randomUUID();
  let archived=await change('staff',counted,'delete_part',{},deletion);
  assert.equal(archived.status,'Archived');assert.equal(archived.quantity,8);assert.equal(archived.inventory_bin_id,null);assert.equal(archived.cart_code,null);assert.equal(archived.tag_id,'STABLE-TAG');
  assert.deepEqual(await change('staff',counted,'delete_part',{},deletion),archived);
  await expectRejected(call('staff',"update inventory_items set item_name='Bypass' where id=$1",[item.id]),/deleted|Restore/);
  await expectRejected(call('staff',"update inventory_items set status='In Stock' where id=$1",[item.id]),/deleted|Restore/);
  await expectRejected(call('staff','delete from inventory_items where id=$1',[item.id]),/permission denied|cannot be deleted/);
  await expectRejected(rpc('public','use_inventory_part',[item.id,'E92-HULK',1,'QA',randomUUID()]),/deleted|Restore/);
  await expectRejected(rpc('staff','reconcile_inventory_stock',[item.id,'add',1,8,randomUUID(),'FAKE','Used']),/active/);
  let restored=await change('staff',archived,'restore_part');
  assert.equal(restored.status,'In Stock');assert.equal(restored.quantity,8);assert.equal(restored.location,'Unassigned');assert.equal(restored.inventory_bin_id,null);
  // The server checks condition and compare-and-swap count before any mutation.
  const prior=await inventorySnapshot();
  for(const condition of ['New','Mixed','Unknown',null])for(const mode of ['add','replace'])await expectRejected(rpc('staff','reconcile_inventory_stock',[item.id,mode,2,8,randomUUID(),'XX',condition]),/condition|separate/);
  assert.deepEqual(await inventorySnapshot(),prior);
  const intake=randomUUID();
  const stock=await rpc('staff','reconcile_inventory_stock',[item.id,'add',2,8,intake,'XX','Used - good']);
  assert.equal(stock.quantity,10);assert.equal(stock.condition,'Used');
  assert.deepEqual(await rpc('staff','reconcile_inventory_stock',[item.id,'add',2,8,intake,'XX','Used - good']),stock);
  await expectRejected(rpc('staff','reconcile_inventory_stock',[item.id,'add',2,8,intake,'XX','New']),/different/);
  await expectRejected(rpc('staff','reconcile_inventory_stock',[item.id,'replace',1,8,randomUUID(),'XX','Used']),/changed/);
  // Canonical account initials also work through legacy public Use Part retries.
  const use=randomUUID();
  await rpc('staff','use_inventory_part',[item.id,'E92-HULK',1,'DIFF',use]);
  assert.equal((await rpc('staff','use_inventory_part',[item.id,'E92-HULK',1,'DIFF',use])).replayed,true);
  assert.equal((await one('select actor_initials from inventory_events where request_id=$1',[use])).actor_initials,'AB');
  const binRequest=randomUUID(),payload={bin_code:'E92-987',make:'BMW',make_prefix:'B',model:'E92',system:'Miscellaneous',cart_location:'A',description:'Original'};
  const bin=await rpc('staff','create_or_reuse_inventory_bin',[payload,binRequest,'XX']);
  assert.equal(bin.id,binRequest);assert.equal(bin.cart_location,'A');
  const child=await rpc('staff','create_or_reuse_inventory_bin',[{...payload,bin_code:'E92-987-A',cart_location:'B'},randomUUID(),'XX']);
  assert.equal(child.parent_bin_id,bin.id);assert.equal(child.cart_location,'A');
  await expectRejected(rpc('staff','create_or_reuse_inventory_bin',[{...payload,bin_code:'E92-988-A'},randomUUID(),'XX']),/parent/);
  await expectRejected(rpc('staff','create_or_reuse_inventory_bin',[{...payload,bin_code:'E92-000'},randomUUID(),'XX']),/reserved/);
  await rpc('staff','retire_inventory_bin',[bin.id,'backstock',null,[bin.id,child.id],[],randomUUID(),'FAKE']);
  await expectRejected(call('staff',"update inventory_bins set status='Active' where id=$1",[bin.id]),/Reuse/);
  const reuse=randomUUID(),newPayload={...payload,cart_location:'B',description:'Replacement physical bin'};
  const reopened=await rpc('staff','create_or_reuse_inventory_bin',[newPayload,reuse,'XX']);
  assert.equal(reopened.id,bin.id);assert.equal(reopened.bin_code,bin.bin_code);assert.equal(reopened.qr_value,bin.qr_value);assert.equal(reopened.cart_location,'B');assert.equal(reopened.status,'Active');
  assert.equal((await one('select status from inventory_bins where id=$1',[child.id])).status,'Archived','Reusing a parent never restores deleted children.');
  assert.equal((await one('select count(*)::int n from inventory_items where inventory_bin_id=$1',[reopened.id])).n,0);
  assert.deepEqual(await rpc('staff','create_or_reuse_inventory_bin',[newPayload,reuse,'XX']),reopened);
  await expectRejected(rpc('admin','create_or_reuse_inventory_bin',[newPayload,reuse,'XX']));
  await expectRejected(rpc('staff','create_or_reuse_inventory_bin',[newPayload,randomUUID(),'XX']),/active/);
  const reopenedChild=await rpc('staff','create_or_reuse_inventory_bin',[{...payload,bin_code:child.bin_code,cart_location:'A'},randomUUID(),'XX']);
  assert.equal(reopenedChild.id,child.id);assert.equal(reopenedChild.cart_location,'B','Reused child follows the current parent cart.');
  // Non-fleet and support label families retain the established client prefixes.
  for(const [model,prefix,make,makePrefix] of [
    ['Other BMW','BMW','BMW','B'],['Other Porsche','POR','Porsche','P'],
    ['Other support','SUP','Trailer / Tow','T'],['Tow','TOW','Trailer / Tow','T'],
    ['Trailer','TRAILER','Trailer / Tow','T'],['F350','F350','Ford','F'],
    ['Other Ford','FORD','Ford','F'],['Chevrolet','CHEVROL','Chevrolet','C'],
    ['Other Chevrolet','CHEV','Chevrolet','C']]){
    const family=await rpc('staff','create_or_reuse_inventory_bin',[{bin_code:prefix+'-986',model,make,make_prefix:makePrefix,system:'Miscellaneous'},randomUUID(),'XX']);
    assert.equal(family.bin_code,prefix+'-986');assert.equal(family.model,model);
  }
  console.log('PASS account initials, same-record edit/CAS/retry, archive/restore guards, condition-safe intake, empty-bin reuse and audit identity');
}finally{await db.close();}
