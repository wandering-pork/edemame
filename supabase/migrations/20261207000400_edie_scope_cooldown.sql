-- Edie refusal cooldown and scope visibility (Edie guardrails E3,
-- docs/plans/edie-guardrails.md, "Layer 3" and "Visibility").
--
-- Depends on 20261207000300_ai_turns.sql (ai_limits, ai_turns,
-- ai_begin_turn, ai_usage_summary). Apply it after that one, and before
-- deploying the api/ code that sends Edie's topic check (it works without
-- this migration, just with no cooldown, and Settings' AI usage keeps
-- working: it reads the new columns only when they're there).
--
-- 1. Two new ai_limits rows: 5 scope refusals in an hour -> 15 minutes'
--    cooldown. Tune them like any other limit (update the row, no deploy);
--    delete either row to switch the cooldown off.
-- 2. ai_begin_turn(endpoint): recreated EXACTLY as in 20261207000300 plus
--    the cooldown at its marked E3 hook (and the hourly check now skips when
--    an earlier check already refused). Same signature, so existing grants
--    stay; they're re-stated below anyway.
-- 3. ai_usage_summary(): two more columns, scope_refusals and
--    scope_check_failures. A return-type change needs drop + create.
--
-- Refused messages still count as turns (they used a turn slot: the topic
-- check is a model call), exactly as 20261207000300 already counts every
-- outcome except 'refused_limit'. A cooldown refusal is recorded as a
-- 'refused_limit' row (shown as a limit hit), like the other limits.

-- ---------------------------------------------------------------------------
-- 1. Limits
-- ---------------------------------------------------------------------------
insert into public.ai_limits (name, value) values
  ('edie.scope_refusals_per_hour', 5),
  ('edie.scope_cooldown_minutes', 15)
on conflict (name) do nothing;

