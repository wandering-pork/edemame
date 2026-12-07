-- Reporting views: the admin console's step 1 (Usage tracking U.6,
-- docs/plans/usage-tracking-and-ai-costs.md). How to read them, plus saved
-- queries: docs/reporting/queries.md.
--
-- Everything lives in a separate `reporting` schema that is NOT exposed to
-- PostgREST. Do NOT add `reporting` to Supabase's API "Exposed schemas"
-- (Settings -> API): these views read the service-role-only platform_events
-- and usage_snapshots tables with the view owner's privileges, so exposing the
-- schema would publish every account's usage. anon/authenticated get no USAGE
-- on the schema and no privileges on the views; only the Supabase dashboard
-- (postgres) and the service role can read them.
--
-- All days/months are UTC.
--
-- Apply AFTER 20261207000100_usage_snapshots.sql (latest_snapshot reads
-- usage_snapshots) and after 20261207000000_platform_usage_ledger.sql. No
-- frontend or api/ dependency: nothing in the app reads these views.

create schema if not exists reporting;

revoke all on schema reporting from public, anon, authenticated;
grant usage on schema reporting to service_role;

-- ---------------------------------------------------------------------------
-- monthly_usage_by_account: one row per account per UTC month.
--
-- An "account" is a firm (cloud events carry firm_id) or, for events with no
-- firm (local mode, or a cloud user who hasn't created a firm yet), the user.
-- account_kind says which; account_id is the firm id or the user id.
-- storage_mode lists every mode seen that month ('cloud', 'local', or
-- 'cloud+local' for an account that switched mid-month).
-- Local-mode rows are informative, never authoritative (see the plan's
-- ground rule 5).
-- ---------------------------------------------------------------------------
create or replace view reporting.monthly_usage_by_account as
select
  date_trunc('month', e.occurred_at at time zone 'utc')::date               as month,
  case when e.firm_id is null then 'user' else 'firm' end                    as account_kind,
  coalesce(e.firm_id, e.user_id)                                             as account_id,
  e.firm_id,
  f.name                                                                     as firm_name,
  string_agg(distinct e.storage_mode, '+' order by e.storage_mode)           as storage_mode,
  count(distinct e.user_id)                                                  as active_users,
  count(*) filter (where e.type = 'case_opened')                             as cases_opened,
  count(*) filter (where e.type = 'case_closed')                             as cases_closed,
  count(*) filter (where e.type = 'client_created')                          as clients_created,
  count(*) filter (where e.type = 'ai_call')                                 as ai_calls,
  count(*) filter (where e.type = 'ai_call' and e.ok is false)               as ai_failures,
  coalesce(sum(e.cost_usd) filter (where e.type = 'ai_call'), 0)             as ai_cost_usd,
  count(*) filter (where e.type = 'ai_call' and e.cost_usd is null)          as ai_calls_unpriced,
  count(*) filter (where e.type = 'ai_call' and e.feature = 'edie')                     as edie_calls,
  coalesce(sum(e.cost_usd) filter (where e.type = 'ai_call' and e.feature = 'edie'), 0) as edie_cost_usd,
  count(*) filter (where e.type = 'ai_call' and e.feature = 'eligibility')                     as eligibility_calls,
  coalesce(sum(e.cost_usd) filter (where e.type = 'ai_call' and e.feature = 'eligibility'), 0) as eligibility_cost_usd,
  count(*) filter (where e.type = 'ai_call' and e.feature = 'task_plan')                     as task_plan_calls,
  coalesce(sum(e.cost_usd) filter (where e.type = 'ai_call' and e.feature = 'task_plan'), 0) as task_plan_cost_usd,
  count(*) filter (where e.type = 'ai_call' and e.feature = 'task_additions')                     as task_additions_calls,
  coalesce(sum(e.cost_usd) filter (where e.type = 'ai_call' and e.feature = 'task_additions'), 0) as task_additions_cost_usd,
  count(*) filter (where e.type = 'ai_call' and e.feature = 'passport_scan')                     as passport_scan_calls,
  coalesce(sum(e.cost_usd) filter (where e.type = 'ai_call' and e.feature = 'passport_scan'), 0) as passport_scan_cost_usd
from public.platform_events e
left join public.firms f on f.id = e.firm_id
group by 1, 2, 3, 4, 5;

-- ---------------------------------------------------------------------------
-- ai_cost_by_feature_model: one row per UTC day per feature per model.
--
-- cache_hit_rate = cached input tokens / input tokens, over calls that
-- reported input tokens (Gemini's prompt token count includes the cached
-- part, so this is the share of input billed at the cached rate). null when
-- no input tokens were reported. unpriced_calls counts calls whose model
-- isn't in api/_lib/aiPricing.ts (cost_usd null, deliberately not zero), so
-- cost_usd is a lower bound whenever it's > 0.
-- ---------------------------------------------------------------------------
create or replace view reporting.ai_cost_by_feature_model as
select
  (e.occurred_at at time zone 'utc')::date                 as day,
  coalesce(e.feature, 'unknown')                           as feature,
  coalesce(e.model, 'unknown')                             as model,
  count(*)                                                 as calls,
  count(*) filter (where e.ok is false)                    as failures,
  count(*) filter (where e.cost_usd is null)               as unpriced_calls,
  coalesce(sum(e.input_tokens), 0)                         as input_tokens,
  coalesce(sum(e.cached_tokens), 0)                        as cached_tokens,
  coalesce(sum(e.output_tokens), 0)                        as output_tokens,
  coalesce(sum(e.thinking_tokens), 0)                      as thinking_tokens,
  coalesce(sum(e.cost_usd), 0)                             as cost_usd,
  round(
    (sum(coalesce(e.cached_tokens, 0)) filter (where e.input_tokens is not null))::numeric
      / nullif(sum(e.input_tokens), 0),
    4
  )                                                        as cache_hit_rate
from public.platform_events e
where e.type = 'ai_call'
group by 1, 2, 3;

-- ---------------------------------------------------------------------------
-- active_users: one row per UTC day for the last 90 days.
--
-- A user is "active" on a day if they have ANY ledger event that day
-- (app_opened, an AI call, a case/client event...). Weekly = trailing 7 days
-- ending on `day`; monthly = trailing 30 days ending on `day`. _local / _cloud
-- split by the event's storage_mode; a user who used both in the window counts
-- in each, so local + cloud can exceed the total.
-- ---------------------------------------------------------------------------
create or replace view reporting.active_users as
with days as (
  select generate_series(
           (now() at time zone 'utc')::date - 89,
           (now() at time zone 'utc')::date,
           interval '1 day'
         )::date as day
),
ev as (
  select distinct (occurred_at at time zone 'utc')::date as day, user_id, storage_mode
  from public.platform_events
  where occurred_at >= now() - interval '125 days'
)
select
  d.day,
  count(distinct e.user_id) filter (where e.day = d.day)                                   as daily_active,
  count(distinct e.user_id) filter (where e.day = d.day and e.storage_mode = 'local')      as daily_active_local,
  count(distinct e.user_id) filter (where e.day = d.day and e.storage_mode = 'cloud')      as daily_active_cloud,
  count(distinct e.user_id) filter (where e.day > d.day - 7)                               as weekly_active,
  count(distinct e.user_id) filter (where e.day > d.day - 7 and e.storage_mode = 'local')  as weekly_active_local,
  count(distinct e.user_id) filter (where e.day > d.day - 7 and e.storage_mode = 'cloud')  as weekly_active_cloud,
  count(distinct e.user_id)                                                                as monthly_active,
  count(distinct e.user_id) filter (where e.storage_mode = 'local')                        as monthly_active_local,
  count(distinct e.user_id) filter (where e.storage_mode = 'cloud')                        as monthly_active_cloud
from days d
left join ev e on e.day between d.day - 29 and d.day
group by d.day;

-- ---------------------------------------------------------------------------
-- latest_snapshot: the newest usage_snapshots row per firm (cloud only).
-- ---------------------------------------------------------------------------
create or replace view reporting.latest_snapshot as
select distinct on (s.firm_id)
  s.firm_id,
  f.name as firm_name,
  s.as_of,
  s.cases_total,
  s.cases_open,
  s.cases_closed,
  s.clients_total,
  s.tasks_total,
  s.custom_templates_total,
  s.files_total,
  s.file_bytes_total,
  s.active_members,
  s.cases_by_visa,
  s.computed_at
from public.usage_snapshots s
left join public.firms f on f.id = s.firm_id
order by s.firm_id, s.as_of desc;

-- Dashboard (postgres) + service role only.
revoke all on all tables in schema reporting from public, anon, authenticated;
grant select on all tables in schema reporting to service_role;
