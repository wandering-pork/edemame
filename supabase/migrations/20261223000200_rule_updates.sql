-- Rule updates (docs/plans/regulatory-updates.md, first slice).
--
-- rule_changes is platform-wide: written only by the admin console through
-- the service role (api/_lib/admin/rules.ts), read by any signed-in user once
-- published. It can't be published without a quote, a source link and the
-- name of whoever checked it. That check is for compatibility with Edamame,
-- never legal verification.
--
-- What each firm did about a change is firm-scoped: rule_decisions ("Doesn't
-- affect us" / "Got it", owners and admins only) and rule_applications (one
-- row per case a task was added to, visible like the case itself).
--
-- Depends on 20261223000000_case_access.sql. Apply before deploying.

create table if not exists public.rule_changes (
  id               uuid primary key default gen_random_uuid(),
  title            text not null check (length(trim(title)) between 1 and 200),
  summary          text not null default '',
  kind             text not null default 'other'
                   check (kind in ('fee', 'threshold', 'occupation_list', 'evidence', 'process', 'form', 'other')),
  subclasses       text[] not null default '{}',   -- empty: not about one visa
  jurisdiction     text not null default 'AU' check (jurisdiction in ('AU', 'NZ')),
  effective_on     date null,
  applies_to       text not null default 'unknown'
                   check (applies_to in ('new_applications', 'lodged_too', 'unknown')),
  source_name      text not null default '',
  source_url       text not null default '' check (source_url = '' or source_url ~ '^https://'),
  quote            text not null default '',
  task_title       text null,    -- null: information only, nothing to add to cases
  task_description text null,
  status           text not null default 'draft' check (status in ('draft', 'published', 'withdrawn')),
  checked_by       text null,
  checked_at       timestamptz null,
  published_at     timestamptz null,
  withdrawn_at     timestamptz null,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint rule_changes_publishable check (
    status = 'draft' or (
      length(trim(summary)) > 0 and length(trim(quote)) > 0 and source_url <> ''
      and length(trim(source_name)) > 0
      and length(trim(coalesce(checked_by, ''))) > 0 and checked_at is not null and published_at is not null
    )
  )
);
create index if not exists rule_changes_status_published_idx on public.rule_changes (status, published_at desc);

alter table public.rule_changes enable row level security;
revoke all on table public.rule_changes from anon, authenticated;
-- checked_by (a staff name) is deliberately not readable by customers.
grant select (id, title, summary, kind, subclasses, jurisdiction, effective_on, applies_to, source_name,
              source_url, quote, task_title, task_description, status, checked_at, published_at, withdrawn_at)
  on public.rule_changes to authenticated;
create policy "signed-in users read published" on public.rule_changes
  for select to authenticated using (status in ('published', 'withdrawn'));

create table if not exists public.rule_decisions (
  id              text primary key,
  user_id         uuid not null references auth.users(id) on delete cascade,
  firm_id         uuid not null references public.firms(id) on delete cascade,
  rule_change_id  uuid not null references public.rule_changes(id) on delete cascade,
  status          text not null check (status in ('dismissed', 'noted')),
  decided_at      text not null,
  unique (firm_id, rule_change_id)
);
create index if not exists rule_decisions_rule_change_id_idx on public.rule_decisions (rule_change_id);
create index if not exists rule_decisions_user_id_idx on public.rule_decisions (user_id);

create table if not exists public.rule_applications (
  id              text primary key,
  user_id         uuid not null references auth.users(id) on delete cascade,
  firm_id         uuid not null references public.firms(id) on delete cascade,
  rule_change_id  uuid not null references public.rule_changes(id) on delete cascade,
  case_id         text not null references public.cases(id) on delete cascade,
  task_id         text not null,
  applied_at      text not null,
  unique (rule_change_id, case_id)
);
create index if not exists rule_applications_firm_id_idx on public.rule_applications (firm_id);
create index if not exists rule_applications_case_id_idx on public.rule_applications (case_id);
create index if not exists rule_applications_user_id_idx on public.rule_applications (user_id);

alter table public.rule_decisions enable row level security;
alter table public.rule_applications enable row level security;
revoke all on table public.rule_decisions, public.rule_applications from anon;

create policy "firm rows select" on public.rule_decisions for select to authenticated using (is_firm_member(firm_id));
create policy "owners and admins insert" on public.rule_decisions for insert to authenticated
  with check (has_firm_role(firm_id, array['owner', 'admin']) and user_id = (select auth.uid()));
create policy "owners and admins update" on public.rule_decisions for update to authenticated
  using (has_firm_role(firm_id, array['owner', 'admin'])) with check (has_firm_role(firm_id, array['owner', 'admin']));
create policy "owners and admins delete" on public.rule_decisions for delete to authenticated
  using (has_firm_role(firm_id, array['owner', 'admin']));

create policy "firm rows select" on public.rule_applications for select to authenticated using (is_firm_member(firm_id));
create policy "firm rows insert" on public.rule_applications for insert to authenticated
  with check (is_firm_member(firm_id) and user_id = (select auth.uid()));
create policy "firm rows update" on public.rule_applications for update to authenticated
  using (is_firm_member(firm_id)) with check (is_firm_member(firm_id));
create policy "firm rows delete" on public.rule_applications for delete to authenticated using (is_firm_member(firm_id));
create policy "member case access" on public.rule_applications as restrictive for all to authenticated
  using (firm_id in (select full_access_firm_ids()) or case_id in (select visible_case_ids()));
