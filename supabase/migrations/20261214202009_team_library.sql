-- Team Library: private media and a shared recommendations board.
-- Requires V2 Auth. This migration does not touch inventory or vehicle data.
create table public.team_library_resources(
  id uuid primary key,
  title text not null check(length(btrim(title)) between 1 and 160),
  description text not null default '' check(length(description)<=4000),
  kind text not null check(kind in ('file','link')),
  link_url text,
  storage_path text unique,
  original_filename text,
  mime_type text,
  file_size bigint,
  status text not null default 'pending' check(status in ('pending','ready','archived')),
  file_deleted boolean not null default false,
  revision integer not null default 1 check(revision>0),
  created_by uuid not null default auth.uid(),
  author_name text not null default left(coalesce(nullif(auth.jwt()->>'email',''),'Team member'),120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check((kind='link' and link_url is not null and length(link_url)<=2000 and link_url ~ '^https://[^/?#@[:space:]<>]+([/?#][^[:space:]<>]*)?$' and storage_path is null and original_filename is null and mime_type is null and file_size is null and status<>'pending') or
    (kind='file' and link_url is null and storage_path is not null and original_filename is not null and mime_type is not null and file_size is not null and storage_path like id::text||'/%' and storage_path !~ '(^|/)\.\.?(/|$)' and length(storage_path)<=240 and storage_path ~ ('^'||id::text||'/[A-Za-z0-9_-][A-Za-z0-9._-]{0,139}$') and
      length(original_filename) between 1 and 160 and original_filename ~* '\.(jpe?g|png|webp|gif|heic|heif|pdf|txt|csv|docx|xlsx|pptx|mp4|webm|mov|mp3|m4a|wav|ogg)$' and file_size between 1 and 52428800 and
      mime_type in ('image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif','application/pdf','text/plain','text/csv',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation','video/mp4','video/webm','video/quicktime','audio/mpeg','audio/mp4','audio/wav','audio/x-wav','audio/ogg'))),
  check(not file_deleted or (kind='file' and status='archived'))
);
create index team_library_resources_recent on public.team_library_resources(created_at desc,id);
create index team_library_resources_owner on public.team_library_resources(created_by,status);

create table public.team_library_posts(
  id uuid primary key,
  title text not null check(length(btrim(title)) between 1 and 160),
  body text not null check(length(btrim(body)) between 1 and 6000),
  archived boolean not null default false,
  revision integer not null default 1 check(revision>0),
  created_by uuid not null default auth.uid(),
  author_name text not null default left(coalesce(nullif(auth.jwt()->>'email',''),'Team member'),120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index team_library_posts_recent on public.team_library_posts(created_at desc,id);
create table public.team_library_comments(
  id uuid primary key,
  post_id uuid not null references public.team_library_posts(id),
  parent_id uuid references public.team_library_comments(id),
  body text not null check(length(btrim(body)) between 1 and 4000),
  archived boolean not null default false,
  revision integer not null default 1 check(revision>0),
  created_by uuid not null default auth.uid(),
  author_name text not null default left(coalesce(nullif(auth.jwt()->>'email',''),'Team member'),120),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index team_library_comments_thread on public.team_library_comments(post_id,created_at,id);
create index team_library_comments_parent on public.team_library_comments(parent_id);

alter table public.team_library_resources enable row level security;
alter table public.team_library_posts enable row level security;
alter table public.team_library_comments enable row level security;
revoke all on public.team_library_resources,public.team_library_posts,public.team_library_comments from public,anon,authenticated;
grant select on public.team_library_resources,public.team_library_posts,public.team_library_comments to authenticated;
grant insert(id,title,description,kind,link_url,storage_path,original_filename,mime_type,file_size) on public.team_library_resources to authenticated;
grant update(title,description,status,file_deleted) on public.team_library_resources to authenticated;
grant insert(id,title,body) on public.team_library_posts to authenticated;
grant update(title,body,archived) on public.team_library_posts to authenticated;
grant insert(id,post_id,parent_id,body) on public.team_library_comments to authenticated;
grant update(body,archived) on public.team_library_comments to authenticated;

create policy "Library resources read" on public.team_library_resources for select to authenticated
  using((select otr_portal_internal.portal_role()) in ('staff','admin') and (status='ready' or created_by=(select auth.uid()) or (select otr_portal_internal.portal_role())='admin'));
create policy "Library resources create" on public.team_library_resources for insert to authenticated
  with check((select otr_portal_internal.portal_role()) in ('staff','admin') and created_by=(select auth.uid()));
create policy "Library resources edit" on public.team_library_resources for update to authenticated
  using((select otr_portal_internal.portal_role()) in ('staff','admin') and (created_by=(select auth.uid()) or (select otr_portal_internal.portal_role())='admin'))
  with check((select otr_portal_internal.portal_role()) in ('staff','admin') and (created_by=(select auth.uid()) or (select otr_portal_internal.portal_role())='admin'));
create policy "Library posts read" on public.team_library_posts for select to authenticated
  using((select otr_portal_internal.portal_role()) in ('staff','admin') and (not archived or created_by=(select auth.uid()) or (select otr_portal_internal.portal_role())='admin'));
create policy "Library posts create" on public.team_library_posts for insert to authenticated
  with check((select otr_portal_internal.portal_role()) in ('staff','admin') and created_by=(select auth.uid()));
create policy "Library posts edit" on public.team_library_posts for update to authenticated
  using((select otr_portal_internal.portal_role()) in ('staff','admin') and (created_by=(select auth.uid()) or (select otr_portal_internal.portal_role())='admin'))
  with check((select otr_portal_internal.portal_role()) in ('staff','admin') and (created_by=(select auth.uid()) or (select otr_portal_internal.portal_role())='admin'));
create policy "Library comments read" on public.team_library_comments for select to authenticated
  using((select otr_portal_internal.portal_role()) in ('staff','admin') and
    exists(select 1 from public.team_library_posts p where p.id=post_id and (not p.archived or p.created_by=(select auth.uid()) or (select otr_portal_internal.portal_role())='admin')) and
    (not archived or created_by=(select auth.uid()) or (select otr_portal_internal.portal_role())='admin'));
create policy "Library comments create" on public.team_library_comments for insert to authenticated
  with check((select otr_portal_internal.portal_role()) in ('staff','admin') and created_by=(select auth.uid()) and exists(select 1 from public.team_library_posts p where p.id=post_id and not p.archived));
create policy "Library comments edit" on public.team_library_comments for update to authenticated
  using((select otr_portal_internal.portal_role()) in ('staff','admin') and (created_by=(select auth.uid()) or (select otr_portal_internal.portal_role())='admin'))
  with check((select otr_portal_internal.portal_role()) in ('staff','admin') and (created_by=(select auth.uid()) or (select otr_portal_internal.portal_role())='admin'));

create function otr_portal_internal.library_resource_guard()
returns trigger language plpgsql security invoker set search_path=pg_catalog as $$
begin
  perform otr_portal_internal.require_role('staff');
  if TG_OP='INSERT' then
    new.status:=case when new.kind='link' then 'ready' else 'pending' end;
    new.file_deleted:=false;
  else
    if old.status='archived' and new.status<>'archived' then raise exception 'Archived resources cannot be restored; add a new resource'; end if;
    if old.status='ready' and new.status='pending' then raise exception 'A published resource cannot become a pending upload'; end if;
    if new.kind='file' and old.status='pending' and new.status='ready' and not exists(
      select 1 from storage.objects where bucket_id='otr-team-library' and name=new.storage_path
    ) then raise exception 'The file upload must complete before publishing'; end if;
    if new.file_deleted and exists(select 1 from storage.objects where bucket_id='otr-team-library' and name=new.storage_path) then raise exception 'Remove the stored file before completing cleanup'; end if;
    new.revision:=old.revision+1;
    new.updated_at:=now();
  end if;
  return new;
end $$;
revoke all on function otr_portal_internal.library_resource_guard() from public,anon,authenticated;
create trigger team_library_resource_guard before insert or update on public.team_library_resources for each row execute function otr_portal_internal.library_resource_guard();

create function otr_portal_internal.library_discussion_guard()
returns trigger language plpgsql security invoker set search_path=pg_catalog as $$
begin
  perform otr_portal_internal.require_role('staff');
  if TG_OP='UPDATE' then
    if old.archived and not new.archived then raise exception 'Archived discussions cannot be restored'; end if;
    new.revision:=old.revision+1;
    new.updated_at:=now();
  end if;
  if TG_TABLE_NAME='team_library_comments' and TG_OP='INSERT' then
    if not exists(select 1 from public.team_library_posts where id=new.post_id and not archived) then raise exception 'This discussion is no longer open'; end if;
    if new.parent_id is not null and not exists(select 1 from public.team_library_comments where id=new.parent_id and post_id=new.post_id and not archived) then raise exception 'Reply target must be an active comment in this discussion'; end if;
  end if;
  return new;
end $$;
revoke all on function otr_portal_internal.library_discussion_guard() from public,anon,authenticated;
create trigger team_library_post_guard before insert or update on public.team_library_posts for each row execute function otr_portal_internal.library_discussion_guard();
create trigger team_library_comment_guard before insert or update on public.team_library_comments for each row execute function otr_portal_internal.library_discussion_guard();

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('otr-team-library','otr-team-library',false,52428800,array['image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif','application/pdf','text/plain','text/csv',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet','application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'video/mp4','video/webm','video/quicktime','audio/mpeg','audio/mp4','audio/wav','audio/x-wav','audio/ogg'])
on conflict(id) do update set public=false,file_size_limit=excluded.file_size_limit,allowed_mime_types=excluded.allowed_mime_types;
create policy "Library files read" on storage.objects for select to authenticated
  using(bucket_id='otr-team-library' and (select otr_portal_internal.portal_role()) in ('staff','admin') and
    exists(select 1 from public.team_library_resources r where r.storage_path=name and (r.status='ready' or r.created_by=(select auth.uid()) or (select otr_portal_internal.portal_role())='admin')));
create policy "Library files upload" on storage.objects for insert to authenticated
  with check(bucket_id='otr-team-library' and (select otr_portal_internal.portal_role()) in ('staff','admin') and
    exists(select 1 from public.team_library_resources r where r.storage_path=name and r.kind='file' and r.status='pending' and r.created_by=(select auth.uid())));
create policy "Library files delete" on storage.objects for delete to authenticated
  using(bucket_id='otr-team-library' and (select otr_portal_internal.portal_role()) in ('staff','admin') and
    exists(select 1 from public.team_library_resources r where r.storage_path=name and r.status='archived' and (r.created_by=(select auth.uid()) or (select otr_portal_internal.portal_role())='admin')));
create policy "Library storage boundary" on storage.objects as restrictive for all to anon,authenticated
  using(bucket_id<>'otr-team-library' or ((select otr_portal_internal.portal_role()) in ('staff','admin') and exists(select 1 from public.team_library_resources r where r.storage_path=name)))
  with check(bucket_id<>'otr-team-library' or ((select otr_portal_internal.portal_role()) in ('staff','admin') and exists(select 1 from public.team_library_resources r where r.storage_path=name)));

-- Restrictive write boundaries also protect this bucket if another Storage
-- feature later adds a broadly permissive policy. File replacement is disabled.
create policy "Library no file replacement" on storage.objects as restrictive for update to anon,authenticated
  using(bucket_id<>'otr-team-library') with check(bucket_id<>'otr-team-library');
create policy "Library upload ownership boundary" on storage.objects as restrictive for insert to anon,authenticated
  with check(bucket_id<>'otr-team-library' or ((select otr_portal_internal.portal_role()) in ('staff','admin') and exists(select 1 from public.team_library_resources r where r.storage_path=name and r.status='pending' and r.created_by=(select auth.uid()))));
create policy "Library cleanup ownership boundary" on storage.objects as restrictive for delete to anon,authenticated
  using(bucket_id<>'otr-team-library' or ((select otr_portal_internal.portal_role()) in ('staff','admin') and exists(select 1 from public.team_library_resources r where r.storage_path=name and r.status='archived' and (r.created_by=(select auth.uid()) or (select otr_portal_internal.portal_role())='admin'))));
