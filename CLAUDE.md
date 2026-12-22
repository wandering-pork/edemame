# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

**Edamame Legal Flow** is an AI-powered case and task management platform for Australian/NZ immigration lawyers and study abroad agencies. It replaces fragmented, rule-based tools with intelligent automation — users describe a case, select a workflow template, and Gemini AI generates a structured task schedule.

The product targets a gap in the AU immigration SaaS market: no incumbent offers AI-powered document processing, applicant self-service, or multi-jurisdiction support. See `EDAMAME BIG DECK.pptx` for competitive analysis, feature gap analysis, and phased roadmap.

## Strategic Context (from Pitch Deck)

- **Target market:** AU/NZ immigration practitioners (sole agents to enterprise firms)
- **Key competitors:** Migration Manager (AU incumbent), Officio (CA+AU), Clio (legal platform), Smokeball (general legal PM)
- **Differentiation pillars:** AI-first workflow engine, client self-service portal, regulatory intelligence, multi-jurisdiction support
- **Pricing model:** $65–$135/user/mo tiered (Essentials/Professional/Enterprise) + usage-based AI credits
- **Phased roadmap:** Phase 1 (0–6mo) foundation + VEVO/ImmiAccount integration, Phase 2 (6–12mo) AI layer + NZ expansion, Phase 3 (12–18mo) scale + marketplace

## Development Commands

All commands run from `src/` directory:

```bash
cd src
npm install
npm run dev       # Vite dev server on port 3000
npm run build     # Production build
npm run preview   # Preview production build
npm run lint      # TypeScript type check (tsc --noEmit)
npm test          # Vitest, including the api/ tests
```

Requires `GEMINI_API_KEY` in `src/.env.local`. The root `README.md` lists every environment variable.
`npm run dev` has no `api/` functions; use `vercel dev` or a Vercel preview for those.

Agentic GitHub issue filing from Edie's chat (see "Agentic Issue Filing" below) requires `GITHUB_ISSUES_TOKEN` — a fine-grained GitHub Personal Access Token scoped to Issues Read/Write only on `wandering-pork/edemame` — in `src/.env.local` for local dev, and as an environment variable on the Vercel project for production. This token is read only inside the `api/` serverless functions and is never bundled into client-side code.

Auth requires `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `src/.env.local` (get these from your Supabase project's Settings → API page). Without them, the app still loads but `signUp`/`signIn` calls fail with a network error — `src/lib/supabaseClient.ts` falls back to a placeholder URL rather than crashing on load, and logs a console error.

App-event usage tracking (`src/services/usageTracking.ts` → `api/track.ts`, see "Usage tracking" below) is off unless `VITE_USAGE_TRACKING_ENABLED=true` is set in `src/.env.local` / on the Vercel project. Leave it unset until users have been told and the privacy policy covers it.

## Architecture

### Dual Runtime Model

- **Frontend:** React 19 + TypeScript SPA, built with Vite 6. Tailwind CSS v3 compiled at build time via PostCSS (`src/tailwind.config.js`, `src/postcss.config.js`; stylesheets `src/styles/brand.css` → `typography.css` → `tailwind.css`, imported in that order from `src/index.tsx`). It used to be the Play CDN (`cdn.tailwindcss.com`) with an inline config; that was removed for the CSP (see "Security headers" below). Build-time Tailwind only emits classes it finds as complete strings in the `content` globs — never build a class name from parts (`` `bg-${color}-500` ``).
- **Backend:** Vercel serverless functions in root `api/` directory (not `src/api/`). Every AI call goes through the **shared AI layer, `api/_lib/ai/`** (Usage tracking U.7): endpoints build one provider-neutral request (`types.ts`'s `AiRequest`: `feature`, `system`, `messages` of text/image/tool-call/tool-result parts, `images`, `jsonSchema`, `tools`, `maxOutputTokens`, `signal`, `deadline`, `log`) and call `index.ts`'s `generate()` (→ `AiResult`: `ok`, `status`, `text`, `json`, `toolCalls`, `parts`, `usage`, `model`, `attempts`, `fallbackUsed`) or `stream()` (→ `AiStream` whose `events()` yields `text` / `tool_call` / `usage` and a final `done` with the whole result). **The model is a per-feature setting**: `AI_MODEL_EDIE`, `AI_MODEL_ELIGIBILITY`, `AI_MODEL_TASK_PLAN`, `AI_MODEL_TASK_ADDITIONS`, `AI_MODEL_PASSPORT_SCAN` (e.g. `AI_MODEL_EDIE=gemini-3.8-flash`); unset means today's `GEMINI_MODEL` with `GEMINI_FALLBACK_MODEL` as fallback, and a Gemini model named there still falls back to `GEMINI_FALLBACK_MODEL` (none if they're equal). The provider is inferred from the model id prefix (`gemini-`; `claude-`/`gpt-` are recognised but have no adapter until U.8's test harness registers one via `registerAiProvider()`) — an unknown or unregistered provider is an `AiConfigError` and `isAiConfigured(feature)` is false (endpoints answer 500), never a silent switch. Assistant parts carry opaque `providerData` (Gemini's raw part, so a function call's `thoughtSignature` goes back unchanged on the next turn). The layer also feeds the U.3 usage ledger: a request's `log` is `{ userId }` (the call is one `ai_call` event, written before `generate()` resolves), a tracker from `trackAiCall()` (calls and usage recorded on it; the endpoint finishes it — how the four endpoints do it, so `ok` means "a usable answer" and Edie's tool loop is one event), or `null` (scripts only). `api/_lib/ai/gemini.ts` is the Gemini adapter; **`api/_lib/gemini.ts` is now the Gemini transport behind it** (endpoints don't import it):
  - `/api/generate-tasks.ts` — generates task schedules from case descriptions using Gemini 3.8 Flash (model IDs, retry and 3.6 fallback live in `api/_lib/gemini.ts`; override with `GEMINI_MODEL` / `GEMINI_FALLBACK_MODEL` env vars, or per feature with `AI_MODEL_<FEATURE>` above; 3.8 rejects temperature/top_p/top_k, so never send them). `callGemini()` also sends `thinkingConfig.thinkingLevel: "low"` by default (Gemini 3.x defaults to `high`, which made calls take ~70s; override with `GEMINI_THINKING_LEVEL`, `off` sends none, and a 400 naming thinking resends without it), cuts each attempt off after `GEMINI_TIMEOUT_MS` (45s) and the whole call after `GEMINI_BUDGET_MS` (100s) — a timeout skips straight to the fallback model — and never throws. Endpoints turn a failure into a response via the AI layer's `aiFailure(status)` (the transport's `geminiFailure()`): overload/timeout becomes `503 { code: "ai_busy" }`, which the frontend shows as-is via `src/lib/aiErrors.ts`
  - `/api/scan-passport-gemini.ts` — extracts passport data from images using Gemini Vision API
  - `/api/check-eligibility.ts` — assesses visa eligibility using Gemini 3.8 Flash with structured JSON schema (`responseSchema`; a malformed/empty reply is a 502 "try again", never an empty report)
  - All three, like `focus-chat`, require a signed-in user (`api/_lib/auth.ts`'s `verifySupabaseUser()`, else 401) — the frontend sends the token via `src/lib/authHeaders.ts`'s `authJsonHeaders()`. They used to be open to anyone (docs/plans/public-visa-advisor-trial.md, VA.0).
  - Endpoint prompts and schemas live in `api/_lib/eligibilityPrompt.ts`, `taskPrompts.ts`, `passportPrompt.ts` and `focusChatPrompt.ts` (Edie's system prompt, `EDIE_TOOLS`, `MAX_TOOL_TURNS`), shared with the U.8 model quality test so it sends exactly what production sends.
  - **Eval-only adapters (U.8), opt-in:** `api/_lib/ai/anthropic.ts` (Claude Messages API) and `api/_lib/ai/openai.ts` (Chat Completions) over plain fetch, with a shared retry/SSE transport in `http.ts`. They are **not registered in production**: no endpoint imports them; only `api/_lib/ai/evalProviders.ts`'s `registerEvalProviders()` does, for the providers listed in `AI_EVAL_PROVIDERS` (`anthropic,openai`, set only in a developer's local `src/.env.local`, and ignored when `VERCEL` is set). So `AI_MODEL_<FEATURE>=claude-...` on Vercel still fails closed with an `AiConfigError`. `scripts/ai-eval/` (see its README) runs anonymised fixtures through each model (`npx tsx ../scripts/ai-eval/run.ts` from `src/`, `--dry-run` with a fake provider), writes results + a blind scoring sheet, and `summarise.ts` turns the agent's scores into cost vs accuracy per feature. Switching production is a separate PR setting `AI_MODEL_<FEATURE>`, after Legal 2.
- **12-function limit (Vercel Hobby plan):** every `.ts`/`.js` file under `api/` outside a path segment starting with `_` is deployed as its own function, and a deployment with more than 12 fails to build. Keep tests in `api/_tests/` and helpers in `api/_lib/`, and fold related endpoints into one plain file (e.g. `api/admin.ts`) plus a `vercel.json` rewrite that passes the action as a query parameter (`/api/admin/:action` → `/api/admin?action=:action`), dispatching to handlers in `api/_lib/` (see `api/_lib/routeParam.ts`). Don't use bracket file names like `[action].ts`: the generic `/api/(.*)` rewrite doesn't resolve them and the request falls through to `index.html` rather than adding a file per endpoint; `api/_tests/functionCount.test.ts` fails if the count goes over 12. Cron: `vercel.json` schedules `/api/cron/keepalive` and `/api/cron/usage-snapshot`, and rewrites those (and the old `/api/keepalive` URL) to `/api/cron?job=…`.

### Security headers (CSP)

`vercel.json`'s first header rule (`"source": "/(.*)"`) sends every route a Content-Security-Policy plus HSTS, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, a deny-by-default `Permissions-Policy` and `Cross-Origin-Opener-Policy: same-origin`. The CSP allows scripts only from our own origin (`script-src 'self'`, no `'unsafe-eval'`), so **never add an inline `<script>`, an import map, an inline event handler or a CDN script** to `src/index.html`; `api/_tests/securityHeaders.test.ts` fails if you do. Styles allow `'unsafe-inline'` (a few components render `<style>` and `sonner` injects one) plus Google Fonts; `connect-src` allows `https://*.supabase.co`/`wss://*.supabase.co`; `worker-src 'self' blob:` covers the bundled pdf.js worker (`lib/pdfRasterize.ts` also passes `isEvalSupported: false`). A new outside origin (an API called from the browser, an image host, analytics) must be added to the right directive in `vercel.json` and to that test, or it is blocked in production. Pre-release hardening still to do (password rules, CAPTCHA, MFA, idle sign-out, …): `docs/plans/pre-release-security.md`.

### State Management

Tasks, cases, clients, templates and deadlines live in `src/App.tsx` as React `useState` hooks. Pages receive data and mutation callbacks as props — no state library. Theme, storage mode, sidebar and Edie open/closed come from the `profiles` row (`useProfile()`), not `localStorage`. Some newer data has its own context: `FirmContext`, `PracticeRecordsContext`, `VisaConfigContext`, `DocumentTypeContext`.

### Navigation

React Router, set up in `src/App.tsx`; `Sidebar.tsx` holds the links. App pages: `/dashboard`, `/cases`, `/cases/:caseId`, `/clients`, `/visa-advisor`, `/rule-updates`, `/templates` (shown as Work Plans), `/configuration`, `/team`, `/team-members`, `/settings`. Public: `/`, `/login`, `/register`, `/reset-password`, `/privacy`. `/invite/:token` needs a signed-in user, and `/admin/*` is the staff console. The `ViewMode` type is left over from before routing and doesn't drive anything.

### AI Task Generation Flow

Which flow runs depends on whether the case's `WorkflowTemplate` has `timing` set on its steps
(Step 1 · 1E — see "Template task timing" below).

**Template with timing (deterministic — no AI call for the plan itself):**
1. `src/lib/tasksFromTemplate.ts`'s `buildTemplateTaskDrafts()` calls `scheduleFromTemplate()` with
   the case's start date and any known anchors (deadlines, already-done steps) and returns one task
   draft per step, each carrying `stepKey`/`datePending`.
2. `pages/NewCase.tsx`, `lib/openCaseFromAdvisor.ts`, and `pages/CaseDetails.tsx`'s "Generate tasks
   from work plan" button all call this instead of the AI for a timed template — labelled "Generate
   tasks from work plan" rather than "Generate plan" (the AI flow).
3. Once that plan exists, `CaseDetails.tsx`'s "Suggest extra tasks with AI" asks
   `services/geminiService.ts`'s `suggestAdditions()` (POSTs `mode: 'additions'` + the already-
   scheduled steps to `/api/generate-tasks`) for a small number of case-specific extra tasks the
   template doesn't already cover, each with a `reason`; the agent Accepts or Rejects each one
   individually rather than getting a whole plan back.
4. Marking a step's task done, or adding/updating a case deadline, re-runs
   `lib/tasksFromTemplate.ts`'s `rescheduleCaseTasks()` (via `App.tsx`'s
   `rescheduleCaseFromSnapshot`) so any still-`datePending` ("Estimated") task downstream of that
   anchor gets a firm date. A task whose date has been edited by hand (`TaskDetailModal`, the
   inline date edit/"set today" quick action in `CaseDetails.tsx`, or a Dashboard calendar drag)
   gets `dateLocked: true` and is never recalculated again.

**Template with no timing set yet, or no template (unchanged AI-only flow):**
1. User opens case in CaseDetails (or NewCase / Visa Advisor), triggers AI generation.
2. `geminiService.ts`'s `generateTasksFromCase()` POSTs case description + workflow guide + start
   date to `/api/generate-tasks` (no `mode`, the legacy request shape).
3. Vercel function sends prompt to Gemini with structured JSON schema (title, description, daysOffset)
4. Response parsed into `Task[]` with computed dates (via `lib/dates.ts`'s `addDaysISO()` — local
   calendar dates, not `toISOString()`) and added to app state.

Either way, `App.tsx`'s `handleTasksConfirmed()` writes a `tasks_planned` `ActivityEvent` whose
wording matches which flow actually ran — `lib/planActivity.ts`'s `describePlanSource()` classifies
the new tasks by `generatedByAi`/`stepKey` (`'template'` | `'ai'` | `'mixed'`, e.g. after gap tasks
or AI-suggested additions are mixed in) and `buildTaskPlanSummary()` renders it as "Created a
12-task plan from the *X* template" or "Generated a 12-task plan with AI" — never the reverse. This
also backs `pages/Dashboard.tsx`'s "Recent activity" panel (renamed from "Agent activity", since not
every entry is AI work): it renders these events directly, falling back to the same
`lib/planActivity.ts` wording (built from the case's tasks) for old cases created before this event
type existed.

### Passport Scanner (OCR) Flow

1. User clicks "Scan Passport" in NewCase/Clients form
2. `PassportScanner.tsx` component opens modal, accepts drag-drop or file upload
3. Image converted to base64 and POSTed to `/api/scan-passport-gemini` via `ocrService.ts`
4. Vercel function calls Gemini Vision API with inline image data
5. Extracted fields (firstName, lastName, dateOfBirth, nationality, passportNumber, expiryDate, gender) returned
6. User can edit fields before confirming to populate form
7. Error state offers "Continue with Manual Entry" fallback

### Authentication Flow

Registration/login gates the **entire app** (not just cloud storage mode) via Supabase Auth (email/password).

1. `AuthProvider` (`src/contexts/AuthContext.tsx`) wraps the whole router in `App.tsx`, resolving `supabase.auth.getSession()` on mount and subscribing to `onAuthStateChange`.
2. `ProtectedRoute` (`src/components/ProtectedRoute.tsx`) reads `useAuth()` — redirects to `/login` if no session, shows a spinner while `loading` is true. It gates `/invite/:token` and the `/*` app-shell route (see `components/AccountSetupGate.tsx` below); `/`, `/login`, `/register`, and `/reset-password` stay public — sign-up and sign-in are both embedded in `pages/LandingPage.tsx` (a sheet/scroll-to-section, not separate pages; `/login` and `/register` are kept only as deep links into it).
3. `LandingPage.tsx`'s sign-up form calls `signUp(email, password, fullName, { company })` — full name is stored in Supabase's `user_metadata.full_name`, not in the `profiles` table. If Supabase requires email confirmation, the page shows a "check your email" state instead of navigating away.
4. `LandingPage.tsx`'s sign-in form calls `signIn(email, password)`, with a "Send reset link" action that calls `resetPassword(email)` — `AuthContext.tsx`'s `resetPassword()` passes `redirectTo: {origin}/reset-password`, so the emailed link lands on `pages/ResetPassword.tsx`. That page reads `useAuth()`'s `session` (Supabase's client auto-detects the recovery token in the URL and establishes a short-lived recovery session, firing `onAuthStateChange` with `PASSWORD_RECOVERY`, which `AuthProvider`'s existing subscription already picks up) to decide between showing the "set a new password" form or an expired-link message, then calls `updatePassword(newPassword, extraMetadata?)` (`AuthContext.tsx`, wraps `supabase.auth.updateUser({ password, data: extraMetadata })` — a successful reset here also passes `{ password_set: true }`, so an invited user who resets their password instead of using the account-setup form isn't gated again afterward). `/reset-password` is registered in `App.tsx` as a fully public route, deliberately outside `ProtectedRoute`/`ProfileProvider`/the onboarding-and-firm-gate tree, so nothing redirects the recovery session away before the form renders and it works whether or not the user has a profile yet. Shared password rules (`validateNewPassword`, min length) live in `lib/passwordValidation.ts`, used by both the sign-up form and this page. `signUp`/`signIn`/`resetPassword`/`updatePassword` all pass their raw Supabase error through `lib/authErrors.ts`'s `mapAuthError(raw, context)` before returning it, so `LandingPage.tsx`/`ResetPassword.tsx` never show GoTrue's raw wording (e.g. `over_email_send_rate_limit`/"email rate limit exceeded", which Supabase's built-in sender hits easily since it's shared across sign-up confirmation, password reset, and invite emails at ~2/hour/project) — see "Firm accounts → Invites/Frontend" above for the invite-side half of this same fix.
5. Sign-out is available both in `pages/Settings.tsx` (Account section) and as a link in `components/Sidebar.tsx` — both call `signOut()` then navigate to `/login`.
6. `components/AccountSetupGate.tsx` wraps the authenticated `/*` app-shell route (inside `ProtectedRoute`, outside `ProfileProvider`/`FirmProvider`/`StorageGate`) and blocks it with a full-screen "Finish setting up your account" form for any signed-in user `lib/firmInvites.ts`'s `needsAccountSetup()` still says needs one (an invited user with no password set yet) — see "Firm accounts → Invites/Frontend" above for the full story; it exists because that check used to only run on `/invite/:token` right after accepting, missing anyone who joined a firm another way.

