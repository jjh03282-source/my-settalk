-- 나만의 셋톡 · Supabase 스키마 (기존 테이블 미변경, settalk_ 접두사만 사용)
create table if not exists public.settalk_rooms (
  id text primary key,
  name text not null,
  passcode text,
  created_by text,
  created_at timestamptz not null default now()
);

create table if not exists public.settalk_messages (
  id bigint generated always as identity primary key,
  room_id text not null references public.settalk_rooms(id) on delete cascade,
  sender_name text not null,
  sender_type text not null default 'user',
  ai_name text,
  content text,
  image_url text,
  created_at timestamptz not null default now()
);
create index if not exists settalk_messages_room_id_idx on public.settalk_messages (room_id, id);

create table if not exists public.settalk_participants (
  id bigint generated always as identity primary key,
  room_id text not null references public.settalk_rooms(id) on delete cascade,
  name text not null,
  role text not null default 'user',
  joined_at timestamptz not null default now(),
  constraint settalk_participants_room_name_key unique (room_id, name)
);
create index if not exists settalk_participants_room_idx on public.settalk_participants (room_id);

alter table public.settalk_rooms enable row level security;
alter table public.settalk_messages enable row level security;
alter table public.settalk_participants enable row level security;

grant select, insert, update, delete on public.settalk_rooms to anon, authenticated;
grant select, insert, update, delete on public.settalk_messages to anon, authenticated;
grant select, insert, update, delete on public.settalk_participants to anon, authenticated;

drop policy if exists "settalk_rooms_rw" on public.settalk_rooms;
create policy "settalk_rooms_rw" on public.settalk_rooms as permissive for all to anon, authenticated using (true) with check (true);

drop policy if exists "settalk_messages_rw" on public.settalk_messages;
create policy "settalk_messages_rw" on public.settalk_messages as permissive for all to anon, authenticated using (true) with check (true);

drop policy if exists "settalk_participants_rw" on public.settalk_participants;
create policy "settalk_participants_rw" on public.settalk_participants as permissive for all to anon, authenticated using (true) with check (true);

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'settalk_messages') then
    alter publication supabase_realtime add table public.settalk_messages;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'settalk_rooms') then
    alter publication supabase_realtime add table public.settalk_rooms;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'settalk_participants') then
    alter publication supabase_realtime add table public.settalk_participants;
  end if;
end $$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('settalk-images', 'settalk-images', true, 15728640, array['image/jpeg','image/png','image/webp','image/gif'])
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "settalk_images_read" on storage.objects;
create policy "settalk_images_read" on storage.objects for select to anon, authenticated using (bucket_id = 'settalk-images');

drop policy if exists "settalk_images_insert" on storage.objects;
create policy "settalk_images_insert" on storage.objects for insert to anon, authenticated with check (bucket_id = 'settalk-images');

-- ============================================================
-- v2 · 3단 오피스 업그레이드 (회의실 코드/설명, AI 개별 설정, 인용 답장)
-- ============================================================
alter table public.settalk_rooms
  add column if not exists code text,
  add column if not exists description text,
  add column if not exists ai_reply_limit integer default 15;

alter table public.settalk_participants
  add column if not exists role_label text,
  add column if not exists system_prompt text,
  add column if not exists mention_alias text,
  add column if not exists model_name text,
  add column if not exists status text default 'online',
  add column if not exists avatar_color text;

alter table public.settalk_messages
  add column if not exists reply_to_id bigint,
  add column if not exists reply_preview text;
