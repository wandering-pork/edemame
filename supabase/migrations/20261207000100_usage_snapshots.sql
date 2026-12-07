-- Daily usage snapshots for cloud firms (Usage tracking U.5,
-- docs/plans/usage-tracking-and-ai-costs.md).
--
-- The ledger (platform_events, U.2) gives monthly *consumption*; snapshots give
-- current *totals* (cases, clients, files, bytes, seats) per firm per day.
-- Cloud only: local-mode totals come from app_opened's `counts` (U.4) and are
-- informative, never authoritative.
--
-- Written ONLY by api/cron/usage-snapshot.ts (Vercel Cron, daily 17:00 UTC)
-- with the service role, via snapshot_all_firms(). RLS is on with no policies
-- and anon/authenticated have every privilege revoked, same as
-- platform_events: the browser can neither read nor write it. Read it from the
-- Supabase dashboard or the reporting views (20261207000200_reporting_views.sql).
--
-- Apply BEFORE deploying api/cron/usage-snapshot.ts (it calls
-- snapshot_all_firms over PostgREST RPC and 500s until the function exists).
-- Depends on the firm accounts migration (firm_id on every data table), the
-- case stage migration (cases.stage) and the case visa subclass migration.
--
-- Design: one set-based function, snapshot_all_firms(p_as_of), computes every
-- firm's counts in a single statement (grouped aggregates, no per-firm loop)
-- and upserts them on (firm_id, as_of), so a re-run on the same day simply
-- refreshes that day's row. The cron makes ONE RPC call. A read-only
-- compute_usage_snapshot(f) returns the same numbers for one firm without
-- writing anything, for ad-hoc checks in the SQL editor.
--
-- Storage bytes: objects in the private `documents` bucket. New uploads live
-- at `{firmId}/...`; uploads from before firms existed live at the legacy
-- `{userId}/...` prefix. A user can belong to several firms, so counting
-- legacy bytes for every firm the user is a member of would double-count.
-- Rule: legacy `{userId}/` bytes are attributed to exactly ONE firm, the
-- user's personal firm = the oldest firm whose `created_by` is that user.
-- This matches the firm accounts migration's backfill, which moved each
-- pre-firm user's rows (including their documents rows, whose blobs are these
-- legacy objects) into a personal firm created with `created_by` = that user.
-- Legacy bytes of a user who created no firm, or whose personal firm was
-- deleted (`created_by` is `on delete set null`), are not attributed to any
-- firm.
--
-- files_total counts `documents` rows (what the firm sees in the app);
-- file_bytes_total sums object sizes in Storage (what we pay for). They can
-- drift: deleting a case cascades away documents rows but not the Storage
-- objects (see the note in 20260802000000_create_cloud_data_tables.sql).

