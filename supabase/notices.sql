-- Run this in Supabase Dashboard > SQL Editor on projects that already ran schema.sql.
-- Safe to run again. The same definitions are included at the end of schema.sql.
create table if not exists public.class_notices (
  id uuid primary key default gen_random_uuid(),
  class_code text not null check (class_code ~ '^[1-3]-([1-9]|1[0-2])$'),
  author_id uuid not null references auth.users (id) on delete cascade,
  author_name text not null check (char_length(author_name) between 1 and 30),
  body text not null check (char_length(body) <= 500 and char_length(btrim(body, E' \t\n\r')) > 0),
  created_at timestamptz not null default now()
);

create index if not exists class_notices_class_created_idx
  on public.class_notices (class_code, created_at desc);

alter table public.class_notices enable row level security;

drop policy if exists "Class members can read notices" on public.class_notices;
create policy "Class members can read notices" on public.class_notices
  for select to authenticated using (
    exists (
      select 1 from public.profiles p
      where p.id = (select auth.uid()) and p.class_code = class_notices.class_code
    )
  );

drop policy if exists "Class members can post notices" on public.class_notices;
create policy "Class members can post notices" on public.class_notices
  for insert to authenticated with check (
    author_id = (select auth.uid()) and exists (
      select 1 from public.profiles p
      where p.id = (select auth.uid()) and p.class_code = class_notices.class_code
    )
  );

drop policy if exists "Authors can delete their notices" on public.class_notices;
create policy "Authors can delete their notices" on public.class_notices
  for delete to authenticated using (author_id = (select auth.uid()));

grant select, insert, delete on public.class_notices to authenticated;

-- Ignore client-supplied author and class values. The profile is authoritative.
create or replace function public.fill_class_notice_author()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  profile_record public.profiles%rowtype;
begin
  select * into profile_record
  from public.profiles
  where id = (select auth.uid());

  if not found then
    raise exception 'A planner profile is required to post notices';
  end if;

  new.author_id := profile_record.id;
  new.author_name := profile_record.display_name;
  new.class_code := profile_record.class_code;
  return new;
end;
$$;
revoke all on function public.fill_class_notice_author() from public, anon, authenticated;

drop trigger if exists fill_class_notice_author_on_insert on public.class_notices;
create trigger fill_class_notice_author_on_insert
  before insert on public.class_notices
  for each row execute function public.fill_class_notice_author();

-- Realtime INSERT events let classmates see new posts immediately.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'class_notices'
     ) then
    execute 'alter publication supabase_realtime add table public.class_notices';
  end if;
end;
$$;
