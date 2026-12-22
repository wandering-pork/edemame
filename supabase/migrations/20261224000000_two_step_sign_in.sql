-- Two-step sign-in, enforced by the database (docs/plans/pre-release-security.md, batch 3).
--
-- Someone who has added an authenticator app must have entered a code in this session (JWT claim
-- aal = 'aal2') before the database shows or changes anything of theirs. The code screen in the app
-- (components/MfaGate.tsx) is only the polite half: without this, a stolen password would still
-- work against the REST API directly. Nothing changes for people who haven't added one.
--
-- Also adds admin_audit_log, for the admin console's individual sign-ins.

create or replace function public.mfa_satisfied()
returns boolean
language sql stable security definer set search_path = ''
as $$
  select coalesce(auth.jwt() ->> 'aal', '') = 'aal2'
      or not exists (
        select 1 from auth.mfa_factors f
        where f.user_id = (select auth.uid()) and f.status::text = 'verified'
      );
$$;
revoke all on function public.mfa_satisfied() from public, anon;
grant execute on function public.mfa_satisfied() to authenticated, service_role;

-- Every firm-scoped policy, and the RPCs built on these, go through one of these two.
create or replace function public.is_firm_member(f uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from firm_members
    where firm_id = f and user_id = (select auth.uid()) and status = 'active'
  ) and public.mfa_satisfied();
$$;

create or replace function public.has_firm_role(f uuid, roles text[])
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from firm_members
    where firm_id = f and user_id = (select auth.uid()) and status = 'active' and role = any(roles)
  ) and public.mfa_satisfied();
$$;

-- Rows that belong to a person rather than a firm, and legacy {userId}/ document paths.
create policy "two-step sign-in" on public.profiles as restrictive for all to authenticated
  using ((select public.mfa_satisfied())) with check ((select public.mfa_satisfied()));
create policy "two-step sign-in" on public.notifications as restrictive for all to authenticated
  using ((select public.mfa_satisfied())) with check ((select public.mfa_satisfied()));
create policy "two-step sign-in" on public.agent_issue_filings as restrictive for all to authenticated
  using ((select public.mfa_satisfied())) with check ((select public.mfa_satisfied()));
create policy "two-step sign-in" on public.ai_turns as restrictive for all to authenticated
  using ((select public.mfa_satisfied())) with check ((select public.mfa_satisfied()));
create policy "two-step sign-in" on storage.objects as restrictive for all to authenticated
  using ((select public.mfa_satisfied())) with check ((select public.mfa_satisfied()));

-- Membership RPCs (create_firm, accept_invite, leave_firm, remove_member, decline_invite) are
-- SECURITY DEFINER and check auth.uid() themselves, so policies don't reach them. Triggers do: the
-- caller's JWT is still there. The service role and database jobs have no auth.uid() and pass.
create or replace function public.require_mfa_guard()
returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is not null and not public.mfa_satisfied() then
    raise exception 'Enter your sign-in code first' using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function public.require_mfa_guard() from public, anon, authenticated;

create trigger a_require_mfa before insert or update or delete on public.firm_members
  for each row execute function public.require_mfa_guard();
create trigger a_require_mfa before insert or update or delete on public.firm_invites
  for each row execute function public.require_mfa_guard();

-- Who did what in the admin console. Written by the server only (service role), and only when the
-- console uses individual sign-ins (ADMIN_EMAILS); the shared login can't say who it was.
create table public.admin_audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  admin_email text not null,
  action text not null,
  target text
);
create index admin_audit_log_at_idx on public.admin_audit_log (at desc);
alter table public.admin_audit_log enable row level security;
revoke all on public.admin_audit_log from anon, authenticated;
