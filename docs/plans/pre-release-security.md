# Pre-release security hardening

**Status:** mostly built and live since 22 Dec 2026 (PR #115; items marked DONE). Still open: CAPTCHA and idle sign-out
(kept for just before launch, because they slow down testing), the privacy contact, a firm setting
that requires two-step sign-in, `connect-src`, and the **(dashboard)** settings. Batch 1 (build-time Tailwind, app-wide security
headers and CSP, dependency fixes) is done; see "Security headers (CSP)" in the root `CLAUDE.md`.

Everything below came out of the security review on 8 Dec 2026. Items marked **(dashboard)** are
a setting the owner changes by hand in Supabase or Vercel, not code.

## Still to do by hand

- Change the shared admin password, then move to individual admin logins: each admin turns on two-step
  sign-in, then `ADMIN_EMAILS` is set in Vercel. Steps: https://trello.com/c/ty0gNNjA
- Supabase Auth: minimum password length 12, leaked-password protection if the plan has it, and a shorter
  JWT lifetime.
- Try two-step sign-in with a real authenticator app. It has only been tested with a stand-in.

## Batch 2: accounts, abuse and input checks

1. DONE (code half; dashboard half open). **Password rules.** `src/lib/passwordValidation.ts`'s `MIN_PASSWORD_LENGTH` is 6 and only
   checked in the browser. Raise it to 12 there (sign-up, reset and `AccountSetupForm` all use it),
   and **(dashboard)** set the same minimum plus leaked-password protection in Supabase → Auth →
   Providers → Email, so the server enforces it.
2. **CAPTCHA on sign-up, sign-in and password reset.** **(dashboard)** enable Supabase Auth's
   CAPTCHA (Cloudflare Turnstile or hCaptcha), then pass `captchaToken` from `LandingPage.tsx` /
   `AuthContext.tsx`'s `signUp`/`signIn`/`resetPassword`. Add the CAPTCHA provider's script and
   frame origins to the CSP in `vercel.json` and to `api/_tests/securityHeaders.test.ts`.
3. DONE (key derived from `GITHUB_ISSUES_TOKEN`, no new secret). **Signed GitHub issue drafts.** `api/file-github-issue.ts` files whatever `title`/`body` the
   caller sends to the public repo. Have `api/focus-chat.ts` sign each `issue-draft` (HMAC over
   user id + title + body + expiry, with a new server-only secret), send the signature with the
   draft, and verify it in `file-github-issue.ts` before filing. Also cap title (200) and body
   (5,000) lengths and strip `@mentions` and links that aren't github.com.
4. **Idle sign-out.** Sign the user out after 30–60 minutes with no input (warn a minute before).
   Local mode included: the session token is what protects cloud data and AI access.
5. DONE. **"Sign out of all devices"** in Settings → Account (`supabase.auth.signOut({ scope: 'global' })`).
6. **(dashboard) Shorter JWT lifetime** in Supabase → Auth → Sessions (for example 15–30 minutes;
   refresh tokens keep active users signed in).
7. DONE. **Passport scan input.** `api/scan-passport-gemini.ts` forwards any `mimeType`; allow only
   `image/jpeg`, `image/png`, `image/webp` and cap the base64 length (about 7 MB).
8. DONE. **Invite links use a fixed origin.** `api/_lib/firms.ts`'s `requestOrigin()` trusts the
   request's `Origin` header; use an `APP_URL` env var (falling back to the current logic only in
   local dev).
9. DONE. **Ledger firm attribution.** `api/_lib/ledger.ts`'s `accountContext()` trusts
   `profiles.current_firm_id`, which a user can set to any firm. Check active membership there
   (or add a `profiles` trigger that rejects a `current_firm_id` the user isn't an active member of).
10. DONE. **Keepalive cron fails closed** when `CRON_SECRET` is unset, like `usage-snapshot` already does.
11. DONE (`src/lib/openDocument.ts`). **Document preview allow-list.** `DocumentList.tsx`'s `handlePreview` and `CaseDetails.tsx`'s
    `handleChecklistPreview` open any file as a same-origin `blob:` URL. Only preview
    `application/pdf` and `image/*` (set the Blob type explicitly); download anything else.
12. DONE (`src/lib/edieLinks.ts`). **Edie links.** `EdiePanel.tsx`'s `renderInline()` turns any http(s) URL into a link; limit it
    to `github.com` and our own domain.
13. **Privacy contact.** Replace `privacy@example.com` in `src/lib/privacyPolicy.ts`, and add
    `src/public/.well-known/security.txt` with a reporting address.

## Batch 3: stronger sign-in and ongoing checks

1. DONE except the firm-wide requirement. **Two-factor sign-in (TOTP)** with Supabase Auth MFA: enrol in Settings → Account, challenge at
   sign-in, and a firm setting that lets owners require it for every member.
2. DONE; switches on when `ADMIN_EMAILS` is set. **Admin console sign-in.** Replace the single shared `ADMIN_USERNAME`/`ADMIN_PASSWORD` with
   individual staff accounts (Supabase users on an allow-list, MFA required), or at least restrict
   `/api/admin/*` by IP with Vercel's firewall **(dashboard)**. Individual accounts also give an
   audit trail of who viewed what.
3. DONE. **Automated checks in CI:** Dependabot (npm, weekly), `npm audit --audit-level=high` on pull
   requests, GitHub secret scanning and CodeQL.
4. **Narrow `connect-src`** in the CSP from `https://*.supabase.co` to the project's own URL once
   it's fixed for production.

## Found during the review, not security

- FIXED (PR #112). The `documents` storage bucket allows `image/jpeg`, `image/png`, `image/webp` and
  `application/pdf`, but Case Files accepts `.docx` (`src/lib/supportedFormats.ts`), so Word
  uploads fail in Cloud mode.
- In Local mode, the document type picker on a fresh folder listed each type three times
  (seen while testing the CSP in a headless browser).