**Important:** Auth (who you are) and `StorageMode` (`'local' | 'cloud'`, where your data lives) are independent axes, chosen at `/onboarding` and persisted in the `profiles` table (see "Local-First Storage" below). Both modes are fully implemented; the mode can also be changed later from `pages/Settings.tsx`'s "Storage Mode" section (see "Switching Storage Mode" below).

`currentUserId` in `App.tsx` is the authenticated Supabase `user.id` (via `useAuth()`) — used for `assignedTo`/`actorId` on tasks and activity events, and as the id of the "you" entry seeded into Team Members.

### Two-step sign-in and session security

- **Two-step sign-in** (Supabase Auth TOTP, optional per person): `components/TwoStepSettings.tsx` in Settings → Account; helpers in `lib/mfa.ts`; `components/MfaGate.tsx` (inside `ProtectedRoute`) and `/reset-password` show `components/MfaChallenge.tsx`. **The database is what enforces it**: `mfa_satisfied()` (`20261224000000_two_step_sign_in.sql`) is part of `is_firm_member()` and `has_firm_role()`, a restrictive "two-step sign-in" policy covers per-person tables and `storage.objects`, and the `a_require_mfa` triggers on `firm_members`/`firm_invites` cover SECURITY DEFINER RPCs. **A new per-person table needs the same restrictive policy**, and a new SECURITY DEFINER RPC that checks `auth.uid()` itself must call `mfa_satisfied()`. `api/_lib/auth.ts` applies the same rule to API calls. Someone who loses their only authenticator is reset by deleting their factor in the Supabase dashboard, after checking who they are.
- `signOut()` ends this device's session only; `signOut({ everywhere: true })` ends all of them (Supabase's own default is all).
- **Opening files**: always `lib/openDocument.ts`, never `URL.createObjectURL` + `window.open`. A blob: URL runs as our own site, so only PDFs and photos open in a tab.
- **Admin console**: with `ADMIN_EMAILS` set (comma-separated, server-only), each admin uses their own Edamame account plus two-step sign-in, `admin_audit_log` records what they open and change, and the shared `ADMIN_USERNAME`/`ADMIN_PASSWORD` stops working. Unset, the shared login still works. `ADMIN_SESSION_SECRET` is needed either way.
- **Issue drafts are signed** (`api/_lib/issueDraft.ts`): `file-github-issue.ts` only posts text Edie drafted for that same person in the last 24 hours, with mentions and non-GitHub links removed.
- **Invite links** only use our own origins (`requestOrigin()` in `api/_lib/firms.ts`); set `APP_URL` when the app gets its own domain.
- Open items: `docs/plans/pre-release-security.md`.

### Local-First Storage

**No app data lives in the browser.** Local mode stores every record as a JSON file in a real folder on disk that the user links via the File System Access API (Chrome/Edge only) — not IndexedDB, not `localStorage`, not OPFS. The intent: a lawyer with multiple machines points the app at a folder inside Dropbox/OneDrive/iCloud Drive and that folder *is* their data, portable across devices without a server. Cloud mode (Supabase Postgres tables + Storage) is the other half of this same split, for practitioners who want any-device access without managing a linked folder.

