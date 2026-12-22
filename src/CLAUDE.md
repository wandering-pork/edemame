# Edamame frontend: CLAUDE.md

Quick map of `src/`. The root `CLAUDE.md` has the full detail and wins where the two disagree. Setup and
environment variables are in the root `README.md`.

## Commands (run here)

```bash
npm run dev       # dev server on port 3000 (frontend only, no api/ functions)
npm run lint      # tsc --noEmit
npm test          # vitest, includes ../api tests
npm run build
```

## How it fits together

- **State:** `App.tsx` holds clients, cases, tasks, deadlines and work plans as React state, and passes data
  and callbacks to pages as props. There is no state library. Theme, storage mode and sidebar state come
  from the `profiles` row (`useProfile()`).
- **Routing:** React Router, in `App.tsx`. `/`, `/login`, `/register`, `/reset-password` and `/privacy` are
  public, `/admin/*` is the staff console, and everything else needs a signed-in user.
- **Data access:** only through `repositories/` (`useRepositories()`), which has a cloud and a local-folder
  version. A new entity needs both, plus `repositories/migrate.ts` and a Supabase migration.
- **AI:** only through the root `api/` functions, with the user's token (`lib/authHeaders.ts`). No API key
  ever reaches the browser.

## Key files

| File | Purpose |
|---|---|
| `App.tsx` | Routes, app state and the create/update/delete handlers |
| `types.ts` | All shared types |
| `contexts/AuthContext.tsx` | Session, sign up/in/out, password reset |
| `contexts/ProfileContext.tsx` | The `profiles` row |
| `contexts/FirmContext.tsx` | Current firm, role and members (cloud only) |
| `contexts/LocalFolderContext.tsx` | Linking and reconnecting the local folder |
| `contexts/PracticeRecordsContext.tsx` | Information requests, visa grants and rule updates |
| `contexts/EdieContext.tsx`, `components/edie/` | Edie, the assistant on every page |
| `components/MfaGate.tsx`, `lib/mfa.ts` | Two-step sign-in |
| `lib/openDocument.ts` | The only way to open a stored file |
| `lib/phaseGrouping.ts`, `lib/caseStageSync.ts` | Case stages, worked out from tasks |
| `lib/tasksFromTemplate.ts`, `lib/scheduleFromTemplate.ts` | Dated tasks from a Work Plan |
| `lib/seedData.ts` | The built-in Work Plans |
| `services/geminiService.ts` | Task plans and suggestions |
| `pages/admin/` | The staff admin console |

## Conventions

- Put business rules in `lib/` as pure functions, with a test beside them.
- Use complete Tailwind class names, never ones built from parts. Tailwind is compiled at build time.
- No inline scripts, CDN scripts or import maps. The Content-Security-Policy blocks them.
- Dark mode uses the `dark:` prefix. The brand green is `edamame-*`.
- Dates are local calendar dates (`lib/dates.ts`), not `toISOString()`.
- In anything users read, say **Work Plan** (not template) and **Stage** (not phase).
- `@/` points to `src/`.
- When behaviour that users see changes, update `docs/user-manual/` in the same change.
