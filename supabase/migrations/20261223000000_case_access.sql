-- Case access per firm: "Which cases can Members see?" (Settings > Firm).
--
-- firms.member_case_access: 'all' (default, how it has always worked) or
-- 'own'. With 'own', a Member only sees cases they own, plus cases where they
-- have a task (finished tasks count until the case closes). Owners and Admins
-- always see everything.
--
-- How it's enforced: one RESTRICTIVE policy per table, ANDed with the existing
-- "firm rows ..." policies, which are left untouched. While a firm is on 'all'
-- (or the caller is an owner/admin) the first branch is true and nothing
-- changes. To back this out, drop the "member case access" policies.
--
-- The helper functions are SECURITY DEFINER so they can read cases/tasks
-- without recursing into those tables' own policies, and take no arguments:
-- each only ever answers for auth.uid(). They're used as uncorrelated
-- subqueries, so Postgres runs each once per statement, not once per row.
-- They're STABLE, so inside a write they see the rows as they were before it:
-- you can't give yourself access with the same write that needs it, and you
-- can hand your own case to someone else.
--
-- Apply before deploying the frontend that reads firms.member_case_access.

alter table public.firms
  add column if not exists member_case_access text not null default 'all'
  check (member_case_access in ('all', 'own'));

-- Firms where the caller sees every case.
create or replace function public.full_access_firm_ids()
returns setof uuid
language sql stable security definer set search_path = public
as $$
  select m.firm_id
  from firm_members m join firms f on f.id = m.firm_id
  where m.user_id = (select auth.uid()) and m.status = 'active'
    and (f.member_case_access = 'all' or m.role in ('owner', 'admin'));
$$;

-- Cases the caller can see in firms where they're limited.
create or replace function public.visible_case_ids()
returns setof text
language sql stable security definer set search_path = public
as $$
  with me as (select (select auth.uid())::text as id),
  limited as (
    select m.firm_id
    from firm_members m join firms f on f.id = m.firm_id
    where m.user_id = (select auth.uid()) and m.status = 'active'
      and f.member_case_access = 'own' and m.role not in ('owner', 'admin')
  )
  select c.id from cases c, me
  where c.firm_id in (select firm_id from limited) and c.case_owner = me.id
  union
  select c.id from cases c join tasks t on t.case_id = c.id, me
  where c.firm_id in (select firm_id from limited)
    and t.assigned_to = me.id
    and coalesce(c.stage, '') <> 'closed';
$$;

-- Clients the caller can see in those firms: the client or applicant on a
-- case they can see, or a client they added that nobody has opened a case for.
create or replace function public.visible_client_ids()
returns setof text
language sql stable security definer set search_path = public
as $$
  with v as (select c.client_id, c.applicant_id from cases c where c.id in (select visible_case_ids()))
  select client_id from v
  union
  select applicant_id from v where applicant_id is not null
  union
  select cl.id from clients cl
  where cl.user_id = (select auth.uid())
    and not exists (select 1 from cases c where c.client_id = cl.id or c.applicant_id = cl.id);
$$;

create or replace function public.client_has_case(p_client_id text)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from cases c
    where (c.client_id = p_client_id or c.applicant_id = p_client_id) and is_firm_member(c.firm_id)
  );
$$;

-- Everything an activity event can point at (a case, or a task or deadline on it).
create or replace function public.visible_subject_ids()
returns setof text
language sql stable security definer set search_path = public
as $$
  with v as materialized (select visible_case_ids() as id)
  select id from v
  union all select t.id from tasks t where t.case_id in (select id from v)
  union all select d.id from deadlines d where d.case_id in (select id from v);
$$;

-- A stored file: its documents row must be on a visible case. A file with no
-- row yet is a fresh upload, visible only to whoever is uploading it.
create or replace function public.can_see_document_object(p_name text, p_owner text)
returns boolean
language plpgsql stable security definer set search_path = public
as $$
declare
  prefix text := split_part(p_name, '/', 1);
  firm uuid;
  rest text := substr(p_name, length(split_part(p_name, '/', 1)) + 2);
begin
  if prefix = (select auth.uid())::text then return true; end if;
  if prefix !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return false; end if;
  firm := prefix::uuid;
  if firm in (select full_access_firm_ids()) then return true; end if;
  if exists (select 1 from documents d where d.firm_id = firm and d.file_path = rest) then
    return exists (
      select 1 from documents d
      where d.firm_id = firm and d.file_path = rest and d.case_id in (select visible_case_ids())
    );
  end if;
  return p_owner is not null and p_owner = (select auth.uid())::text;
end $$;

-- The highest EDM-YYYY-NNNN number used in the firm that year. A limited
-- Member can't see every case, so they can't work out the next number alone.
create or replace function public.max_case_sequence(f uuid, p_year int)
returns int
language sql stable security definer set search_path = public
as $$
  select case when is_firm_member(f) then coalesce((
    select max((regexp_match(case_number, '^EDM-\d{4}-(\d{1,9})$', 'i'))[1]::int)
    from cases
    where firm_id = f and case_number ilike 'EDM-' || p_year::text || '-%'
  ), 0) end;
$$;

do $$
declare fn text;
begin
  foreach fn in array array[
    'full_access_firm_ids()', 'visible_case_ids()', 'visible_client_ids()', 'client_has_case(text)',
    'visible_subject_ids()', 'can_see_document_object(text, text)', 'max_case_sequence(uuid, int)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', fn);
    execute format('grant execute on function public.%s to authenticated', fn);
  end loop;
end $$;

create index if not exists tasks_assigned_to_idx on public.tasks (assigned_to);
create index if not exists cases_case_owner_idx on public.cases (case_owner);
create index if not exists documents_file_path_idx on public.documents (file_path);

