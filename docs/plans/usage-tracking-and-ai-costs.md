# Usage Tracking and AI Costs: Implementation Plan

Source: the "Usage, Plans and AI Costs" proposal (https://claude.ai/artifact/Syp6VHrhf9gHrYAqNbMewd,
`docs/plans/usage-billing-llm-brainstorm.html`, 6 Dec 2026), the team's draft tiers
(`case-usage-cost-calculator.html`, whose usage-tracker schema this plan adopts), and the Trello
**Legal Concerns** list. Written against `origin/main` @ `afb24a9`.

**Status:** U.1 to U.8 were built in PR #103 (U.8 is the test tool, `scripts/ai-eval/`), and tracking has
been on since 7 Dec 2026. The admin console from Phase C is built too (`admin-console.md`). Plans, prices
and payments aren't started.

**Goal.** Know what every account uses and what it costs us, without holding any client details,
so that plans and billing can be built on real numbers. Cut the AI bill before Google's
introductory Gemini price ends on **31 Dec 2026**. Leave the codebase ready to switch AI model
per feature once a quality test (and the lawyer, Legal 2) says which models we may use.

**Out of scope here (Phase C, after the business decisions on Trello):** plans and prices,
limit enforcement, the admin console site, Stripe. They're outlined at the end so Phase A/B
doesn't paint them into a corner.