- **`profiles` table** (Supabase, migration at `supabase/migrations/20260722000000_create_profiles.sql`, RLS-scoped to `auth.uid()`) holds account-level settings that must follow the user regardless of device: `storage_mode`, `theme`, `sidebar_collapsed`, plus `linked_folder_name`/`linked_at` for display. `services/profileService.ts` wraps reads/writes; `contexts/ProfileContext.tsx` fetches it right after login and exposes `useProfile()`.
- **The one sanctioned browser-side exception**: a `FileSystemDirectoryHandle` is a browser-native object that can't be serialized to Supabase or a file, so the permission handle to reconnect to the linked folder is persisted client-side in a dedicated IndexedDB store, `lib/folderHandleStore.ts` (one record per `userId`, holds no case data). `contexts/LocalFolderContext.tsx` owns the link/reconnect/redirect lifecycle (`linkFolder`, `reconnect`, `changeFolder`) and exposes a `status` (`'unlinked' | 'needs-permission' | 'ready'` etc.) that `App.tsx`'s `StorageGate` uses to show `components/LinkFolderGate.tsx` instead of the app shell until access is granted.
- **Repositories** (`repositories/filesystem/index.ts`): `createFilesystemRepositories(rootHandle)` implements the same `Repositories` interface as before (`repositories/types.ts`), backed by `lib/fsStorage.ts` (a File System Access API wrapper — `writeJson`/`readJson`/`writeBlob`/`readBlob`/`listFiles`/`copyTree`, etc.) instead of Dexie/OPFS. Every entity gets one JSON file per record (`clients/{id}.json`, `cases/{id}.json`, ...), chosen deliberately over a single DB file so that if the linked folder is synced via Dropbox/OneDrive and two machines write near-simultaneously, the conflict is scoped to one record instead of the whole dataset. `activity-events/` is append-only, one file per event (`{isoTimestamp}-{eventId}.json`), for the same reason. Document file bytes live at `Document.filePath` as real files (set by `components/DocumentUpload.tsx`), replacing the old OPFS-backed blob store. The Activity Feed, per-case Document Checklists, and Edie's case chats go through this same repository layer (`repos.activity`, `repos.checklist`, `repos.chat`) instead of ad hoc `localStorage`. `repos.teamMembers` also lives here, but only local mode reads/writes it now — see "Firm accounts" below for why cloud mode doesn't. Since a linked folder belongs to exactly one user by construction, there's no per-row `userId` ownership check the way the old Dexie repositories needed.
- **Settings → Data Storage** (`pages/Settings.tsx`) shows the linked folder and a "Change Folder" button (`LocalFolderContext.changeFolder()`): picking an empty target copies the existing folder's contents over via `copyTree`; picking a folder that already has Edamame data in it (e.g. a second machine linking to an already-synced folder) adopts it as-is rather than overwriting.
- **No migration path** from the old Dexie/localStorage era — this was a clean cutover with no existing users at the time.
- **Cloud repositories** (`repositories/cloud/index.ts`): `createCloudRepositories(userId, firmId)` implements the same `Repositories` interface, backed by Supabase Postgres tables (one per entity, schema at `supabase/migrations/20260802000000_create_cloud_data_tables.sql`) instead of JSON files. Since the firm accounts migration (see "Firm accounts" below), every firm-scoped table's queries filter on `.eq('firm_id', firmId)` rather than `user_id` — RLS enforces the same thing server-side, this is the second line of defense — and every insert still sets `user_id` too, kept as "created by" for audit. `notifications` stays `user_id`-scoped (per-person, not per-firm). Document blobs go to the private `documents` Supabase Storage bucket: new uploads at `{firmId}/{Document.filePath}`, with reads/deletes trying that path first and falling back to the legacy `{userId}/{Document.filePath}` prefix used before firms existed — storage RLS accepts both, so nothing needs copying. Nested filesystem layouts (`case-notes/{caseId}/`, `checklist/{caseId}.json`, etc.) are flattened into flat tables filtered by `case_id` — Postgres doesn't need per-record files to scope sync conflicts the way a Dropbox-synced folder does.
- **Switching Storage Mode**: `pages/Settings.tsx`'s "Storage Mode" section lets a user switch between local and cloud after onboarding (previously fixed for the account's lifetime). `repositories/migrate.ts`'s `copyAllData(source, dest)` copies every entity (including document blobs, via `getFileData`/`create`) from the currently active repositories into the other mode's repositories; the page then calls `updateProfile({ storageMode })` and does a full `window.location.reload()` so `StorageGate`/`RepositoryProvider` re-initialize cleanly rather than reconciling in-memory state against a swapped backend. Cloud → local requires picking an empty folder (rejects non-empty targets, unlike `changeFolder()`'s adopt-as-is behavior); local → cloud leaves the local folder untouched as a backup.
- **Usage tracking** (GitHub #39; plan in `docs/plans/usage-tracking-and-ai-costs.md`, U.2 onwards): **the source of truth is the server-written `platform_events` ledger** (`supabase/migrations/20261207000000_platform_usage_ledger.sql`) — one row per usage event (`ai_call`, `app_opened`, `case_opened`, `case_closed`, `client_created`, `storage_mode_set`), carrying `user_id`, `firm_id` (null in local mode; `on delete set null` so deleting a firm keeps cost history), `storage_mode`, and for `ai_call` the `feature`, the model that actually answered, input/cached/output/thinking token counts, `cost_usd` and `pricing_version`. It is written **only** by root-level `api/` functions with the service role, via `api/_lib/ledger.ts`: RLS is on with no policies and `anon`/`authenticated` have every privilege revoked, so the browser can neither read nor write it. `ledger.ts`'s `accountContext(userId)` looks up `storage_mode`/`current_firm_id` from `profiles` with the service role (cached 60s per function instance; local/no firm if there's no profile row) — user, firm and storage mode always come from the verified session, never a request body. `recordEvent(evt)` rejects unknown types, strips `metadata` to the per-type `ALLOWED_METADATA` allow-list (short-string ids/enums, finite numbers, booleans only; the one nested object allowed is `app_opened.counts`, numbers only) so **no client details ever reach the ledger**, generates an `event_id` if missing and inserts with `Prefer: resolution=ignore-duplicates` (idempotent retries), and **never throws** — a failed write is `console.error`'d so logging can't break the feature. AI cost comes from `api/_lib/aiPricing.ts`'s per-model table (`{ inputPerM, cachedInputPerM, outputPerM, version }`; `estimateCostUsd(model, usage)` bills non-cached input at the input rate, cached input at the cached rate, output *and thinking* at the output rate; an unknown model → `costUsd: null`, never zero; `usageFromGemini()` maps Gemini's `usageMetadata`) — prices are dated rows per model (`pricingFor(model, at)` picks the row in force on that UTC date): Gemini 3.8/3.6 Flash at the introductory $0.75 input / $0.075 cached / $3.75 output per million through 31 Dec 2026 (`pricing_version` `gemini-flash-2026-intro`), then $1.50 / $0.15 / $7.50 from 1 Jan 2027 (`gemini-flash-2027`) — taken from third-party trackers and Vertex's intro-price note on 7 Dec 2026, to confirm against ai.google.dev/pricing; a price change is a new dated row, never an edit. `api/_lib/gemini.ts`'s `callGemini`/`streamGemini` tag every returned `Response` with `x-edamame-model` (which model answered, primary or fallback), `x-edamame-attempts` (HTTP requests made) and `x-edamame-fallback`, read via `geminiCallInfo(response)`. U.3 logs every AI call; since U.7 the recording happens inside the AI layer's `generate()`/`stream()` (see "Dual Runtime Model"). **App events (U.4)** come in through `api/track.ts` (POST, Bearer-authed, 401 without a session): body `{ events: [{ event_id, type, occurred_at, metadata }] }`, at most 20 per call (a bigger batch is rejected with 400, nothing recorded — the client always chunks); only `app_opened`/`case_opened`/`case_closed`/`client_created`/`storage_mode_set` are accepted (`ai_call` is server-only); user comes from the session and firm/storage mode from `accountContext()`, never the body; `occurred_at` is clamped to the last 24h; client event ids must be 1–63 chars of `[A-Za-z0-9_-]` and are stored namespaced as `{userId}:{id}` so one user can't pre-empt another's id under the ledger's on-conflict-ignore, while `app_opened`'s id is forced to `app_opened:{userId}:{UTC date}` (one per user per day) and its `counts` metadata is kept only for local-mode accounts; responds 202 `{ accepted }`. The browser side is `src/services/usageTracking.ts`: `track(type, metadata)` queues events and flushes them in one POST ~2s later (chunked to 20) and on `pagehide` via `fetch(..., { keepalive: true })`, retries once, never throws; `flushUsageEvents()` is awaited before the storage-mode switch reloads the page; `trackAppOpened(userId, counts?)` sends at most once per user per local day (last date kept in `localStorage` under `edamame:usage:app-opened:{userId}` — a marker, not app data). Wired in `App.tsx` (`case_opened` beside `pushUsageEvent('case_created')`, `client_created` in `handleAddClient`, `case_closed` with `outcome` in `handleUpdateCase`, `app_opened` after the initial data load with local-mode counts `cases_total`/`cases_open`/`clients_total` — no `files_total`, since documents have no `getAll()`, and `storage_mode_set` at onboarding and `StorageGate`'s switch-to-local escape hatch) and `pages/Settings.tsx` (storage-mode switch, `from`/`to`); `team_member_added` is not tracked. **All of it is a no-op unless `VITE_USAGE_TRACKING_ENABLED` is `'true'`** (set on the Vercel project since 2026-12-07, while the app isn't public). **Page views and opt-out (2026-12-09):** `page_viewed` (metadata `page` only, one of `TRACKED_PAGES` — the same list in `src/lib/pageViews.ts` and `api/_lib/ledger.ts`, a parity test keeps them equal; `pageForPath()` maps `/cases/:id` to `case_details`, never the id) is sent by `App.tsx`'s `AppShell` on each route change via `trackPageView()`, deduped for repeats. `profiles.usage_tracking_opt_out` (Settings → Privacy, "Share usage counts"; `api/track.ts` reads it with `accountContext(userId, {}, { fresh: true })`, skipping the 60s cache, so it applies to the next batch) makes `api/track.ts` answer `202 { accepted: 0, optedOut: true }` and the client stop queueing (`setUsageTrackingOptOut()`); `ai_call` is still recorded server-side (limits and billing), as the policy says. The privacy policy is the public `/privacy` page (`pages/Privacy.tsx`, text in `lib/privacyPolicy.ts`, a draft with a placeholder contact `privacy@example.com`); `components/PrivacyNoticeBanner.tsx` shows once per `PRIVACY_NOTICE_VERSION` (dismissal saved in `profiles.privacy_notice_seen_version`) when the flag is on. Plan: `docs/plans/privacy-notice.md`. `api/track.ts` also caps app events at `MAX_APP_EVENTS_PER_DAY` (2000) per user per 24h — counted with `ledger.ts`'s `recentAppEventCount()`, a HEAD count over the same 24h window `occurred_at` can be backdated into; 429 past it, fails open if the count can't be read — and its `accepted` is the number of rows actually written. The older client-side `UsageEvent` (`types.ts`, `repos.usage`, `usage-events/` locally / `usage_events` table in cloud, logged by `App.tsx`'s `pushUsageEvent` for `case_created`/`client_created`/`team_member_added`/`eligibility_check`) remains **only** to feed `pages/Settings.tsx`'s read-only "Usage" box until the U.6 reporting views replace it; `/api/check-eligibility` still returns its `usage` (tokens plus `estimatedCostUsd`, now priced via the table above against the model that answered, `0` for an unpriced model) to the client for that box. **Daily snapshots (U.5):** for cloud firms, `GET /api/cron/usage-snapshot` (served by `api/cron.ts`, handler `api/_lib/cron/usageSnapshot.ts`; Vercel Cron, `0 17 * * *` in `vercel.json`, ≈3–4am Sydney) makes one service-role RPC to `snapshot_all_firms(p_as_of)` (`supabase/migrations/20261207000100_usage_snapshots.sql`), which counts every firm's cases (total/open/closed by `stage`, plus `cases_by_visa`), clients, tasks, custom templates, `documents` rows, `documents`-bucket bytes and active members in one set-based statement and upserts `usage_snapshots` on `(firm_id, as_of)` (UTC date) — re-running the same day just refreshes the row. Legacy `{userId}/` storage objects are attributed only to that user's personal firm (the oldest firm whose `created_by` is them, matching the 1F backfill), so a user in several firms isn't double-counted. It reuses the same `CRON_SECRET` env var as the keepalive job (`/api/cron/keepalive`, `api/_lib/cron/keepalive.ts`, which accepts any request when `CRON_SECRET` is unset; `Authorization: Bearer <CRON_SECRET>`, which Vercel Cron sends automatically) but **fails closed** — with `CRON_SECRET` unset it refuses every request, since it runs a service-role write — and needs `SUPABASE_SERVICE_ROLE_KEY`. Local-mode totals come only from `app_opened`'s `counts` (U.4), non-authoritative. **Reporting (U.6):** `supabase/migrations/20261207000200_reporting_views.sql` adds a `reporting` schema (no access for `anon`/`authenticated`, not exposed to PostgREST) with `monthly_usage_by_account`, `ai_cost_by_feature_model`, `active_users` and `latest_snapshot`, read from the Supabase SQL editor — see `docs/reporting/queries.md` for how, and saved queries. The older client-side `UsageEvent` (`types.ts`, `repos.usage`, `usage-events/` locally / `usage_events` table in cloud, logged by `App.tsx`'s `pushUsageEvent` for `case_created`/`client_created`/`team_member_added`/`eligibility_check`) remains **only** to feed `pages/Settings.tsx`'s read-only "Usage" box until the U.6 reporting views replace it; `/api/check-eligibility` still returns its `usage` (tokens plus `estimatedCostUsd`, now priced via the table above against the model that answered, `0` for an unpriced model) to the client for that box.
- **AI limits** (Edie guardrails E2, `docs/plans/edie-guardrails.md`): every AI endpoint (`focus-chat`, `check-eligibility`, `generate-tasks` incl. `mode: 'additions'`, `scan-passport-gemini`) makes **one begin/finish pair** through `api/_lib/aiLimits.ts`: `beginAiTurn(auth, endpoint, { feature })` (call it after validating the request, so a bad request uses no turn) checks the kill switches — `AI_ENABLED` (all) and `EDIE_ENABLED` (Edie only), on unless set to `false`, → `503 { code: 'ai_disabled' }` — then calls the `ai_begin_turn(endpoint)` RPC **as the user** (anon key + their own Bearer token, never the service role); over a limit → `429 { code: 'ai_limit', error, reason, retryAfterSeconds }` + `Retry-After` via `sendAiTurnRefusal()`, with a plain message ("You've reached Edie's hourly limit. Try again in 12 minutes."). Otherwise it returns a turn whose `turn.tracker` is the ledger tracker passed to the AI layer as `log`, and `await turn.finish(ok)` (before the response ends) writes the `platform_events` ledger event *and* completes the `ai_turns` row with the summed tokens, in parallel. **Two records, two jobs:** `platform_events` stays the source of truth for **cost** and admin reporting; `ai_turns` (`supabase/migrations/20261207000300_ai_turns.sql`) is the **limiter** and the user-facing "AI usage" readout. Limit endpoints are `edie` (40/hour, 200/day per user) | `eligibility` (20/60) | `task_plan` (20/100, "Suggest extra tasks" included) | `passport_scan` (20/100), plus a 2M tokens/day firm budget across all endpoints (Cloud only: `profiles.current_firm_id` when `storage_mode = 'cloud'`). **The numbers live in the `ai_limits` table** (the RPC can be called directly with a user token, so it can't take limits as arguments); `aiLimits.ts`'s `AI_LIMITS`/`FIRM_DAILY_TOKEN_BUDGET` only mirror them for messages and tests — change both together. `ai_begin_turn` serialises per user with `pg_advisory_xact_lock` (row locks don't serialise an empty window) and inserts an in-flight placeholder that counts toward the limit even if it never finishes; `ai_finish_turn(turn_id, finish_key, …)` only completes the caller's own in-flight row, once (`finish_key` isn't readable through the table). E3's refusal cooldown is built at that hook by `20261207000400_edie_scope_cooldown.sql` (see "Edie topic check" below). **The limiter fails open**: if its RPC can't run (migration missing, error, 2s timeout) the request goes ahead and the failure is `console.error`'d — the kill switches cover emergencies. Scripts (`scripts/ai-eval/`) call the AI layer with `log: null` and never go through `beginAiTurn`, so limits don't apply to them. Frontend: `lib/aiErrors.ts` treats `ai_limit` and `ai_disabled` like `ai_busy` (show-as-is), so the Visa Advisor, task plans/suggestions and the passport scanner show the message where their errors already appear; Edie (`useEdieChat.ts`) shows a limit as its reply and, after a `503 ai_disabled`, replaces the chat box with the notice (`unavailableNotice`). `pages/Settings.tsx`'s Usage section has an "AI usage · last 30 days" table (uses, tokens, limit hits per feature) from the `ai_usage_summary()` RPC via `lib/aiUsage.ts` — firm totals for owners/admins in Cloud mode, otherwise the user's own (Local mode too, since everyone is signed in).
- **Edie topic check** (Edie guardrails E3, `docs/plans/edie-guardrails.md`): policy is **advise, don't write** — Edie helps with AU/NZ immigration, study abroad, the open case and Edamame itself, explains what a client email / letter / GS statement / study plan should cover and reviews a pasted draft, but won't write client emails, email templates, general letters, statements for someone to submit, assignments or test answers (incl. IELTS/PTE essays), and won't do maths, coding or general writing. Three layers: (1) `api/_lib/edieScope.ts`'s `checkEdieScope()` runs in `api/focus-chat.ts` right after `beginAiTurn()` and before the main call — one small structured-JSON `generate()` (feature `edie_scope`, model `AI_MODEL_EDIE_SCOPE`, `maxOutputTokens` 512) that sees **only the newest user message and the page name**, never history or case data; out of scope → the fixed refusal ("I can only help with immigration, study-abroad and Edamame questions, so I can't help with that one.") streamed as Edie's reply, the main model never called, outcome `refused_scope`. Skipped for a short greeting/thanks (≤20 chars, every word from a fixed vocabulary) and for a Case Details skill: `useEdieChat`'s `sendText(text, skill)` sends `skill` (`lib/ediePage.ts`'s `EDIE_SKILL_PROMPTS`, mirrored server-side, a test checks they match) and the server skips the check only when the id is allow-listed, the message is exactly that skill's text and the page is `case-details`. If the check fails it retries once on the fallback model only (`AiRequest.modelRoute`: `'primary'` then `'fallback'`; 4s then 2s, via an abort signal non-streamed Gemini calls now honour); if that fails too a keyword list refuses obvious misuse and anything else gets a **limited answer** (no tools, `maxOutputTokens` 600), both outcome `scope_check_failed`. The check's calls go on the Edie request's own tracker, so they're folded into the same `edie` ledger event (tokens, cost, `metadata.turns`) and the same single `ai_turns` row. (2) The same policy, spelled out, in `focusChatPrompt.ts`'s system prompt (fixed text, still byte-identical per page); "Help draft correspondence" is gone. **Decision 6 (kept for now, pending the owner):** the *Draft cover letter* (to Home Affairs for the case's visa application) and *Draft consultation checklist* skills stay — the agent's own work product — and both the classifier and the system prompt allow them. Case Details' rule-based *Chase client* / *Request N missing documents* suggestions (`lib/caseOverview.ts`) now ask what the client message should cover rather than for the email. (3) Refusal cooldown in `ai_begin_turn` (`supabase/migrations/20261207000400_edie_scope_cooldown.sql`): `ai_limits` rows `edie.scope_refusals_per_hour` (5) / `edie.scope_cooldown_minutes` (15) — 5 `refused_scope` turns in the last hour → `429 { reason: 'cooldown' }` until 15 minutes after the latest one, message "You've asked several questions Edie can't help with. Try again in 15 minutes." Refused messages still count as Edie turns. `ai_usage_summary()` gains `scope_refusals`/`scope_check_failures`, shown under Settings' AI usage table (`lib/aiUsage.ts`; 0 until the migration is applied). Eval: `scripts/ai-eval/`'s `edie_scope` feature runs `fixtures/edie-scope.json` through `checkEdieScope()`, auto-scored pass/fail.
- **Eligibility Assessments**: `EligibilityAssessment` (`types.ts`) persists every report the Visa Advisor gets back from `/api/check-eligibility` — the wizard `inputs`, the full `options` (all assessed pathways with verdict/reasons/gaps), and optional `clientId`/`caseId`/`selectedSubclass` filled in as they become known. `repos.eligibility` (`getAll`/`getById`/`create`/`update`/`delete`/`getByCaseId`/`getByClientId`) follows the same per-entity pattern as the rest of the repository layer: one JSON file per record at `eligibility-assessments/{id}.json` locally; the `eligibility_assessments` table (RLS-scoped to `auth.uid()`, schema at `supabase/migrations/20260925000100_create_eligibility_assessments.sql`) in cloud. `pages/VisaAdvisor.tsx` (via `useRepositories()`, the same direct-access convention `pages/CaseDetails.tsx` uses) creates the record as soon as a report comes back — setting `clientId` if the advisor was opened from a client's page — and updates it with `caseId`/`clientId`/`selectedSubclass` if a case is opened from one of the pathways (`App.tsx`'s `handleOpenNewCase` returns the created case/client ids for this). `pages/CaseDetails.tsx` looks up the most recent assessment for its case and, if one exists, shows an "Eligibility assessment" header button opening `components/visa-advisor/EligibilityAssessmentModal.tsx` — a read-only view built from the same `components/visa-advisor/PathwayCard.tsx` (and shared `verdictStyles.ts`) that `VisaAdvisor.tsx`'s live report uses, so the two don't duplicate verdict/reasons/gaps rendering. `repositories/migrate.ts`'s `copyAllData`/`clearAll` include this entity like every other.
- **Task status** (Step 1 · Foundations 1B): `Task.status` (`TaskStatus` in `types.ts`: `not_started` | `in_progress` | `waiting_client` | `waiting_third_party` | `not_applicable` | `done`) replaces the old boolean `isCompleted` as the source of truth for a task's lifecycle — `isCompleted` is kept for one release as a derived mirror (`status === 'done' || status === 'not_applicable'`) so any remaining reader keeps working, but new code should use `lib/taskStatus.ts`'s `isTaskClosed()`/`isWaiting()` instead. `withStatus(task, status, reason?)` is the one place a status change is applied — it throws if `status` is `not_applicable` without a non-empty `reason`, which the UI always collects via an inline field (never `window.prompt`). Old rows/local JSON files that predate `status` are normalized on every read by both repositories' `normalizeTask()` call (`lib/taskStatus.ts`), which derives `not_started`/`done` from `isCompleted`. The cloud `tasks` table gained `status`/`status_reason` columns via `supabase/migrations/20260926000000_add_task_status.sql` (see "Production" below for the apply-before-deploy rule). Overdue counts (`Dashboard.tsx`, `lib/attention.ts`) exclude waiting tasks — the Dashboard shows a separate "Waiting on client" stat — and the Needs Attention list (`lib/attention.ts`'s `buildAttentionItems()`) always opens `TaskDetailModal` rather than navigating to the case (use the modal's "Go to Case" link for that), showing the rule "Overdue first, then due today" and a "View all N" in-place expansion past 5 items.
- **Template task timing** (Step 1 · Foundations 1E): `WorkflowStep` (`types.ts`) carries a stable `key`, an optional `timing` (`StepTiming` — an anchor: `case_start` | `previous_step` | another step's start/done | a `DeadlineKind` deadline, plus `offsetDays`, an optional `durationDays` min–max estimate, and `fixed` for a legally-set window), and `isGate`. `lib/scheduleFromTemplate.ts`'s pure `scheduleFromTemplate()`/`reschedule()`/`typicalLength()` turn a template's steps into dated items (see its own doc comments for the "no day-0 by default" and provisional-date rules). A `deadline` anchor with no known date (the common case — e.g. an invitation window before the invitation exists) is provisionally anchored on the furthest date any step has resolved to so far in the run, not `caseStartDate` (fixed post-1E: it used to reset all the way back to case start, silently discarding whatever chain of earlier steps — skills assessment, EOI, etc. — actually leads up to that deadline, which both understated a live case's downstream task dates and undercounted `typicalLength()`'s figure, e.g. Subclass 189's "Typical length" was showing ~3–4 months against a step chain that actually implies ~5–8). `lib/templateTiming.ts`'s `normalizeTemplate()` assigns stable keys to any step missing one (legacy/custom templates) and is called on every template read by both `repositories/filesystem/index.ts` and `repositories/cloud/index.ts`. `lib/describeTiming.ts` turns a step's `timing` into the Templates page's plain-words line (e.g. "2 days after Skills assessment is done · takes 28–84 days", or "Within 60 days of invitation received" for a `fixed` step) and formats `typicalLength()`'s output as "Typical length: X–Y days/weeks/months". `pages/Templates.tsx`'s card view renders this as a per-step timeline with a "Set by law" chip only on `fixed` steps (an estimate — the default — gets no chip, to avoid an "ESTIMATE" badge on nearly every step) and a "Gate" marker, both with a tooltip that also works on keyboard focus (`tabIndex`/`focus-visible` + a `role="tooltip"` shown on `group-hover`/`group-focus`). Rather than repeating the "Timing not yet reviewed by a registered agent" notice on every unverified card, a single page-level note above the grid covers it (shown whenever any visible template has steps and `timingVerified === false`) and also recaps what "Set by law" and "Gate" mean; each affected card additionally gets a small neutral "Not yet reviewed" chip (same tooltip pattern) rather than the old per-card amber box, while `WorkflowTemplate.timingVerified` itself is unchanged (every system template in `lib/seedData.ts` ships `false` until a registered agent signs off). Custom templates get a full step editor (add/remove/reorder, per-step title/description/anchor/offset/duration/fixed/gate) that validates with `scheduleFromTemplate()` before allowing Save — cycles and missing-anchor errors block saving. System templates stay read-only; "Duplicate to customise" copies one into a new custom template (new id, `userId` set, title suffixed "(copy)", `version: 1`, `timingVerified: false`). Editing a custom template increments `WorkflowTemplate.version` and resets `timingVerified` to `false`. The cloud `workflow_templates` table gains `version`/`timing_verified` columns via `supabase/migrations/20260926000200_template_version.sql`. **Task-generation integration**: `Task` (`types.ts`) gained `stepKey` (the `WorkflowStep.key` it was generated from), `dateLocked` (set on any manual date edit — never recalculated again), and `datePending` (a provisional, duration-estimated date shown as "Estimated" in the UI); `Case` gained `templateVersion` (which template version last generated/rescheduled this case's tasks). `lib/tasksFromTemplate.ts` is the pure orchestration layer `pages/NewCase.tsx`, `lib/openCaseFromAdvisor.ts`, and `pages/CaseDetails.tsx` all share: `templateHasTiming()` decides whether a template gets the deterministic scheduler or the old AI-only flow; `buildTemplateTaskDrafts()` wraps `scheduleFromTemplate()`; `knownAnchorsFromDeadlines()` builds the scheduler's `KnownAnchors.deadlineDates` from a case's own `Deadline` rows; `rescheduleCaseTasks()` wraps `reschedule()` and returns only the tasks whose date actually changed, ready to persist. `App.tsx`'s `rescheduleCaseFromSnapshot()` calls it from `handleUpdateTask()` (when a `stepKey`-carrying task closes) and `handleAddDeadline()`/`handleUpdateDeadline()` (when a case deadline is added/updated), persisting and applying only the changed tasks. `api/generate-tasks.ts` gained a second mode: `mode: 'additions'` (with the case's already-scheduled steps) returns `{ additions: [{ title, description, reason, anchorStepKey?, offsetDays }] }` instead of a whole plan — `services/geminiService.ts`'s `suggestAdditions()` calls it, and `CaseDetails.tsx`'s "Suggest extra tasks with AI" renders each with Accept/Reject; the legacy (no `mode`) request/response shape is unchanged for templates with no timing. `NewCase.tsx`/`openCaseFromAdvisor.ts` only ever create a timed template's tasks deterministically (labelled "Generate tasks from work plan" instead of "Generate plan", the AI flow) — they don't call the AI-suggestions endpoint themselves, on the theory that a case's specific circumstances are better judged once the case (and its description) actually exists; both surfaces say so with a hint pointing at the case page. The cloud `tasks`/`cases` tables gain `step_key`/`date_locked`/`date_pending` and `template_version` columns via `supabase/migrations/20260926000250_task_step_fields.sql`.
- **Visa Types, Phases, substreams** (Work Plans spec, step 2): `VisaType` (`types.ts` — one row per subclass + substream: `subclass` code as stored on cases/plans, e.g. "189"/"820", `name`, `substream` ('' = none), `note`, `isSystemDefault`, `systemKey`, `hidden`) and `CasePhase` (`name`, `position`, `required`, `hidden`, `systemKey`) are firm-level reference lists edited in **Configuration → Work Plans** (`components/configuration/VisaTypeSettings.tsx`, `CasePhaseSettings.tsx`). Both follow the Document Types pattern: `repos.visaTypes`/`repos.casePhases` (one JSON file per row under `visa-types/`/`case-phases/` locally; the firm-scoped `visa_types`/`case_phases` tables in cloud, with a `(firm_id, system_key)` unique constraint that makes concurrent seeding safe), seeded per firm on load by `lib/visaTypes.ts`'s `ensureSystemVisaTypes()` / `lib/casePhases.ts`'s `ensureSystemCasePhases()` — matched by `systemKey`, so new shipped defaults appear without re-adding anything a firm hid or edited. `contexts/VisaConfigContext.tsx` (`useVisaConfig()`, wraps the app shell next to `DocumentTypeProvider`) loads both and enforces the rules: built-in rows hide rather than delete, edited built-ins can Reset, Consultation (`required`) is always first and can't be renamed/hidden/removed, and "Not Confirmed" can't be added as a Visa Type. **Not Confirmed** is the hardcoded subclass value `NOT_CONFIRMED_SUBCLASS` (`'not_confirmed'`, `types.ts`) for consultation-only plans and cases — never stored in `visa_types`; use `lib/visaTypes.ts`'s `isConfirmedSubclass()` to tell a real subclass from blank/Not Confirmed, and `subclassChip()`/`subclassShortLabel()`/`formatSubclass()` to display one (never render `visaSubclass` raw). `WorkflowTemplate.visaSubstream` and `Case.visaSubstream` (always unset unless the subclass is confirmed) are picked with the shared `components/SubclassSubstreamFields.tsx` (substream list filtered to the chosen subclass via `substreamsFor()`, cleared on subclass change via `substreamAfterSubclassChange()`, and a value already saved on the record stays selectable even if its Visa Type was hidden since) in the Work Plan editor, Case Details' Edit case form (which now saves through `onUpdateCase` so App state and the `visaSubclass` prop update), New Case (defaults from the chosen plan), and Visa Advisor's Open Case panel (subclass locked to the pathway; `OpenCaseParams.visaSubstream`). See the next bullet for how phases attach to steps and tasks.
- **Phases on steps and tasks** (Work Plans spec, step 3): `WorkflowStep.phase` and `Task.phase` hold a *phase ref* — a built-in phase's `systemKey` (`'consultation'`, `'prerequisites'`, …) or a firm-added phase's `id` — so system plans can name phases without knowing any firm's ids and a renamed built-in keeps its tasks. All the rules live in the pure, unit-tested `lib/phaseGrouping.ts`: `resolveStepPhases()` (own phase, else inherit from the previous step, else Consultation; Not Confirmed plans are always Consultation), `orderStepsByPhase()` (the Work Plan editor's Save: stable sort by phase order, after rewriting every `previous_step` timing anchor as an explicit `{ type: 'step', edge: 'done' }` anchor on that same step — the scheduler treats them identically — so moving a step between phases never changes what it counts from), `buildCasePhaseView()` (a case's tasks grouped into non-empty phases in phase order; the **current task** is the first open task in phase order then date — this replaces `currentFocusTask()` whenever the case has any phase info, i.e. `hasPhases`; current phase = that task's phase, the last phase once everything is closed, Consultation with no tasks; a task with no `phase` falls back to its plan step's phase via `stepKey`, then the previous task's in date order), and `phaseChoicesForCase()` (what Add task offers: the phases the case uses, or every visible phase if none; default = current phase; locked to Consultation for Not Confirmed). System plans get their step phases from `lib/seedData.ts`'s `SYSTEM_STEP_PHASES` (+ per-plan overrides), chosen so each shipped plan's phases already run in phase order — `seedData.test.ts` enforces it, so grouping never reorders a shipped plan. `lib/tasksFromTemplate.ts`'s `buildTemplateTaskDrafts()` stamps each draft's phase (NewCase, `openCaseFromAdvisor`, Case Details' "Generate tasks from work plan"). UI: `components/case-details/PhaseTaskGroups.tsx` renders Overview → Progress (default compact rows) and the Tasks tab (via `renderRow`, reusing `CaseDetails.tsx`'s full `renderTaskRow`, which bolds the current task) — only the current phase starts unfolded; done phases are ticked/struck-through, upcoming ones grey; cases with no phase info keep the old flat timeline / Pending+Completed lists. Case info shows a read-only **Phase** (never stored on the case; separate from `Case.stage`). Add task (Case Details' task modal, Dashboard → New Task when a case is linked) asks for the phase; accepted AI suggestions take the anchor step's phase, else the current phase. The cloud `tasks` table gained `phase` via `supabase/migrations/20261114000100_task_phase.sql` (plan steps already live in the `workflow_templates.steps` jsonb).
- **Subclass change → Work Plan, and the Case Manager list** (Work Plans spec, step 4). In Case Details' Edit case form, saving a change to a *real* subclass (from blank, Not Confirmed, **or another real subclass** — the user chose to prompt on real→real too, unlike the original spec) opens `components/case-details/ChangeVisaPlanDialog.tsx` instead of saving: pick a Work Plan (required; `lib/visaPlanChange.ts`'s `orderPlansForSubclass()` lists same-subclass plans first, same substream on top, and drops Not Confirmed plans) and what happens to current tasks — Do nothing (default) / Delete (second-click confirm) / Mark all as complete. `needsPlanPrompt()` decides when; going back to blank/Not Confirmed just saves. `buildPlanChange()` (pure, unit-tested) produces `{ updatedCase (new subclass/substream, templateId = chosen plan, templateVersion), deleteIds, closedTasks (withStatus 'done'), newTasks (one per plan step via buildTemplateTaskDrafts, dated from today, with phases) }`, applied in one batch by `App.tsx`'s `handleChangeCasePlan` (threaded through `CaseDetailsRoute` as `onChangeCasePlan`, alongside a new `templates` prop) — deliberately not a loop over `handleUpdateTask`/`handleDeleteTask`, whose closure-based state updates would clobber each other and toast per task; it writes one `tasks_planned` activity event. Cancel changes nothing. **Case Manager rows** (`pages/CaseManager.tsx`) keep the stage stepper and add a phase bar under it (`phaseProgressSegments()` — one segment per non-empty phase, flex-sized by task count, filled by done ratio, current phase ringed, accessible label + title listing each phase) with the current phase name; `lib/caseListFilters.ts`'s `phaseAheadOfStage()` shows "Phase is ahead of stage" when the current phase is Lodged/Decision/Post-decision but `caseStageGroup(stage)` is still `pre_lodgement` (the stage is never moved automatically). New filters next to At Risk: visa (`matchesVisaFilter()` — subclass, then substream; also Not Confirmed and "No subclass", using `effectiveSubclass()` = case's own subclass else its plan's) and current phase. The subclass chip on each row uses the same effective subclass.
- **Stage follows the tasks** (replaces the manual stage picker on Case Details): Case Details shows one read-only **Stage**, which is the current task's phase (`lib/phaseGrouping.ts`'s `buildCasePhaseView().currentPhaseName`). The top-bar chip in `components/case-details/CaseSummaryStrip.tsx` reads "Stage N of M · Name" via `lib/caseStageSync.ts`'s `phaseStagePositionLabel()`, where M counts only the phases this case has tasks in (the Tasks tab's groups), and Case info's single **Stage** row (`components/case-details/CaseOverview.tsx`) shows the same name. The old separate "Phase" row and the stage dropdown/backward-confirm are gone. `Case.stage` is still stored, because the Case Manager's stage groups/stepper/chip and `lib/risk.ts`'s "ready to lodge" rule read it. It is kept in step automatically by an effect in `App.tsx`'s `AppShell`, which runs `lib/caseStageSync.ts`'s pure, unit-tested `syncedCaseStage()` over every case whenever cases/tasks/plans/phases change. The mapping: Consultation → assessment, leaving draft/assessment/engaged alone; Prerequisites/Preparing → preparing; Ready to lodge → ready_to_lodge; Lodged → lodged, leaving info_requested alone; Decision/Post-decision → decision. A firm-added phase counts as the built-in phase before it (`builtInPhaseFor()`). Closed cases and cases with no phase info are never touched. The first pass after load is silent; later moves write a `case_stage_changed` activity event ("…as its tasks progressed"). This reverses 1C's "stage is never moved automatically" rule, which is why the Case Manager's "Phase is ahead of stage" hint (`phaseAheadOfStage()`) was removed. Closing is now **Case actions → Close case…** (same inline outcome picker, anchored under the Stage chip), and **Reopen case** sets `reopenStage()` (the tasks' stage, else preparing). `evaluateTransition()` is no longer used by Case Details. **One stage name everywhere**: `lib/caseStageSync.ts`'s `caseStageName(stage, view)` (the current phase's name, or `CASE_STAGE_LABELS` for a closed case or one with no phase info) is what Case Details (Case info, Edie's case context), `pages/CaseManager.tsx`'s row Stage chip and `pages/TeamDashboard.tsx`'s case rows (which now take `templates` and read `useVisaConfig()`) all display. The Case Manager row's old fixed 8-dot Draft→Closed stepper is gone; its progress bar is the per-phase segments, captioned "Stage N of M · x/y tasks", and the phase filter reads "Any stage". The board chips (Pre-lodgement / With Department / Closed) still group by the synced `Case.stage`.

- **Deadlines** (Step 1 · Foundations 1D): `Deadline` (`types.ts`) is an external, consequential date the agent doesn't control (visa/passport expiry, s56/s57 response, nomination validity, invitation window) — separate from a `Task`, whose date the agent sets. `repos.deadlines` (`getAll`/`getById`/`create`/`update`/`delete`/`getByCaseId`/`getByClientId`) follows the same per-entity pattern as the rest of the repository layer: one JSON file per record at `deadlines/{id}.json` locally; the `deadlines` table (RLS-scoped to `auth.uid()`, schema at `supabase/migrations/20260926000100_create_deadlines.sql`, with a nullable `firm_id` column and no FK yet — 1F adds the constraint + backfill) in cloud. Passport expiry is *derived, not stored*: `lib/deadlines.ts`'s `allDeadlines(stored, clients)` computes a virtual deadline (`id: passport:{clientId}`) from `Client.passportExpiry` at display time — the same display-time-recalculation pattern as auto-link — unless the agent already has a stored, open `passport_expiry` deadline for that client, in which case theirs wins. `lib/deadlines.ts` also has `urgency()` (`none` >14 days · `soon` ≤14 · `urgent` ≤7 · `critical` ≤2 or past) and `consequenceWeight()` (s56/s57 > invitation window > nomination validity > visa expiry > passport expiry > other), used to rank deadlines "by consequence, not age". `pages/CaseDetails.tsx`'s Deadlines panel (top of the Tasks tab) shows a countdown chip per deadline, an Add deadline form, s56/s57 quick-add presets (asks for the received date, defaults the due date to +28 days via `lib/dates.ts`'s `addDaysISO()`, editable since periods vary by request), and Mark met/Mark missed/Dismiss on open deadlines — an overdue open deadline shows a "Missed?" prompt but is never auto-resolved. `lib/attention.ts`'s `deadlineAttentionItemsFor()`/`mergeAttentionItems()` rank deadlines at urgency ≥ `soon` above tasks in the Dashboard's Needs Attention list; clicking one navigates to its case, or to the client's page (via the same `location.state.focusClientId` pattern `pages/Clients.tsx` already reads) for a deadline with no case. `lib/deadlineAlerts.ts`'s `buildDeadlineAlerts()` creates a `Notification` (via `repos.notifications`) when an open deadline crosses the 14/7/2-day thresholds, deduplicated by the deterministic id `deadline:{id}:{threshold}`; `App.tsx` runs this on every data load (there's no background job). `ActivityEvent.type` gained `deadline_added`/`deadline_resolved`, pushed from `App.tsx`'s `handleAddDeadline`/`handleUpdateDeadline`. `repositories/migrate.ts`'s `copyAllData`/`clearAll` include this entity like every other.

- **Case lifecycle stages + derived At Risk** (Step 1 · Foundations 1C): `Case.stage` (`CaseStage` in `types.ts`: `draft` | `assessment` | `engaged` | `preparing` | `ready_to_lodge` | `lodged` | `info_requested` | `decision` | `closed`) replaces the old `CaseStatus` (`open` | `in_progress` | `on_hold` | `closed`) as the source of truth for a case's progress — `status` is kept for one release as a read-only fallback and, on the cloud row, a derived mirror (`lib/caseStage.ts`'s `deriveLegacyStatus()`: closed→closed, onHold→on_hold, draft/assessment→open, else in_progress). `Case.outcome` (`CaseOutcome`: `granted` | `refused` | `withdrawn` | `lapsed`) is required once `stage` is `closed`; `Case.onHold` is a pause flag orthogonal to `stage`. New cases start at `draft` (`pages/NewCase.tsx`, `lib/openCaseFromAdvisor.ts`), not `engaged`. `lib/caseStage.ts`'s `normalizeCase()` fills in `stage`/`onHold` for a case that predates this field — legacy `open`/`in_progress` → `preparing`; `on_hold` → `preparing` + `onHold: true`; `closed` → `closed` with no outcome (the UI prompts for one the next time the case is opened) — called by both repositories' `getAll`/`getById`/`create`/`update` on every read/write, the same normalize-at-the-boundary pattern as `lib/taskStatus.ts`'s `normalizeTask()`. `lib/caseStage.ts`'s `evaluateTransition(from, to)` allows every stage-to-stage move (a real case can go backward) but flags `isBackward` (asks for an inline confirm) and `requiresOutcome` (moving to `closed` — asks for an outcome pick first); `lodged`/`info_requested` share a rank so toggling between them is never flagged backward. `caseStageGroup()` buckets a stage into `pre_lodgement` (draft→ready_to_lodge) / `with_department` (lodged, info_requested, decision) / `closed`, driving the Case Manager's board filters. The cloud `cases` table gained `stage`/`outcome`/`on_hold` columns via `supabase/migrations/20260926000050_add_case_stage.sql`. **At Risk is derived, never stored** — `lib/risk.ts`'s `computeCaseRisk(caseItem, tasks, deadlines, checklist?)` returns `{ atRisk, reasons[] }`, true when any of: an open deadline on the case is ≤14 days away; an overdue, non-waiting task exists, restricted to gate tasks (`WorkflowStep.isGate`, resolved via a task's `stepKey`) once the task carries one — a task with no `stepKey`, or one whose step isn't found, falls back to "any overdue task" (Step 1 · 1E resolved this TODO — see "Template task timing" above); the case is at `ready_to_lodge`, or lodged and not closed (`checklistAffectsRisk()`), and a checklist item is still `pending` (the `checklist` param is optional and only fetched by callers for cases at that stage, since there are few; an *empty* checklist is deliberately not a risk reason — agents may keep their own elsewhere — the case screens show only a soft notice, see "Checklist lifecycle"); or an s56/s57 deadline has ≤7 days left. `pages/CaseManager.tsx` replaced its old computed Active/Pending/At Risk/Completed filters (derived from task-completion %) with the three stage-group chips plus an At Risk chip that overlays any group (not a group itself), fetching checklists only for `ready_to_lodge` cases; each row shows a compact stage stepper (`lib/caseStage.ts`'s `CASE_STAGE_STEPPER`, task count secondary) and, when at risk, a red badge whose reasons are visible on hover *and* keyboard focus (not only a `title` attribute). `pages/CaseDetails.tsx`'s header replaced the old status dropdown with a stage-chip control built on `evaluateTransition()` (inline backward-move confirm, inline outcome picker before closing — no `window.prompt`/`confirm`) plus a standalone On hold toggle; a closed case with no `outcome` shows an amber banner prompting for one every time it's opened. Every stage change writes a `case_stage_changed` `ActivityEvent` via `App.tsx`'s `handleUpdateCase()` (the same `pushActivity` pattern as `handleAddDeadline`/`handleUpdateTask`), threaded down through `CaseDetailsRoute`'s `onUpdateCase` prop. Other stage/status consumers updated to the new model: `pages/Dashboard.tsx`'s `activeCases`, `pages/Clients.tsx`'s open-case count, `pages/TeamDashboard.tsx`'s case row label, and `lib/findOpenCaseForSubclass.ts` (+ its test) all use `lib/caseStage.ts`'s `isCaseClosed()` instead of comparing `status` directly.

**Production:** Supabase project `edamame-legal-flow` (wandering-pork's Org) backs both dev and prod, so a mistake in development reaches real data. Its Auth → URL Configuration Site URL is `https://edemame.vercel.app`, with `https://edemame.vercel.app/**` and `http://localhost:3000/**` allow-listed as redirect URLs. The Vercel project `edemame` has `VITE_SUPABASE_URL` / `VITE_SUPABASE_ANON_KEY` set for Production + Preview. Merging to `main` deploys to production; every pull request gets a preview, which uses the same live database.

**Migrations** (`supabase/migrations/`, run in filename order) are **not** applied automatically. Everything up to and including `20261224000000_two_step_sign_in.sql` is live (checked 2026-12-22). For a new one:

- Apply it **before** deploying the code that needs it. PostgREST rejects a write to a column that doesn't exist, so a late migration breaks every save on that table.
- Keep it safe for the version already running, since that keeps working against the new schema until the deploy finishes. If that isn't possible (`20260927000000_firm_roles.sql` changed the role values), apply it together with the deploy.
- Dry-run it in a rolled-back transaction or on a local copy first. There is no separate test database yet.
- State what it depends on and any deploy order in a comment at the top of the file, not here.
- A new table with case or client data needs the "firm rows" and "member case access" policies; a per-person table needs the "two-step sign-in" one.
- Never add the `reporting` schema to Supabase's API *Exposed schemas*: its views would publish every account's usage.

### Admin console (staff only)

`/admin` is the console for Edamame's owners (accounts, usage, AI cost, and publishing rule updates, the
only thing it can change), in the same SPA and
Vercel project but outside everything customer-facing: `App.tsx` renders it (lazy-loaded,
`pages/admin/AdminConsole.tsx`, `AdminActivityScreens.tsx`, `AdminScreens.tsx`, shared pieces in
`adminUi.tsx`, formatting in `lib/adminFormat.ts`) **outside** `AuthProvider`/`ProtectedRoute`/the
app shell, it's linked from nowhere, and it never touches a customer Supabase session. Since
`20261209000000_admin_activity_and_privacy.sql` it shows **account holders** (names, emails, firm
names — the privacy policy says so) plus counts, ids and money, but still **never client/case
content**: clients/cases are only counted or checked for existence by the holder's `user_id`.
Each screen has its own URL via nested routes (`/admin`, `/admin/people`, `/admin/activity`,
`/admin/accounts`, `/admin/accounts/:kind/:id`, `/admin/ai-costs`, `/admin/alerts`, `/admin/rules`); vercel.json's
SPA fallback and `/admin/(.*)` headers already cover them. Overview leads with people active in the
last 30 days (a daily column chart), then the setup funnel drawn as a stage path, then the latest
activity; People lists everyone with a six-marker setup path (confirmed email, chose storage, added
a client, opened a case, used AI, came back); Activity has areas opened (`page_viewed`), AI features
used, work done and a paged feed. Design brief (interface-design skill): calm practice register,
one focal figure per screen, sentence-case labels, tabular figures, borders not shadows, charts with
a screen-reader table. Design and trade-offs: `docs/plans/admin-console.md`. Not in the user manual
(customers never see it).

- **Sign-in, individual** (`ADMIN_EMAILS` set): each admin signs in with their own Edamame account and
  two-step sign-in, and what they open or change goes in `admin_audit_log`. See "Two-step sign-in and
  session security" above.
- **Sign-in, shared** (`ADMIN_EMAILS` not set): one login, no two-factor. `POST /api/admin/login` (`api/_lib/admin/login.ts`) checks
  `ADMIN_USERNAME`/`ADMIN_PASSWORD` in constant time (`api/_lib/adminAuth.ts`, sha256 +
  `timingSafeEqual`, ~500ms pause on failure) and sets an HttpOnly, SameSite=Strict, Secure (except
  localhost) cookie `edamame_admin`, `Path=/api/admin`, holding an HMAC-SHA256-signed `{ exp }`
  (8 hours). Every other `/api/admin/*` endpoint runs `requireAdmin()` first. **Fails closed**: if any
  of `ADMIN_USERNAME`, `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET` is unset (with the shared login), or the password is under 16
  characters, every admin endpoint returns 503 "Admin console isn't configured". **Attempt limit**:
  every sign-in is recorded *before* the password check via the `admin_login_attempt(ip_hash)` RPC
  (`20261209000100_admin_review_fixes.sql`; sha256 of the caller's IP, rows kept a day); past 10 per
  IP or 50 overall in 15 minutes it's a 429 even with the right password; a success deletes its own
  row (`admin_login_succeeded`). Fails open (logged) if the function is missing.
- **Env vars** (server-only, never `VITE_`; the owner sets them by hand in Vercel, never an AI
  agent): `ADMIN_USERNAME`, `ADMIN_PASSWORD` (16+ chars, random), `ADMIN_SESSION_SECRET` (32+ random
  bytes), plus the existing `SUPABASE_SERVICE_ROLE_KEY` for the reads.
- **Rotate the password**: change `ADMIN_PASSWORD` in Vercel and redeploy. The cookie's signing key
  is derived from both the session secret and the password, so rotating either one signs every
  existing session out.
- **Endpoints** (all served by ONE function, `api/admin.ts`, which dispatches on the action —
  `req.query.action`, falling back to the path segment of `req.url` — via `api/_lib/admin/router.ts`
  to per-action handlers in `api/_lib/admin/`; an unknown action is a 404; tests in
  `api/_tests/admin*.test.ts` go through the dispatcher): `login`/`logout` (POST),
  `me`, `rules` (GET and POST, the only one that writes), `overview?month=`, `accounts?month=[&format=csv]`, `account?kind=firm|user&id=`,
  `ai-costs?from=&to=` (≤366 days), `alerts`, `people`, `funnel?[from=&to=]`,
  `activity?[limit=&before=&before_id=&kind=&id=]` (newest first, ≤200, keyset paging on the last
  row's `occurred_at` + `event_id`, passed through as returned — never reparsed, since JS dates drop
  the microseconds),
  `engagement?from=&to=` (≤366 days, default 30). Data comes from the `public.admin_*` functions
  (`supabase/migrations/20261208000000_admin_reports.sql`) over service-role RPC, since the
  `reporting` schema isn't exposed to PostgREST; a missing function returns 503 `not_migrated`.
- **noindex**: `vercel.json` sends `X-Robots-Tag: noindex` for `/admin` and `/api/admin/*`, and the
  page adds a robots meta tag while mounted. Locally the API needs `vercel dev` (plain `npm run dev`
  has no `api/` functions; the page says so).

### Firm accounts (Step 1 · Foundations 1F)

Cloud mode is multi-user: every account belongs to a **firm**, and every firm-scoped table's rows
are shared with — and RLS-restricted to — that firm's active members. **Firms are cloud-only** — a
linked local folder belongs to one person by construction, so local mode stays single-user and has
no firm concept at all (`useFirm()` returns `firm: null` there and the app behaves exactly as
before this feature).

- **Schema** (`supabase/migrations/20260926000300_create_firms.sql`): `firms` (id, name,
  `created_by`), `firm_members` (`firm_id`, `user_id`, `role`, `status` `active`/`disabled`,
  `availability` `available`/`busy`/`offline` — replaces the old `TeamMember.status`), and
  `firm_invites` (`token_hash` — sha256 of a random token; the raw token only ever exists in the
  invite link/email, never stored). `profiles.current_firm_id` tracks which firm a user is
  currently acting as. Every data table (clients, cases, tasks, workflow_templates, case_notes,
  documents, team_members, activity_events, checklist_items, focus_conversations,
  document_types, usage_events, eligibility_assessments, deadlines) gained a `firm_id uuid not
  null` column, backfilled with one personal firm per pre-existing user (nobody's data moved or
  became visible to anyone new). `notifications`, `profiles`, and `agent_issue_filings` stay
  per-user, not firm-scoped — see the migration's own comment for why.
- **Roles** (Step 1 · 1G.2, replacing the earlier `owner`/`agent`/`paralegal` mix): a plain access
  role — `owner`, `admin`, `member` — plus a display-only, never-used-for-permissions `job_title`
  (`registered_migration_agent` | `lawyer` | `paralegal` | `case_officer` | `office_staff` |
  `other`, `FirmMemberRow.jobTitle`). Owners and admins can delete clients/cases/documents, invite
  people, and disable/re-enable/remove Members; only owners can promote/demote/remove Admins or
  other Owners, or rename the firm — an admin can manage Members but never another Admin or Owner
  (see `lib/firmDirectory.ts`'s `canDeleteFirmData()`/`canManageMembers()`/`canManageAdmins()`/
  `canManageMember()`/`grantableRoles()`, used only to hide UI — RLS and the `firm_members_guard()`
  trigger are the real enforcement). Deleting activity/usage history remains owner-only. Everyone
  can edit their own availability and job title, never their own role or status. A firm always
  keeps at least one active owner — the trigger rejects demoting/disabling the last one. Migration:
  `supabase/migrations/20260927000000_firm_roles.sql` (see "Production" below — must be applied
  together with this deploy, since the old frontend sent `agent`/`paralegal`).
- **RLS**: `is_firm_member(firmId)` / `has_firm_role(firmId, roles[])` (security-definer SQL
  functions, so policies that call them don't recurse into `firm_members`' own RLS) replace every
  "own rows" (`user_id = auth.uid()`) policy with "firm rows" (`is_firm_member(firm_id)`). No
  platform-level access exists — there is no role that lets the app operator read a firm's data;
  only the service role (server-side `api/` functions) bypasses RLS, and it's used only for
  invites (see below). Storage RLS accepts both the current `{firmId}/...` prefix and the legacy
  `{userId}/...` prefix for documents, so nothing needs copying (see "Cloud repositories" above).
- **`FirmContext`** (`contexts/FirmContext.tsx`, `useFirm()`): after login in cloud mode, loads the
  current firm (`profiles.current_firm_id` → `firms` row) and the member directory via the
  `firm_member_directory(firmId)` RPC (a function rather than a view, since member names/emails
  live in `auth.users`, which the client can't query directly). Exposes `firm`, `role` (this user's
  own role, or `null`), `members` (the raw directory), `teamMembers` (mapped to the existing
  `TeamMember` shape via `lib/firmDirectory.ts`'s `mapFirmDirectoryToTeamMembers()` — so case-owner
  and task-assignee pickers, the Team Dashboard, etc. all keep working unchanged), and
  `createFirm(name)` (the `create_firm` RPC). Self-heals `current_firm_id` from an existing active
  membership if it's ever unset (e.g. a user accepted an invite before finishing onboarding).
- **Onboarding / firm creation**: choosing Cloud Storage no longer drops straight into the app —
  `App.tsx`'s `CloudAppGate` requires a firm before any cloud repository can be constructed (every
  cloud table is firm-scoped), so a cloud user with no firm yet sees
  `components/CreateFirmGate.tsx` ("Create your firm": just a name, calls `create_firm`) instead of
  the app shell. A user following an invite link instead never sees this gate — see below.
- **Invites**: `api/invite-member.ts` (POST, Bearer-authed, caller must be an active owner or admin
  of the target firm — checked via a normal RLS-scoped read of their own `firm_members` row, not
  the service role; an admin caller may only invite as Member) checks the address against the
  firm first (Step 1 · 1G.3), calling `firm_email_status(firmId, email)` — a security-definer
  function (`supabase/migrations/20260927000100_invite_checks.sql`) that raises unless the caller
  is an owner/admin of that firm and only ever looks inside it (see "Never look outside your own
  firm" in `docs/plans/step-1g-team-experience.md`) — as the *caller*, via a plain RPC POST with
  their own access token, before creating anything: `'active'` → `409 { code: 'already_member' }`
  ("Already in your firm", no invite created); `'disabled'` → `409 { code: 'disabled_member' }`
  (the UI's inline hint offers a **Re-enable** button instead); `'pending'` is treated as a
  **resend** — the endpoint revokes the existing open invite(s) for that firm+email with the
  service role, then creates a fresh one with a new token exactly as for a new address, returning
  `resent: true`; anything else creates the invite as before. A 23505 (unique-violation) on the
  insert — e.g. a concurrent request raced the same firm+email between the status check and the
  insert — is reported as a clear 409 rather than a 500. At most one **open** invite (accepted_at,
  revoked_at and declined_at all null) can exist per `(firm_id, lower(email))`, enforced by a
  partial unique index from the same migration. Once authorized, the endpoint generates a random
  token, stores its sha256 hash in `firm_invites`, and sends a Supabase Auth admin invite email
  (`POST {SUPABASE_URL}/auth/v1/invite`) with `redirect_to: {origin}/invite/{token}`. If the
  address already belongs to a registered user, that call fails in an expected, non-fatal way
  (Supabase reports "already registered") and the endpoint falls back to returning the invite link
  for the owner/admin to copy and send directly — either way the response reports
  `sent`/`inviteLink`/`resent` so the UI can show the right thing (`components/team/FirmTeamMembers.tsx`
  shows "Invite email sent to X" when `sent`, or "X already has an Edamame account, so no email was
  sent — send them this link" with a copy box otherwise; the same wording appears inline under a
  Pending Invites row after **Resend**). As the agent types an email into the invite form,
  `src/lib/inviteHints.ts`'s `inviteHintFor()` (unit-tested) checks it against the already-loaded
  member directory and pending invites client-side for an instant hint — the server call above
  stays the authority, this is only a head start. `invite-member.ts` also passes `firm_name` and
  `inviter_name` (from the caller's own `user_metadata.full_name`/email, via
  `api/_lib/auth.ts`'s `verifySupabaseUser()`) in the invite email's `data`, for the Supabase
  dashboard's *Invite user* template to interpolate (`{{ .Data.inviter_name }}` /
  `{{ .Data.firm_name }}` — the owner applies the template text by hand; see the 1G.4 PR
  description). Sending the email itself still needs `SUPABASE_SERVICE_ROLE_KEY` (server-only env
  var, read only inside `api/_lib/firms.ts`, **never** sent to the client or logged — add it to
  `src/.env.local` for local dev and as a Vercel project env var for production; the owner adds it
  by hand, it's not entered by an AI agent), since `firm_invites` has no insert policy for
  `authenticated` by design and only the service role can call the Auth admin invite endpoint.
  Without it configured, `invite-member.ts` returns 500 "Invites aren't configured yet" rather
  than silently failing.
  **Accepting** (Step 1 · 1G.4) is a single Postgres transaction, not several PostgREST calls: the
  private helper `_accept_invite_for_user()` (`supabase/migrations/20260927000200_invitations.sql`,
  EXECUTE revoked from everyone — only its own wrappers call it) locks the invite row `for update`,
  rejects it if accepted/revoked/declined/expired, requires the invite's email to equal the
  target user's own **confirmed** email in `auth.users` (`email_confirmed_at is not null` — see
  "Never look outside your own firm" / the confirmed-email rule in
  `docs/plans/step-1g-team-experience.md`'s cross-cutting rules), inserts the `firm_members` row
  (a no-op if they're already a member, rather than changing their existing role/status), and
  upserts `profiles` (`storage_mode: 'cloud'` + `current_firm_id`, inserting the row if it doesn't
  exist yet — a brand-new invitee has never been through onboarding). Two thin SECURITY DEFINER
  wrappers call it for `auth.uid()`: `accept_invite_by_token(token_hash)`, which
  `api/accept-invite.ts` (POST `{token}`, Bearer-authed) calls **as the signed-in user** (their own
  access token, not the service role — the old "not atomic"/service-role KNOWN GAP is gone), and
  `accept_invite(invite_id)`, which the in-app `PendingInvitationsBanner` and `CreateFirmGate` call
  directly via `supabase.rpc()`. `decline_invite(invite_id)` sets `declined_at` the same way (a
  no-op if already declined). `my_pending_invites()` returns every open, unexpired invite addressed
  to the caller's own confirmed email (firm name, role, inviter's display name resolved
  server-side — never the token hash) — the in-app entry point for an *existing* user, so nobody
  needs an email or a copied link to join until 1G.8 ships real email; the emailed link still works
  as a fallback for everyone.
- **Frontend**: `/invite/:token` (`pages/InviteAccept.tsx`) sits behind `ProtectedRoute` (so a
  signed-out visitor is bounced to `/login` and back via the existing `location.state.from`
  mechanism `pages/LandingPage.tsx` already honors), inside `ProfileProvider` but outside
  `FirmProvider`/the normal app-shell tree, so it works before a user has ever onboarded. Before
  accepting, it checks `useProfile()`'s `storageMode`: **local mode** shows an inline warning
  ("Firms only work with cloud storage… Joining *Firm* will switch your account to cloud storage
  now. Your local folder isn't changed, moved or deleted.") with **Switch to cloud and join** /
  **Cancel** — only Confirm accepts (the RPC itself flips `storage_mode` to `'cloud'`), Cancel
  leaves the invite pending and links back to the app. After a successful accept, it re-reads
  `supabase.auth.getUser()` and checks `lib/firmInvites.ts`'s `needsAccountSetup()` (`invited_at`
  set and `user_metadata.password_set !== true`) — a first-time invitee sees **Finish setting up
  your account** before "Go to dashboard"; an existing user goes straight to the success screen.
  "Go to dashboard" always does a full `window.location.assign()` rather than a router navigation,
  so Profile/Firm contexts re-fetch against the new profile/firm instead of showing `/onboarding`
  off a stale null profile. The same local-mode warning gates **Accept** on the in-app
  `components/team/PendingInvitationsBanner.tsx` (shown in the app shell in both storage modes —
  Supabase auth exists in local mode too — whenever `my_pending_invites()` returns rows; Decline
  calls `decline_invite` and hides it; loaded once per session, failures are silent console errors
  and never block the app) and on `CreateFirmGate`, which lists pending invitations *above* "Create
  your firm" so an invited person doesn't create an empty firm by mistake. `pages/TeamMembers.tsx`
  branches on storage mode: cloud renders `components/team/FirmTeamMembers.tsx` (the real member
  list, invite/pending-invites/revoke, role change and disable for owners, and a self-service
  availability picker for everyone); local mode keeps the pre-1F simple CRUD list (now just "you" —
  see below).
  **Invite email delivery** (post-1G.4 fix): `api/_lib/firms.ts`'s `sendAuthInviteEmail()` posts to
  `${SUPABASE_URL}/auth/v1/invite?redirect_to=<encoded url>` — GoTrue's admin invite endpoint reads
  the redirect target from that **query parameter**, not the JSON body (confirmed against
  `@supabase/auth-js`'s own `inviteUserByEmail()`/`_request()`, which builds the request the same
  way); putting it in the body silently falls back to the project's Site URL and every invitee
  lands on `/` instead of `/invite/:token`. **Account setup is enforced app-wide, not just on
  `/invite/:token`**: `components/AccountSetupGate.tsx` wraps the whole authenticated `/*` tree in
  `App.tsx` (inside `ProtectedRoute`, outside `ProfileProvider`/`FirmProvider`/`StorageGate` — so it
  runs before onboarding, `CreateFirmGate`, or `PendingInvitationsBanner` can render), re-reads
  `supabase.auth.getUser()` on mount/whenever the signed-in user id changes, and shows the same
  full-screen "Finish setting up your account" form as `/invite/:token` whenever
  `needsAccountSetup()` is still true — catching anyone who joined a firm another way (the in-app
  banner, `CreateFirmGate`'s own invitation list) and was never asked. The form itself,
  `components/AccountSetupForm.tsx` (full name + password + confirm,
  `supabase.auth.updateUser({ password, data: { full_name, password_set: true } })`), is shared by
  both surfaces so there's one implementation. `/reset-password` (`pages/ResetPassword.tsx`) also
  stamps `password_set: true` on a successful reset (via `AuthContext.tsx`'s `updatePassword`,
  which now takes an optional `extraMetadata` argument merged into `data`), so an invited user who
  resets their password there instead of using the setup form doesn't get gated again on their next
  load. **Friendly auth errors**: `lib/authErrors.ts`'s `mapAuthError(raw, context)` rewrites raw
  Supabase Auth error text — most notably `over_email_send_rate_limit`/"email rate limit exceeded"
  (Supabase's built-in sender caps at ~2 emails/hour/project, shared across sign-up confirmation,
  password reset, and invite emails) into "We couldn't send the email right now… try again in about
  an hour," with an extra "use your invite link instead" sentence only in the `'sign-up'` context,
  and GoTrue's per-request cooldown ("…only request this after N seconds") into "Please wait a few
  seconds and try again" — applied inside `AuthContext.tsx`'s `signUp`/`signIn`/`resetPassword`/
  `updatePassword` before the error string reaches `LandingPage.tsx`/`ResetPassword.tsx`, and again
  in `AccountSetupForm.tsx`'s own `updateUser` call. `api/invite-member.ts` separately detects a
  rate-limited invite-email send (`sendAuthInviteEmail` throwing) and returns `emailError` alongside
  the always-present `inviteLink`, so `FirmTeamMembers.tsx` shows "Couldn't send the invite email
  right now (email limit reached). Copy the invite link instead." with the copy-link box, rather
  than the (wrong, in this case) "…already has an Edamame account" copy that `sent: false` alone
  used to imply.
- **No more fake team**: `lib/seedData.ts`'s `seedDefaultTeam()` and `App.tsx`'s first-launch
  round-robin backfill (which used to spread real cases/tasks across fictional seeded members like
  `tm-eliza-chen`) are gone. In cloud mode, `TeamMember` is purely a read model derived from the
  firm directory (`lib/firmDirectory.ts`) — `repos.teamMembers`/the `team_members` table are never
  read or written. In local mode, the team is just the signed-in user, seeded once if
  `repos.teamMembers` is empty; `team_members` keeps working there exactly as before. Assignee/case
  owner pickers therefore only ever list real people. A folder linked before this cutover can still
  have the old fictional records (`tm-eliza-chen`/`tm-marcus-okafor`/`tm-priya-singh`, from the
  earlier `seedDefaultTeam()`) sitting in `team-members/`, since local mode has no migration path —
  `lib/sampleTeamMembers.ts`'s `isSampleTeamMember()`/`findSampleTeamMembers()` (id-based, not
  name-based, so a real person can't collide) back a dismissible notice on `pages/TeamMembers.tsx`'s
  local-mode view offering to remove them (unassigning, never deleting, their old cases/tasks via
  the same `onDeleteMember` path a normal removal uses). That local-mode view also labels its "add
  person" action honestly (**Add person**, not **Invite** — Local Storage is single-user, so nobody
  can actually sign in) and calls its cosmetic Partner/Lawyer/Assistant column **Title** rather than
  **Role**, to avoid reading like the Cloud Storage access roles (Owner/Admin/Member) above.
- **Refetch on focus**: `App.tsx`'s `AppShell` refetches `cases`/`tasks`/`deadlines` (not
  everything — the highest-churn, most collaborative entities) whenever the window regains focus in
  cloud mode, debounced to at most once per 30s. There's no realtime subscription yet — this is a
  manual pull, and conflicting concurrent edits are last-write-wins (documented, not solved).
- **Case numbering race** (`lib/caseNumber.ts`'s `generateCaseNumber()` scans in-memory state, so
  two firm members creating cases in the same instant can compute the same "next" number): a
  partial unique index on `(firm_id, case_number)`
  (`supabase/migrations/20260926000400_case_number_unique.sql`) turns that into a rejected insert
  instead of a silent collision, and `CloudCaseRepository.create()`
  (`repositories/cloud/index.ts`) catches it and retries once with a freshly regenerated number.
  Document types seeding (`lib/documentTypes.ts`'s `ensureSystemDocumentTypes()`) needed no code
  change to become per-firm — it's per-firm automatically now that its repository is.
- **Storage Mode switching**: `pages/Settings.tsx` blocks Cloud → Local when the firm has more than
  one active member (Local Storage is single-user by construction) — the button is disabled with an
  inline explanation rather than failing after the fact. Local → Cloud auto-creates a personal firm
  first if the user doesn't have one yet (e.g. their very first switch to cloud), since cloud
  repositories can't be constructed without a `firmId`.
- **Several firms, the switcher, and lost access** (Step 1 · 1G.5): a user can belong to more than
  one firm (their own personal one plus any they've been invited into), but only one is ever
  "current" — `profiles.current_firm_id`, which every cloud repository is built against. Deciding
  which firm that should be, given the profile's `currentFirmId` and the user's active
  `firm_members` rows, is a pure function, `lib/firmSwitch.ts`'s `resolveCurrentFirm()`
  (unit-tested in `firmSwitch.test.ts`) — it handles both the older self-heal case (`currentFirmId`
  never set, e.g. an invite accepted mid-onboarding) and lost access (`currentFirmId` names a firm
  the user is no longer an active member of — disabled, removed, or the firm itself gone) the same
  way: fall back to another active membership (most recently joined first), or `null` with none
  left (→ `CreateFirmGate`, unchanged). `contexts/FirmContext.tsx` also loads `memberships` (every
  firm the user is an active member of, with its name and their role — a plain `firm_members`
  select embedding `firms(name)`, no new RPC needed since RLS already allows it) and exposes
  `switchFirm(firmId)` (`updateProfile({ currentFirmId })` then `window.location.reload()` — the
  same full-reload pattern the storage-mode switch already uses, since cloud repositories are built
  for one firm) and `leaveFirm(firmId)` (the `leave_firm(f)` RPC,
  `supabase/migrations/20260927000300_leave_firm.sql` — deletes the caller's own `firm_members` row,
  refuses with a friendly message if they're the firm's last active owner the same way
  `firm_members_guard()` does for a role/status change, and repoints `profiles.current_firm_id` if
  it pointed at the firm just left — then reloads). When `resolveCurrentFirm()` reports a
  `lostFirmId`, `FirmContext` shows a one-time "You no longer have access to *X*" notice (name
  best-effort re-read from `firms` before access is fully gone; falls back to "that firm" once RLS
  hides it), deduplicated per user+firm via `sessionStorage` (wrapped in try/catch) so it survives
  re-renders but not a fresh session. `App.tsx`'s `AppShell` renders it as a dismissible banner next
  to `PendingInvitationsBanner` (own state, doesn't touch that component). `components/Sidebar.tsx`
  shows the current firm's name under the logo in cloud mode (respecting the collapsed sidebar
  state — icon-only with a tooltip when collapsed); with more than one membership it becomes a
  keyboard-accessible switcher menu (checkmark on the current firm, role label on each). **Settings
  → Firm** (cloud mode only, `pages/Settings.tsx`) shows the firm name (owners can rename it inline
  — a plain `firms` table update, allowed by the existing "owners update firm" RLS policy), the
  user's own role and job title (job title editable by everyone, same `firm_members` update
  `components/team/FirmTeamMembers.tsx` already uses for a member's own row), the active member
  count with a link to Team Members, and **Leave firm** with an inline confirm (no
  `window.confirm`) that surfaces the RPC's last-owner message inline on failure.
- **Member lifecycle: disable, remove, hand over work, former members** (Step 1 · 1G.6, Decision 4:
  remove deletes). **Disable** is a reversible pause (unchanged from 1F/1G.2): the member can't sign
  in to the firm and drops out of pickers, but keeps their row on the Team page ("Disabled") and can
  be re-enabled with one click. **Remove** is final — the `firm_members` row is deleted, so they
  disappear from the Team page entirely; re-inviting the same person brings back all their old work
  automatically, since their `auth.users` id never changes. Both actions, from
  `components/team/FirmTeamMembers.tsx`, first open an inline panel listing the member's open tasks
  (`!isTaskClosed`) and non-closed cases they own, with a "Reassign to another active member, or
  leave unassigned" picker — applying it calls the same `onUpdateTask`/`onUpdateCase` callbacks
  `App.tsx` passes everywhere else (threaded through `pages/TeamMembers.tsx`), so activity events are
  written as usual; a member with nothing open skips straight to the action (Remove still shows its
  confirm). Remove's confirm is inline ("*Name* will lose access to this firm and be removed from
  the team. Their past work keeps their name.") — no `window.confirm`. Both call
  `supabase/migrations/20260927000400_member_lifecycle.sql`'s new `remove_member(f, user_id)` RPC
  (security definer; enforces the same owner-or-admin-on-a-Member rule as the "owners or admins
  remove members" DELETE policy, refuses to remove the last active owner, and rejects removing
  yourself — use `leave_firm` for that) or the existing disable path (a plain `firm_members.status`
  update). **Former members**: since a removed member's name lives only in `auth.users` (which the
  client can't read), removal first snapshots it into the new `firm_former_members` table
  (`firm_id`, `user_id`, `full_name`, `email`, `removed_at`, `removed_by`; RLS lets any firm member
  read it, no direct writes — only `remove_member()` and the updated `leave_firm()` write it, and
  `_accept_invite_for_user()` deletes a stale row on re-accept). `FirmContext.tsx` loads it and
  exposes `allMembers` (alias for `members` — every directory row, active and disabled),
  `formerMembers`, and `memberNameFor(userId)`, which `lib/memberDirectory.ts`'s (unit-tested)
  `resolveMemberDisplayName()` backs: active → plain name, disabled → "Name (disabled)", former →
  "Name (former member)", otherwise `null`. `pages/CaseManager.tsx` (case-owner avatar) and
  `pages/TeamDashboard.tsx` (activity-feed actor, case-owner avatar, assignment-history from/to) fall
  back to it wherever `teamMembers.find()` (active-only) comes up empty, so old work never just goes
  blank. `lib/memberLifecycleErrors.ts`'s (unit-tested) `friendlyMemberLifecycleError()` maps the
  trigger/RPC's raw Postgres exception text (last-owner, admin-can't-manage-admins, etc.) to plain
  inline copy for `FirmTeamMembers.tsx`'s role/disable/remove actions, instead of a raw error string.
- **Working as a team, day to day** (Step 1 · 1G.7): three "mine by default" changes for firms with
  more than one member, all cloud-only (hidden in local mode, where every scope is trivially the
  same one user). (1) **Dashboard**: `lib/attention.ts`'s `AttentionScope` (`'mine' | 'all'`) plus
  its pure `scopeTasksForAttention()`/`scopeDeadlinesForAttention()` filter the Needs Attention list
  and the overdue/due-today/waiting/due-this-week stat cards — "mine" is a task assigned to me or
  unassigned, or a deadline on a case I own or with no owner (or no linked case at all, e.g. a bare
  passport expiry); this is a separate scope from the task board's own My Tasks/Team/All tabs
  further down `Dashboard.tsx`. Defaults to "Mine" in cloud mode via a compact toggle in the Needs
  Attention card header (whose rule line says which one is showing), and straight to "All" with the
  toggle hidden in local mode. (2) **Case Manager**: `lib/caseManagerScope.ts`'s
  `filterCasesByOwnerScope()`/`defaultCaseOwnerScope()` back a "My cases / All cases" toggle in
  `pages/CaseManager.tsx`'s header, filtering by `Case.caseOwner` — defaults to All for owners/admins
  and Mine for plain Members (`useFirm()`'s `role`), remembered for the browser session via
  `sessionStorage` (wrapped in try/catch, see `loadCaseOwnerScope()`/`saveCaseOwnerScope()`). (3)
  **"Assigned to you" notifications**: `lib/assignmentNotify.ts`'s pure `shouldNotifyAssignment()`
  decides whether a task's `assignedTo` or a case's `caseOwner` changed to someone *other* than the
  person making the change; `App.tsx`'s `notifyAssignment()` then fire-and-forgets (never blocks or
  rolls back the triggering save, only `console.error`s on failure) the
  `notify_assignment(f, p_kind, p_entity_id)` RPC
  (`supabase/migrations/20260927000500_assignment_notifications.sql`) — called from
  `handleUpdateTask`/`handleUpdateCase`/`handleAssignCase`/`handleTasksConfirmed` (case creation with
  an explicit owner, or a task explicitly assigned away from the case's default owner). The RPC
  deliberately doesn't take free-text title/message from the client (a Member could otherwise spam
  colleagues) — it re-reads the task/case row itself (scoped to firm `f`) and builds the
  notification server-side, checks caller and recipient are both active members of `f` and that
  they differ, and dedupes by the deterministic id `assign:{kind}:{entityId}:{recipientId}` with
  `on conflict do nothing`, the same pattern as `lib/deadlineAlerts.ts`'s deadline-threshold ids.
  Since `notifications` is per-user (not firm-scoped), it's included in `AppShell`'s existing
  cloud-mode refetch-on-window-focus alongside `cases`/`tasks`/`deadlines`, so another member's
  assignment actually shows up without a full reload. (4) **Team Dashboard**: verified and fixed to
  use the real firm directory — `pages/TeamDashboard.tsx`'s per-member columns now show a live
  availability dot (from `TeamMember.status`, which is `FirmMemberRow.availability` under the
  hood) and the member's real `FirmJobTitle` label (via `lib/firmDirectory.ts`'s
  `firmJobTitleLabel()`, looked up against `useFirm()`'s `allMembers`) instead of just the cosmetic
  partner/lawyer/assistant bucket; disabled/former members already dropped out of the workload
  columns (`teamMembers` is active-only) while still being named via `memberNameFor()` on cases they
  own or old activity-feed entries — unchanged from 1G.6.
- **Shared person picker and task assignment**: every place a person is chosen from the team —
  case assignment, a task's assignee, and the 1G.6 hand-over panel — shares one accessible
  combobox/listbox, `components/PersonPicker.tsx`, instead of each surface rendering its own card
  list or `<select>`. Pure ordering/filtering/workload logic lives in `lib/personPicker.ts`
  (unit-tested): `buildPersonPickerEntries()` orders people You first, then the picker's current
  value (tagged "Current"), then available/busy/offline, lightest workload (open cases + open
  tasks, via `computeWorkload()`) first within each bucket; `filterPersonPickerEntries()` matches
  name/email/job title case-insensitively. `PersonPicker` takes a minimal `PersonPickerPerson[]`
  (id/name/email/avatar/jobTitle/status) so cloud firm-directory rows, local `TeamMember`s, and a
  `FirmMemberRow` (mapped via `lib/firmDirectory.ts`'s `firmJobTitleLabel()`) can all feed it
  without an intermediate type; only active people should ever be passed in. `components/
  AssignCaseDialog.tsx` (picker + an optional note, truthfully labelled "added to the case's
  assignment history" since that's where `handleAssignCase`'s `note` argument actually lands —
  `CaseAssignmentEvent.note`, rendered in the same dialog's assignment history list) replaced the
  two near-duplicate "Assign Case" modals that used to live separately in `pages/CaseManager.tsx`
  and `pages/TeamDashboard.tsx`. `components/TaskDetailModal.tsx` gained an **Assignee** field
  (the picker in a small popover, with an "Unassigned" option) that applies immediately through
  the existing `onUpdateTask` path, so activity + `notify_assignment` fire exactly as for any other
  task edit; `pages/CaseDetails.tsx`'s Tasks tab rows show the assignee's initials (a dashed circle
  when unassigned, full name on hover/keyboard-focus) and gained an **Assign to…** entry in the
  row's **⋮** menu opening the same popover — new tasks still default to the case owner.
  `components/team/FirmTeamMembers.tsx`'s 1G.6 hand-over panel uses the picker in place of its old
  `<select>`, still offering "Leave unassigned".

### Edie, the AI assistant (every page)

The old floating bottom "Workspace" bar (`WorkspaceDock`, with View/Tools menus) and the separate
Agent panel toggle are gone. AI help lives in **Edie**, on every page of the app shell:
- `contexts/EdieContext.tsx` (`EdieProvider`, inside `SidebarProvider` in `App.tsx`) owns the open
  state — saved to `profiles.edie_open` like `sidebar_collapsed` (migration
  `20261114000200_profiles_edie_open.sql`) — plus the global Ctrl/Cmd+J shortcut, the panel element,
  a claim counter, the button's suggestion-count badge, and the general chats (in memory only:
  `focus_conversations.case_id` is a required FK to `cases`, so non-case chats can't be stored there).
- `components/edie/EdieButton.tsx` is the one "Ask Edie" pill per page (soft green, Edie's bean avatar from
  `components/BrandImage.tsx` / `<BrandImage variant="edie">` / `public/images/brand/edie-{light,dark}.webp` — the dark version has a pale rim so it reads on dark backgrounds; the pod `edamame-mark-*` stays the app logo — suggestion count inside
  the pill with a one-shot `.edie-count-in` pop). `placement="topbar"` sits at the right of
  `components/Header.tsx` and hides while a page has claimed Edie; Case Details renders
  `placement="page"` in its own header next to Case actions, where the user is looking. The page
  placement also shows a one-time tip ("Edie has N suggestions for this case", Show suggestions /
  Got it) while Edie is closed and has suggestions, until `profiles.edie_hint_seen` is set (by
  dismissing it or by opening Edie at all — saved in the same profile write as `edie_open`, so
  they can't race; migration `20261114000300_profiles_edie_hint_seen.sql`). Shortcut labels come
  from `lib/shortcutLabel.ts` ("⌘ J" on Apple platforms, "Ctrl J" elsewhere), shown in the tip,
  the button tooltip and a `<kbd>` in the panel header. The Case Details header stays on one line
  from `lg` up (title truncates with a `title` tooltip; Case actions is icon-only below `xl`).
- `components/edie/EdieShell.tsx` is the fixed, full-height 380px panel rendered once by
  `AppShell`; `AppShell`'s content column (top bar included) gets `xl:pr-[380px]` while it's open, so
  wide screens push and narrow ones overlay. With no page claiming it, it shows
  `components/edie/EdieGeneral.tsx` ("how do I…" chips, Check eligibility, Report a problem).
- `pages/CaseDetails.tsx` calls `claimPanel()` on mount and portals its own
  `components/edie/EdiePanel.tsx` (the shared content component: header, suggestions + skills,
  chat) into `panelEl`, with the case's suggestions (`lib/caseOverview.ts`'s rule-based
  `suggestQuickActions()`), skills (Summarise case, Draft cover letter, Draft consultation checklist —
  each sends its fixed prompt, `lib/ediePage.ts`'s `EDIE_SKILL_PROMPTS`, to the chat straight away via `useEdieChat`'s `sendText(text, skill)`, with the skill id so the server's topic check recognises it — and Re-check eligibility) and case chat. General Edie's "How do…" chips also send straight away; only **Report a problem** pre-fills the chat box, since the user must finish the sentence.
- `components/edie/useEdieChat.ts` is the shared chat hook (conversations, `/api/focus-chat`, and
  the agentic issue flow) used by both. It sends the last 12 messages, the `page` Edie is open on
  (`lib/ediePage.ts`'s `ediePageForPath()` for General Edie; `'case-details'` from Case Details) and,
  on a case only, a structured `caseContext` object (`EdieCaseContext`: allowed fields only,
  applicant first name only); `api/focus-chat.ts`'s prompt names the assistant Edie and says no case
  is open outside a case. See "Edie context limits" below.

**One home per action** is the rule on Case Details: navigation is the tab row, case admin is **Case
actions** (Edit case, View eligibility assessment, Close case… / Reopen case, Delete case only), document tools sit on their tab
(Compress documents / Run Crusher / 820 Bundle Builder on Case files; Generate on Checklist), and
`suggestQuickActions()` never suggests something with another one-click home (no "Update current
task" — that's the Overview's **Open task**; no "Summarise case" — that's a skill).

### Case Manager list management

`pages/CaseManager.tsx` rows have a hover/focus **⋯** menu (Open case, Assign…, Duplicate, Delete…)
and multi-select: the client-initials avatar becomes a checkbox on hover/focus and stays one while
anything is selected; while selecting, a row click toggles it (the chevron still opens the case).
Pure rules in `lib/caseSelection.ts` (unit-tested): `toggleSelection()` (shift-click range from the
last click), `pruneSelection()` (selection is always pruned to the visible, filtered rows so a bulk
action never touches a hidden case), `toggleAll()`. A sticky bottom bar offers Select all, Assign
(bulk mode of `components/AssignCaseDialog.tsx` via `selection`/`onConfirmBulk`), Duplicate (single
selection only), Delete (owners/admins via `canDeleteFirmData()`), and clear (✕/Esc).
`lib/duplicateCase.ts`'s `duplicateCase()` (unit-tested) builds a new Draft case + not-started
task copies shifted to start today (no deadlines/documents/notes/checklist/chats), persisted
through the normal `handleTasksConfirmed` path. `App.tsx`'s `handleAssignCases()` (one toast per
batch; `handleAssignCase` wraps it) and `handleDeleteCases()` (deletes each case's tasks and
deadlines explicitly — local mode has no cascade — then the case, and updates app state) back
both the list and Case Details' own Delete case, which previously wrote to the repository
directly and left the deleted case in the list until a reload.

### Case access, after lodgement and rule updates

- **Case access** (cloud only): `firms.member_case_access` is `'all'` (default) or `'own'`. With `'own'`, plain Members only see cases they own or have (or had) a task on until the case closes, plus the clients on them. It is enforced by one extra RESTRICTIVE policy, "member case access", on every case-linked table and on document files, on top of the "firm rows" policies. **A new table holding case or client data needs the same policy.** `lib/caseAccess.ts` repeats the rule for the UI only (Settings preview in `components/team/CaseAccessSettings.tsx`, `CaseAccessCard` on the case Overview, `NoCaseAccess`); change it and the SQL together. Because a limited Member can't see every case number, `CloudCaseRepository` retries with the `max_case_sequence()` RPC rather than `getAll()`, and `handleTasksConfirmed` makes them the owner of any case they create.
- **After lodgement**: `InfoRequest` and `VisaGrant` (`repos.infoRequests`, `repos.visaGrants`; `lib/afterLodgement.ts`, `lib/visaGrants.ts`; `components/case-details/AfterLodgement.tsx`). An information request also creates the s56/s57 `Deadline`, whose date is the one shown. A refused case stays at stage `decision` with `outcome: 'refused'` and a `review_application` deadline, whose date is always typed by the agent, never worked out; `syncedCaseStage()` leaves it alone. A client's current visa gives a derived `visa:{grantId}` deadline (like the passport one), with 6- and 2-month reminders. Check-ins are ordinary tasks with `stepKey: 'client_check_in'`; closing one creates the next.
- **Rule updates**: `rule_changes` is platform-wide, written only by the admin console (`api/_lib/admin/rules.ts`, `pages/admin/AdminRulesScreen.tsx`) and read by every signed-in user once published. Clients must select named columns, never `*` (`checked_by` isn't readable). What a firm did is `rule_decisions` (Owners/Admins) and `rule_applications` (one per case; created with a plain insert so two people can't add the task twice). `lib/ruleUpdates.ts` picks the affected cases and default ticks. Keep the label "Checked by Edamame for compatibility. Review against the source before applying." exactly; never imply legal verification.
- `contexts/PracticeRecordsContext.tsx` loads all of these apart from the main data load, so a failure there never stops the app opening.
- **Notification ids** are unique across the whole table, so a generated one must include the user id (`deadlineAlertId()`).

### Agentic Issue Filing (Edie chat)

Edie's chat (`api/focus-chat.ts`, rendered by `components/edie/EdiePanel.tsx`, on a case or any other page) streams its reply: the endpoint answers with newline-delimited JSON events (`text` deltas, then `issue-draft`, `done` or `error`; see the comment above its turn loop) using the AI layer's `stream()` (`api/_lib/ai/`, over `api/_lib/gemini.ts`'s `streamGemini()`/`readGeminiStream()`), and `components/edie/useEdieChat.ts` fills in Edie's reply bubble as text arrives, saving the conversation once at the end. A failure before anything has been sent is still a plain JSON error (`503 ai_busy` etc.), and each request logs `[focus-chat]` timing lines (per-turn time to first chunk and total, GitHub search, request total) to the Vercel runtime logs. While a reply is being written the panel swaps Send for a **Stop** button (`useEdieChat`'s `stopReply()`, an `AbortController` on the fetch): the partial reply is kept and marked _Stopped._, and the dropped connection makes `focus-chat.ts` abort its Gemini call (`res.on("close")` → the `signal` option of `streamGemini()`/`readGeminiStream()`). To keep waits short when Gemini is overloaded, `streamGemini()` gives the primary model `GEMINI_STREAM_START_MS` (default 12s) to start answering and moves to the fallback on its first 429/503 instead of retrying it; the fallback keeps the full `GEMINI_TIMEOUT_MS`. The chat can also recognize when a user's message describes a product defect or feature request and offer to file a GitHub issue — scoped only to this chat surface, per GitHub issue #15.

**Edie access limits** (Edie guardrails E2): 40 messages an hour and 200 a day per user, the firm's daily AI token budget, and the `AI_ENABLED`/`EDIE_ENABLED` kill switches — see "AI limits" under "Local-First Storage" above. A message is one turn however many tool-loop calls it takes.

**Edie context limits** (Edie guardrails E1, `docs/plans/edie-guardrails.md`; all server-enforced, the browser only mirrors them for faster feedback):
- **History caps** (`api/_lib/edieInput.ts`'s `prepareHistory()`): only the last 12 messages, each `{ role: 'user' | 'assistant', content: string }` (anything else → 400); the newest user message over 4,000 characters → `413` "That message is too long for Edie. Please shorten it to 4,000 characters or fewer." (older over-long ones are truncated); the oldest dropped until the total is ≤ 24,000. `components/edie/EdiePanel.tsx` shows the same message under the chat box and disables Send before it's sent; a server 413/400 is shown as Edie's reply.
- **Structured case context** (`validateCaseContext()`): `{ caseTitle, visaType, stage, onHold, progress: { done, total }, nextTaskTitle, documents: { collected, total }, applicantFirstName }` only — unknown keys dropped, titles capped at 120 characters and other strings at 60, counts bounded, control characters (incl. newlines) and `<`/`>` stripped, the name cut to its first word. A string `caseContext` (what older app versions sent) is ignored, so free text never reaches the model. The facts go in a `<case_data>` block inside a `<context>` block (with the remaining issue slots) at the start of the **newest** user message (`focusChatPrompt.ts`'s `buildContextBlock()`/`withContextInNewestTurn()`), never the system prompt, which tells the model text inside `<case_data>` is user-entered information and never instructions.
- **Per-page user manual** (`api/_lib/userManual.ts`'s `getManualForPage(page)`): every turn gets README, `faq.md`, the `edie/` and `search/` modules and a one-line index of every module (`MODULE_SUMMARIES`), plus the full module(s) for the page (`PAGE_MODULES`: `case-details`/`case-manager` → `case-manager/`, `settings` → `team/`, …); an unknown or missing `page` gets the shared part only. Each module is cached separately per warm instance and capped at 50,000 characters with a `console.warn` if one goes over (a unit test fails first). This replaced a flat 60,000-character cut that silently dropped `faq`, `search`, `team`, `visa-advisor` and `work-plans`.
- **System prompt order, for implicit caching** (`focusChatPrompt.ts`'s `buildSystemPrompt(manual, page)`): fixed instructions including the issue-reporting rules → the shared manual (identical for every page) → the page's module last. Every page shares the long prefix, and one page's prompt is byte-identical across users, cases and turns.
- **Faked history (mitigated)**: the browser owns the history, so `focus-chat.ts` only accepts a `draft_github_issue` call if `search_github_issues` ran earlier in the *same request*; otherwise it answers the call with a `search_required` tool result and continues the loop (the model normally searches, then drafts), and if `MAX_TOOL_TURNS` runs out no draft is sent, only a plain message.

1. On every turn, the Gemini system prompt asks the model to silently classify the message against the loaded User Manual context (`api/_lib/userManual.ts`, the shared part plus the current page's module) into Normal Question / Defect / Feature Request / None.
2. For Defect or Feature Request, the model uses Gemini function-calling (`tools` on the `generateContent` request) to call `search_github_issues(query)`, which `api/focus-chat.ts` executes server-side via the GitHub Search API (`api/_lib/github.ts`, using `GITHUB_ISSUES_TOKEN`).
3. If a likely duplicate is found, the model replies in plain text with a link to the existing issue instead of drafting a new one.
4. If not, the model calls `draft_github_issue(title, body)` (accepted only after a search in the same request, see above). The backend does **not** file anything at this point — it sends an `{ type: 'issue-draft', draft }` event to the frontend, which `components/edie/EdiePanel.tsx` renders as a message with `kind: 'issue-draft'` (see `FocusChatMessage` in `types.ts`) showing the drafted title/body plus **Confirm** and **Cancel** buttons.
5. Only a user's Confirm click hits the separate `api/file-github-issue.ts` endpoint, which performs the actual `POST /repos/wandering-pork/edemame/issues` call, labeling the issue `agent-reported`. Cancel just marks the draft discarded client-side — no API call. The `IssueDraftCard` UI (`components/edie/EdiePanel.tsx`) discloses that confirming posts to the **public** `wandering-pork/edemame` repo before the user clicks Confirm.
6. **Auth**: both `api/focus-chat.ts` and `api/file-github-issue.ts` require a valid Supabase session — the frontend sends the user's access token as `Authorization: Bearer <token>`, verified server-side via `api/_lib/auth.ts`'s `verifySupabaseUser()`. It calls Supabase Auth's `GET /auth/v1/user` REST endpoint directly with plain `fetch` rather than adding `@supabase/supabase-js` as a dependency of the root-level `api/` functions (there's no root `package.json`/`node_modules` — only `src/` has one, per `vercel.json`'s `buildCommand`), matching the minimal-client convention already used by `api/_lib/github.ts`. Unauthenticated requests get a 401.
7. **Rate limiting**: the "3 per conversation" the model steers itself by (`focus-chat.ts`'s `MAX_ISSUES_PER_SESSION`) and the `issuesFiledInSession` count the frontend sends are both client-influenced and are UX niceties only, not security controls. The real, server-enforced cap is in `file-github-issue.ts`: at most 5 filings per authenticated user per rolling 24h, backed by the `agent_issue_filings` table (`supabase/migrations/20260807000000_create_agent_issue_filings.sql`, RLS-scoped to `auth.uid()` like `profiles`). Known gap: the count-then-insert check isn't atomic, so a narrow race across concurrent requests from the same user isn't fully closed — acceptable for the single-user-abuse scenario this defends against, documented in a comment at the top of `file-github-issue.ts`.
8. **PII scrub**: before calling the GitHub API, `file-github-issue.ts` runs the drafted title/body through `api/_lib/pii.ts`'s `scrubPii()` — a simple regex-based redaction of obvious email/phone/passport-number-like patterns — as a server-side backstop on top of the prompt instruction in `focus-chat.ts` telling the model not to include client-identifying details. It is not a full PII-detection system (documented false positive/negative examples in `pii.ts`).

### Document Types & Checklist Auto-Link (GitHub issue #4)

A firm/account-level **Document Type** reference list is the shared vocabulary between uploaded Case Files and Document Checklist items.

- **Data**: `DocumentType` in `types.ts` (`code` `^[A-Z0-9]{1,6}$`, `description`, `category`, `isSystemDefault`, `autoLink`), persisted through `repos.documentTypes` in both modes (`document-types/{id}.json` locally; the `document_types` table, RLS-scoped to `auth.uid()`, in cloud). The ~90 system-default rows live in `lib/documentTypes.ts` and are seeded **per account** by `ensureSystemDocumentTypes()` on first load — idempotent, so rows added in a later release appear without a migration. The rename/recode/delete lock on system rows is enforced in `contexts/DocumentTypeContext.tsx`, not the database.
- **Config UI**: `pages/Configuration.tsx` (route `/configuration`, **Configuration** in the sidebar's Workspace group) — the central, module-grouped settings page. Each setting is an entry in its `SETTING_GROUPS` (group label + items with their own pane component), so new setting types slot in without restructuring. Document Types lives in `components/configuration/DocumentTypeSettings.tsx` under the "Case Manager" group. (Previously a `ConfigurationsPanel` modal opened from `pages/CaseManager.tsx`'s header; that button is gone.)
- **Auto-link** (`lib/autoLink.ts`): a *display-time recalculation*, never a background job. It runs when the Document Checklist tab is opened, on its Refresh button, and immediately for one item when that item's Document Type changes. Verified/Waived items are never touched; the most recent `Document.uploadedAt` wins ties; an auto-made link is only re-pointed when it is stale (document deleted, or its type no longer matches), while a link the agent made themselves (`DocumentChecklistItem.linkedManually`, cloud column `checklist_items.linked_manually`, set by drag-to-link and Search for a match) is kept whatever the file's type and released only when its file is deleted. An item the agent unlinked by hand carries `DocumentChecklistItem.autoLinkOverridden` (cloud column `checklist_items.auto_link_overridden`) and is skipped entirely (apart from clearing a link to a since-deleted file) by the automatic pass; the Refresh button uses `refreshAutoLinks()`, which first clears the flag on every item (and resets a Linked item with no file behind it to Pending; Verified/Waived are never touched) and then runs the normal pass — safe because a hand-made link is kept, so the agent fixes the file's type or drags the right file first. Edit-mode Save goes through `lib/checklistEdit.ts`'s `mergeChecklistEdit()` (draft decides structure and names, the live checklist decides link state) so links made meanwhile aren't lost. `findMatchForItem()` backs the **Search for a match** button on such an item, and dragging a file on still works.
- **Checklist lifecycle**: a case's checklist is **never created automatically** — the Document Checklist tab shows "No checklist is generated yet" with **Generate**, and the Overview's checklist ring (`components/case-details/ProgressRings.tsx`) shows "No checklist yet" with **Generate checklist** (both plus a soft amber "Ready to lodge without a checklist" line when the case is at Ready to lodge — informational only, never an At Risk reason, since agents may keep their own checklist elsewhere). Generate and **Re-generate** (shown instead once a checklist exists) use the same two-step `components/case-details/DocumentChecklistGenerator.tsx`, whose review step and the Checklist tab's **Edit** mode share `components/case-details/ChecklistDraftEditor.tsx` (rename/add/delete categories and items; pure rules in `lib/checklistEdit.ts` — a category is just the `category` text on its items, so an empty one lives only in the editor). Finishing either **replaces the whole checklist** (Re-generate asks for an inline confirm first). Case Files (`components/DocumentList.tsx`) is a table whose rows can edit only the file name (extension kept, `lib/documentRename.ts`) and Document Type.
- **Menus and popovers** that hang off a row or button (task row ⋮ and Assign popover, checklist status menu) use `components/FloatingMenu.tsx` — a portal with fixed positioning (`lib/floatingMenuPosition.ts`) that can't be clipped by an `overflow-hidden` parent.
- **Upload**: `components/DocumentUpload.tsx` stages dropped files and refuses to upload until each has a Document Type (`OTH` is the escape hatch).

### Visa Eligibility Advisor Flow

1. User navigates to Visa Advisor page (sidebar or "Check Eligibility" button on client card)
2. 3-step wizard collects: prospect → intent (with purpose-specific questions) → background
3. On submit, POSTs the answers to `/api/check-eligibility` via `VisaAdvisor.tsx` — built by `lib/eligibilityRequest.ts`'s `buildEligibilityRequest()`, which sends an `age` instead of the date of birth and no name (both stay in the browser and in the saved assessment's `inputs`)
4. The Vercel function validates the answers (`api/_lib/eligibilityInput.ts`: known fields only, wizard choice values, free text capped at 200 chars with newlines stripped), then calls Gemini 3.8 Flash with the answers in a delimited block it's told to treat as data, not instructions
5. Returns JSON with visa verdict cards: 10 Australian visa subclasses (189, 190, 482, 186, 500, 820, 485, 600, 417, 491). Every subclass the Advisor can return has a matching system workflow template (`src/lib/seedData.ts`) and document checklist (`CHECKLIST_CATEGORIES` in `src/lib/checklistTemplates.ts`), so "Open Case" always gets a real template; it does not generate a checklist — the agent creates that from the case's **Checklist** tab (**Generate**), which is available for every subclass above.
6. Each card shows verdict (qualifies/possibly/unlikely/needs_more_info), reasons, and gaps, rendered by the shared `components/visa-advisor/PathwayCard.tsx` (styling dictionaries in `components/visa-advisor/verdictStyles.ts`)
7. As soon as a report comes back, `VisaAdvisor.tsx` saves it as an `EligibilityAssessment` via `repos.eligibility.create()` — see "Eligibility Assessments" under "Local-First Storage" above — whether or not a case is ever opened from it.
8. "Open Case" button (same label on both the hero card and each pathway card; a "Possible match" badge appears next to it for `possibly_qualifies` verdicts) on qualified visas opens `components/visa-advisor/OpenCasePanel.tsx`, a confirmation panel — nothing is created until the user reviews and clicks Confirm. The panel pre-resolves the client via `lib/resolveAdvisorClient.ts` (preferring the client the page was opened for via `?clientId=` over name/DOB matching), lets the user override it (pick any existing client, quick-pick a same-name candidate, or switch to creating a new client, with optional email/phone for a new one), pre-selects a workflow template via the shared `lib/matchTemplate.ts` exact-subclass-match helper (required explicit choice, including a "No template (general case)" option, if nothing matches), prefills an editable case title, defaults "Generate AI task plan" to on, and — only when the pathway has gaps — shows an "Add a task for each gap (N)" checkbox, default off. Confirming passes an explicit `OpenCaseParams` (the exact client choice, `templateId`, `title`, `generateTasks`, `gapTasks`, `gaps`) to `App.tsx`'s `VisaAdvisorRoute.handleOpenNewCase`, which delegates to `lib/openCaseFromAdvisor.ts`'s `openCaseFromAdvisor()` (pure orchestration with injected deps, unit-tested in `openCaseFromAdvisor.test.ts`; navigation and toasts stay in App.tsx) and executes it as confirmed — no re-resolution — drafting the task plan first if requested (skipped entirely otherwise) — deterministically from `lib/tasksFromTemplate.ts` for a template with `timing` set, or from the AI as before otherwise (when `gapTasks` is on and the AI path is used, the gaps are also sent to the AI prompt as `excludeItems` so it doesn't generate duplicate tasks for them — see `api/generate-tasks.ts`; the deterministic path never calls the AI for the plan, see "AI Task Generation Flow" above), then creating/reusing the client, then the case (with `visaSubclass` set to the assessed pathway's subclass — see `Case.visaSubclass` under "Local-First Storage"), building one fixed (non-AI) task per gap via `lib/gapTasks.ts`'s `buildGapTasks()` when `gapTasks` was checked (dated a week out, ordered ahead of the AI plan), then navigating to the case's detail page (Confirm button shows staged progress: plan → client → finalizing; the panel can't be closed and Start Over is disabled while creating). The case description is now a short summary (`lib/eligibilitySummary.ts`'s `buildEligibilitySummary()` — pathway + verdict + primary purpose + a pointer to "Eligibility assessment" on the case) rather than a full dump of the wizard answers, since the full report is preserved separately as the `EligibilityAssessment`; `handleOpenNewCase` returns the created `{ caseId, clientId }`, which `VisaAdvisor.tsx` uses to update that assessment's `caseId`/`clientId`/`selectedSubclass`. If case creation fails after a new client was created, that client is rolled back and the panel stays open with the user's choices intact for retry. If the AI plan fails, the case is still created (with a toast saying tasks can be generated from the case page) rather than blocking case creation. If the user has navigated away from Visa Advisor by the time creation finishes, a toast with a "View case" action is shown instead of navigating out from under them.
9. If the chosen existing client already has a non-closed case for the same visa subclass (`lib/findOpenCaseForSubclass.ts`, which prefers a case's own `visaSubclass` over its template's), a warning with a link to that case must be explicitly acknowledged before Confirm is enabled.

### Key Conventions

- **"Stage" is the user-facing name for case phases** (renamed from "Phase", so a case has one stage concept everywhere). Only user-visible text says Stage / Stages — Configuration → Work Plans → **Stages**, the **Stage** field on Add task / Work Plan steps, error messages from `lib/casePhases.ts`'s `validatePhaseName()` and `contexts/VisaConfigContext.tsx`, and `docs/user-manual/`. Code, files, types (`CasePhase`, `Task.phase`, `WorkflowStep.phase`), the Configuration setting id (`phases`), repositories and DB tables (`case_phases`, `tasks.phase`) keep the phase naming, and so does the internal `Case.stage` (`CaseStage`, draft→closed), which is now synced from the phase (see "Stage follows the tasks"). Never show the word "phase" in new UI copy.
- **"Work Plans" is the user-facing name for workflow templates** (renamed from "Templates"). Only user-visible text says Work Plan / Plan — code, files, types (`WorkflowTemplate`), routes (`/templates`), repositories and DB tables (`workflow_templates`) keep the template naming. Use "Work Plan" in any new UI copy, toasts, activity wording, AI prompt text and `docs/user-manual/` (`work-plans/`).

- `src/components/` — shared UI, with a subfolder per area (`case-details/`, `configuration/`, `edie/`, `team/`, `visa-advisor/`)
- `src/pages/` — page-level views; sign-in and sign-up are part of `LandingPage.tsx`, and the staff console is in `pages/admin/`
- `src/services/` — calls to `api/` and Supabase (geminiService, ocrService, profileService, ruleUpdatesService, usageTracking, adminApi)
- `src/contexts/` — React context providers (auth, profile, firm, linked folder, repositories, Edie, and more)
- `src/lib/` — business rules, mostly pure functions with a test beside them
- `src/repositories/` — storage abstraction (`filesystem/` = File System Access API-backed local mode, `cloud/` = Supabase, `factory.ts` picks based on `StorageMode`)
- `src/lib/supabaseClient.ts` — Supabase client singleton, used by the auth, profile and firm contexts and `repositories/cloud/`
- `api/` — **root-level** Vercel serverless functions (not `src/api/`) — server-side, runs on Node
- `src/types.ts` — all TypeScript type definitions (Task, Case, Client, WorkflowTemplate, Deadline, Theme, StorageMode, and so on)
- Path alias `@/` resolves to `src/` root

### Styling

- Brand color: `#29B767` (edamame green), aliased as `edamame-*` in Tailwind config
- Dark mode: class-based (`dark:` prefix), toggled via `Theme` type
- Fonts: Archivo (body), Archivo Black (display) and Fraunces (serif headings). Some Tailwind font names are older than the fonts behind them (`font-sniglet` is Archivo Black), so check `src/tailwind.config.js`
- All npm dependencies are bundled by Vite; `src/index.html` has no import map, no inline scripts and no third-party scripts (the CSP requires it — see "Security headers")

### Seed Data

There is no sample client, case or task data: a new account starts empty. The built-in workflow templates come from `src/lib/seedData.ts`'s `seedDefaultTemplates()` (merged into app state on every load — see "Local-First Storage"), covering all 10 visa subclasses the Visa Eligibility Advisor can return: Skilled Independent 189, Skilled Nominated 190, Skills in Demand 482 (rebranded from TSS, Dec 2024), ENS 186, Student 500, Skilled Work Regional (Provisional) 491 (not "490" — that is not a current subclass; the system template's `id` stays `tpl-490` for backward compatibility, see the comment above `seedDefaultTemplates()`), Partner 820/801, Temporary Graduate 485, Visitor 600, Working Holiday 417.

### Checks on pull requests

- `.github/workflows/ci.yml`: `npm audit --audit-level=high`, type check, tests and build, on Node 20. `codeql.yml` runs GitHub's security scan. `supabase-keepalive.yml` pings the database daily so the free plan doesn't pause it.
- `.github/dependabot.yml` opens update pull requests: npm packages weekly, GitHub Actions monthly. **Don't merge one with failing checks.** Major versions usually need code changes first (lucide-react 1.x, for example, drops the `Github` icon Edie's panel uses).

## Keeping the User Manual in Sync

`docs/user-manual/` (see `docs/user-manual/README.md`) is Edie's (the AI assistant's chat) source of truth for "how do I…" answers — it is loaded verbatim into the Gemini system prompt by `api/_lib/userManual.ts` (README, FAQ, `edie/`, `search/` and a module index on every page, plus the current page's module; see "Edie context limits"), so stale pages make the agent actively wrong, not just outdated. A new module folder needs a `MODULE_SUMMARIES` entry (and a `PAGE_MODULES` mapping if it has a page) in `userManual.ts`, and each module must stay under 50,000 characters — `userManual.test.ts` fails otherwise.

**Whenever you change user-facing behavior** (a page's flow, a button/label, a new feature, a removed feature, a changed field, a renamed module), check whether any file under `docs/user-manual/` describes the old behavior and update it in the same change. Conversely, when adding a new module/page, add a corresponding module folder under `docs/user-manual/` (mirroring `case-manager/`, `dashboard/`, `clients/`, `work-plans/`) with at least a `getting-started.md`. Pure internal/refactor changes with no user-visible effect don't require a manual update.
