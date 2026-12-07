-- Platform usage ledger (Usage tracking U.2, docs/plans/usage-tracking-and-ai-costs.md).
--
-- One row per usage event (an AI call, an app event), written ONLY by the
-- root-level api/ functions with the service role (api/_lib/ledger.ts). The
-- browser never reads or writes this table: RLS is enabled with no policies,
-- and anon/authenticated have every privilege revoked, so only the service
-- role (which bypasses RLS) can touch it.
--
-- No client details, ever: events carry ids, counts, token numbers and enum
-- values only. api/_lib/ledger.ts strips `metadata` to a per-type allow-list
-- before inserting.
--
-- firm_id is `on delete set null` so deleting a firm doesn't erase cost
-- history. Retention is decided by Legal 6; until then rows are kept.
--
-- Apply before deploying any api/ function that writes to it (U.3 onwards).

create table if not exists public.platform_events (
  event_id        text primary key,            -- client- or server-generated, idempotency key
  occurred_at     timestamptz not null default now(),
  user_id         uuid not null references auth.users(id) on delete cascade,
  firm_id         uuid references public.firms(id) on delete set null,  -- null in local mode
  storage_mode    text not null check (storage_mode in ('local', 'cloud')),
  type            text not null,               -- ai_call | app_opened | case_opened | case_closed | client_created | storage_mode_set
  feature         text,                        -- ai_call: 'edie' | 'eligibility' | 'task_plan' | 'task_additions' | 'passport_scan'
  model           text,                        -- the model that actually answered
  input_tokens    integer,
  cached_tokens   integer,
  output_tokens   integer,
  thinking_tokens integer,
  cost_usd        numeric(12,6),
  pricing_version text,
  ok              boolean,                     -- ai_call: did the call succeed
  metadata        jsonb not null default '{}'  -- allow-listed keys only (ids, counts, enums)
);

create index if not exists platform_events_firm_occurred_idx on public.platform_events (firm_id, occurred_at);
create index if not exists platform_events_user_occurred_idx on public.platform_events (user_id, occurred_at);
create index if not exists platform_events_type_occurred_idx on public.platform_events (type, occurred_at);

alter table public.platform_events enable row level security;  -- no policies: service role only

revoke all on table public.platform_events from anon, authenticated;
