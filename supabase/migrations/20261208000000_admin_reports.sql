-- Admin console report functions (docs/plans/admin-console.md).
--
-- The read-only admin console (/admin in the SPA, api/admin/*.ts on the
-- server) needs the usage numbers in the `reporting` schema
-- (20261207000200_reporting_views.sql). That schema is deliberately NOT
-- exposed to PostgREST, so not even the service role can reach it over the
-- REST API the api/ functions use. These thin wrappers live in `public`,
-- read the reporting views / platform_events / usage_snapshots / ai_turns,
-- and return aggregates only.
--
-- Ground rules:
-- - Counts, ids, money, token numbers and firm names ONLY. Never client or
--   case content, never an email address or a person's name. (auth.users is
--   read only for a sign-up COUNT.)
-- - security definer + `set search_path = ''`: every object is schema-qualified.
-- - EXECUTE revoked from public/anon/authenticated and granted to
--   service_role only. Supabase's default privileges grant EXECUTE on new
--   public functions to anon/authenticated, so the revoke is explicit.
--   api/admin/*.ts calls them over PostgREST RPC with the service role, and
--   only after checking the admin session cookie (api/_lib/adminAuth.ts).
-- - All days/months are UTC.
--
-- An "account" is the same as in reporting.monthly_usage_by_account: a firm
-- (account_kind 'firm', account_id = firm id) or, for events with no firm
-- (Local mode, or a Cloud user with no firm yet), the user (account_kind
-- 'user', account_id = user id). Local-mode numbers come from the browser and
-- are self-reported.
--
-- Apply AFTER 20261207000300_ai_turns.sql (admin_account_detail reads
-- ai_turns) and the other 20261207* migrations. The admin endpoints return a
-- clear "apply the migration" error until it's applied; nothing else depends
-- on it.

-- ---------------------------------------------------------------------------
-- admin_overview(p_month): one JSON object for the Overview screen.
-- ---------------------------------------------------------------------------
create or replace function public.admin_overview(p_month date)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with
  bounds as (
    select date_trunc('month', p_month)::date                              as m,
           (date_trunc('month', p_month) + interval '1 month')::date        as m_next,
           (date_trunc('month', p_month) - interval '1 month')::date        as m_prev
  ),
  ev as (
    select e.user_id, e.storage_mode
    from public.platform_events e, bounds b
    where e.occurred_at >= (b.m::timestamp at time zone 'utc')
      and e.occurred_at <  (b.m_next::timestamp at time zone 'utc')
  ),
  actives as (
    select count(distinct user_id)                                            as mau,
           count(distinct user_id) filter (where storage_mode = 'local')     as mau_local,
           count(distinct user_id) filter (where storage_mode = 'cloud')     as mau_cloud
    from ev
  ),
  this_month as (
    select coalesce(sum(u.ai_calls), 0)          as ai_calls,
           coalesce(sum(u.ai_failures), 0)       as ai_failures,
           coalesce(sum(u.ai_cost_usd), 0)       as ai_cost_usd,
           coalesce(sum(u.ai_calls_unpriced), 0) as ai_calls_unpriced,
           coalesce(sum(u.cases_opened), 0)      as cases_opened,
           count(*)                              as active_accounts
    from reporting.monthly_usage_by_account u, bounds b
    where u.month = b.m
  ),
  last_month as (
    select coalesce(sum(u.ai_cost_usd), 0) as ai_cost_usd,
           coalesce(sum(u.ai_calls), 0)    as ai_calls
    from reporting.monthly_usage_by_account u, bounds b
    where u.month = b.m_prev
  ),
  signups as (
    select count(*) as n
    from auth.users au, bounds b
    where au.created_at >= (b.m::timestamp at time zone 'utc')
      and au.created_at <  (b.m_next::timestamp at time zone 'utc')
  ),
  firm_count as (
    select count(*) as n from public.firms
  )
  select jsonb_build_object(
    'month',                 (select m from bounds),
    'mau',                   a.mau,
    'mau_local',             a.mau_local,
    'mau_cloud',             a.mau_cloud,
    'signups',               s.n,
    'firms_total',           fc.n,
    'active_accounts',       t.active_accounts,
    'cases_opened',          t.cases_opened,
    'ai_calls',              t.ai_calls,
    'ai_failures',           t.ai_failures,
    'ai_calls_unpriced',     t.ai_calls_unpriced,
    'ai_cost_usd',           t.ai_cost_usd,
    'ai_cost_usd_last_month', l.ai_cost_usd,
    'ai_calls_last_month',   l.ai_calls,
    'cost_per_active_user',  case when a.mau > 0 then round(t.ai_cost_usd / a.mau, 6) end
  )
  from actives a, this_month t, last_month l, signups s, firm_count fc;
$$;

-- ---------------------------------------------------------------------------
-- admin_accounts(p_month): one row per account for the Accounts table.
--
-- Every firm is listed (even with no events that month), plus every no-firm
-- user that has ever sent an event. Month figures are zero when the account
-- had no events that month. members = live active firm_members count (firms
-- only). last_active = the account's latest ledger event, any month.
-- ---------------------------------------------------------------------------
create or replace function public.admin_accounts(p_month date)
returns table (
  account_kind      text,
  account_id        uuid,
  firm_name         text,
  storage_mode      text,
  members           integer,
  cases_opened      bigint,
  active_users      bigint,
  ai_calls          bigint,
  ai_failures       bigint,
  ai_cost_usd       numeric,
  ai_calls_unpriced bigint,
  last_active       timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  with
  m as (
    select u.*
    from reporting.monthly_usage_by_account u
    where u.month = date_trunc('month', p_month)::date
  ),
  firm_accounts as (
    select 'firm'::text as account_kind, f.id as account_id, f.name as firm_name
    from public.firms f
  ),
  user_accounts as (
    select distinct 'user'::text as account_kind, e.user_id as account_id, null::text as firm_name
    from public.platform_events e
    where e.firm_id is null
  ),
  accounts as (
    select * from firm_accounts
    union all
    select * from user_accounts
  ),
  last_seen as (
    select case when e.firm_id is null then 'user' else 'firm' end as account_kind,
           coalesce(e.firm_id, e.user_id)                         as account_id,
           max(e.occurred_at)                                     as last_active
    from public.platform_events e
    group by 1, 2
  ),
  -- A no-firm user's most recent storage mode, for months with no events.
  user_last_mode as (
    select distinct on (e.user_id) e.user_id, e.storage_mode
    from public.platform_events e
    where e.firm_id is null
    order by e.user_id, e.occurred_at desc
  ),
  member_counts as (
    select fm.firm_id, count(*)::integer as n
    from public.firm_members fm
    where fm.status = 'active'
    group by fm.firm_id
  )
  select a.account_kind,
         a.account_id,
         a.firm_name,
         coalesce(m.storage_mode,
                  case when a.account_kind = 'firm' then 'cloud' else ulm.storage_mode end),
         case when a.account_kind = 'firm' then coalesce(mc.n, 0) end,
         coalesce(m.cases_opened, 0),
         coalesce(m.active_users, 0),
         coalesce(m.ai_calls, 0),
         coalesce(m.ai_failures, 0),
         coalesce(m.ai_cost_usd, 0),
         coalesce(m.ai_calls_unpriced, 0),
         ls.last_active
  from accounts a
  left join m              on m.account_kind = a.account_kind and m.account_id = a.account_id
  left join last_seen ls   on ls.account_kind = a.account_kind and ls.account_id = a.account_id
  left join user_last_mode ulm on a.account_kind = 'user' and ulm.user_id = a.account_id
  left join member_counts mc   on a.account_kind = 'firm' and mc.firm_id = a.account_id
  order by coalesce(m.ai_cost_usd, 0) desc, ls.last_active desc nulls last;
$$;

-- ---------------------------------------------------------------------------
-- admin_account_detail(p_kind, p_id): one JSON object for Account detail.
-- Returns null when the account doesn't exist (no such firm, or a user with
-- no no-firm events). Raises 22023 for an unknown kind.
-- ---------------------------------------------------------------------------
create or replace function public.admin_account_detail(p_kind text, p_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_exists boolean;
  v_firm_name text;
  v_members integer;
  v_monthly jsonb;
  v_by_feature jsonb;
  v_snapshot jsonb;
  v_self_reported jsonb;
  v_turns jsonb;
  v_last_active timestamptz;
begin
  if p_kind is null or p_kind not in ('firm', 'user') then
    raise exception 'Unknown account kind: %', p_kind using errcode = '22023';
  end if;
  if p_id is null then
    raise exception 'Account id is required' using errcode = '22023';
  end if;

  if p_kind = 'firm' then
    select true, f.name into v_exists, v_firm_name from public.firms f where f.id = p_id;
    select count(*)::integer into v_members
    from public.firm_members fm where fm.firm_id = p_id and fm.status = 'active';
  else
    select true into v_exists
    from public.platform_events e where e.user_id = p_id and e.firm_id is null limit 1;
  end if;

  if v_exists is not true then
    return null;
  end if;

  -- Monthly usage, newest first, last 12 months.
  select coalesce(jsonb_agg(jsonb_build_object(
           'month', u.month,
           'storage_mode', u.storage_mode,
           'active_users', u.active_users,
           'cases_opened', u.cases_opened,
           'cases_closed', u.cases_closed,
           'clients_created', u.clients_created,
           'ai_calls', u.ai_calls,
           'ai_failures', u.ai_failures,
           'ai_cost_usd', u.ai_cost_usd,
           'ai_calls_unpriced', u.ai_calls_unpriced
         ) order by u.month desc), '[]'::jsonb)
    into v_monthly
  from reporting.monthly_usage_by_account u
  where u.account_kind = p_kind and u.account_id = p_id
    and u.month >= (date_trunc('month', now() at time zone 'utc') - interval '11 months')::date;

  -- AI cost by feature, last 30 days.
  select coalesce(jsonb_agg(jsonb_build_object(
           'feature', x.feature,
           'calls', x.calls,
           'failures', x.failures,
           'cost_usd', x.cost_usd,
           'unpriced_calls', x.unpriced_calls
         ) order by x.cost_usd desc, x.feature), '[]'::jsonb)
    into v_by_feature
  from (
    select coalesce(e.feature, 'unknown')                  as feature,
           count(*)                                        as calls,
           count(*) filter (where e.ok is false)           as failures,
           coalesce(sum(e.cost_usd), 0)                    as cost_usd,
           count(*) filter (where e.cost_usd is null)      as unpriced_calls
    from public.platform_events e
    where e.type = 'ai_call'
      and e.occurred_at >= now() - interval '30 days'
      and (case when p_kind = 'firm' then e.firm_id = p_id
                else e.user_id = p_id and e.firm_id is null end)
    group by 1
  ) x;

  select max(e.occurred_at) into v_last_active
  from public.platform_events e
  where (case when p_kind = 'firm' then e.firm_id = p_id
              else e.user_id = p_id and e.firm_id is null end);

  if p_kind = 'firm' then
    -- Latest server-side snapshot (cloud firms only).
    select jsonb_build_object(
             'as_of', s.as_of,
             'cases_total', s.cases_total,
             'cases_open', s.cases_open,
             'cases_closed', s.cases_closed,
             'clients_total', s.clients_total,
             'tasks_total', s.tasks_total,
             'custom_templates_total', s.custom_templates_total,
             'files_total', s.files_total,
             'file_bytes_total', s.file_bytes_total,
             'active_members', s.active_members,
             'cases_by_visa', s.cases_by_visa
           )
      into v_snapshot
    from reporting.latest_snapshot s
    where s.firm_id = p_id;
  else
    -- Local mode: the latest app_opened counts the browser reported.
    select jsonb_build_object('reported_at', e.occurred_at, 'counts', e.metadata -> 'counts')
      into v_self_reported
    from public.platform_events e
    where e.user_id = p_id and e.firm_id is null and e.type = 'app_opened'
      and e.metadata ? 'counts'
    order by e.occurred_at desc
    limit 1;
  end if;

  -- AI limiter totals, last 30 days (ai_turns, 20261207000300).
  select jsonb_build_object(
           'turns', count(*) filter (where t.outcome is distinct from 'refused_limit'),
           'limit_hits', count(*) filter (where t.outcome = 'refused_limit'),
           'errors', count(*) filter (where t.outcome = 'error')
         )
    into v_turns
  from public.ai_turns t
  where t.created_at >= now() - interval '30 days'
    and (case when p_kind = 'firm' then t.firm_id = p_id
              else t.user_id = p_id and t.firm_id is null end);

  return jsonb_build_object(
    'account_kind', p_kind,
    'account_id', p_id,
    'firm_name', v_firm_name,
    'members', v_members,
    'last_active', v_last_active,
    'monthly', v_monthly,
    'ai_by_feature_30d', v_by_feature,
    'latest_snapshot', v_snapshot,
    'self_reported', v_self_reported,
    'ai_turns_30d', v_turns
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- admin_ai_costs(p_from, p_to): one JSON object for the AI costs screen.
-- Inclusive UTC date range, at most 366 days (raises 22023 otherwise).
-- ---------------------------------------------------------------------------
create or replace function public.admin_ai_costs(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_daily jsonb;
  v_totals jsonb;
  v_top jsonb;
begin
  if p_from is null or p_to is null or p_from > p_to or p_to - p_from > 366 then
    raise exception 'Invalid date range' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'day', r.day,
           'feature', r.feature,
           'model', r.model,
           'calls', r.calls,
           'failures', r.failures,
           'unpriced_calls', r.unpriced_calls,
           'input_tokens', r.input_tokens,
           'cached_tokens', r.cached_tokens,
           'output_tokens', r.output_tokens,
           'cost_usd', r.cost_usd
         ) order by r.day, r.feature, r.model), '[]'::jsonb)
    into v_daily
  from reporting.ai_cost_by_feature_model r
  where r.day between p_from and p_to;

  select jsonb_build_object(
           'calls', count(*),
           'failures', count(*) filter (where e.ok is false),
           'fallbacks', count(*) filter (where e.metadata -> 'fallbackUsed' = 'true'::jsonb),
           'unpriced_calls', count(*) filter (where e.cost_usd is null),
           'cost_usd', coalesce(sum(e.cost_usd), 0),
           'failure_rate', round((count(*) filter (where e.ok is false))::numeric / nullif(count(*), 0), 4),
           'fallback_rate', round((count(*) filter (where e.metadata -> 'fallbackUsed' = 'true'::jsonb))::numeric
                                  / nullif(count(*), 0), 4),
           'edie_cache_hit_rate', round(
              (sum(coalesce(e.cached_tokens, 0)) filter (where e.feature = 'edie' and e.input_tokens is not null))::numeric
                / nullif(sum(e.input_tokens) filter (where e.feature = 'edie'), 0), 4)
         )
    into v_totals
  from public.platform_events e
  where e.type = 'ai_call'
    and e.occurred_at >= (p_from::timestamp at time zone 'utc')
    and e.occurred_at <  ((p_to + 1)::timestamp at time zone 'utc');

  select coalesce(jsonb_agg(jsonb_build_object(
           'account_kind', x.account_kind,
           'account_id', x.account_id,
           'firm_name', x.firm_name,
           'calls', x.calls,
           'cost_usd', x.cost_usd
         ) order by x.cost_usd desc, x.calls desc), '[]'::jsonb)
    into v_top
  from (
    select case when e.firm_id is null then 'user' else 'firm' end as account_kind,
           coalesce(e.firm_id, e.user_id)                         as account_id,
           f.name                                                 as firm_name,
           count(*)                                               as calls,
           coalesce(sum(e.cost_usd), 0)                           as cost_usd
    from public.platform_events e
    left join public.firms f on f.id = e.firm_id
    where e.type = 'ai_call'
      and e.occurred_at >= (p_from::timestamp at time zone 'utc')
      and e.occurred_at <  ((p_to + 1)::timestamp at time zone 'utc')
    group by 1, 2, 3
    order by cost_usd desc, calls desc
    limit 10
  ) x;

  return jsonb_build_object(
    'from', p_from,
    'to', p_to,
    'daily', v_daily,
    'totals', v_totals,
    'top_accounts', v_top
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- admin_alerts(): simple rules, computed on read (no notifications).
--
-- rule 'ai_cost_spike'   an account's AI cost today (UTC) is over 5x its
--                        average daily cost over the previous 7 days, and
--                        over $0.10 (so a brand-new account's first cent
--                        doesn't alert).
-- rule 'local_inactive'  a no-firm account whose latest event is Local mode
--                        and whose latest app_opened was 14-90 days ago
--                        (older ones are treated as churned, not alerts).
-- rule 'ai_failure_rate' yesterday's AI failure rate across all accounts
--                        was over 10%.
-- ---------------------------------------------------------------------------
create or replace function public.admin_alerts()
returns table (
  rule         text,
  account_kind text,
  account_id   uuid,
  firm_name    text,
  detail       jsonb
)
language sql
stable
security definer
set search_path = ''
as $$
  with
  today as (select (now() at time zone 'utc')::date as d),
  ai as (
    select case when e.firm_id is null then 'user' else 'firm' end as account_kind,
           coalesce(e.firm_id, e.user_id)                         as account_id,
           (e.occurred_at at time zone 'utc')::date               as day,
           coalesce(e.cost_usd, 0)                                as cost_usd
    from public.platform_events e
    where e.type = 'ai_call'
      and e.occurred_at >= now() - interval '9 days'
  ),
  per_account as (
    select a.account_kind, a.account_id,
           coalesce(sum(a.cost_usd) filter (where a.day = t.d), 0)                       as cost_today,
           coalesce(sum(a.cost_usd) filter (where a.day between t.d - 7 and t.d - 1), 0) / 7.0 as avg_7d
    from ai a, today t
    group by a.account_kind, a.account_id
  ),
  spikes as (
    select 'ai_cost_spike'::text as rule, p.account_kind, p.account_id, f.name as firm_name,
           jsonb_build_object('cost_today', p.cost_today, 'avg_daily_7d', round(p.avg_7d, 6)) as detail
    from per_account p
    left join public.firms f on p.account_kind = 'firm' and f.id = p.account_id
    where p.cost_today > 0.10 and p.cost_today > 5 * p.avg_7d
  ),
  local_users as (
    select distinct on (e.user_id) e.user_id, e.storage_mode
    from public.platform_events e
    where e.firm_id is null
    order by e.user_id, e.occurred_at desc
  ),
  last_open as (
    select e.user_id, max(e.occurred_at) as last_app_opened
    from public.platform_events e
    where e.firm_id is null and e.type = 'app_opened'
    group by e.user_id
  ),
  inactive as (
    select 'local_inactive'::text as rule, 'user'::text as account_kind, lu.user_id as account_id,
           null::text as firm_name,
           jsonb_build_object(
             'last_app_opened', lo.last_app_opened,
             'days_since', extract(day from now() - lo.last_app_opened)::integer
           ) as detail
    from local_users lu
    join last_open lo on lo.user_id = lu.user_id
    where lu.storage_mode = 'local'
      and lo.last_app_opened <  now() - interval '14 days'
      and lo.last_app_opened >= now() - interval '90 days'
  ),
  yesterday as (
    select count(*)                               as calls,
           count(*) filter (where e.ok is false)  as failures
    from public.platform_events e, today t
    where e.type = 'ai_call'
      and e.occurred_at >= ((t.d - 1)::timestamp at time zone 'utc')
      and e.occurred_at <  (t.d::timestamp at time zone 'utc')
  ),
  failure_rate as (
    select 'ai_failure_rate'::text as rule, null::text as account_kind, null::uuid as account_id,
           null::text as firm_name,
           jsonb_build_object(
             'day', (select d - 1 from today),
             'calls', y.calls,
             'failures', y.failures,
             'failure_rate', round(y.failures::numeric / y.calls, 4)
           ) as detail
    from yesterday y
    where y.calls > 0 and y.failures::numeric / y.calls > 0.10
  )
  select * from failure_rate
  union all
  select * from spikes
  union all
  select * from inactive;
$$;

-- Service role only.
revoke all on function public.admin_overview(date) from public, anon, authenticated;
revoke all on function public.admin_accounts(date) from public, anon, authenticated;
revoke all on function public.admin_account_detail(text, uuid) from public, anon, authenticated;
revoke all on function public.admin_ai_costs(date, date) from public, anon, authenticated;
revoke all on function public.admin_alerts() from public, anon, authenticated;
grant execute on function public.admin_overview(date) to service_role;
grant execute on function public.admin_accounts(date) to service_role;
grant execute on function public.admin_account_detail(text, uuid) to service_role;
grant execute on function public.admin_ai_costs(date, date) to service_role;
grant execute on function public.admin_alerts() to service_role;
