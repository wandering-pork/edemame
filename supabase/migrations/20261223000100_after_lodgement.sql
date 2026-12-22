-- Life after lodgement: information requests on a case, and the visas a
-- client holds (Clients > Visa expiries). Refusals need no table: they're
-- cases.outcome = 'refused' at stage 'decision' plus a review_application
-- deadline (deadlines.kind has no check constraint).
--
-- Depends on 20261223000000_case_access.sql. Apply before deploying the
-- frontend that reads these tables.

create table if not exists public.info_requests (
  id             text primary key,
  user_id        uuid not null references auth.users(id) on delete cascade,
  firm_id        uuid not null references public.firms(id) on delete cascade,
  case_id        text not null references public.cases(id) on delete cascade,
  kind           text not null check (kind in ('s56_response', 's57_response')),
  received_on    text not null,
  due_on         text not null,
  deadline_id    text null,
  items          jsonb not null default '[]',
  reply_sent_on  text null,
  created_at     text not null
);
create index if not exists info_requests_firm_id_idx on public.info_requests (firm_id);
create index if not exists info_requests_case_id_idx on public.info_requests (case_id);
create index if not exists info_requests_user_id_idx on public.info_requests (user_id);

create table if not exists public.visa_grants (
  id             text primary key,
  user_id        uuid not null references auth.users(id) on delete cascade,
  firm_id        uuid not null references public.firms(id) on delete cascade,
  client_id      text not null references public.clients(id) on delete cascade,
  case_id        text null references public.cases(id) on delete set null,
  visa_subclass  text not null,
  granted_on     text null,
  expires_on     text null,   -- null: the visa has no end date
  conditions     text[] not null default '{}',
  notes          text null,
  created_at     text not null
);
create index if not exists visa_grants_firm_id_idx on public.visa_grants (firm_id);
create index if not exists visa_grants_client_id_idx on public.visa_grants (client_id);
create index if not exists visa_grants_case_id_idx on public.visa_grants (case_id);
create index if not exists visa_grants_user_id_idx on public.visa_grants (user_id);

do $$
declare t text;
begin
  foreach t in array array['info_requests', 'visa_grants'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon', t);
    execute format('create policy "firm rows select" on public.%I for select to authenticated using (is_firm_member(firm_id))', t);
    execute format('create policy "firm rows insert" on public.%I for insert to authenticated with check (is_firm_member(firm_id) and user_id = (select auth.uid()))', t);
    execute format('create policy "firm rows update" on public.%I for update to authenticated using (is_firm_member(firm_id)) with check (is_firm_member(firm_id))', t);
    execute format('create policy "firm rows delete" on public.%I for delete to authenticated using (is_firm_member(firm_id))', t);
  end loop;
end $$;

create policy "member case access" on public.info_requests as restrictive for all to authenticated
using (firm_id in (select full_access_firm_ids()) or case_id in (select visible_case_ids()));

create policy "member case access" on public.visa_grants as restrictive for all to authenticated
using (firm_id in (select full_access_firm_ids()) or client_id in (select visible_client_ids()));
