-- Run this once in Supabase Dashboard > SQL Editor.
create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  username text not null unique check (username ~ '^[a-z0-9_]{4,20}$'),
  display_name text not null check (char_length(display_name) between 1 and 30),
  class_code text not null check (class_code ~ '^[1-3]-([1-9]|1[0-2])$'),
  created_at timestamptz not null default now()
);

create table if not exists public.class_schedules (
  class_code text not null check (class_code ~ '^[1-3]-([1-9]|1[0-2])$'),
  weekday smallint not null check (weekday between 0 and 4), -- Monday = 0
  period smallint not null check (period between 1 and 7),
  subject text not null check (char_length(subject) <= 24),
  updated_at timestamptz not null default now(),
  primary key (class_code, weekday, period)
);

create table if not exists public.assessments (
  id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  event_date date not null,
  period smallint not null check (period between 1 and 7),
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table if not exists public.certification_exams (
  id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  event_date date not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  primary key (user_id, id)
);

create index if not exists assessments_user_date_idx on public.assessments (user_id, event_date);
create index if not exists certification_exams_user_date_idx on public.certification_exams (user_id, event_date);

alter table public.profiles enable row level security;
alter table public.class_schedules enable row level security;
alter table public.assessments enable row level security;
alter table public.certification_exams enable row level security;

drop policy if exists "Users can view their profile" on public.profiles;
create policy "Users can view their profile" on public.profiles
  for select to authenticated using ((select auth.uid()) = id);

drop policy if exists "Signed-in users can view class schedules" on public.class_schedules;
create policy "Signed-in users can view class schedules" on public.class_schedules
  for select to authenticated using (
    exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.class_code = class_schedules.class_code)
  );
drop policy if exists "Signed-in users can maintain class schedules" on public.class_schedules;
create policy "Signed-in users can maintain class schedules" on public.class_schedules
  for all to authenticated using (
    exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.class_code = class_schedules.class_code)
  ) with check (
    exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.class_code = class_schedules.class_code)
  );

drop policy if exists "Users can manage their assessments" on public.assessments;
create policy "Users can manage their assessments" on public.assessments
  for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);
drop policy if exists "Users can manage their certification exams" on public.certification_exams;
create policy "Users can manage their certification exams" on public.certification_exams
  for all to authenticated using ((select auth.uid()) = user_id) with check ((select auth.uid()) = user_id);

grant select on public.profiles to authenticated;
grant select, insert, update, delete on public.class_schedules to authenticated;
grant select, insert, update, delete on public.assessments to authenticated;
grant select, insert, update, delete on public.certification_exams to authenticated;

-- Create the public profile in the same transaction as Supabase Auth signup.
create or replace function public.create_planner_profile()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, username, display_name, class_code)
  values (
    new.id,
    lower(new.raw_user_meta_data ->> 'username'),
    new.raw_user_meta_data ->> 'display_name',
    new.raw_user_meta_data ->> 'class_code'
  );
  return new;
end;
$$;
revoke all on function public.create_planner_profile() from public, anon, authenticated;

drop trigger if exists on_planner_user_created on auth.users;
create trigger on_planner_user_created
  after insert on auth.users
  for each row execute procedure public.create_planner_profile();

-- Default schedule for the existing 2-10 planner. Other classes start empty
-- and can fill in their own shared schedule in the app.
insert into public.class_schedules (class_code, weekday, period, subject) values
  ('2-10', 0, 1, '직무 영어'), ('2-10', 0, 2, '화면 구현'), ('2-10', 0, 3, '화면구현'), ('2-10', 0, 4, '직무 수학'), ('2-10', 0, 5, '진로'), ('2-10', 0, 6, '사회2'), ('2-10', 0, 7, '독서'),
  ('2-10', 1, 1, '화면구현'), ('2-10', 1, 2, '화면구현'), ('2-10', 1, 3, '사회2'), ('2-10', 1, 4, '직무 수학'), ('2-10', 1, 5, '중국어'), ('2-10', 1, 6, '직무 의사소통'), ('2-10', 1, 7, '과학2'),
  ('2-10', 2, 1, '과학2'), ('2-10', 2, 2, '응용프로그래밍'), ('2-10', 2, 3, '응용프로그래밍'), ('2-10', 2, 4, '직무 영어'), ('2-10', 2, 5, '중국어'), ('2-10', 2, 6, '창체'),
  ('2-10', 3, 1, '직무 의사소통'), ('2-10', 3, 2, '과학 2'), ('2-10', 3, 3, '응용 프로그래밍'), ('2-10', 3, 4, '응용 프로그래밍'), ('2-10', 3, 5, '직무 영어'), ('2-10', 3, 6, '직무 수학'), ('2-10', 3, 7, '스포츠 과학'),
  ('2-10', 4, 1, '창체'), ('2-10', 4, 2, '응용 프로그래밍'), ('2-10', 4, 3, '응용 프로그래밍'), ('2-10', 4, 4, '중국어'), ('2-10', 4, 5, '사회 2'), ('2-10', 4, 6, '직무 의사소통')
on conflict (class_code, weekday, period) do nothing;

-- Shared notice board. For existing databases, run notices.sql by itself.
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
