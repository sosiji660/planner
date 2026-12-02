-- Run in Supabase Dashboard > SQL Editor after teams.sql.
-- Safe to run again. Notices are visible only to members of their team.
create table if not exists public.planner_team_notices (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.planner_teams (id) on delete cascade,
  author_id uuid not null references auth.users (id) on delete cascade,
  author_name text not null check (char_length(author_name) between 1 and 30),
  body text not null check (char_length(body) <= 500 and char_length(btrim(body, E' \t\n\r')) > 0),
  created_at timestamptz not null default now()
);

create index if not exists planner_team_notices_team_created_idx
  on public.planner_team_notices (team_id, created_at desc);

alter table public.planner_team_notices enable row level security;

drop policy if exists "Team members can read notices" on public.planner_team_notices;
create policy "Team members can read notices" on public.planner_team_notices
  for select to authenticated using (public.is_planner_team_member(team_id));

drop policy if exists "Team members can post notices" on public.planner_team_notices;
create policy "Team members can post notices" on public.planner_team_notices
  for insert to authenticated with check (
    public.is_planner_team_member(team_id) and author_id = (select auth.uid())
  );

drop policy if exists "Authors can delete team notices" on public.planner_team_notices;
create policy "Authors can delete team notices" on public.planner_team_notices
  for delete to authenticated using (
    public.is_planner_team_member(team_id) and author_id = (select auth.uid())
  );

revoke all on public.planner_team_notices from anon, authenticated;
grant select, delete on public.planner_team_notices to authenticated;
grant insert (team_id, body) on public.planner_team_notices to authenticated;

-- Use the authenticated user's profile for the author fields.
create or replace function public.fill_planner_team_notice_author()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  author_profile public.profiles%rowtype;
begin
  select * into author_profile
  from public.profiles
  where id = (select auth.uid());

  if not found then
    raise exception 'A planner profile is required to post team notices';
  end if;

  new.author_id := author_profile.id;
  new.author_name := author_profile.display_name;
  return new;
end;
$$;
revoke all on function public.fill_planner_team_notice_author() from public, anon, authenticated;

drop trigger if exists fill_planner_team_notice_author_on_insert on public.planner_team_notices;
create trigger fill_planner_team_notice_author_on_insert
  before insert on public.planner_team_notices
  for each row execute function public.fill_planner_team_notice_author();

-- Realtime INSERT events show new notices to connected teammates promptly.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'planner_team_notices'
     ) then
    execute 'alter publication supabase_realtime add table public.planner_team_notices';
  end if;
end;
$$;
