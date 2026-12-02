-- Run in Supabase Dashboard > SQL Editor after schema.sql.
-- Existing projects can run this file once; it is safe to run again.
create table if not exists public.schedule_share_requests (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null references auth.users (id) on delete cascade,
  recipient_id uuid not null references auth.users (id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected', 'revoked')),
  created_at timestamptz not null default now(),
  responded_at timestamptz,
  unique (requester_id, recipient_id),
  check (requester_id <> recipient_id)
);

create index if not exists schedule_share_requests_recipient_idx
  on public.schedule_share_requests (recipient_id, status, created_at desc);

alter table public.schedule_share_requests enable row level security;
drop policy if exists "Share participants can view requests" on public.schedule_share_requests;
create policy "Share participants can view requests" on public.schedule_share_requests
  for select to authenticated using (
    requester_id = (select auth.uid()) or recipient_id = (select auth.uid())
  );

-- Clients read their requests. SECURITY DEFINER functions below validate every change.
revoke all on public.schedule_share_requests from anon, authenticated;
grant select on public.schedule_share_requests to authenticated;

create or replace function public.request_schedule_access(target_username text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  requester uuid := (select auth.uid());
  recipient uuid;
  request_id uuid;
  normalized_username text := lower(btrim(target_username));
begin
  if requester is null then
    raise exception '로그인이 필요합니다.';
  end if;
  if normalized_username is null or normalized_username !~ '^[a-z0-9_]{4,20}$' then
    raise exception '아이디는 영문 소문자, 숫자, 밑줄 4~20자여야 합니다.';
  end if;

  select p.id into recipient from public.profiles p where p.username = normalized_username;
  if recipient is null then
    raise exception '해당 아이디의 계정을 찾을 수 없습니다.';
  end if;
  if recipient = requester then
    raise exception '자신에게는 공유 요청을 보낼 수 없습니다.';
  end if;

  insert into public.schedule_share_requests (requester_id, recipient_id)
  values (requester, recipient)
  on conflict (requester_id, recipient_id) do update
    set status = 'pending', created_at = now(), responded_at = null
    where schedule_share_requests.status in ('rejected', 'revoked')
  returning id into request_id;

  if request_id is null then
    raise exception '이미 요청 중이거나 공유 중입니다.';
  end if;
  return request_id;
end;
$$;
revoke all on function public.request_schedule_access(text) from public, anon, authenticated;
grant execute on function public.request_schedule_access(text) to authenticated;

create or replace function public.respond_schedule_access(share_id uuid, decision text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception '로그인이 필요합니다.';
  end if;
  if decision not in ('approved', 'rejected', 'revoked') then
    raise exception '허용되지 않은 응답입니다.';
  end if;

  update public.schedule_share_requests
  set status = decision, responded_at = now()
  where id = share_id
    and recipient_id = (select auth.uid())
    and (
      (status = 'pending' and decision in ('approved', 'rejected'))
      or (status = 'approved' and decision = 'revoked')
    );

  if not found then
    raise exception '처리할 수 있는 공유 요청이 없습니다.';
  end if;
end;
$$;
revoke all on function public.respond_schedule_access(uuid, text) from public, anon, authenticated;
grant execute on function public.respond_schedule_access(uuid, text) to authenticated;

create or replace function public.cancel_schedule_access(share_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if (select auth.uid()) is null then
    raise exception '로그인이 필요합니다.';
  end if;

  delete from public.schedule_share_requests
  where id = share_id and requester_id = (select auth.uid());

  if not found then
    raise exception '취소할 수 있는 공유 요청이 없습니다.';
  end if;
end;
$$;
revoke all on function public.cancel_schedule_access(uuid) from public, anon, authenticated;
grant execute on function public.cancel_schedule_access(uuid) to authenticated;

-- The two participants may see one another's names in the request lists.
drop policy if exists "Share participants can view profiles" on public.profiles;
create policy "Share participants can view profiles" on public.profiles
  for select to authenticated using (
    exists (
      select 1 from public.schedule_share_requests r
      where (r.requester_id = (select auth.uid()) and r.recipient_id = profiles.id)
         or (r.recipient_id = (select auth.uid()) and r.requester_id = profiles.id)
    )
  );

-- Approval grants read access only. Existing owner policies still govern writes.
drop policy if exists "Approved viewers can read assessments" on public.assessments;
create policy "Approved viewers can read assessments" on public.assessments
  for select to authenticated using (
    exists (
      select 1 from public.schedule_share_requests r
      where r.requester_id = (select auth.uid())
        and r.recipient_id = assessments.user_id
        and r.status = 'approved'
    )
  );

drop policy if exists "Approved viewers can read certification exams" on public.certification_exams;
create policy "Approved viewers can read certification exams" on public.certification_exams
  for select to authenticated using (
    exists (
      select 1 from public.schedule_share_requests r
      where r.requester_id = (select auth.uid())
        and r.recipient_id = certification_exams.user_id
        and r.status = 'approved'
    )
  );

drop policy if exists "Approved viewers can read shared class schedules" on public.class_schedules;
create policy "Approved viewers can read shared class schedules" on public.class_schedules
  for select to authenticated using (
    exists (
      select 1 from public.schedule_share_requests r
      join public.profiles p on p.id = r.recipient_id
      where r.requester_id = (select auth.uid())
        and r.status = 'approved'
        and p.class_code = class_schedules.class_code
    )
  );
