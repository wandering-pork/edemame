-- AI limits (Edie guardrails E2, docs/plans/edie-guardrails.md).
--
-- `ai_turns` is the LIMITER: one row per AI request, written by
-- ai_begin_turn() before the model is called and completed by
-- ai_finish_turn() afterwards. It decides whether a request may go ahead
-- (per-user hourly/daily limits per endpoint, the firm's daily token budget)
-- and backs the "AI usage" block in Settings -> Usage.
--
-- It is NOT the cost ledger. `platform_events` (20261207000000, written by
-- api/_lib/ledger.ts with the service role) stays the source of truth for
-- cost and admin reporting. The two record the same requests for different
-- jobs; nothing reads cost from here.
--
-- Both RPCs are called from api/ (api/_lib/aiLimits.ts) WITH THE USER'S OWN
-- ACCESS TOKEN, never the service role, so auth.uid() is the real caller.
-- A user calling them directly can only ever spend their own allowance.
--
-- The limit numbers live HERE (the `ai_limits` table), not in the request:
-- passing them in as arguments would let anyone call the RPC with their own
-- token and pick their own limits. api/_lib/aiLimits.ts mirrors the numbers
-- for messages, docs and tests only. To tune a limit, update its row (no
-- deploy needed); a missing row means "no limit" for that check.
--
-- Apply BEFORE deploying the api/ code that calls ai_begin_turn (although
-- that code fails open with a console.error if the function is missing, so
-- AI features keep working, unlimited, until it's applied).

-- ---------------------------------------------------------------------------
-- 1. Limits (single source of truth)
-- ---------------------------------------------------------------------------
create table if not exists public.ai_limits (
  name  text primary key,   -- '<endpoint>.per_hour' | '<endpoint>.per_day' | 'firm.tokens_per_day'
  value bigint not null check (value >= 0)
);

alter table public.ai_limits enable row level security;  -- no policies: read by the definer functions only
revoke all on table public.ai_limits from anon, authenticated;

insert into public.ai_limits (name, value) values
  ('edie.per_hour', 40),
  ('edie.per_day', 200),
  ('eligibility.per_hour', 20),
  ('eligibility.per_day', 60),
  ('task_plan.per_hour', 20),
  ('task_plan.per_day', 100),
  ('passport_scan.per_hour', 20),
  ('passport_scan.per_day', 100),
  ('firm.tokens_per_day', 2000000)
on conflict (name) do nothing;

-- ---------------------------------------------------------------------------
-- 2. ai_turns
-- ---------------------------------------------------------------------------
create table if not exists public.ai_turns (
  id                uuid primary key default gen_random_uuid(),
  user_id           uuid not null references auth.users(id) on delete cascade,
  firm_id           uuid references public.firms(id) on delete set null,  -- null in Local mode
  endpoint          text not null check (endpoint in ('edie', 'eligibility', 'task_plan', 'passport_scan')),
  created_at        timestamptz not null default now(),
  finished_at       timestamptz,
  prompt_tokens     integer not null default 0 check (prompt_tokens >= 0),
  candidates_tokens integer not null default 0 check (candidates_tokens >= 0),
  -- null while the request is in flight. A row that never finishes (the
  -- function crashed) keeps counting toward the turn limit, so a crash can't
  -- be used to get free turns.
  outcome           text check (outcome in (
                      'answered', 'refused_scope', 'refused_limit', 'scope_check_failed', 'error', 'stopped'
                    )),
  -- Proof that the finisher is the request that began the turn. Returned only
  -- by ai_begin_turn() to the api/ function, and not readable through the
  -- table (see the column grants below), so a user can't read their own
  -- in-flight row and finish it early with 0 tokens to dodge the firm budget.
  finish_key        uuid not null default gen_random_uuid()
);

create index if not exists ai_turns_user_endpoint_created_idx on public.ai_turns (user_id, endpoint, created_at);
create index if not exists ai_turns_firm_created_idx on public.ai_turns (firm_id, created_at) where firm_id is not null;

alter table public.ai_turns enable row level security;

-- Reads only; no insert/update/delete policies, so clients can't write rows.
create policy "users read own ai turns" on public.ai_turns
  for select to authenticated using (user_id = (select auth.uid()));

create policy "owners and admins read firm ai turns" on public.ai_turns
  for select to authenticated using (firm_id is not null and has_firm_role(firm_id, array['owner', 'admin']));

revoke all on table public.ai_turns from anon, authenticated;
-- Every column except finish_key.
grant select (id, user_id, firm_id, endpoint, created_at, finished_at, prompt_tokens, candidates_tokens, outcome)
  on public.ai_turns to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Helper: the firm an AI request counts against
-- ---------------------------------------------------------------------------
-- Cloud mode only: profiles.current_firm_id when storage_mode = 'cloud' and
-- the caller is still an active member. Null in Local mode (limited per user
-- only), or for a cloud user with no firm.
create or replace function public._ai_caller_firm()
returns uuid
language sql stable security definer
set search_path = public
as $$
  select p.current_firm_id
  from profiles p
  where p.user_id = (select auth.uid())
    and p.storage_mode = 'cloud'
    and p.current_firm_id is not null
    and is_firm_member(p.current_firm_id);
$$;

revoke all on function public._ai_caller_firm() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 4. ai_begin_turn(endpoint)
-- ---------------------------------------------------------------------------
-- Returns { allowed, reason, retry_after_seconds, turn_id, finish_key }.
-- reason: null when allowed, else 'hour_limit' | 'day_limit' | 'firm_budget'
-- (E3 adds 'cooldown').
--
-- Serialisation: the whole check-then-insert runs in one transaction (one
-- PostgREST RPC call) under pg_advisory_xact_lock keyed on the caller. Row
-- locks (select ... for update on the caller's recent rows) would NOT be
-- enough: when the caller has no rows in the window yet there is nothing to
-- lock, and under READ COMMITTED a concurrent transaction's freshly inserted
-- row isn't locked or counted either, so two requests at the limit could
-- both pass. The advisory lock makes every ai_begin_turn() for the same user
-- wait for the previous one to commit, so the second one sees the first's
-- placeholder row. It's released automatically at commit/rollback. A hash
-- collision between two users only makes them wait for each other briefly.
--
-- The firm budget is NOT serialised across a firm's members, and in-flight
-- rows count 0 tokens until they finish, so a firm can overshoot its budget
-- by the requests already in flight when it's reached. That's accepted: the
-- budget is a cost guard, not an exact meter.
--
-- Windows are rolling (the last 60 minutes / the last 24 hours), not
-- calendar hours or days.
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

  -- -------------------------------------------------------------------------
  -- E3 HOOK (not built yet): refusal cooldown. 5 rows with
  -- outcome = 'refused_scope' for this user in the last hour -> refuse with
  -- reason 'cooldown' and retry_after_seconds until 15 minutes after the
  -- fifth refusal. It belongs here: after the lock, before the per-endpoint
  -- limits, so probing the scope guard can't slip past it concurrently.
  -- -------------------------------------------------------------------------

  -- Per-user hourly limit for this endpoint. Every turn counts (in-flight,
  -- answered, refused by scope, errored, stopped) except limit refusals.
  if v_per_hour is not null then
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
-- 5. ai_finish_turn(turn_id, finish_key, prompt_tokens, candidates_tokens, outcome)
-- ---------------------------------------------------------------------------
-- Completes the caller's own in-flight turn, once. Returns true if a row was
-- updated (false: not theirs, wrong key, or already finished).
create or replace function public.ai_finish_turn(
  turn_id uuid,
  finish_key uuid,
  prompt_tokens integer,
  candidates_tokens integer,
  outcome text
)
returns boolean
language plpgsql
volatile
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_updated integer;
begin
  if v_uid is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  if outcome is null or outcome not in ('answered', 'refused_scope', 'scope_check_failed', 'error', 'stopped') then
    raise exception 'Unknown AI turn outcome: %', outcome using errcode = '22023';
  end if;

  update ai_turns t
  set prompt_tokens     = greatest(0, coalesce(ai_finish_turn.prompt_tokens, 0)),
      candidates_tokens = greatest(0, coalesce(ai_finish_turn.candidates_tokens, 0)),
      outcome           = ai_finish_turn.outcome,
      finished_at       = now()
  where t.id = ai_finish_turn.turn_id
    and t.finish_key = ai_finish_turn.finish_key
    and t.user_id = v_uid
    and t.outcome is null;
  get diagnostics v_updated = row_count;
  return v_updated > 0;
end;
$$;

revoke all on function public.ai_finish_turn(uuid, uuid, integer, integer, text) from public, anon;
grant execute on function public.ai_finish_turn(uuid, uuid, integer, integer, text) to authenticated;

-- ---------------------------------------------------------------------------
-- 6. ai_usage_summary(): totals for Settings -> Usage (last 30 days)
-- ---------------------------------------------------------------------------
-- Totals only, never rows. Owners/admins in Cloud mode get their current
-- firm's totals (scope 'firm'); everyone else, including Local mode, gets
-- their own (scope 'user'). One row per endpoint that has any turns.
create or replace function public.ai_usage_summary()
returns table (
  scope text,
  endpoint text,
  turns bigint,
  prompt_tokens bigint,
  candidates_tokens bigint,
  limit_hits bigint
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
    count(*) filter (where t.outcome = 'refused_limit')
  from ai_turns t
  where t.created_at > now() - interval '30 days'
    and (case when v_firm is not null then t.firm_id = v_firm else t.user_id = v_uid end)
  group by t.endpoint
  order by t.endpoint;
end;
$$;

revoke all on function public.ai_usage_summary() from public, anon;
grant execute on function public.ai_usage_summary() to authenticated;
