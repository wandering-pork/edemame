# Edamame Legal Flow — CLAUDE.md

## Project Overview

**Edamame Legal Flow** is a React + TypeScript web app for immigration lawyers and study abroad agencies to manage legal cases and AI-generated task workflows.

Built with [Google AI Studio](https://ai.studio/apps/1c0e5b8b-4436-4c66-8cf8-e735e0184e98). Uses Google Gemini to auto-generate task schedules from case descriptions and workflow templates.

## Tech Stack

| Layer | Tool |
|-------|------|
| Framework | React 19 + TypeScript 5.8 |
| Build | Vite 6 |
| Styling | Tailwind CSS v3, compiled at build time (`tailwind.config.js`) |
| AI | Google Gemini, called only from the root `api/` functions |
| Icons | `lucide-react` |
| Dates | `date-fns` |
| IDs | `uuid` |

## Dev Setup

```bash
npm install
# Add GEMINI_API_KEY to .env.local
npm run dev       # dev server on port 3000
npm run build     # production build
npm run lint      # TypeScript type check (tsc --noEmit)
```

Requires a valid `GEMINI_API_KEY` in `.env.local`, read only by the root `api/` functions — it is never bundled into the frontend.

For the Focus Mode chat's agentic GitHub issue filing to work end-to-end, also set `GITHUB_ISSUES_TOKEN` (server-side only, read by `api/focus-chat.ts` and `api/file-github-issue.ts`) — see the root `CLAUDE.md`'s "Agentic Issue Filing" section.

Also requires `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` in `.env.local` for authentication (Settings → API in your Supabase project dashboard). These are consumed client-side via `import.meta.env` (standard Vite `VITE_`-prefixed env vars, no custom build config needed).

## Architecture

**State management:** All app state lives in `App.tsx` (tasks, cases, clients, templates, theme). Pages receive data and mutation callbacks as props — no Redux/Zustand.

**Navigation:** `ViewMode` type drives which page renders. `Sidebar.tsx` controls view switching.

**Data flow:**
```
App.tsx (state) → props → pages/ components
                       ↑
              geminiService.ts (AI task generation)
```

## Key Files

| File | Purpose |
|------|---------|
| `App.tsx` | Root component, all state, navigation logic, wraps router in `AuthProvider` |
| `types.ts` | All TypeScript type definitions |
| `services/geminiService.ts` | Gemini AI integration — `generateTasksFromCase()` |
| `lib/supabaseClient.ts` | Supabase client singleton (auth + `profiles` table today; cloud repositories later) |
| `contexts/AuthContext.tsx` | `useAuth()` — session state, sign up/in/out, password reset |
| `contexts/ProfileContext.tsx` | `useProfile()` — the `profiles` row (storage mode, theme, sidebar, linked-folder metadata) |
| `contexts/LocalFolderContext.tsx` | `useLocalFolder()` — link/reconnect/redirect lifecycle for the linked local folder |
| `lib/fsStorage.ts` | File System Access API wrapper (JSON/blob read-write, directory walk, tree copy) |
| `lib/folderHandleStore.ts` | The one browser-persisted piece of local mode: the folder permission handle |
| `repositories/filesystem/index.ts` | Local-mode repositories — one JSON file per record in the linked folder |
| `components/ProtectedRoute.tsx` | Redirects to `/login` when there's no authenticated session |
| `components/LinkFolderGate.tsx` | Full-screen prompt shown until the local folder is linked/reconnected |
| `pages/Login.tsx` / `pages/Register.tsx` | Email/password auth pages |
| `pages/Dashboard.tsx` | Task calendar view (main screen) |
| `pages/CaseManager.tsx` | Case list + actions |
| `pages/CaseDetails.tsx` | Per-case task view + AI generation trigger |
| `pages/NewCase.tsx` | Case intake form |
| `pages/Clients.tsx` | Client CRUD |
| `pages/Templates.tsx` | Workflow template management |
| `vite.config.ts` | Build config, path alias `@/*` (no secrets are injected into the bundle) |
| `tailwind.config.js` / `postcss.config.js` | Build-time Tailwind (see the root `CLAUDE.md`'s "Security headers (CSP)") |

Authentication (Supabase Auth, email/password) gates every route in the app — see the root-level `CLAUDE.md`'s "Authentication Flow" and "Local-First Storage" sections for the full flow. `currentUserId` is the real authenticated `user.id`. Per-user isolation in local mode is now structural rather than a filter: each user links their own folder, so there's no shared store to leak across accounts (known gap that remains: no local-mode PIN lock, so anyone with OS-level access to the linked folder can read the files directly).

## Data Models (types.ts)

- `Task` — workflow task with date, priority, completion status, case linkage
- `Case` — immigration case tied to a `Client` and `WorkflowTemplate`
- `Client` — client personal info
- `WorkflowTemplate` — named procedure with description/guide text
- `ViewMode` — union of navigation states
- `Theme` — `'classic'` | `'dark'`

Default seed data (hardcoded in `App.tsx`): 5 clients, 4 cases, 8 tasks, 5 visa workflow templates (Australian: Student 500, Skilled 190, Partner 820/801, Visitor 600, Graduate 485).

## AI Integration

`geminiService.ts` → `generateTasksFromCase(caseDescription, workflowGuide, startDate)`

- Model: Gemini 3.8 Flash
- Output: structured JSON array of tasks with date offsets
- Called from `CaseDetails.tsx` when user triggers task generation

## Styling Notes

- Tailwind config is `tailwind.config.js`, compiled by PostCSS at build time (no CDN — see the root `CLAUDE.md`'s "Security headers (CSP)")
- Brand color: `#29B767` (edamame green), aliased as `edamame-*` in Tailwind config
- Dark mode class-based (`dark:` prefix)
- Theme and sidebar-collapsed state are stored in the Supabase `profiles` table, not `localStorage` — see root `CLAUDE.md`'s "Local-First Storage" section

## Conventions

- Components in `components/` are reusable branding/layout pieces
- Page-level views go in `pages/`
- Services (external API calls) go in `services/`
- All types centralized in `types.ts`
- Path alias `@/` resolves to project root

## Keeping the User Manual in Sync

Whenever a change here alters user-facing behavior in a `pages/` component, check `docs/user-manual/` (at the repo root, one level up) for pages describing the old behavior and update them in the same change — see the root `CLAUDE.md`'s "Keeping the User Manual in Sync" section for details.
