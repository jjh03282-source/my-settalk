-- =====================================================================
-- 나만의 셋톡 · Google 단독 로그인 잠금 (2026-11-30)
-- 대상: public.settalk_rooms / settalk_messages / settalk_participants
--       + storage bucket 'settalk-images'
-- 손대지 않음: public.broadcast_records, private.*, 다른 버킷/테이블
-- 허용 조건: role = authenticated  AND  JWT email = '<OWNER_EMAIL>'  (평문 이메일 대신 실행 시 치환)
-- =====================================================================

-- 0) 소유자 판별 함수 -------------------------------------------------
create or replace function public.settalk_is_owner()
returns boolean
language sql
stable
as $$
  select coalesce(auth.jwt() ->> 'email', '') = '<OWNER_EMAIL>'
$$;

revoke all on function public.settalk_is_owner() from public;
grant execute on function public.settalk_is_owner() to authenticated;

-- 1) 기존 anon/permissive 정책 삭제 ----------------------------------
drop policy if exists "settalk_rooms_rw"        on public.settalk_rooms;
drop policy if exists "settalk_messages_rw"     on public.settalk_messages;
drop policy if exists "settalk_participants_rw" on public.settalk_participants;
drop policy if exists "settalk_images_read"     on storage.objects;
drop policy if exists "settalk_images_insert"   on storage.objects;
drop policy if exists "settalk_images_update"   on storage.objects;
drop policy if exists "settalk_images_delete"   on storage.objects;
drop policy if exists "settalk_rooms_owner_all"        on public.settalk_rooms;
drop policy if exists "settalk_messages_owner_all"     on public.settalk_messages;
drop policy if exists "settalk_participants_owner_all" on public.settalk_participants;
drop policy if exists "settalk_images_owner_select" on storage.objects;
drop policy if exists "settalk_images_owner_insert" on storage.objects;
drop policy if exists "settalk_images_owner_update" on storage.objects;
drop policy if exists "settalk_images_owner_delete" on storage.objects;

-- 2) anon 역할 권한 회수 ---------------------------------------------
revoke all on table public.settalk_rooms        from anon;
revoke all on table public.settalk_messages     from anon;
revoke all on table public.settalk_participants from anon;

grant select, insert, update, delete on table public.settalk_rooms        to authenticated;
grant select, insert, update, delete on table public.settalk_messages     to authenticated;
grant select, insert, update, delete on table public.settalk_participants to authenticated;

alter table public.settalk_rooms        enable row level security;
alter table public.settalk_messages     enable row level security;
alter table public.settalk_participants enable row level security;

-- 3) 테이블 정책: authenticated + 소유자 이메일만 ---------------------
create policy "settalk_rooms_owner_all" on public.settalk_rooms
  for all to authenticated
  using (public.settalk_is_owner())
  with check (public.settalk_is_owner());

create policy "settalk_messages_owner_all" on public.settalk_messages
  for all to authenticated
  using (public.settalk_is_owner())
  with check (public.settalk_is_owner());

create policy "settalk_participants_owner_all" on public.settalk_participants
  for all to authenticated
  using (public.settalk_is_owner())
  with check (public.settalk_is_owner());

-- 4) Storage: 버킷 비공개 전환 + 소유자 전용 정책 ---------------------
update storage.buckets set public = false where id = 'settalk-images';

create policy "settalk_images_owner_select" on storage.objects
  for select to authenticated
  using (bucket_id = 'settalk-images' and public.settalk_is_owner());

create policy "settalk_images_owner_insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'settalk-images' and public.settalk_is_owner());

create policy "settalk_images_owner_update" on storage.objects
  for update to authenticated
  using (bucket_id = 'settalk-images' and public.settalk_is_owner())
  with check (bucket_id = 'settalk-images' and public.settalk_is_owner());

create policy "settalk_images_owner_delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'settalk-images' and public.settalk_is_owner());

-- 5) 확인 -------------------------------------------------------------
select schemaname, tablename, policyname, roles::text as roles, cmd
from pg_policies
where (schemaname = 'public' and tablename like 'settalk%')
   or (schemaname = 'storage' and tablename = 'objects' and policyname like 'settalk%')
order by schemaname, tablename, policyname;
