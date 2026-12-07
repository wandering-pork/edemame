-- Admin console: activity tracking (People, setup funnel, activity feed, feature usage) and the
-- privacy settings behind docs/plans/privacy-notice.md (P.3, P.4).
--
-- Apply AFTER 20261208000000_admin_reports.sql. Additive except for admin_accounts and
-- admin_account_detail, which are replaced (admin_accounts gains columns, so it's dropped and
-- recreated). Apply before deploying the frontend that reads the new profile columns or calls
-- the new admin_* functions; the old frontend ignores the new columns.
--
-- Ground rules (an update to 20261208000000's):
-- - Account identity IS shown to Edamame staff from here on: the name and email of the people
--   who hold an Edamame account, and firm names. That's what the console is for (who signed up,
--   who's active) and the privacy notice says so.
-- - Client and case CONTENT is still never read: no client names, passport details, case
--   titles, descriptions, notes, documents or chats. clients/cases are only ever counted or
--   checked for existence, by the user_id of the account holder who created them.
-- - security definer + `set search_path = ''`; EXECUTE for service_role only (see the end).
-- - Days are UTC.

-- ---------------------------------------------------------------------------
-- Privacy settings on profiles (own-row RLS already covers them).
-- ---------------------------------------------------------------------------
alter table public.profiles
  add column if not exists usage_tracking_opt_out boolean not null default false;
alter table public.profiles
  add column if not exists privacy_notice_seen_version integer not null default 0;

comment on column public.profiles.usage_tracking_opt_out is
  'Settings -> Privacy "Share usage counts" switched off. api/track drops app events for this user; ai_call is still recorded (limits and billing).';
comment on column public.profiles.privacy_notice_seen_version is
  'The privacy notice version (src/lib/privacyPolicy.ts PRIVACY_NOTICE_VERSION) this user dismissed. 0 = never.';

-- ---------------------------------------------------------------------------
-- Shared helper: per-user activity facts, used by admin_people and admin_funnel.
-- Combines the usage ledger, the older usage_events table (Cloud only, from before the ledger)
-- and existence checks on clients/cases, so the numbers aren't empty before the ledger fills up.
-- ---------------------------------------------------------------------------
create or replace function public._admin_user_facts()
returns table (
  user_id           uuid,
  has_client        boolean,
  has_case          boolean,
  has_ai            boolean,
  last_event_at     timestamptz,
  events_30d        bigint,
  ai_calls_30d      bigint,
  days_active_30d   bigint,
  days_active_total bigint
)
language sql
stable
security definer
set search_path = ''
as $$
  with
  ev as (
    select e.user_id, e.type, e.occurred_at from public.platform_events e
    union all
    -- Legacy usage_events: case_created / client_created / team_member_added / eligibility_check.
    -- Its created_at is an ISO string (text), so it's cast, skipping anything that isn't a date.
    select ue.user_id,
           case ue.type when 'case_created' then 'case_opened'
                        when 'eligibility_check' then 'ai_call'
                        else ue.type end,
           ue.created_at::timestamptz
    from public.usage_events ue
    where ue.created_at ~ '^\d{4}-\d{2}-\d{2}'
  ),
  agg as (
    select ev.user_id,
           bool_or(ev.type = 'client_created')                                         as ev_client,
           bool_or(ev.type = 'case_opened')                                            as ev_case,
           bool_or(ev.type = 'ai_call')                                                as ev_ai,
           max(ev.occurred_at)                                                         as last_event_at,
           count(*) filter (where ev.occurred_at >= now() - interval '30 days')        as events_30d,
           count(*) filter (where ev.type = 'ai_call'
                              and ev.occurred_at >= now() - interval '30 days')        as ai_calls_30d,
           count(distinct (ev.occurred_at at time zone 'utc')::date)
             filter (where ev.occurred_at >= now() - interval '30 days')               as days_active_30d,
           count(distinct (ev.occurred_at at time zone 'utc')::date)                   as days_active_total
    from ev
    group by ev.user_id
  )
  select u.id,
         coalesce(a.ev_client, false) or exists (select 1 from public.clients c where c.user_id = u.id),
         coalesce(a.ev_case, false)   or exists (select 1 from public.cases cs where cs.user_id = u.id),
         coalesce(a.ev_ai, false),
         a.last_event_at,
         coalesce(a.events_30d, 0),
         coalesce(a.ai_calls_30d, 0),
         coalesce(a.days_active_30d, 0),
         coalesce(a.days_active_total, 0)
  from auth.users u
  left join agg a on a.user_id = u.id;
$$;

-- ---------------------------------------------------------------------------
-- admin_people(): one row per account holder (every auth user).
-- ---------------------------------------------------------------------------
create or replace function public.admin_people()
returns table (
  user_id            uuid,
  email              text,
  full_name          text,
  signed_up_at       timestamptz,
  email_confirmed    boolean,
  invited            boolean,
  last_sign_in_at    timestamptz,
  onboarded          boolean,
  storage_mode       text,
  firm_id            uuid,
  firm_name          text,
  firm_role          text,
  firm_count         integer,
  has_client         boolean,
  has_case           boolean,
  has_ai             boolean,
  last_event_at      timestamptz,
  events_30d         bigint,
  ai_calls_30d       bigint,
  days_active_30d    bigint,
  tracking_opted_out boolean
)
language sql
stable
security definer
set search_path = ''
as $$
  select u.id,
         u.email::text,
         nullif(trim(u.raw_user_meta_data ->> 'full_name'), ''),
         u.created_at,
         u.email_confirmed_at is not null,
         u.invited_at is not null,
         u.last_sign_in_at,
         p.user_id is not null,
         p.storage_mode,
         f.id,
         f.name,
         fm.role,
         (select count(*)::integer from public.firm_members x where x.user_id = u.id and x.status = 'active'),
         uf.has_client,
         uf.has_case,
         uf.has_ai,
         uf.last_event_at,
         uf.events_30d,
         uf.ai_calls_30d,
         uf.days_active_30d,
         coalesce(p.usage_tracking_opt_out, false)
  from auth.users u
  left join public.profiles p        on p.user_id = u.id
  left join public.firms f           on p.storage_mode = 'cloud' and f.id = p.current_firm_id
  left join public.firm_members fm   on fm.firm_id = f.id and fm.user_id = u.id
  left join public._admin_user_facts() uf on uf.user_id = u.id
  order by greatest(u.last_sign_in_at, uf.last_event_at) desc nulls last, u.created_at desc;
$$;

-- ---------------------------------------------------------------------------
-- admin_funnel(p_from, p_to): how far people who signed up in the range got through setup.
-- Both null = everyone. Steps are cumulative ("got at least this far"), except that the
-- returning step counts anyone active on 2+ different days, or who signed in on a later day.
-- ---------------------------------------------------------------------------
create or replace function public.admin_funnel(p_from date, p_to date)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  with
  cohort as (
    select u.id, u.created_at, u.email_confirmed_at, u.last_sign_in_at
    from auth.users u
    where (p_from is null or u.created_at >= (p_from::timestamp at time zone 'utc'))
      and (p_to   is null or u.created_at <  ((p_to + 1)::timestamp at time zone 'utc'))
  ),
  facts as (
    select c.id,
           c.email_confirmed_at is not null                         as confirmed,
           p.user_id is not null                                    as onboarded,
           p.storage_mode                                           as storage_mode,
           (p.storage_mode = 'cloud' and p.current_firm_id is not null) as has_firm,
           uf.has_client, uf.has_case, uf.has_ai,
           (uf.days_active_total >= 2
             or (c.last_sign_in_at at time zone 'utc')::date > (c.created_at at time zone 'utc')::date) as returned
    from cohort c
    left join public.profiles p on p.user_id = c.id
    left join public._admin_user_facts() uf on uf.user_id = c.id
  )
  select jsonb_build_object(
    'from', p_from,
    'to', p_to,
    'steps', jsonb_build_array(
      jsonb_build_object('key', 'signed_up',  'label', 'Signed up',               'count', (select count(*) from facts)),
      jsonb_build_object('key', 'confirmed',  'label', 'Confirmed their email',   'count', (select count(*) from facts where confirmed)),
      jsonb_build_object('key', 'onboarded',  'label', 'Chose where to store data','count', (select count(*) from facts where onboarded)),
      jsonb_build_object('key', 'client',     'label', 'Added a client',          'count', (select count(*) from facts where has_client)),
      jsonb_build_object('key', 'case',       'label', 'Opened a case',           'count', (select count(*) from facts where has_case)),
      jsonb_build_object('key', 'ai',         'label', 'Used an AI feature',      'count', (select count(*) from facts where has_ai)),
      jsonb_build_object('key', 'returned',   'label', 'Came back another day',   'count', (select count(*) from facts where returned))
    ),
    'storage', jsonb_build_object(
      'local',          (select count(*) from facts where storage_mode = 'local'),
      'cloud',          (select count(*) from facts where storage_mode = 'cloud'),
      'cloud_with_firm',(select count(*) from facts where has_firm)
    )
  );
$$;

-- ---------------------------------------------------------------------------
-- admin_activity(p_limit, p_before, p_kind, p_id): the activity feed, newest first.
-- Ledger events only (event type, feature, page, success, cost), with who and which account.
-- Optional account filter (p_kind 'firm' | 'user', p_id). Keyset paging on occurred_at.
-- ---------------------------------------------------------------------------
create or replace function public.admin_activity(p_limit integer, p_before timestamptz, p_kind text, p_id uuid)
returns table (
  event_id     text,
  occurred_at  timestamptz,
  type         text,
  feature      text,
  page         text,
  ok           boolean,
  cost_usd     numeric,
  storage_mode text,
  user_id      uuid,
  user_email   text,
  user_name    text,
  account_kind text,
  account_id   uuid,
  firm_name    text
)
language sql
stable
security definer
set search_path = ''
as $$
  select e.event_id,
         e.occurred_at,
         e.type,
         e.feature,
         e.metadata ->> 'page',
         e.ok,
         e.cost_usd,
         e.storage_mode,
         e.user_id,
         u.email::text,
         nullif(trim(u.raw_user_meta_data ->> 'full_name'), ''),
         case when e.firm_id is null then 'user' else 'firm' end,
         coalesce(e.firm_id, e.user_id),
         f.name
  from public.platform_events e
  left join auth.users u   on u.id = e.user_id
  left join public.firms f on f.id = e.firm_id
  where (p_before is null or e.occurred_at < p_before)
    and (p_kind is null
         or (p_kind = 'firm' and e.firm_id = p_id)
         or (p_kind = 'user' and e.user_id = p_id and e.firm_id is null))
  order by e.occurred_at desc, e.event_id desc
  limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;

-- ---------------------------------------------------------------------------
-- admin_engagement(p_from, p_to): daily active people, and what they used.
-- pages: page_viewed counts. features: ai_call counts by feature. Inclusive UTC range,
-- at most 366 days.
-- ---------------------------------------------------------------------------
create or replace function public.admin_engagement(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_start timestamptz;
  v_end   timestamptz;
  v_result jsonb;
begin
  if p_from is null or p_to is null or p_from > p_to or p_to - p_from > 366 then
    raise exception 'Invalid range' using errcode = '22023';
  end if;
  v_start := p_from::timestamp at time zone 'utc';
  v_end   := (p_to + 1)::timestamp at time zone 'utc';

  with
  ev as (
    select e.* from public.platform_events e
    where e.occurred_at >= v_start and e.occurred_at < v_end
  ),
  days as (
    select d::date as day from generate_series(p_from, p_to, interval '1 day') d
  ),
  daily as (
    select d.day,
           count(distinct ev.user_id) as active_people,
           count(ev.event_id)         as events
    from days d
    left join ev on (ev.occurred_at at time zone 'utc')::date = d.day
    group by d.day
  ),
  pages as (
    select coalesce(ev.metadata ->> 'page', 'unknown') as page,
           count(*)                                    as views,
           count(distinct ev.user_id)                  as people
    from ev where ev.type = 'page_viewed'
    group by 1
  ),
  features as (
    select coalesce(ev.feature, 'unknown')  as feature,
           count(*)                         as calls,
           count(distinct ev.user_id)       as people
    from ev where ev.type = 'ai_call'
    group by 1
  ),
  actions as (
    select ev.type, count(*) as n, count(distinct ev.user_id) as people
    from ev where ev.type in ('case_opened', 'case_closed', 'client_created', 'storage_mode_set')
    group by 1
  )
  select jsonb_build_object(
    'from', p_from,
    'to', p_to,
    'active_people', (select count(distinct ev.user_id) from ev),
    'daily',    (select coalesce(jsonb_agg(jsonb_build_object('day', day, 'active_people', active_people, 'events', events) order by day), '[]'::jsonb) from daily),
    'pages',    (select coalesce(jsonb_agg(jsonb_build_object('page', page, 'views', views, 'people', people) order by views desc), '[]'::jsonb) from pages),
    'features', (select coalesce(jsonb_agg(jsonb_build_object('feature', feature, 'calls', calls, 'people', people) order by calls desc), '[]'::jsonb) from features),
    'actions',  (select coalesce(jsonb_agg(jsonb_build_object('type', type, 'count', n, 'people', people) order by n desc), '[]'::jsonb) from actions)
  ) into v_result;
  return v_result;
end;
$$;

-- ---------------------------------------------------------------------------
-- admin_accounts(p_month): replaced to add who the account belongs to.
-- Solo ('user') accounts now also include every signed-up user with no firm, even with no
-- events yet, so a new sign-up shows up straight away.
-- ---------------------------------------------------------------------------
drop function if exists public.admin_accounts(date);
create function public.admin_accounts(p_month date)
returns table (
  account_kind      text,
  account_id        uuid,
  firm_name         text,
  holder_name       text,
  holder_email      text,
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
    select 'firm'::text as account_kind, f.id as account_id, f.name as firm_name,
           f.created_by as holder_id
    from public.firms f
  ),
  -- Solo: anyone with no-firm events, plus anyone with no active firm membership.
  user_accounts as (
    select 'user'::text as account_kind, u.id as account_id, null::text as firm_name, u.id as holder_id
    from auth.users u
    where exists (select 1 from public.platform_events e where e.user_id = u.id and e.firm_id is null)
       or not exists (select 1 from public.firm_members fm where fm.user_id = u.id and fm.status = 'active')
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
         nullif(trim(hu.raw_user_meta_data ->> 'full_name'), ''),
         hu.email::text,
         coalesce(m.storage_mode,
                  case when a.account_kind = 'firm' then 'cloud'
                       else coalesce(ulm.storage_mode, p.storage_mode) end),
         case when a.account_kind = 'firm' then coalesce(mc.n, 0) end,
         coalesce(m.cases_opened, 0),
         coalesce(m.active_users, 0),
         coalesce(m.ai_calls, 0),
         coalesce(m.ai_failures, 0),
         coalesce(m.ai_cost_usd, 0),
         coalesce(m.ai_calls_unpriced, 0),
         coalesce(ls.last_active, case when a.account_kind = 'user' then hu.last_sign_in_at end)
  from accounts a
  left join m                  on m.account_kind = a.account_kind and m.account_id = a.account_id
  left join last_seen ls       on ls.account_kind = a.account_kind and ls.account_id = a.account_id
  left join user_last_mode ulm on a.account_kind = 'user' and ulm.user_id = a.account_id
  left join member_counts mc   on a.account_kind = 'firm' and mc.firm_id = a.account_id
  left join auth.users hu      on hu.id = a.holder_id
  left join public.profiles p  on a.account_kind = 'user' and p.user_id = a.account_id
  order by coalesce(m.ai_cost_usd, 0) desc, ls.last_active desc nulls last;
$$;

-- ---------------------------------------------------------------------------
-- admin_account_detail(p_kind, p_id): replaced to add the account's people, and to find a
-- solo account by its auth user (it used to need a no-firm ledger event to exist).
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
  v_people jsonb;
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
    select true into v_exists from auth.users u where u.id = p_id;
  end if;

  if v_exists is not true then
    return null;
  end if;

  -- The account's people: a firm's members (any status), or the solo user.
  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', u.id,
           'email', u.email,
           'full_name', nullif(trim(u.raw_user_meta_data ->> 'full_name'), ''),
           'role', x.role,
           'status', x.status,
           'signed_up_at', u.created_at,
           'last_sign_in_at', u.last_sign_in_at
         ) order by x.sort_key, u.created_at), '[]'::jsonb)
    into v_people
  from (
    select fm.user_id, fm.role, fm.status,
           case fm.role when 'owner' then 0 when 'admin' then 1 else 2 end as sort_key
    from public.firm_members fm
    where p_kind = 'firm' and fm.firm_id = p_id
    union all
    select p_id, null::text, null::text, 0
    where p_kind = 'user'
  ) x
  join auth.users u on u.id = x.user_id;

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
    select jsonb_build_object('reported_at', e.occurred_at, 'counts', e.metadata -> 'counts')
      into v_self_reported
    from public.platform_events e
    where e.user_id = p_id and e.firm_id is null and e.type = 'app_opened'
      and e.metadata ? 'counts'
    order by e.occurred_at desc
    limit 1;
  end if;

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
    'people', v_people,
    'monthly', v_monthly,
    'ai_by_feature_30d', v_by_feature,
    'latest_snapshot', v_snapshot,
    'self_reported', v_self_reported,
    'ai_turns_30d', v_turns
  );
end;
$$;

-- Service role only.
revoke all on function public._admin_user_facts() from public, anon, authenticated;
revoke all on function public.admin_people() from public, anon, authenticated;
revoke all on function public.admin_funnel(date, date) from public, anon, authenticated;
revoke all on function public.admin_activity(integer, timestamptz, text, uuid) from public, anon, authenticated;
revoke all on function public.admin_engagement(date, date) from public, anon, authenticated;
revoke all on function public.admin_accounts(date) from public, anon, authenticated;
revoke all on function public.admin_account_detail(text, uuid) from public, anon, authenticated;
grant execute on function public._admin_user_facts() to service_role;
grant execute on function public.admin_people() to service_role;
grant execute on function public.admin_funnel(date, date) to service_role;
grant execute on function public.admin_activity(integer, timestamptz, text, uuid) to service_role;
grant execute on function public.admin_engagement(date, date) to service_role;
grant execute on function public.admin_accounts(date) to service_role;
grant execute on function public.admin_account_detail(text, uuid) to service_role;
