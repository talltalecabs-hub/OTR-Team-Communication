// Team Library boundary checks in isolated PostgreSQL. No production access.
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {randomUUID} from 'node:crypto';
const {PGlite}=await import(process.env.PGLITE_MODULE||'@electric-sql/pglite');
const root=join(dirname(fileURLToPath(import.meta.url)),'..');
const read=path=>readFileSync(join(root,path),'utf8');
const migration=suffix=>{
  const name=readdirSync(join(root,'supabase/migrations')).find(name=>name.endsWith(suffix));
  if(name)return read('supabase/migrations/'+name);
  if(suffix==='_team_library.sql')return read('supabase/team_library_schema.sql');
  throw new Error(`Missing migration ${suffix}`);
};
const db=new PGlite();
const users=Object.fromEntries(['admin','staff','other','noRole','banned','setup'].map(name=>[name,randomUUID()]));
const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0];
async function call(who,sql,args=[]){
  await db.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({role:who==='public'?'anon':'authenticated',...(who==='public'?{}:{sub:users[who],email:who+'@example.test',app_metadata:{otr_portal_role:'admin'}})})]);
  await db.exec(who==='public'?'set role anon':'set role authenticated');
  try{return await db.query(sql,args);}finally{await db.exec('reset role');}
}
const createLink=(who,id=randomUUID(),title='Workshop reference',url='https://example.com/manual')=>call(who,'insert into team_library_resources(id,title,kind,link_url) values($1,$2,\'link\',$3) returning *',[id,title,url]);
const createFile=(who,id,path=id+'/manual.pdf',mime='application/pdf',size=1024)=>call(who,"insert into team_library_resources(id,title,kind,storage_path,original_filename,mime_type,file_size) values($1,'Private manual','file',$2,'manual.pdf',$3,$4) returning *",[id,path,mime,size]);
try{
  await db.exec(`create role anon;create role authenticated;create schema auth;
    create table auth.users(id uuid primary key,raw_app_meta_data jsonb default '{}',raw_user_meta_data jsonb default '{}',encrypted_password text default 'original-hash',email_confirmed_at timestamptz,deleted_at timestamptz,banned_until timestamptz);
    create function auth.uid() returns uuid language sql stable as $$select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid$$;
    create function auth.jwt() returns jsonb language sql stable as $$select coalesce(nullif(current_setting('request.jwt.claims',true),'')::jsonb,'{}')$$;
    grant usage on schema auth to anon,authenticated;
    create schema storage;
    create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
    create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text,unique(bucket_id,name));
    alter table storage.objects enable row level security;grant usage on schema storage to anon,authenticated;grant select,insert,update,delete on storage.objects to anon,authenticated;
    create table inventory_items(id uuid primary key,quantity integer);insert into inventory_items values(gen_random_uuid(),7);
    create table vehicles(vehicle_code text primary key);insert into vehicles values('EXACT-REGISTRY-SENTINEL');`);
  for(const [name,id] of Object.entries(users))await db.query('insert into auth.users(id,raw_app_meta_data,email_confirmed_at,banned_until) values($1,$2,now(),$3)',[id,{otr_portal_role:name==='admin'?'admin':name==='noRole'?null:'staff'},name==='banned'?'2099-01-01':null]);
  // Use the real V2 current-account/password setup helpers, without unrelated
  // inventory policies. A new staff account must finish password setup first.
  await db.exec(migration('_portal_v2_auth_access.sql').split('-- Preserve the installed operation bodies')[0]);
  for(const name of ['admin','staff','other','noRole','banned'])await db.query("update auth.users set encrypted_password='changed-hash' where id=$1",[users[name]]);
  const baseline=await one("select (select sum(quantity) from inventory_items) quantity,(select string_agg(vehicle_code,',') from vehicles) vehicles");
  await db.exec(migration('_team_library.sql'));
  assert.deepEqual(await one("select (select sum(quantity) from inventory_items) quantity,(select string_agg(vehicle_code,',') from vehicles) vehicles"),baseline);
  assert.equal((await one("select public from storage.buckets where id='otr-team-library'")).public,false);
  assert.equal(Number((await one("select file_size_limit from storage.buckets where id='otr-team-library'")).file_size_limit),52428800);
  assert(!(await one("select allowed_mime_types from storage.buckets where id='otr-team-library'")).allowed_mime_types.includes('text/html'));
  for(const who of ['public','noRole','banned','setup']){
    await assert.rejects(createLink(who),/permission denied|authorized team|row-level security/);
    await assert.rejects(call(who,"insert into team_library_posts(id,title,body) values($1,'Unauthorized','Not allowed')",[randomUUID()]),/permission denied|authorized team|row-level security/);
  }
  await assert.rejects(call('public','select * from team_library_resources'),/permission denied/);
  assert.equal((await call('noRole','select * from team_library_resources')).rows.length,0);
  const link=(await createLink('staff')).rows[0];assert.equal(link.status,'ready');assert.equal(link.created_by,users.staff);assert.equal(link.author_name,'staff@example.test');
  assert.equal((await call('other','select * from team_library_resources where id=$1',[link.id])).rows.length,1);
  assert.equal((await call('other',"update team_library_resources set title='Hijacked' where id=$1 returning *",[link.id])).rows.length,0);
  await assert.rejects(call('staff','update team_library_resources set created_by=$1 where id=$2',[users.other,link.id]),/permission denied/);
  await assert.rejects(call('staff',"insert into team_library_resources(id,title,kind,link_url,created_by) values($1,'Spoofed','link','https://example.com',$2)",[randomUUID(),users.admin]),/permission denied/);
  const edited=(await call('admin',"update team_library_resources set title='Reviewed manual' where id=$1 and revision=1 returning *",[link.id])).rows[0];assert.equal(edited.revision,2);assert.equal(edited.created_by,users.staff);
  assert.equal((await call('staff',"update team_library_resources set title='Stale overwrite' where id=$1 and revision=1 returning *",[link.id])).rows.length,0);
  await assert.rejects(createLink('staff',randomUUID(),'Unsafe link','javascript:alert(1)'),/check constraint/);
  await assert.rejects(createLink('staff',randomUUID(),'Credentialed link','https://user:password@example.com/manual'),/check constraint/);
  await createLink('staff',randomUUID(),'At sign in path','https://example.com/parts@shop');
  const fileId=randomUUID(),path=fileId+'/manual.pdf';
  await assert.rejects(call('staff',"insert into storage.objects(bucket_id,name) values('otr-team-library',$1)",[path]),/row-level security/);
  const file=(await createFile('staff',fileId)).rows[0];assert.equal(file.status,'pending');
  assert.equal((await call('other','select * from team_library_resources where id=$1',[fileId])).rows.length,0);
  await assert.rejects(call('staff',"update team_library_resources set status='ready' where id=$1",[fileId]),/upload must complete/);
  await assert.rejects(call('other',"insert into storage.objects(bucket_id,name) values('otr-team-library',$1)",[path]),/row-level security/);
  await call('staff',"insert into storage.objects(bucket_id,name) values('otr-team-library',$1)",[path]);
  assert.equal((await call('other',"select * from storage.objects where bucket_id='otr-team-library'")).rows.length,0);
  const published=(await call('staff',"update team_library_resources set status='ready' where id=$1 and revision=1 returning *",[fileId])).rows[0];assert.equal(published.revision,2);
  assert.equal((await call('other',"select * from storage.objects where bucket_id='otr-team-library'")).rows.length,1);
  // A future broad Storage policy cannot bypass the library's write boundaries.
  await db.exec('create policy legacy_broad_storage on storage.objects for all to authenticated using(true) with check(true)');
  await assert.rejects(call('other',"insert into storage.objects(bucket_id,name) values('otr-team-library',$1)",[path]),/row-level security|duplicate key/);
  assert.equal((await call('staff',"update storage.objects set name=$1 where bucket_id='otr-team-library' returning *",[fileId+'/overwritten.pdf'])).rows.length,0);
  assert.equal((await call('staff',"delete from storage.objects where bucket_id='otr-team-library' returning *")).rows.length,0);
  await call('staff',"update team_library_resources set status='archived' where id=$1",[fileId]);
  assert.equal((await call('other',"select * from storage.objects where bucket_id='otr-team-library'")).rows.length,0);
  await assert.rejects(call('staff',"update team_library_resources set file_deleted=true where id=$1",[fileId]),/Remove the stored file/);
  await call('staff',"delete from storage.objects where bucket_id='otr-team-library'");
  await call('staff',"update team_library_resources set file_deleted=true where id=$1",[fileId]);
  await assert.rejects(call('staff',"update team_library_resources set status='ready' where id=$1",[fileId]),/Archived resources/);
  await assert.rejects(createFile('staff',randomUUID(),randomUUID()+'/wrong.pdf'),/check constraint/);
  for(const mime of ['text/html','image/svg+xml',null])await assert.rejects(createFile('staff',randomUUID(),undefined,mime),/check constraint/);
  await assert.rejects(createFile('staff',randomUUID(),undefined,'application/pdf',52428801),/check constraint/);
  const postId=randomUUID();const post=(await call('staff',"insert into team_library_posts(id,title,body) values($1,'Useful tool','A recommendation for the crew') returning *",[postId])).rows[0];
  assert.equal(post.created_by,users.staff);assert.equal(post.revision,1);
  assert.equal((await call('other',"update team_library_posts set body='Hijack' where id=$1 returning *",[postId])).rows.length,0);
  const commentId=randomUUID();await call('other',"insert into team_library_comments(id,post_id,body) values($1,$2,'A useful follow-up')",[commentId,postId]);
  const replyId=randomUUID();await call('staff',"insert into team_library_comments(id,post_id,parent_id,body) values($1,$2,$3,'Reply in the same discussion')",[replyId,postId,commentId]);
  const otherPost=randomUUID();await call('other',"insert into team_library_posts(id,title,body) values($1,'Other discussion','Other topic')",[otherPost]);
  await assert.rejects(call('staff',"insert into team_library_comments(id,post_id,parent_id,body) values($1,$2,$3,'Cross-thread reply')",[randomUUID(),otherPost,commentId]),/active comment in this discussion/);
  await assert.rejects(call('staff',"update team_library_comments set post_id=$1 where id=$2",[otherPost,replyId]),/permission denied/);
  assert.equal((await call('staff',"update team_library_comments set body='Hijacked' where id=$1 returning *",[commentId])).rows.length,0);
  assert.equal((await call('admin',"update team_library_comments set body='Moderated follow-up' where id=$1 returning *",[commentId])).rows[0].revision,2);
  await call('staff','update team_library_posts set archived=true where id=$1',[postId]);
  await assert.rejects(call('other',"insert into team_library_comments(id,post_id,body) values($1,$2,'Late reply')",[randomUUID(),postId]),/no longer open|row-level security/);
  assert.equal((await call('other','select * from team_library_comments where post_id=$1',[postId])).rows.length,0);
  await assert.rejects(call('staff','delete from team_library_posts where id=$1',[postId]),/permission denied/);
  await db.query("update auth.users set raw_app_meta_data='{}' where id=$1",[users.staff]);
  assert.equal((await call('staff','select * from team_library_resources')).rows.length,0);
  await assert.rejects(createLink('staff'),/authorized team|row-level security/);
  assert.deepEqual(await one("select (select sum(quantity) from inventory_items) quantity,(select string_agg(vehicle_code,',') from vehicles) vehicles"),baseline);
  console.log('PASS Team Library PostgreSQL: unchanged inventory/vehicles, private media, Staff/Admin and first-password gates, server-owned authors, owner/admin moderation, revision conflicts, pending uploads, upload completion, cleanup recovery, immutable files despite broad policies, MIME/size checks, same-thread replies, archived threads and immediate role removal');
}finally{await db.close();}
