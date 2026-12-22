# Admin Console

Source: "Usage, Plans and AI Costs" proposal, Problem 6 (`docs/plans/usage-billing-llm-brainstorm.html`),
and Phase C of `docs/plans/usage-tracking-and-ai-costs.md`. Depends on the usage tracking work
(#103 ledger + snapshots + reporting views, #105 `ai_turns`): the console only reads what those record.

**Goal.** One place for Edamame's owners to see accounts, usage and AI cost. It **never shows a firm's
client or case data**. Since step 2 it does show **account holders** (the names and emails of people with
an Edamame account, and firm names), because "who signed up and who's active" is the point; the privacy
policy (`/privacy`, "Usage records") says so.

**Changed on 22 Dec 2026:** the console can also publish rule updates (`/admin/rules`, PR #114), and with
`ADMIN_EMAILS` set each admin signs in with their own account and two-step sign-in, with an audit log
(PR #115). The shared login described below only applies until then.

## What was built (step 1, simplified)

The owner simplified the original design (kept below under "Later") to the smallest thing that's safe
enough for now: **one shared admin login, no Supabase accounts, no two-factor, no `platform_admins`
table, no separate deployment.**

| Piece | Where |
|---|---|
| Screen | `/admin/*` in the same SPA (`src/pages/admin/AdminConsole.tsx`, `AdminActivityScreens.tsx`, `AdminScreens.tsx`, `adminUi.tsx`), lazy-loaded, rendered by `App.tsx` **outside** `AuthProvider`/`ProtectedRoute`/the app shell. Linked from nowhere. |
| Routing | One Vercel function, `api/admin.ts`, serves every `/api/admin/*` URL (Hobby plan: 12 functions max). `api/_lib/admin/router.ts` reads the action (`req.query.action`, else the `req.url` path segment) and dispatches; unknown action → 404. |
| Sign-in | `api/_lib/adminAuth.ts` + `api/_lib/admin/login.ts` / `logout.ts` / `me.ts` |
| Reports | `api/_lib/admin/overview.ts`, `accounts.ts` (+ `?format=csv`), `account.ts`, `aiCosts.ts` (`/api/admin/ai-costs`), `alerts.ts`, shared plumbing in `api/_lib/adminReports.ts` |
| Data | `supabase/migrations/20261208000000_admin_reports.sql` |
| Tests | `api/_tests/adminAuth.test.ts`, `api/_tests/adminEndpoints.test.ts`, `src/lib/adminFormat.test.ts` |

### Sign-in

- Env vars, server-only (never `VITE_`), set by the owner in Vercel: `ADMIN_USERNAME`, `ADMIN_PASSWORD`
  (random, at least 16 characters), `ADMIN_SESSION_SECRET` (32+ random bytes).
- **Fails closed**: if any of the three is unset, or the password is shorter than 16 characters, every
  admin endpoint answers 503 "Admin console isn't configured".
- `POST /api/admin/login` compares username and password in constant time (both sides hashed to sha256
  digests, then `crypto.timingSafeEqual`, both comparisons always made, so neither length nor which
  field was wrong leaks through timing) and waits a fixed ~500ms after every failure.
- On success it sets cookie `edamame_admin`: HttpOnly, SameSite=Strict, Secure (except on localhost),
  `Path=/api/admin` (so it's never sent to the SPA or customer endpoints), `Max-Age` 8 hours. The value
  is `base64url({exp}).base64url(HMAC-SHA256)`. The HMAC key is derived from **both**
  `ADMIN_SESSION_SECRET` and `ADMIN_PASSWORD`, so rotating either signs every session out.
- Every other endpoint verifies the signature (constant time) and expiry before doing anything.
  `POST /api/admin/logout` clears the cookie.
- Every admin response is `Cache-Control: no-store` and `X-Robots-Tag: noindex`; `vercel.json` adds
  `X-Robots-Tag` for `/admin` and `/api/admin/*` too, and the page adds a robots meta tag while mounted.

**Rotating the password:** set a new random `ADMIN_PASSWORD` in Vercel (Production + Preview) and
redeploy. Everyone currently signed in is signed out. Tell whoever needs it the new one out of band.

### Data access

The `reporting` schema is deliberately not exposed to PostgREST, so the service role can't reach it over
REST. The migration adds thin `security definer` functions in `public` (`set search_path = ''`, EXECUTE
revoked from `public`/`anon`/`authenticated`, granted to `service_role` only), called by the endpoints
via service-role RPC after the cookie check:

| Function | Returns |
|---|---|
| `admin_overview(p_month)` | MAU (distinct users with any ledger event in the month) split local/cloud, sign-ups (a count of `auth.users` created that month), firms, AI calls/failures/cost this month and last, cost per active user |
| `admin_accounts(p_month)` | One row per account (every firm, plus every no-firm user with events): name, storage mode, live active members, cases opened, AI calls/failures/cost/unpriced, last active |
| `admin_account_detail(p_kind, p_id)` | Last 12 months of usage, AI cost by feature (30 days), latest snapshot (firms) or latest self-reported `app_opened` counts (local), `ai_turns` totals (30 days). Null if unknown. |
| `admin_ai_costs(p_from, p_to)` | Per day × feature × model rows, totals incl. failure rate, fallback rate (`metadata.fallbackUsed`), Edie cache hit rate, top 10 accounts by cost. Range ≤ 366 days. |
| `admin_alerts()` | `ai_cost_spike` (today > 5× the previous 7 days' daily average, and > $0.10), `local_inactive` (Local account whose last `app_opened` was 14–90 days ago), `ai_failure_rate` (yesterday > 10%) |

Until the migration is applied the endpoints return 503 `not_migrated` and the screens say so.
Local-mode figures are labelled "self-reported" throughout.

### Security trade-offs (accepted for now)

- **Shared password.** Anyone with it is "the admin". There's no per-person identity, so no way to
  revoke one person without rotating it for everyone, and a leaked password is enough on its own
  (no two-factor).
- **No audit log.** Nothing records who signed in or which accounts were viewed or exported.
- **Same origin as the app.** The console is served by the customer app's deployment and domain. An XSS
  in the customer app runs on the same origin; the HttpOnly cookie can't be read by script and is scoped
  to `/api/admin`, but a script on the origin could still call the admin API while an admin is signed
  in on that browser. SameSite=Strict blocks cross-site requests, not same-origin ones.
- **Discoverable URL.** `/admin` is guessable; noindex keeps it out of search, not out of reach. The
  login is the only gate. Since 9 Dec 2026 sign-ins are limited to 10 per IP and 50 overall per
  15 minutes, on top of the ~500ms failure delay. The overall cap means a flood of guesses can lock the
  owners out for 15 minutes; with a 16+ character random password that's the better side of the trade.
  A Vercel Firewall rule or IP allow-list on `/api/admin/login` would add more.
- **Service role in the read path.** The endpoints read with the service role, but only through the
  five report functions, which return aggregates.

These are acceptable while the console is read-only and the data is aggregate usage. They are not once it
can change plans, grant credits or suspend accounts: do "Later" first.

## Step 2: activity and a redesign (9 Dec 2026)

Asked for after testing step 1: "more activity tracking", and a UX review with the design skills
(interface-design for the brief).

**New data** (`supabase/migrations/20261209000000_admin_activity_and_privacy.sql`, applied 9 Dec 2026):

| Function | What it answers |
|---|---|
| `admin_people()` | Every account holder: email, name, signed up, confirmed, invited, last sign-in, storage, firm and role, setup facts (client, case, AI), events/AI uses/active days in 30 days, opted out. |
| `admin_funnel(from, to)` | How far people got: signed up → confirmed → chose storage → added a client → opened a case → used AI → came back another day, plus the Local/Cloud split. |
| `admin_activity(limit, before, kind, id)` | The event feed, newest first, keyset-paged, optionally one account. Event type, feature, page, ok, cost; never metadata beyond `page`. |
| `admin_engagement(from, to)` | Daily active people and events, areas opened (`page_viewed`), AI features used, work done. |
| `admin_accounts` / `admin_account_detail` | Replaced: holder name/email; solo accounts exist from sign-up (not first event); detail lists the account's people. |

`_admin_user_facts()` backs People and the funnel. It also reads the older `usage_events` table and
checks `clients`/`cases` for existence by `user_id`, so the funnel isn't empty before the ledger fills.
Supabase's auth audit log is empty on this project, so there's no sign-in history, only
`last_sign_in_at`.

**New event:** `page_viewed` with `page` from a fixed list (`TRACKED_PAGES`; a case is `case_details`,
never its id), sent on each route change. People who switch off "Share usage counts" (Settings →
Privacy) send nothing; see `docs/plans/privacy-notice.md`.

**Design brief** (interface-design):
- Who: Edamame's founders and BAs, a few times a week. Questions: who signed up, who's active, where
  people get stuck, is AI spend sane.
- Feel: a calm practice register, matching the app (paper, ink, edamame green; Fraunces only for page
  titles and the one focal figure per screen; Archivo with tabular figures; mono only for ids).
- Signature: the **setup path**, drawn like a case's stage path. On Overview it's the funnel; in People
  each person carries six small markers.
- Rejected defaults: eight equal stat tiles, uppercase tracked labels, monospace numbers, a card around
  everything, hover-only charts. Every chart has axis labels and a screen-reader table.
- Real URLs per screen (`/admin/people`, `/admin/accounts/firm/<id>`...), so refresh and Back work.

**Code review fixes** (`20261209000100_admin_review_fixes.sql`, applied 9 Dec 2026): keyset paging on
`(occurred_at, event_id)` for the feed; a null-on-error cast for legacy text dates; and a sign-in attempt
limit (10 per IP, 50 overall, per 15 minutes, recorded before the password check so parallel guesses
count; IPs stored hashed for a day).

**Screens:** Overview (active people, signed up, cases, AI spend; the setup path; latest activity),
People (search, segments: everyone / active / no case yet / email not confirmed), Activity (7/30/90
days; areas opened, AI features, work done, paged feed), Accounts (holder name/email, search by email),
Account detail (people, recent activity, AI by feature, what the firm holds, months), AI costs, Alerts.

## Later, before paid plans

The fuller design below (written before the simplification) is what to build before the console gets
any write actions or real billing data: separate per-person admin accounts with required two-factor, a
`platform_admins` table, an audit log of every sign-in/view/export/change, and a separate deployment on
its own domain with a strict CSP.

**Goal.** One place for Edamame's owners to see accounts, usage and AI cost, on its own site with its own,
stricter sign-in. It **never shows a firm's client or case data**: counts and ids from the usage ledger only.

**This plan covers step 1, a read-only console.** The write actions (change plan, extend trial, grant
credits, suspend) need the plan tables from Phase C, so they are outlined at the end but not built.

| # | Work | Size (rough) | Migration | Depends on |
|---|------|--------------|-----------|------------|
| A.1 | Admin tables + report functions | S · 1 day | **Yes** | #103 migrations applied |
| A.2 | `admin/` app skeleton, separate Vercel project | S · 1 day | No | — |
| A.3 | Admin sign-in with required two-factor | M · 1½ days | No | A.1, A.2 |
| A.4 | `admin/api/*` endpoints (admin + two-factor checked on every request) | M · 1½ days | No | A.1, A.3 |
| A.5 | Screens: Overview, Accounts, Account detail, AI costs, Alerts | M · 2–3 days | No | A.4 |

One PR for A.1–A.5 (same approach as #103), unless you'd rather split it.


### Decisions this plan assumes (confirm or change)

1. **Same repo, separate deployment.** An `admin/` folder in this repo, deployed as its own Vercel project
   (root directory `admin/`) on `admin.<domain>`. It shares migrations, pricing (`api/_lib/aiPricing.ts`)
   and event names (`api/_lib/ledger.ts`) with the app, but has its own domain, env vars and deploys.
   Vercel's "include files outside the root directory" setting (on by default) lets it import shared code.
2. **Same Supabase project, dedicated admin accounts.** Each owner gets a separate login
   (e.g. `name+admin@…`) in the same Supabase Auth, with an authenticator app (TOTP) required. Their
   everyday firm account is never an admin. A separate Supabase project for admin sign-in would isolate
   further, but the console still needs the service role on the main project to read the numbers, so it
   adds setup without removing the main risk.
3. **Admins are added by hand** in the SQL editor (`insert into platform_admins …`), never through the app.
4. **Firm name shown; owner email shown on Account detail only.** Both are account details, not client
   details, and the owner's email is how we'd contact them. Change if you'd rather show ids only.


### Ground rules

1. **Server-side only.** The admin browser app never talks to the database. Everything goes through
   `admin/api/*`, which checks (a) a valid session, (b) two-factor (`aal2`), (c) a `platform_admins` row,
   on **every** request, then reads with the service role.
2. **Ledger and snapshots only.** Endpoints read the report functions below, plus `firms`/`firm_members`
   counts and names. Never `clients`, `cases`, `tasks`, `documents`, notes, chats, or storage objects.
3. **Every admin request is audited**: sign-ins, which account was viewed, and (later) every change.
4. **Not public.** `noindex`, strict CSP with no third-party scripts, short sessions (re-sign-in after
   8 hours), and optionally a Vercel Firewall IP allow-list.


### A.1 · Admin tables and report functions

**Migration `20261208000000_admin_console.sql`:**
- `platform_admins (user_id uuid primary key references auth.users on delete cascade, added_at, note)`.
- `admin_audit_log (id bigserial, at timestamptz default now(), admin_user_id uuid, action text,
  target_kind text, target_id text, details jsonb default '{}')`. `action` is one of `sign_in`,
  `view_account`, `export` for now; later `change_plan`, `grant_credits`, `suspend`.
- RLS on, no policies, all access revoked from `anon`/`authenticated` on both tables.

**Report functions.** #103's `reporting` schema is deliberately not exposed to PostgREST, so not even the
service role can reach it over the REST API that `api/` functions use. Add thin security-definer wrappers
in `public`, EXECUTE granted to `service_role` only:
- `admin_overview(p_month date)`: MAU, sign-ups, local vs cloud, AI calls/cost this month.
- `admin_accounts(p_month date)`: one row per account (firm, or user for local mode): name, storage mode,
  members, cases opened/closed, AI calls, AI cost, last active, latest snapshot totals.
- `admin_account_detail(p_kind text, p_id uuid)`: monthly usage history, AI cost by feature, snapshots.
- `admin_ai_costs(p_from date, p_to date)`: from `reporting.ai_cost_by_feature_model`.
- `admin_alerts()`: see A.5.


### A.2 · `admin/` app skeleton

- Vite + React + TypeScript + Tailwind, matching the app's stack and brand, with its own `package.json`.
  Small: React Router, a table component, a chart (dataviz rules apply).
- `admin/vercel.json`: `admin/api/*` functions, region `syd1`, security headers (CSP, `X-Robots-Tag:
  noindex`, `frame-ancestors 'none'`).
- Env vars, on the admin Vercel project only: `SUPABASE_URL`, `SUPABASE_ANON_KEY` (sign-in),
  `SUPABASE_SERVICE_ROLE_KEY` (reads). The owner adds them by hand.
- `admin/README.md`: local dev, deploy, how to add an admin.


### A.3 · Sign-in with required two-factor

- Email + password via Supabase Auth, then Supabase MFA (TOTP):
  - **First sign-in:** enrol an authenticator app (QR code), verify a code, session becomes `aal2`.
  - **Later sign-ins:** password, then a code.
- After sign-in, the app calls `admin/api/me`. Without `aal2` or without a `platform_admins` row it shows
  "This account isn't an admin" and signs out. It never says which check failed.
- Session: re-sign-in after 8 hours of use (checked server-side from the token's `iat`/`auth_time`).
- Password reset only via the Supabase dashboard (no self-service reset link on the console).

**Customer app:** an admin account that signs in to the main app would be pushed into onboarding. Add a
small guard (one `platform_admins` lookup) that shows "This is an admin account, use the console" instead.


### A.4 · `admin/api/*`

- `_lib/adminAuth.ts`: verifies the Bearer token with GoTrue (`/auth/v1/user`, as `api/_lib/auth.ts`
  does), verifies the JWT's `aal === 'aal2'` (signature checked against the project's JWKS, not just
  decoded), checks session age, then `platform_admins` with the service role. Writes `sign_in` to the
  audit log once per session.
- Endpoints (GET, each one a report function): `me`, `overview`, `accounts`, `account?kind=&id=`
  (writes `view_account`), `ai-costs`, `alerts`, and `accounts.csv` (writes `export`).
- Unit tests: every endpoint returns 401/403 without a session, without `aal2`, or without an admin row;
  audit rows written; no response field outside the allow-listed columns.


### A.5 · Screens

| Screen | Contents |
|---|---|
| **Overview** | MAU, sign-ups this month, local vs cloud, AI spend this month vs last, cost per active user. Revenue added with Stripe later. |
| **Accounts** | Table: name, kind (firm/solo), storage mode, members, cases this month, AI calls, AI cost, last active. Sort, search by name, CSV export. |
| **Account detail** | Usage by month, AI cost by feature, latest snapshot (cases, clients, files, storage bytes). Read-only now; the actions go here in Phase C. |
| **AI costs** | Cost by feature and model per day, Edie cache hit rate, failure/fallback rate, top 10 accounts by cost. |
| **Alerts** | Simple rules, no notifications yet: an account's AI cost today over 5× its 7-day average; a local account that has stopped sending `app_opened` for 14 days; AI failure rate over 10% yesterday. |

Local-mode figures are labelled "self-reported" (they come from the browser and can be missing or duplicated).


### Later (Phase C, needs plans and pricing decided)

- Actions on Account detail: change plan, extend trial, grant credits, suspend/unsuspend. Each writes
  `admin_audit_log` with before/after and a required reason.
- Revenue and Stripe status on Overview and Accounts.
- Alert notifications (email once the sending domain exists, or Slack).

### Open questions

1. Confirm decisions 1–4 above (repo, Supabase project, admins by hand, firm name + owner email shown).
2. Which domain for the console (`admin.` on the production domain, once there is one, or a Vercel URL for now)?
3. Who are the first admins?
4. IP allow-list via Vercel Firewall: yes, or rely on two-factor?
