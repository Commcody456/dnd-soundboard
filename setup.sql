-- D&D Soundboard: run this ONCE in your Supabase project
-- (Dashboard -> SQL Editor -> New query -> paste -> Run)

-- 1. Table holding each button's settings
create table if not exists public.sounds (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null default auth.uid() references auth.users on delete cascade,
  name         text not null,
  grp          text not null default 'General',      -- section heading, e.g. "Tavern", "Combat"
  category     text not null default 'sfx'
               check (category in ('music', 'ambience', 'sfx')),
  color        text not null default '#5b4636',
  hotkey       text,
  loop         boolean not null default false,
  volume       real not null default 0.8 check (volume between 0 and 1),
  storage_path text not null,
  sort_order   int not null default 0,
  created_at   timestamptz not null default now()
);

create index if not exists sounds_user_id_idx on public.sounds (user_id);

-- Let signed-in users reach the table through the API (needed when
-- "Grant API access to new tables automatically" is off). RLS below still
-- limits each user to their own rows. Anonymous visitors get nothing.
grant select, insert, update, delete on public.sounds to authenticated;
revoke all on public.sounds from anon;

-- 2. Row Level Security: you can only see/edit your own sounds
alter table public.sounds enable row level security;

drop policy if exists "own sounds select" on public.sounds;
drop policy if exists "own sounds insert" on public.sounds;
drop policy if exists "own sounds update" on public.sounds;
drop policy if exists "own sounds delete" on public.sounds;

create policy "own sounds select" on public.sounds
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "own sounds insert" on public.sounds
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "own sounds update" on public.sounds
  for update to authenticated using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);
create policy "own sounds delete" on public.sounds
  for delete to authenticated using ((select auth.uid()) = user_id);

-- 3. Private storage bucket for the audio files (50 MB per file max on the free plan)
insert into storage.buckets (id, name, public, file_size_limit)
values ('sounds', 'sounds', false, 52428800)
on conflict (id) do nothing;

-- Files are stored as <your-user-id>/<random>.mp3; only you can touch your folder
drop policy if exists "own files select" on storage.objects;
drop policy if exists "own files insert" on storage.objects;
drop policy if exists "own files delete" on storage.objects;

create policy "own files select" on storage.objects
  for select to authenticated
  using (bucket_id = 'sounds' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "own files insert" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'sounds' and (storage.foldername(name))[1] = (select auth.uid())::text);
create policy "own files delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'sounds' and (storage.foldername(name))[1] = (select auth.uid())::text);