-- "Added by" on a client now stays with whoever added it. Cloud saves are
-- upserts that send the saver's id, which would otherwise pass the "I added
-- this client" rule above to the last person who edited it.
create or replace function public.keep_client_creator()
returns trigger language plpgsql set search_path = public
as $$ begin new.user_id := old.user_id; return new; end $$;
revoke all on function public.keep_client_creator() from public, anon, authenticated;

drop trigger if exists keep_client_creator on public.clients;
create trigger keep_client_creator before update on public.clients
  for each row execute function public.keep_client_creator();

-- Cases
create policy "member case access" on public.cases as restrictive for all to authenticated
using (
  firm_id in (select full_access_firm_ids())
  or case_owner = (select auth.uid())::text
  or id in (select visible_case_ids())
)
with check (
  firm_id in (select full_access_firm_ids())
  or (
    (case_owner = (select auth.uid())::text or id in (select visible_case_ids()))
    and client_id in (select visible_client_ids())
    and (applicant_id is null or applicant_id in (select visible_client_ids()))
  )
);

-- Clients
create policy "member case access" on public.clients as restrictive for all to authenticated
using (
  firm_id in (select full_access_firm_ids())
  or id in (select visible_client_ids())
  or (user_id = (select auth.uid()) and not client_has_case(id))
);

-- Tables where every row belongs to a case
do $$
declare t text;
begin
  foreach t in array array['case_notes', 'documents', 'checklist_items', 'focus_conversations'] loop
    execute format($p$
      create policy "member case access" on public.%I as restrictive for all to authenticated
      using (firm_id in (select full_access_firm_ids()) or case_id in (select visible_case_ids()))
    $p$, t);
  end loop;
end $$;

-- Tasks can have no case: then only the assignee and whoever saved it see it.
create policy "member case access" on public.tasks as restrictive for all to authenticated
using (
  firm_id in (select full_access_firm_ids())
  or case_id in (select visible_case_ids())
  or (case_id is null and (assigned_to = (select auth.uid())::text or user_id = (select auth.uid())))
);

-- Deadlines and eligibility reports can be on a case, only a client, or neither.
do $$
declare t text;
begin
  foreach t in array array['deadlines', 'eligibility_assessments'] loop
    execute format($p$
      create policy "member case access" on public.%I as restrictive for all to authenticated
      using (
        firm_id in (select full_access_firm_ids())
        or case_id in (select visible_case_ids())
        or (case_id is null and client_id in (select visible_client_ids()))
        or (case_id is null and client_id is null and user_id = (select auth.uid()))
      )
    $p$, t);
  end loop;
end $$;

-- Activity: your own events, and events about something you can see.
create policy "member case access" on public.activity_events as restrictive for all to authenticated
using (
  firm_id in (select full_access_firm_ids())
  or user_id = (select auth.uid())
  or subject_id in (select visible_subject_ids())
);

-- Files
create policy "member case access documents" on storage.objects as restrictive for all to authenticated
using (bucket_id <> 'documents' or public.can_see_document_object(name, owner_id));

-- notify_assignment: the caller must have just saved the row, or be able to
-- see it. (Before, any member of the firm could name any task or case.)
create or replace function public.notify_assignment(f uuid, p_kind text, p_entity_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  caller uuid := (select auth.uid());
  caller_name text;
  recipient_id text;
  recipient_uuid uuid;
  recipient_status text;
  row_title text;
  row_case text;
  row_saver uuid;
  notif_id text;
  notif_title text;
  notif_message text;
begin
  if caller is null then
    raise exception 'Not signed in';
  end if;
  if p_kind not in ('task', 'case') then
    raise exception 'Unknown assignment kind: %', p_kind;
  end if;

  if not exists (
    select 1 from firm_members where firm_id = f and user_id = caller and status = 'active'
  ) then
    raise exception 'You are not an active member of this firm.';
  end if;

  if p_kind = 'task' then
    select assigned_to, title, case_id, user_id into recipient_id, row_title, row_case, row_saver
      from tasks
      where id = p_entity_id and firm_id = f;
  else
    select case_owner, title, id, user_id into recipient_id, row_title, row_case, row_saver
      from cases
      where id = p_entity_id and firm_id = f;
  end if;

  if recipient_id is null then
    -- Row not found in this firm, or nobody to notify: a quiet no-op.
    return;
  end if;

  if row_saver is distinct from caller
     and f not in (select full_access_firm_ids())
     and (row_case is null or row_case not in (select visible_case_ids())) then
    return;
  end if;

  begin
    recipient_uuid := recipient_id::uuid;
  exception when others then
    return;
  end;

  if recipient_uuid = caller then
    return;
  end if;

  select status into recipient_status
    from firm_members
    where firm_id = f and user_id = recipient_uuid;
  if recipient_status is distinct from 'active' then
    return;
  end if;

  select coalesce(nullif(trim(raw_user_meta_data->>'full_name'), ''), email::text, 'A teammate')
    into caller_name
    from auth.users
    where id = caller;

  notif_id := 'assign:' || p_kind || ':' || p_entity_id || ':' || recipient_uuid::text;

  if p_kind = 'task' then
    notif_title := 'Task assigned to you';
    notif_message := caller_name || ' assigned you a task: ' || coalesce(row_title, 'Untitled task');
  else
    notif_title := 'You are now a case owner';
    notif_message := caller_name || ' made you the owner of ' || coalesce(row_title, 'a case');
  end if;

  insert into notifications (id, user_id, title, message, type, read, created_at)
  values (notif_id, recipient_uuid, notif_title, notif_message, 'info', false, to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
  on conflict (id) do nothing;
end $$;

revoke all on function public.notify_assignment(uuid, text, text) from public, anon;
grant execute on function public.notify_assignment(uuid, text, text) to authenticated;