create table if not exists public.usage_snapshots (
  firm_id                uuid not null references public.firms(id) on delete cascade,
  as_of                  date not null,          -- UTC date the snapshot describes
  cases_total            integer not null default 0,
  cases_open             integer not null default 0,  -- stage <> 'closed'
  cases_closed           integer not null default 0,  -- stage = 'closed'
  clients_total          integer not null default 0,
  tasks_total            integer not null default 0,
  custom_templates_total integer not null default 0,  -- workflow_templates rows (system templates aren't stored)
  files_total            integer not null default 0,  -- documents rows
  file_bytes_total       bigint  not null default 0,  -- storage.objects bytes, {firmId}/ + legacy {userId}/ (see rule above)
  active_members         integer not null default 0,  -- firm_members.status = 'active'
  cases_by_visa          jsonb   not null default '{}',  -- visa_subclass (or 'unknown') -> case count
  computed_at            timestamptz not null default now(),
  primary key (firm_id, as_of)
);

create index if not exists usage_snapshots_as_of_idx on public.usage_snapshots (as_of);

alter table public.usage_snapshots enable row level security;  -- no policies: service role only

revoke all on table public.usage_snapshots from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Internal: every firm's counts as of now, one row per firm.
-- ---------------------------------------------------------------------------
create or replace function public._usage_snapshot_rows()
returns table (
  firm_id                uuid,
  cases_total            integer,
  cases_open             integer,
  cases_closed           integer,
  clients_total          integer,
  tasks_total            integer,
  custom_templates_total integer,
  files_total            integer,
  file_bytes_total       bigint,
  active_members         integer,
  cases_by_visa          jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
  with
  case_counts as (
    select c.firm_id,
           count(*)::integer                                    as cases_total,
           count(*) filter (where c.stage <> 'closed')::integer as cases_open,
           count(*) filter (where c.stage = 'closed')::integer  as cases_closed
    from public.cases c
    group by c.firm_id
  ),
  visa_counts as (
    select v.firm_id, jsonb_object_agg(v.visa, v.n) as cases_by_visa
    from (
      select c.firm_id,
             coalesce(nullif(trim(c.visa_subclass), ''), 'unknown') as visa,
             count(*)::integer as n
      from public.cases c
      group by 1, 2
    ) v
    group by v.firm_id
  ),
  client_counts as (
    select firm_id, count(*)::integer as n from public.clients group by firm_id
  ),
  task_counts as (
    select firm_id, count(*)::integer as n from public.tasks group by firm_id
  ),
  template_counts as (
    select firm_id, count(*)::integer as n from public.workflow_templates group by firm_id
  ),
  document_counts as (
    select firm_id, count(*)::integer as n from public.documents group by firm_id
  ),
  member_counts as (
    select firm_id, count(*)::integer as n
    from public.firm_members
    where status = 'active'
    group by firm_id
  ),
  -- One personal firm per user: the oldest firm they created (see header).
  personal_firm as (
    select distinct on (f.created_by) f.created_by as user_id, f.id as firm_id
    from public.firms f
    where f.created_by is not null
    order by f.created_by, f.created_at, f.id
  ),
  doc_objects as (
    select split_part(o.name, '/', 1) as prefix,
           coalesce((o.metadata ->> 'size')::bigint, 0) as bytes
    from storage.objects o
    where o.bucket_id = 'documents'
  ),
  byte_counts as (
    select x.firm_id, sum(x.bytes)::bigint as bytes
    from (
      -- current layout: {firmId}/...
      select f.id as firm_id, d.bytes
      from doc_objects d
      join public.firms f on f.id::text = d.prefix
      union all
      -- legacy layout: {userId}/... -> that user's personal firm only
      select p.firm_id, d.bytes
      from doc_objects d
      join personal_firm p on p.user_id::text = d.prefix
    ) x
    group by x.firm_id
  )
  select f.id,
         coalesce(cc.cases_total, 0),
         coalesce(cc.cases_open, 0),
         coalesce(cc.cases_closed, 0),
         coalesce(cl.n, 0),
         coalesce(tk.n, 0),
         coalesce(tp.n, 0),
         coalesce(dc.n, 0),
         coalesce(bc.bytes, 0),
         coalesce(mc.n, 0),
         coalesce(vc.cases_by_visa, '{}'::jsonb)
  from public.firms f
  left join case_counts     cc on cc.firm_id = f.id
  left join visa_counts     vc on vc.firm_id = f.id
  left join client_counts   cl on cl.firm_id = f.id
  left join task_counts     tk on tk.firm_id = f.id
  left join template_counts tp on tp.firm_id = f.id
  left join document_counts dc on dc.firm_id = f.id
  left join member_counts   mc on mc.firm_id = f.id
  left join byte_counts     bc on bc.firm_id = f.id;
$$;

-- ---------------------------------------------------------------------------
-- Read-only: one firm's counts, for ad-hoc checks. Writes nothing.
-- ---------------------------------------------------------------------------
create or replace function public.compute_usage_snapshot(f uuid)
returns table (
  firm_id                uuid,
  cases_total            integer,
  cases_open             integer,
  cases_closed           integer,
  clients_total          integer,
  tasks_total            integer,
  custom_templates_total integer,
  files_total            integer,
  file_bytes_total       bigint,
  active_members         integer,
  cases_by_visa          jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
  select r.* from public._usage_snapshot_rows() r where r.firm_id = f;
$$;

-- ---------------------------------------------------------------------------
-- The cron's entry point: upsert every firm's row for p_as_of in one go.
-- Returns the number of firms snapshotted.
-- ---------------------------------------------------------------------------
create or replace function public.snapshot_all_firms(p_as_of date default ((now() at time zone 'utc')::date))
returns integer
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  n integer;
begin
  insert into public.usage_snapshots as s (
    firm_id, as_of, cases_total, cases_open, cases_closed, clients_total,
    tasks_total, custom_templates_total, files_total, file_bytes_total,
    active_members, cases_by_visa, computed_at
  )
  select r.firm_id, p_as_of, r.cases_total, r.cases_open, r.cases_closed, r.clients_total,
         r.tasks_total, r.custom_templates_total, r.files_total, r.file_bytes_total,
         r.active_members, r.cases_by_visa, now()
  from public._usage_snapshot_rows() r
  on conflict (firm_id, as_of) do update set
    cases_total            = excluded.cases_total,
    cases_open             = excluded.cases_open,
    cases_closed           = excluded.cases_closed,
    clients_total          = excluded.clients_total,
    tasks_total            = excluded.tasks_total,
    custom_templates_total = excluded.custom_templates_total,
    files_total            = excluded.files_total,
    file_bytes_total       = excluded.file_bytes_total,
    active_members         = excluded.active_members,
    cases_by_visa          = excluded.cases_by_visa,
    computed_at            = excluded.computed_at;
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Service role only. Supabase's default privileges grant EXECUTE on new public
-- functions to anon/authenticated, so revoke from them explicitly too.
revoke all on function public._usage_snapshot_rows() from public, anon, authenticated;
revoke all on function public.compute_usage_snapshot(uuid) from public, anon, authenticated;
revoke all on function public.snapshot_all_firms(date) from public, anon, authenticated;
grant execute on function public._usage_snapshot_rows() to service_role;
grant execute on function public.compute_usage_snapshot(uuid) to service_role;
grant execute on function public.snapshot_all_firms(date) to service_role;