| # | Work | Size (rough) | Migration | Depends on |
|---|------|--------------|-----------|------------|
| U.1 | Make Edie's user manual cacheable, and measure the cache | S · ½ day | No | — (ship before 31 Dec) |
| U.2 | Usage ledger table + server helper + real AI pricing | M · 1½ days | **Yes** | — |
| U.3 | Log every AI call to the ledger (all four endpoints) | S · 1 day | No | U.2 |
| U.4 | `api/track` for app events from both storage modes | M · 1½ days | No (uses U.2's table) | U.2, Legal 5 before launch flip |
| U.5 | Daily usage snapshots (cloud counts) via Vercel Cron | S · 1 day | **Yes** | U.2 |
| U.6 | Reporting views: the console's step 1 | S · ½ day | **Yes** | U.3–U.5 |
| U.7 | One shared AI layer; model chosen per feature | M · 2–3 days | No | U.3 |
| U.8 | Model quality test (Gemini Flash vs Claude Haiku 5.5 vs GPT-5.6 Luna) | M · 2 days + agent scoring | No | U.7 |

Each row is one PR, shipped in order except where noted: U.1 doesn't depend on anything and goes
first; U.4 and U.5 can be built in parallel after U.2.

**Migrations** follow the usual rule (CLAUDE.md "Production"): applied by hand in the Supabase SQL
editor *before* deploying the frontend or function that writes to them. Each PR adds its migration
to that list in CLAUDE.md.

---

## Ground rules (every PR)

1. **No client details in the ledger, ever.** Events carry ids, counts, token numbers and enum
   values only: never a client name, case title or description, document name, prompt, or answer.
   `api/_lib/ledger.ts` enforces this with an allow-list of metadata keys per event type; anything
   else is dropped (unit-tested).
2. **The server writes the ledger.** Only `api/` functions, using the service role
   (`api/_lib/firms.ts`'s `serviceRoleRest`). The browser never inserts ledger rows directly, and
   `authenticated` gets no policies on the ledger table. User, firm and storage mode are always
   looked up server-side from the verified session, never taken from the request body.
3. **Logging never breaks the feature.** A failed ledger write is `console.error`'d and swallowed;
   the AI answer or the app action still succeeds. Missing measurements are `null`, not zero.
4. **Idempotent.** Every event has a unique `event_id`; a retry with the same id is ignored
   (`on conflict do nothing`).
5. **Local mode stays local.** Local-storage users send counts and ids only; nothing from their
   folder. Their reports are informative, never authoritative (they can be absent, duplicated
   across devices, or altered).

---

## U.1 · Make Edie's user manual cacheable

**Why first:** Edie sends the user manual (capped at 60,000 characters, ~15k tokens) with every
message, and up to 4 times per message in the tool loop (`MAX_TOOL_TURNS`). It's most of our AI
spend. Gemini discounts input it has seen recently as a repeated *prefix* (implicit caching; cached
input is billed at roughly a tenth). Today's prompt defeats that: in `api/focus-chat.ts`'s
`buildSystemPrompt()`, the per-case `ACTIVE CASE CONTEXT` comes **before** the manual, and the
per-session issue-slot count (`remaining`) sits in the text after it, so the prefix differs between
cases and sessions.

**Change (`api/focus-chat.ts` only):**
- Build the system instruction as: fixed instructions → `USER MANUAL` → defect/feature-reporting
  rules with **no numbers in them**. This is byte-identical for every user and every turn.
- Move the variable parts (case context, "N of 3 issue slots remain") out of the system instruction
  into a short first `user` content block (`<context>…</context>`, marked as data, not
  instructions), ahead of the chat history.
- Log `usageMetadata` per turn (`promptTokenCount`, `cachedContentTokenCount`,
  `candidatesTokenCount`, `thoughtsTokenCount`) at info level, so the hit rate can be checked in
  Vercel logs before U.3 lands.

**Verify:** two Edie messages on different cases within a few minutes → the second shows
`cachedContentTokenCount` ≈ the manual's size. If implicit caching proves unreliable, follow-up:
explicit caching (create a `cachedContents` entry for the manual at deploy/first use, reuse by
name, refresh before its TTL), kept behind `GEMINI_EXPLICIT_CACHE=true`.

**Tests:** a unit test that the system instruction for two different cases/sessions is identical
(extract `buildSystemPrompt` inputs). Existing focus-chat behaviour unchanged.

**Docs:** none user-facing.

---

## U.2 · Usage ledger table, server helper, real pricing

**Migration `20261207000000_platform_usage_ledger.sql`:**

```sql
create table platform_events (
  event_id      text primary key,            -- client- or server-generated, idempotency key
  occurred_at   timestamptz not null default now(),
  user_id       uuid not null references auth.users(id) on delete cascade,
  firm_id       uuid references firms(id) on delete set null,  -- null in local mode
  storage_mode  text not null check (storage_mode in ('local','cloud')),
  type          text not null,               -- see event list below
  feature       text,                        -- ai_call: 'edie' | 'eligibility' | 'task_plan' | 'task_additions' | 'passport_scan'
  model         text,                        -- the model that actually answered
  input_tokens  integer, cached_tokens integer, output_tokens integer, thinking_tokens integer,
  cost_usd      numeric(12,6),
  pricing_version text,
  ok            boolean,                     -- ai_call: did the call succeed
  metadata      jsonb not null default '{}'  -- allow-listed keys only (ids, counts, enums)
);
create index on platform_events (firm_id, occurred_at);
create index on platform_events (user_id, occurred_at);
create index on platform_events (type, occurred_at);
alter table platform_events enable row level security;  -- no policies: service role only
```

`firm_id` uses `on delete set null` so deleting a firm doesn't erase cost history. Retention is
decided by Legal 6; until then rows are kept.

**`api/_lib/ledger.ts`:**
- `accountContext(userId)`: reads `profiles.storage_mode` and `current_firm_id` with the service
  role. Cached per function instance for 60 s.
- `recordEvent(evt)`: validates `type`, strips metadata to the allow-list for that type, inserts
  with `Prefer: resolution=ignore-duplicates`. Never throws.
- `ALLOWED_METADATA` per type, e.g. `case_opened: ['caseId','visaSubclass','templateId']`,
  `ai_call: ['caseId','attempts','fallbackUsed','turns','aborted']`.

**`api/_lib/aiPricing.ts`:** replace the zeroed placeholder with a table keyed by model id, each
entry `{ inputPerM, cachedInputPerM, outputPerM, version }`, and `estimateCostUsd(model, usage)`
that bills thinking tokens at the output rate. Initial rows: `gemini-3.8-flash` and
`gemini-3.6-flash` (check Google's page on the day; switch to the 1 Jan 2027 rates in a dated
entry). Unknown model → `cost_usd: null`, `pricing_version: null`, not zero.

**`api/_lib/gemini.ts`:** `callGemini`/`streamGemini` currently don't say which model answered
(primary or fallback). Add it without changing the `Response` contract: set an
`x-edamame-model` header on the returned `Response` (and the attempt count), read by U.3.

**Tests:** `ledger.test.ts` (allow-list stripping, unknown type rejected, never throws on a failed
insert), `aiPricing.test.ts` (thinking billed as output, cached tokens at the cached rate, unknown
model → null). There are no `api/` tests today and Vitest runs from `src/`, so this PR also
widens `src/vitest.config.ts`'s `test.include` to cover `../api/**/*.test.ts`.

**Docs:** CLAUDE.md "Usage tracking" paragraph rewritten: the ledger is server-written and is the
source of truth; the old `UsageEvent`/`repos.usage` stays only for the Settings "Usage" box until
U.6 (see U.4).

---

## U.3 · Log every AI call

One `ai_call` event per request (not per retry) from each endpoint, after the response is known:

| Endpoint | `feature` | Notes |
|---|---|---|
| `api/check-eligibility.ts` | `eligibility` | Already reads `usageMetadata`; replace its local cost math with U.2's. Keep returning `usage` to the client for now. |
| `api/generate-tasks.ts` | `task_plan` / `task_additions` | By `mode`. |
| `api/scan-passport-gemini.ts` | `passport_scan` | Image tokens count as input. No image or extracted fields in metadata. |
| `api/focus-chat.ts` | `edie` | Sum `usageMetadata` across the tool-loop turns (the final stream chunk carries it); `metadata.turns`. Log on Stop/abort too, with whatever usage was reported. |

Failed calls are logged with `ok: false` and whatever tokens were reported (often null), so retries
and overloads show up in cost, not just successes. `metadata.caseId` only where the request already
carries it.

**Tests:** per endpoint, a mocked Gemini response with `usageMetadata` → exactly one
`recordEvent` call with the right feature/model/tokens; a failed call → `ok: false`; a ledger
failure doesn't change the HTTP response.

**Docs:** none user-facing.

---

## U.4 · `api/track` for app events

The app-side events from the proposal and the calculator's schema, from **both** storage modes.

**`api/track.ts`** (POST, Bearer-authed): body `{ events: [{ event_id, type, occurred_at, metadata }] }`,
max 20 per call. Allowed types:

| Type | When | Metadata |
|---|---|---|
| `app_opened` | First load per user per day (client remembers the date; server dedupes with `event_id = app_opened:{userId}:{YYYY-MM-DD}`) | `counts` for **local mode only**: `{ cases_total, cases_open, clients_total, files_total }`, all numbers |
| `case_opened` | `App.tsx` where `pushUsageEvent({type:'case_created'})` fires today | `caseId`, `visaSubclass`, `templateId` |
| `case_closed` | `handleUpdateCase` when stage becomes `closed` | `caseId`, `outcome` |
| `client_created` | Where it fires today | — |
| `storage_mode_set` | Onboarding choice and the Settings switch | `from`, `to` |

The server sets `user_id`, `firm_id`, `storage_mode` from the session (rule 2), clamps
`occurred_at` to within 24 h of now, and drops unknown types or metadata keys.

**Frontend:** `src/services/usageTracking.ts` with `track(type, metadata)`: queues events and
flushes in one POST (on a short timer and on `pagehide` via `fetch(..., { keepalive: true })`),
retries once, never throws or shows an error. `App.tsx`'s `pushUsageEvent` calls `track()`
alongside the existing `repos.usage.create()`; `team_member_added` is dropped from tracking
(seats come from `firm_members` in U.5).

**Launch:** behind `VITE_USAGE_TRACKING_ENABLED` (off unless `true`) until Legal 5 (telling users)
is answered and the privacy policy says it. The code can merge before that.

**Tests:** `api/track` unit tests (unknown type dropped, metadata stripped, body-supplied
user/firm ignored, 401 without a session, 20-event cap); `usageTracking.test.ts` (queue, once-a-day
`app_opened`, failure is silent).

**Docs:** `docs/user-manual/settings/` gains a short "What usage we record" note once the flag is
on (counts only, never client details, applies to local storage too). CLAUDE.md updated.

---

## U.5 · Daily usage snapshots (cloud)

The calculator's "snapshot + events" model: events give monthly consumption, snapshots give
current totals. For cloud firms the server can count directly, so nothing depends on the browser.

**Migration `20261207000100_usage_snapshots.sql`:** `usage_snapshots (firm_id, as_of date,
cases_total, cases_open, cases_closed, clients_total, tasks_total, custom_templates_total,
files_total, file_bytes_total, active_members, cases_by_visa jsonb, primary key (firm_id, as_of))`,
RLS on, no policies. Plus a security-definer function `compute_usage_snapshot(f uuid)` that counts
from the firm-scoped tables and `storage.objects` (bytes under `{firmId}/` and legacy `{userId}/`
prefixes), with EXECUTE revoked from `anon`/`authenticated`.

**`api/cron/usage-snapshot.ts`:** Vercel Cron, daily at 17:00 UTC (≈ 3–4 am Sydney), authed with
`CRON_SECRET` exactly like `api/keepalive.ts`. Loops firms, calls the function, upserts the row.
Add to `vercel.json`'s `crons`.

Local-mode totals come from `app_opened`'s `counts` (U.4), marked non-authoritative in reports.

**Tests:** SQL function tested on a Supabase branch with seeded rows (two firms, one with legacy
storage paths); cron handler unit test (401 without the secret, one upsert per firm).

---

## U.6 · Reporting views (console step 1)

**Migration `20261207000200_reporting_views.sql`:** a `reporting` schema **not exposed** to
PostgREST (not in the API's exposed schemas), so only the Supabase dashboard and service role can
read it:

- `reporting.monthly_usage_by_account`: per firm (or per user for local mode) per month: active
  users, cases opened/closed, AI calls and cost by feature, storage mode.
- `reporting.ai_cost_by_feature_model`: per day: calls, failures, tokens (input/cached/output/
  thinking), cost, cache hit rate.
- `reporting.active_users`: daily/weekly/monthly active, split local vs cloud.
- `reporting.latest_snapshot`: newest `usage_snapshots` row per firm.

Plus `docs/reporting/queries.md`: how to read them in the Supabase SQL editor, and a few saved
queries (top 10 accounts by AI cost this month, free-tier cost, Edie cache hit rate).

The Settings "Usage" box keeps reading `repos.usage` for now. Phase C replaces it with the
account's own numbers from the ledger.

---

## U.7 · One shared AI layer, model per feature

Moves the four endpoints off Gemini-specific code so the model is a setting. Needed for U.8 and
for any later switch.

**`api/_lib/ai/`:**
- `types.ts`: one request shape, `{ feature, system, messages, images?, jsonSchema?, tools?,
  stream?, maxOutputTokens?, signal?, deadline? }`, and one result shape `{ ok, status, text, json,
  toolCalls, usage: { input, cached, output, thinking }, model, attempts }`.
- `gemini.ts`: today's `api/_lib/gemini.ts` logic (retries, fallback, timeouts, thinking level,
  streaming) behind that shape. Existing behaviour and env vars unchanged.
- `index.ts`: `generate(req)` / `stream(req)` pick the provider and model from
  `AI_MODEL_<FEATURE>` (e.g. `AI_MODEL_EDIE=gemini-3.8-flash`), defaulting to `GEMINI_MODEL`.
- Adapters for `anthropic` and `openai` are added in U.8, only for the test harness, and stay
  unused in production until Legal 2 and the test results allow it.

Each endpoint is converted in turn, behaviour-identical (same prompts, schema, tool loop,
streaming protocol to the browser), and U.3's logging moves into `generate()` so new features are
logged automatically.

**Tests:** the existing endpoint tests keep passing; adapter tests with recorded responses
(Gemini function-calling round trip with `thoughtSignature` preserved; JSON schema output).

**Docs:** CLAUDE.md's "Dual Runtime Model" section updated (model per feature, env vars).

---

## U.8 · Model quality test

Decide, per feature, whether a cheaper model is good enough. Uses **anonymised** sample cases only
(no real client data leaves for a new provider before Legal 2 is answered).

- `scripts/ai-eval/fixtures/`: 20 sample cases written by the team (varied subclasses, edge cases:
  age limits, partner visas, refused histories), plus 10 synthetic passport images (specimen
  passports, not real people) for `passport_scan`, plus 15 Edie questions (manual questions and
  case questions).
- `scripts/ai-eval/run.ts`: runs every fixture through each configured model via U.7's layer,
  records answer, latency, tokens and cost to a CSV.
- A registered agent scores each answer blind (model names hidden): correct / minor issue / wrong,
  per feature. Passport scans are scored automatically against the known fields.
- Output: a short results page (cost vs accuracy per feature per model) and a recommendation, e.g.
  "Edie and task plans on Haiku 5.5; eligibility stays on Gemini Flash".

Needs `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` in the developer's local `.env.local` only (not
Vercel) for the run. Switching production is a separate small PR setting `AI_MODEL_<FEATURE>` once
the results and Legal 2 allow it.

---

## Phase C outline (not planned in detail yet)

Waits on the Trello Pricing cards (who we're for, final prices, credits vs tokens, limits, free
plan rules) and Legal 1, 3, 4, 5.

- **Plans and entitlements:** `plans` (name, price, monthly case allowance, AI credit allowance,
  seats, `local_storage_allowed`) and `account_plans` (firm or solo user → plan, period start).
  Local storage only on individual plans (decided 6 Dec 2026): a team plan can't select local mode,
  and switching to a team plan requires cloud.
- **AI credits:** a price list per feature (e.g. Edie message 1, eligibility check 3), stored with
  the plan; `ai_call` events carry `credits` alongside cost.
- **Limit checks:** AI endpoints check the account's credits for the period in U.7's `generate()`
  before calling the model → `402 { code: 'limit_reached' }` with plain copy, and a
  `limit_reached` event. Case creation checks the monthly allowance (cloud: a database check;
  local: server-acknowledged `case_opened`, soft).
- **Admin console site** (proposal section 6, option B): separate Vercel project on an `admin.`
  subdomain, dedicated admin accounts with two-factor required (`aal2` checked server-side),
  `platform_admins` table added by hand, every admin action written to an `admin_audit_log`,
  reads only the `reporting` views and plan tables (never firm data).
- **Stripe:** subscriptions per plan, metered overage packs, webhook → `account_plans`.
- **Free plan launch:** requires the limit checks above and a monthly AI budget alert first.

---

## Open questions for the owner

1. **U.4 launch flag:** OK to merge `api/track` behind `VITE_USAGE_TRACKING_ENABLED` now and switch
   it on only after the privacy policy covers it (Legal 5)?
2. **U.1 timing:** ship U.1 on its own this week so it's live before 31 Dec, ahead of the rest?
3. **U.8 scorer:** which registered agent scores the test, and can the team write the 20 sample
   cases (or should the developer draft them for the agent to correct)?
4. **Old usage events:** keep writing `repos.usage` (Settings "Usage" box) until Phase C, or remove
   it once U.6 exists?
