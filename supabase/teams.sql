-- Run in Supabase Dashboard > SQL Editor after schema.sql.
-- Safe to run again. Team tasks are separate from class and personal schedules.
create table if not exists public.planner_teams (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(btrim(name)) between 2 and 40),
  join_code text not null unique check (join_code ~ '^[A-F0-9]{12}$'),
  owner_id uuid not null references auth.users (id) on delete cascade,
  created_at timestamptz not null default now()
);

create table if not exists public.planner_team_members (
  team_id uuid not null references public.planner_teams (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  joined_at timestamptz not null default now(),
  primary key (team_id, user_id)
);

create table if not exists public.planner_team_tasks (
  id uuid primary key default gen_random_uuid(),
  team_id uuid not null references public.planner_teams (id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 100),
  description text not null default '' check (char_length(description) <= 1000),
  due_date date not null,
  status text not null default 'todo' check (status in ('todo', 'done')),
  created_by uuid references auth.users (id) on delete set null,
  assignee_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);

create index if not exists planner_team_members_user_idx on public.planner_team_members (user_id);
create index if not exists planner_team_tasks_team_date_idx on public.planner_team_tasks (team_id, due_date);

alter table public.planner_teams enable row level security;
alter table public.planner_team_members enable row level security;
alter table public.planner_team_tasks enable row level security;

-- SECURITY DEFINER avoids recursive membership checks in the RLS policies.
create or replace function public.is_planner_team_member(target_team_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.planner_team_members m
    where m.team_id = target_team_id and m.user_id = (select auth.uid())
  );
$$;
revoke all on function public.is_planner_team_member(uuid) from public, anon, authenticated;
grant execute on function public.is_planner_team_member(uuid) to authenticated;

drop policy if exists "Members can view teams" on public.planner_teams;
create policy "Members can view teams" on public.planner_teams
  for select to authenticated using (public.is_planner_team_member(id));

drop policy if exists "Members can view team memberships" on public.planner_team_members;
create policy "Members can view team memberships" on public.planner_team_members
  for select to authenticated using (public.is_planner_team_member(team_id));

drop policy if exists "Members can view team tasks" on public.planner_team_tasks;
create policy "Members can view team tasks" on public.planner_team_tasks
  for select to authenticated using (public.is_planner_team_member(team_id));

drop policy if exists "Members can add team tasks" on public.planner_team_tasks;
create policy "Members can add team tasks" on public.planner_team_tasks
  for insert to authenticated with check (
    public.is_planner_team_member(team_id)
    and created_by = (select auth.uid())
    and (assignee_id is null or exists (
      select 1 from public.planner_team_members m
      where m.team_id = planner_team_tasks.team_id and m.user_id = planner_team_tasks.assignee_id
    ))
  );

drop policy if exists "Members can edit team tasks" on public.planner_team_tasks;
create policy "Members can edit team tasks" on public.planner_team_tasks
  for update to authenticated
  using (public.is_planner_team_member(team_id))
  with check (
    public.is_planner_team_member(team_id)
    and (assignee_id is null or exists (
      select 1 from public.planner_team_members m
      where m.team_id = planner_team_tasks.team_id and m.user_id = planner_team_tasks.assignee_id
    ))
  );

drop policy if exists "Members can remove team tasks" on public.planner_team_tasks;
create policy "Members can remove team tasks" on public.planner_team_tasks
  for delete to authenticated using (public.is_planner_team_member(team_id));

-- Teammates can read the names needed for assignee selection.
drop policy if exists "Teammates can view profiles" on public.profiles;
create policy "Teammates can view profiles" on public.profiles
  for select to authenticated using (
    exists (
      select 1 from public.planner_team_members m
      where m.user_id = profiles.id and public.is_planner_team_member(m.team_id)
    )
  );

revoke all on public.planner_teams, public.planner_team_members, public.planner_team_tasks from anon, authenticated;
grant select on public.planner_teams, public.planner_team_members to authenticated;
grant select, insert, delete on public.planner_team_tasks to authenticated;
grant update (title, description, due_date, status, assignee_id) on public.planner_team_tasks to authenticated;

create or replace function public.create_planner_team(team_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_team_id uuid;
  creator uuid := (select auth.uid());
begin
  if creator is null then raise exception '로그인이 필요합니다.'; end if;
  if team_name is null or char_length(btrim(team_name)) not between 2 and 40 then
    raise exception '팀 이름은 2~40자로 입력해주세요.';
  end if;

  insert into public.planner_teams (name, join_code, owner_id)
  values (btrim(team_name), upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 12)), creator)
  returning id into new_team_id;
  insert into public.planner_team_members (team_id, user_id) values (new_team_id, creator);
  return new_team_id;
end;
$$;
revoke all on function public.create_planner_team(text) from public, anon, authenticated;
grant execute on function public.create_planner_team(text) to authenticated;

create or replace function public.join_planner_team(code text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  team_id uuid;
  member uuid := (select auth.uid());
begin
  if member is null then raise exception '로그인이 필요합니다.'; end if;
  select t.id into team_id from public.planner_teams t where t.join_code = upper(btrim(code));
  if team_id is null then raise exception '팀 코드를 확인해주세요.'; end if;
  insert into public.planner_team_members (team_id, user_id) values (team_id, member)
  on conflict do nothing;
  if not found then raise exception '이미 가입한 팀입니다.'; end if;
  return team_id;
end;
$$;
revoke all on function public.join_planner_team(text) from public, anon, authenticated;
grant execute on function public.join_planner_team(text) to authenticated;

create or replace function public.leave_planner_team(target_team_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then raise exception '로그인이 필요합니다.'; end if;
  if exists (select 1 from public.planner_teams t where t.id = target_team_id and t.owner_id = (select auth.uid())) then
    raise exception '팀장은 팀을 나갈 수 없습니다. 팀을 삭제하려면 팀 삭제를 사용해주세요.';
  end if;
  delete from public.planner_team_members
  where team_id = target_team_id and user_id = (select auth.uid());
  if not found then raise exception '가입한 팀이 아닙니다.'; end if;
end;
$$;
revoke all on function public.leave_planner_team(uuid) from public, anon, authenticated;
grant execute on function public.leave_planner_team(uuid) to authenticated;

create or replace function public.delete_planner_team(target_team_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then raise exception '로그인이 필요합니다.'; end if;
  delete from public.planner_teams
  where id = target_team_id and owner_id = (select auth.uid());
  if not found then raise exception '팀장만 팀을 삭제할 수 있습니다.'; end if;
end;
$$;
revoke all on function public.delete_planner_team(uuid) from public, anon, authenticated;
grant execute on function public.delete_planner_team(uuid) to authenticated;