-- ---------------------------------------------------------------------------
-- 2. ai_begin_turn(endpoint), with the refusal cooldown
-- ---------------------------------------------------------------------------
-- Returns { allowed, reason, retry_after_seconds, turn_id, finish_key }.
-- reason: null when allowed, else 'cooldown' | 'hour_limit' | 'day_limit' |
-- 'firm_budget'. See 20261207000300 for the serialisation and window notes.
create or replace function public.ai_begin_turn(endpoint text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_endpoint text := endpoint;
  v_firm uuid;
  v_per_hour bigint;
  v_per_day bigint;
  v_firm_budget bigint;
  v_scope_max bigint;
  v_cooldown_minutes bigint;
  v_latest timestamptz;
  v_count bigint;
  v_tokens bigint;
  v_oldest timestamptz;
  v_reason text;
  v_retry integer;
  v_turn_id uuid;
  v_finish_key uuid;
begin
  if v_uid is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  if v_endpoint is null or v_endpoint not in ('edie', 'eligibility', 'task_plan', 'passport_scan') then
    raise exception 'Unknown AI endpoint: %', v_endpoint using errcode = '22023';
  end if;

  -- One begin at a time per user (see the comment above).
  perform pg_advisory_xact_lock(hashtext('ai_turns'), hashtext(v_uid::text));

  v_firm := _ai_caller_firm();

  select value into v_per_hour from ai_limits where name = v_endpoint || '.per_hour';
  select value into v_per_day from ai_limits where name = v_endpoint || '.per_day';
  select value into v_firm_budget from ai_limits where name = 'firm.tokens_per_day';
  select value into v_scope_max from ai_limits where name = 'edie.scope_refusals_per_hour';
  select value into v_cooldown_minutes from ai_limits where name = 'edie.scope_cooldown_minutes';

  -- -------------------------------------------------------------------------
  -- E3: refusal cooldown (Edie only). edie.scope_refusals_per_hour (5) rows
  -- with outcome = 'refused_scope' for this user in the last hour -> refuse
  -- with reason 'cooldown' until edie.scope_cooldown_minutes (15) after the
  -- most recent one. Here: after the lock, before the per-endpoint limits.
  -- Either ai_limits row missing -> no cooldown. 'scope_check_failed' rows
  -- (the topic check itself couldn't run) never count toward it.
  --
  -- Keyed on the latest refusal, so once a cooldown ends, one more refusal
  -- within the same hour starts another: probing the guard keeps costing.
  -- outcome is written when a turn finishes, so a refusal still in flight
  -- isn't counted yet; a burst of concurrent probes can overshoot by those.
  -- -------------------------------------------------------------------------
  if v_endpoint = 'edie' and v_scope_max is not null and v_cooldown_minutes is not null then
    select count(*), max(t.created_at) into v_count, v_latest
    from ai_turns t
    where t.user_id = v_uid and t.endpoint = 'edie'
      and t.outcome = 'refused_scope'
      and t.created_at > now() - interval '1 hour';
    if v_count >= v_scope_max and v_latest is not null
       and v_latest + make_interval(mins => v_cooldown_minutes::integer) > now() then
      v_reason := 'cooldown';
      v_retry := greatest(1, ceil(extract(epoch from (v_latest + make_interval(mins => v_cooldown_minutes::integer) - now())))::integer);
    end if;
  end if;

  -- Per-user hourly limit for this endpoint. Every turn counts (in-flight,
  -- answered, refused by scope, errored, stopped) except limit refusals.
  if v_reason is null and v_per_hour is not null then
    select count(*) into v_count
    from ai_turns t
    where t.user_id = v_uid and t.endpoint = v_endpoint
      and t.created_at > now() - interval '1 hour'
      and t.outcome is distinct from 'refused_limit';
    if v_count >= v_per_hour then
      -- The turn whose ageing-out brings the count back under the limit.
      select t.created_at into v_oldest
      from ai_turns t
      where t.user_id = v_uid and t.endpoint = v_endpoint
        and t.created_at > now() - interval '1 hour'
        and t.outcome is distinct from 'refused_limit'
      order by t.created_at asc
      offset (v_count - v_per_hour) limit 1;
      v_reason := 'hour_limit';
      v_retry := greatest(1, ceil(extract(epoch from (v_oldest + interval '1 hour' - now())))::integer);
    end if;
  end if;

  -- Per-user daily limit for this endpoint.
  if v_reason is null and v_per_day is not null then
    select count(*) into v_count
    from ai_turns t
    where t.user_id = v_uid and t.endpoint = v_endpoint
      and t.created_at > now() - interval '24 hours'
      and t.outcome is distinct from 'refused_limit';
    if v_count >= v_per_day then
      select t.created_at into v_oldest
      from ai_turns t
      where t.user_id = v_uid and t.endpoint = v_endpoint
        and t.created_at > now() - interval '24 hours'
        and t.outcome is distinct from 'refused_limit'
      order by t.created_at asc
      offset (v_count - v_per_day) limit 1;
      v_reason := 'day_limit';
      v_retry := greatest(1, ceil(extract(epoch from (v_oldest + interval '24 hours' - now())))::integer);
    end if;
  end if;

  -- The firm's daily token budget, across every endpoint (Cloud only).
  if v_reason is null and v_firm is not null and v_firm_budget is not null then
    select coalesce(sum(t.prompt_tokens + t.candidates_tokens), 0), min(t.created_at)
      into v_tokens, v_oldest
    from ai_turns t
    where t.firm_id = v_firm and t.created_at > now() - interval '24 hours';
    if v_tokens >= v_firm_budget then
      v_reason := 'firm_budget';
      -- An estimate: when the oldest counted turn ages out. Tokens free up
      -- gradually, so this may be early; the next attempt re-checks.
      v_retry := greatest(60, ceil(extract(epoch from (v_oldest + interval '24 hours' - now())))::integer);
    end if;
  end if;

  if v_reason is not null then
    -- Record the refusal for visibility (Settings -> Usage "limit hits"), at
    -- most one per user per endpoint per minute, so hammering a limit can't
    -- turn into unbounded writes. Refusal rows never count toward a limit.
    if not exists (
      select 1 from ai_turns t
      where t.user_id = v_uid and t.endpoint = v_endpoint and t.outcome = 'refused_limit'
        and t.created_at > now() - interval '1 minute'
    ) then
      insert into ai_turns (user_id, firm_id, endpoint, outcome, finished_at)
      values (v_uid, v_firm, v_endpoint, 'refused_limit', now());
    end if;
    return jsonb_build_object(
      'allowed', false, 'reason', v_reason, 'retry_after_seconds', v_retry,
      'turn_id', null, 'finish_key', null
    );
  end if;

  insert into ai_turns (user_id, firm_id, endpoint)
  values (v_uid, v_firm, v_endpoint)
  returning id, finish_key into v_turn_id, v_finish_key;

  return jsonb_build_object(
    'allowed', true, 'reason', null, 'retry_after_seconds', null,
    'turn_id', v_turn_id, 'finish_key', v_finish_key
  );
end;
$$;

revoke all on function public.ai_begin_turn(text) from public, anon;
grant execute on function public.ai_begin_turn(text) to authenticated;

-- ---------------------------------------------------------------------------
-- 3. ai_usage_summary(): with scope refusals and check failures
-- ---------------------------------------------------------------------------
-- Same rules as before (totals only, never rows; firm totals for owners/
-- admins in Cloud mode, otherwise the caller's own), plus:
--   scope_refusals        turns Edie's topic check refused ('refused_scope')
--   scope_check_failures  turns where the check itself couldn't run
--                         ('scope_check_failed': keyword refusal or a
--                         limited answer)
-- Both are already included in `turns`.
drop function if exists public.ai_usage_summary();

create function public.ai_usage_summary()
returns table (
  scope text,
  endpoint text,
  turns bigint,
  prompt_tokens bigint,
  candidates_tokens bigint,
  limit_hits bigint,
  scope_refusals bigint,
  scope_check_failures bigint
)
language plpgsql
stable
security definer
set search_path = public
as $$
#variable_conflict use_column
declare
  v_uid uuid := auth.uid();
  v_firm uuid;
begin
  if v_uid is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;

  v_firm := _ai_caller_firm();
  if v_firm is not null and not has_firm_role(v_firm, array['owner', 'admin']) then
    v_firm := null;
  end if;

  return query
  select
    case when v_firm is not null then 'firm' else 'user' end,
    t.endpoint,
    count(*) filter (where t.outcome is distinct from 'refused_limit'),
    coalesce(sum(t.prompt_tokens), 0)::bigint,
    coalesce(sum(t.candidates_tokens), 0)::bigint,
    count(*) filter (where t.outcome = 'refused_limit'),
    count(*) filter (where t.outcome = 'refused_scope'),
    count(*) filter (where t.outcome = 'scope_check_failed')
  from ai_turns t
  where t.created_at > now() - interval '30 days'
    and (case when v_firm is not null then t.firm_id = v_firm else t.user_id = v_uid end)
  group by t.endpoint
  order by t.endpoint;
end;
$$;

revoke all on function public.ai_usage_summary() from public, anon;
grant execute on function public.ai_usage_summary() to authenticated;
