# Privacy Notice: Implementation Plan

Written 7 Dec 2026. Covers Legal 5 ("telling users we track their usage") from the business team's
legal questions (`docs/plans/usage-billing-llm-brainstorm.html`, Part 1), and lays the groundwork for
the full privacy policy that Legal 1, 2, 6, 7 and 8 feed into.

**Status (9 Dec 2026): P.1–P.4 and P.6 built** on PR #103: the draft policy at `/privacy`
(`src/pages/Privacy.tsx`, text in `src/lib/privacyPolicy.ts`, placeholder contact
`privacy@example.com`), linked from the landing page footer, under the sign-up button and from
Settings → Privacy; the "Share usage counts" switch; the one-time banner; and the user manual page
`docs/user-manual/team/privacy.md` (Settings loads the `team/` module, so it lives there rather than a
new `settings/` folder). Differences from the plan below: P.4 stores
`privacy_notice_seen_version integer` (compared with `PRIVACY_NOTICE_VERSION`) instead of a timestamp,
so a policy change re-shows the banner by bumping one number; and a new `page_viewed` event (area
name only) is recorded and listed. **Still open:** P.0 (tell testers), P.5 (lawyer review), a real
privacy contact address.

**Why now.** Usage tracking (`VITE_USAGE_TRACKING_ENABLED`) was switched on in Vercel (Production and
Preview) on 7 Dec 2026, before the notice exists, because the app isn't public yet. This plan has to
be done **before the app is opened to the public or to paying firms**. Until then, tell current
testers directly (see P.0).

| # | Work | Size (rough) | Depends on |
|---|------|--------------|------------|
| P.0 | Tell current testers that tracking is on | XS · same day | — |
| P.1 | Draft the privacy policy text (plain English) | S · 1 day | Facts list below |
| P.2 | Public `/privacy` page, linked from sign-up, landing page and Settings | S · ½ day | P.1 |
| P.3 | Settings → Privacy: what's recorded, plus a tracking switch | S · 1 day | — |
| P.4 | One-time in-app notice for existing users | XS · ½ day | P.2 |
| P.5 | Lawyer review; adjust consent model if needed | External | P.1 |
| P.6 | Update user manual (`docs/user-manual/team/privacy.md`) | XS | P.2–P.4 |

P.2–P.4 and P.6 can ship as one PR. The page can go live with a "Draft, under legal review" line
until P.5 is done, but **not** past public launch.

---

## P.0 · Tell current testers (now)

A short message to everyone with an account (10 users as of 7 Dec 2026): "We've started recording
usage counts (for example 'opened a case' or 'used Edie'), never client details, to plan pricing and
watch AI costs. A full privacy policy is coming before launch." Sent by the team, not by the app.

---

## What's actually recorded (the notice must match this exactly)

From `api/_lib/ledger.ts` (`platform_events`). If this list changes, the notice changes in the same PR.

| Event | When | Extra fields kept |
|---|---|---|
| `ai_call` | Every AI request (Edie, eligibility check, task plan, task suggestions, passport scan) | feature, model, token counts, cost, success, attempts, fallback used, case id |
| `app_opened` | Once per user per day | **Local mode only:** counts of cases, open cases, clients, files |
| `case_opened` / `case_closed` | A case is created / closed | case id, visa subclass, template id / outcome |
| `client_created` | A client is added | nothing |
| `storage_mode_set` | Storage mode chosen or changed | from, to |

Every row also has: user id, firm id (cloud), storage mode, time. **Never** names, passport details,
descriptions, notes, documents or free text (enforced by the per-type allow-list in `ledger.ts`).

Plus, cloud mode only: a daily snapshot of each firm's totals (`usage_snapshots`: cases, clients,
tasks, files, storage used, cases by visa subclass).

**Local mode matters most here** (Legal 5's main worry): these users chose to keep data on their own
computer. The notice must say plainly that their *files* never leave their computer, but *counts* and
AI requests do.

---

## P.1 · Privacy policy text

Plain English, short sections, no legalese where avoidable. Structured around what Australian
Privacy Principle 1 asks a policy to cover:

1. **Who we are** and how to contact us (privacy contact email: *to decide*).
2. **What we collect**
   - Account: name, email, firm name, password (handled by Supabase Auth).
   - Client and case records you enter: **Cloud mode** stores them on our servers (Supabase).
     **Local mode** stores them only in the folder you linked; we never receive them, except what
     you send to an AI feature.
   - Passport images you scan: sent to the AI provider to read; not stored by us unless you save them.
   - Usage records: the table above, in plain words.
3. **Why**: running the service, billing and plan limits, AI cost control, fixing problems.
4. **Who we share with** (suppliers): Supabase (database, files, sign-in), Vercel (hosting), Google
   (Gemini AI), GitHub (only if you confirm filing an issue from Edie; details scrubbed first).
5. **Overseas**: which of these process data outside Australia, and where (Legal 2 decides the exact
   wording and whether consent is needed). Facts to confirm: Supabase project region, Gemini
   processing location, Vercel function region (`syd1`).
6. **How long we keep it** (Legal 6; until decided: "while your account is open").
7. **Access, correction, deletion**: how to ask; local-mode users can delete their own folder.
8. **Security and breaches** (Legal 7): short statement, notifiable data breaches.
9. **Complaints**: contact us first, then the OAIC.
10. **Changes** to this policy, with a "last updated" date.

Draft it from this outline, then send it to the lawyer (P.5) with the facts table above.

---

## P.2 · Public `/privacy` page

- `src/pages/Privacy.tsx`, a public route in `App.tsx` next to `/reset-password` (outside
  `ProtectedRoute`), readable signed in or out. Text lives in one file so updates are a one-file edit.
- Links: landing page footer; under the sign-up button ("By creating an account you agree to our
  privacy policy"); Settings → Privacy; the Visa Advisor trial page.
- Shows "Last updated" and, until P.5 is done, "Draft, under legal review".

---

## P.3 · Settings → Privacy

- A section listing, in plain words, what's recorded (the table above), with a link to `/privacy`.
- **"Share usage counts"** switch, on by default, stored on `profiles` (new column
  `usage_tracking_opt_out boolean default false`, small migration, apply before deploying).
  - Off stops `app_opened`, `case_opened/closed`, `client_created`, `storage_mode_set` from the
    browser (`services/usageTracking.ts`) **and** `api/track` refuses them server-side for that user.
  - `ai_call` keeps being recorded even when off: it's how AI limits and billing work. The switch
    text says so.
- If the lawyer says users must actively agree (P.5), flip the default to off and ask once (P.4
  becomes a choice instead of a notice). Building the switch now makes that a one-line change.

---

## P.4 · One-time notice for existing users

A dismissible banner in the app shell (same pattern as `PendingInvitationsBanner`): "We record usage
counts, never client details. [See what's recorded] [Got it]". Dismissal stored on `profiles`
(`privacy_notice_seen_at timestamptz`, same migration as P.3) so it follows the user across devices.
Shown again only when the policy's version changes.

---

## P.5 · Lawyer review

Send: the P.1 draft, the "what's recorded" table, the supplier list with regions. Questions to
answer: Legal 5 (notice vs consent, especially local mode) and the overseas wording from Legal 2.
The public launch waits on this.

---

## Open decisions

1. Privacy contact email (needs the sending domain, see the Step 1 email blocker).
2. Who sends the P.0 message to testers, and when.
3. Should switching tracking off also stop daily snapshots for that firm? (Suggest: no, snapshots are
   firm totals used for billing; say so in the switch text.)
