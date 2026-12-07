-- Fixes from the PR #103 code review (admin console).
--
-- Apply AFTER 20261209000000_admin_activity_and_privacy.sql, and before deploying the frontend
-- and api/ code that sends `before_id` to /api/admin/activity or calls admin_login_attempt.
-- The api/ code fails open on the login limiter (a missing function just means no limit).
--
-- 1. admin_activity pages on (occurred_at, event_id), so events sharing a timestamp at a page
--    boundary aren't skipped. Its signature gains p_before_id, so the old one is dropped.
-- 2. _admin_user_facts reads the legacy usage_events.created_at (text) through a cast that
--    returns null instead of raising, so one malformed row can't break People or the funnel.
-- 3. A limit on admin sign-in attempts: 10 per IP and 50 overall per 15 minutes. Attempts are
--    recorded BEFORE the password is checked, so a burst of parallel guesses is counted too.
--    The IP is stored as a sha256 hash, and rows are kept for a day.

-- ---------------------------------------------------------------------------
-- 1. Activity feed keyset paging
-- ---------------------------------------------------------------------------
drop function if exists public.admin_activity(integer, timestamptz, text, uuid);
create function public.admin_activity(p_limit integer, p_before timestamptz, p_before_id text, p_kind text, p_id uuid)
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
  where (p_before is null
         or (p_before_id is null and e.occurred_at < p_before)
         or (p_before_id is not null and (e.occurred_at, e.event_id) < (p_before, p_before_id)))
    and (p_kind is null
         or (p_kind = 'firm' and e.firm_id = p_id)
         or (p_kind = 'user' and e.user_id = p_id and e.firm_id is null))
  order by e.occurred_at desc, e.event_id desc
  limit least(greatest(coalesce(p_limit, 50), 1), 200);
$$;

-- ---------------------------------------------------------------------------
-- 2. Safe cast for legacy text timestamps
-- ---------------------------------------------------------------------------
create or replace function public._admin_try_timestamptz(p_value text)
returns timestamptz
language plpgsql
stable
set search_path = ''
as $$
begin
  if p_value is null or p_value !~ '^\d{4}-\d{2}-\d{2}' then
    return null;
  end if;
  return p_value::timestamptz;
exception when others then
  return null;
end;
$$;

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
  legacy as (
    select ue.user_id,
           case ue.type when 'case_created' then 'case_opened'
                        when 'eligibility_check' then 'ai_call'
                        else ue.type end as type,
           public._admin_try_timestamptz(ue.created_at) as occurred_at
    from public.usage_events ue
  ),
  ev as (
    select e.user_id, e.type, e.occurred_at from public.platform_events e
    union all
    select l.user_id, l.type, l.occurred_at from legacy l where l.occurred_at is not null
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
-- 3. Admin sign-in attempt limit
-- ---------------------------------------------------------------------------
create table if not exists public.admin_login_attempts (
  id           bigint generated always as identity primary key,
  ip_hash      text not null,
  attempted_at timestamptz not null default now()
);
create index if not exists admin_login_attempts_ip_idx on public.admin_login_attempts (ip_hash, attempted_at);
create index if not exists admin_login_attempts_at_idx on public.admin_login_attempts (attempted_at);
alter table public.admin_login_attempts enable row level security;
revoke all on table public.admin_login_attempts from public, anon, authenticated;

comment on table public.admin_login_attempts is
  'Admin console sign-in attempts (api/_lib/admin/login.ts), for the attempt limit. Service role only, kept 1 day. ip_hash is sha256 of the caller IP.';

-- Records an attempt and says whether it's allowed. Called before the password is checked.
create or replace function public.admin_login_attempt(p_ip_hash text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id bigint;
  v_ip integer;
  v_all integer;
begin
  delete from public.admin_login_attempts where attempted_at < now() - interval '1 day';
  insert into public.admin_login_attempts (ip_hash) values (coalesce(p_ip_hash, 'unknown')) returning id into v_id;
  select count(*) into v_ip from public.admin_login_attempts
    where ip_hash = coalesce(p_ip_hash, 'unknown') and attempted_at >= now() - interval '15 minutes';
  select count(*) into v_all from public.admin_login_attempts
    where attempted_at >= now() - interval '15 minutes';
  return jsonb_build_object('attempt_id', v_id, 'allowed', v_ip <= 10 and v_all <= 50);
end;
$$;

-- A successful sign-in doesn't count against the limit.
create or replace function public.admin_login_succeeded(p_attempt_id bigint)
returns void
language sql
security definer
set search_path = ''
as $$
  delete from public.admin_login_attempts where id = p_attempt_id;
$$;

-- Service role only.
revoke all on function public.admin_activity(integer, timestamptz, text, text, uuid) from public, anon, authenticated;
revoke all on function public._admin_try_timestamptz(text) from public, anon, authenticated;
revoke all on function public._admin_user_facts() from public, anon, authenticated;
revoke all on function public.admin_login_attempt(text) from public, anon, authenticated;
revoke all on function public.admin_login_succeeded(bigint) from public, anon, authenticated;
grant execute on function public.admin_activity(integer, timestamptz, text, text, uuid) to service_role;
grant execute on function public._admin_try_timestamptz(text) to service_role;
grant execute on function public._admin_user_facts() to service_role;
grant execute on function public.admin_login_attempt(text) to service_role;
grant execute on function public.admin_login_succeeded(bigint) to service_role;
