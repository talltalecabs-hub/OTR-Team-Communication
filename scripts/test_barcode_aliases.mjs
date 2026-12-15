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
    create table auth.users(id uuid primary key,raw_app_meta_data jsonb default '{}',raw_user_meta_data jsonb default '{}',encrypted_password text default 'initial-password-hash',email_confirmed_at timestamptz,deleted_at timestamptz,banned_until timestamptz);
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
  assert.equal((await rpc('staff','portal_access',[])).role,'staff');
  const item=await one("select * from inventory_items where platform='E92' and quantity>=3 order by inventory_code limit 1");
  const other=await one('select * from inventory_items where id<>$1 order by inventory_code limit 1',[item.id]);
  const bin=await one("select * from inventory_bins where status='Active' order by bin_code limit 1");
  const otherBin=await one("select * from inventory_bins where status='Active' and id<>$1 order by bin_code limit 1",[bin.id]);
  await call('staff',"update inventory_items set tag_id='TAG-NATIVE-FIXTURE' where id=$1",[item.id]);
  const draftId=randomUUID();
  let draft=await rpc('staff','save_inventory_workspace_draft',[draftId,0,{data:{item_name:'Legacy alias fixture',platform:item.platform,quantity:1,stock_category:'Mobile'}},'QA']);
  draft=await rpc('staff','commit_inventory_workspace_draft',[draftId,draft.revision,'QA','add',item.id,item.quantity]);
  assert.equal(draft.inventory_item_id,item.id);
  const reservedId=randomUUID();
  const reserved=await rpc('staff','save_inventory_workspace_draft',[reservedId,0,{data:{item_name:'Unfinished protected draft',platform:'F22'}},'QA']);
  const before=await inventorySnapshot();
  await db.exec(migration('_inventory_barcode_aliases.sql'));
  assert.deepEqual(await inventorySnapshot(),before,'Installing aliases must not rewrite stock, placement, registry or ledger.');
  assert.deepEqual(await lookup(),[]);

  // Clients cannot access internal alias or audit rows, even after successful authentication.
  for(const who of ['public','staff','admin'])for(const table of ['inventory_barcode_aliases','inventory_barcode_requests']){
    await expectRejected(call(who,`select * from otr_portal_internal.${table}`),/permission denied/);
    await expectRejected(call(who,`delete from otr_portal_internal.${table}`),/permission denied/);
  }
  for(const who of ['public','outsider','banned']){
    const prior=await privateSnapshot();
    await expectRejected(linkPart(who,'DENIED-'+who,item.id));
    await expectRejected(linkBin(who,'DENIED-BIN-'+who,bin.id));
    assert.deepEqual(await privateSnapshot(),prior);
  }
  await expectRejected(call('outsider','select link_inventory_barcode($1,$2,$3,$4)',['FORGED-ROLE',item.id,'QA',randomUUID()],'QA',{user_metadata:{otr_portal_role:'admin'},app_metadata:{otr_portal_role:'admin'}}));
  await expectRejected(call('public','select otr_portal_internal.link_barcode($1,$2,$3,$4,$5)',['DIRECT-WORKER',item.id,null,'QA',randomUUID()]));

  // Accepted external identities can be read publicly, but no account/initials audit data leaks.
  const request=randomUUID();
  await linkPart('staff','OEM-COIL-001',item.id,'NP',request);
  let mappings=await lookup();
  const mapping=mappings.find(row=>row.barcode==='OEM-COIL-001');
  assert.deepEqual(Object.keys(mapping).sort(),['barcode','inventory_bin_id','inventory_item_id']);
  assert.equal(mapping.inventory_item_id,item.id);assert.equal(mapping.inventory_bin_id,null);
  const audit=await one('select * from otr_portal_internal.inventory_barcode_requests where request_id=$1',[request]);
  assert.equal(audit.actor_user_id,actor.staff);assert.equal(audit.actor_initials,'NP');assert.equal(audit.inventory_item_id,item.id);
  const afterFirst=await privateSnapshot();
  await linkPart('staff','OEM-COIL-001',item.id,'NP',request);
  assert.deepEqual(await privateSnapshot(),afterFirst,'Lost-response retries must not create another alias or audit request.');
  await expectRejected(linkPart('staff','DIFFERENT-CODE',item.id,'NP',request));
  await expectRejected(linkPart('staff','OEM-COIL-001',other.id,'NP',request));
  await expectRejected(linkPart('admin','OEM-COIL-001',item.id,'NP',request));
  await expectRejected(linkPart('staff','OEM-COIL-001',item.id,'XX',request));
  assert.deepEqual(await privateSnapshot(),afterFirst);

  await linkBin('admin','SHOP-BOX-001',bin.id,'AD');
  mappings=await lookup();
  assert.equal(mappings.find(row=>row.barcode==='SHOP-BOX-001').inventory_bin_id,bin.id);
  await expectRejected(linkPart('staff','SHOP-BOX-001',item.id));
  await expectRejected(linkBin('staff','OEM-COIL-001',bin.id));
  await expectRejected(linkBin('staff','SHOP-BOX-001',otherBin.id));
  await expectRejected(linkPart('staff','OEM-COIL-001',other.id));

  // Match the scanner's conservative normalization; opaque manufacturer IDs remain case-sensitive.
  await linkPart('staff',']A0  OEM-SPACE-001  ',item.id);
  assert((await lookup()).some(row=>row.barcode==='OEM-SPACE-001'));
  await linkPart('staff','OTR:PART:WRAPPED-PART-001',item.id);
  assert((await lookup()).some(row=>row.barcode==='WRAPPED-PART-001'));
  await linkBin('staff','otr:bin:f22-987',bin.id);
  assert((await lookup()).some(row=>row.barcode==='F22-987'));
  const uuidAlias=randomUUID();await linkPart('staff',uuidAlias.toUpperCase(),item.id);
  assert((await lookup()).some(row=>row.barcode===uuidAlias));
  await linkPart('staff','CaseSensitive-OEM',item.id);
  await linkPart('staff','casesensitive-oem',other.id);
  assert.equal((await lookup()).filter(row=>row.barcode.toLowerCase()==='casesensitive-oem').length,2);

  // Native IDs, namespaced bin QR values and unfinished/committed draft tags are reserved.
  for(const code of [item.id,item.inventory_code,'TAG-NATIVE-FIXTURE',draft.tag_id,reserved.tag_id])await expectRejected(linkPart('staff',code,other.id));
  for(const code of [bin.id,bin.bin_code,'OTR:BIN:'+bin.bin_code,bin.bin_code.toLowerCase()])await expectRejected(linkPart('staff',code,item.id));
  await expectRejected(linkBin('staff',item.inventory_code,bin.id));
  await expectRejected(linkBin('staff','TAG-NATIVE-FIXTURE',bin.id));
  const noOpBefore=await privateSnapshot(),nativeRequest=randomUUID();
  await linkPart('staff','TAG-NATIVE-FIXTURE',item.id,'QA',nativeRequest);
  const noOpAfter=await privateSnapshot();
  assert.equal(noOpAfter.requests,noOpBefore.requests+1,'An accepted native-identity no-op must still have account attribution.');
  await linkPart('staff','TAG-NATIVE-FIXTURE',item.id,'QA',nativeRequest);
  assert.deepEqual(await privateSnapshot(),noOpAfter);

  const rejectedBefore=await privateSnapshot();
  for(const code of ['', ' ', 'A'.repeat(201), 'A\u0001B', '\nBAD', 'OTR:PART:'])await expectRejected(linkPart('staff',code,item.id));
  for(const initials of ['', 'TOO-LONG-INITIALS', 'Q\u0001A'])await expectRejected(linkPart('staff','BAD-ACTOR-'+randomUUID(),item.id,initials));
  await expectRejected(linkPart('staff','MISSING-PART',randomUUID()));
  await expectRejected(linkBin('staff','MISSING-BIN',randomUUID()));
  await expectRejected(rpc('staff','link_inventory_barcode',['NO-REQUEST',item.id,'QA',null]));
  assert.deepEqual(await privateSnapshot(),rejectedBefore);

  // A later native label change must not steal a saved alias from another record.
  await expectRejected(call('staff',"update inventory_items set tag_id='OEM-COIL-001' where id=$1",[other.id]));
  await expectRejected(call('staff',"update inventory_bins set bin_code='F22-987',qr_value='OTR:BIN:F22-987' where id=$1",[otherBin.id]));
  assert.deepEqual(await inventorySnapshot(),before,'Linking or rejecting aliases must never alter counts, bin assignments, vehicles or inventory ledger.');

  // Immediate role removal must defeat previously valid sessions and stale role claims.
  await db.query("update auth.users set raw_app_meta_data='{}' where id=$1",[actor.staff]);
  await expectRejected(linkPart('staff','REVOKED',item.id));
  assert.deepEqual(await inventorySnapshot(),before);
  const policies=await rows("select c.relname,c.relrowsecurity from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='otr_portal_internal' and c.relname in ('inventory_barcode_aliases','inventory_barcode_requests')");
  assert.equal(policies.length,2);assert(policies.every(row=>row.relrowsecurity));
  for(const name of ['link_inventory_barcode','link_inventory_bin_barcode'])assert.equal((await one("select p.prosecdef from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1",[name])).prosecdef,false);
  console.log('PASS barcode PostgreSQL: unchanged stock, public mapping-only lookup, private audit/RLS, Staff/Admin authorization, forged/stale/banned denial, account+initials attribution, retry idempotency, namespace collisions, future native collision rejection, normalization and input boundaries.');
}finally{await db.close();}
