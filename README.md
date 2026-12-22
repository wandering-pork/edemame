# Edamame Legal Flow

[![CI](https://github.com/wandering-pork/edemame/actions/workflows/ci.yml/badge.svg)](https://github.com/wandering-pork/edemame/actions/workflows/ci.yml)

Case, task and document management for Australian and New Zealand immigration practitioners and study
abroad agencies, with an AI assistant called Edie.

Live app: https://edemame.vercel.app

## What it does

**Cases and clients**

- **Case Manager and case pages:** stages that follow the case's tasks, an At Risk flag with its reasons,
  deadlines, notes, files and a document checklist.
- **After lodgement:** information requests, grants, refusals, client check-ins, and a list of visa
  expiries.
- **Work Plans:** the steps for each visa, with timing. A plan with timing creates dated tasks without AI.
  Ten subclasses are built in (189, 190, 482, 186, 500, 491, 820/801, 485, 600 and 417), and firms can add
  their own.
- **Clients:** passport scanning, CSV import and case history.
- **Dashboard:** what needs attention, plus a task board.
- **Rule Updates:** immigration rule changes published by Edamame, matched to a firm's open cases.
- **Document tools:** a compressor for the Department's 5 MB limit, a PDF merger and a Partner 820 bundle
  builder. All three run in the browser.

**AI**

- **Edie:** a chat assistant on every page. It answers from the [user manual](docs/user-manual/) and, on a
  case, from a short case summary. It advises on client emails and statements but doesn't write them.
- **Visa Advisor:** a three-step wizard that assesses ten Australian visa subclasses and can open a case.
- **Task plans and suggestions**, and **passport scanning**.

**Teams and security**

- **Firms** with Owner, Admin and Member roles, invitations, and an option to limit Members to their own
  cases.
- **Two-step sign-in**, enforced by the database as well as the app.
- **Two ways to store data:** Cloud Storage (Supabase, shared with your firm) or Local Storage (files in a
  folder you choose, one person, Chrome or Edge only). Both need an Edamame account.

## Getting started

You need Node.js 20 or later, a [Supabase](https://supabase.com/dashboard) project and, for the AI
features, a [Gemini API key](https://aistudio.google.com/app/apikey).

```bash
git clone https://github.com/wandering-pork/edemame.git
cd edemame/src
npm install
```

Create `src/.env.local`:

```env
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your_anon_key
GEMINI_API_KEY=your_gemini_key
```

Apply the files in `supabase/migrations/` to your Supabase project in filename order, then run:

```bash
npm run dev
```

The app opens at http://localhost:3000. `npm run dev` serves the frontend only. AI features, invitations
and the admin console use the functions in `api/`, which need `vercel dev` or a Vercel deployment.

| Command (run in `src/`) | What it does |
|---|---|
| `npm run dev` | Dev server on port 3000 |
| `npm run lint` | TypeScript check |
| `npm test` | Unit tests, including the ones for `api/` |
| `npm run build` | Production build |
| `npm run preview` | Serves the production build locally |

### Environment variables

Only names starting with `VITE_` reach the browser. Never put a secret in one.

| Variable | Needed for |
|---|---|
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` | Sign-in and cloud data. The app needs these to be usable |
| `GEMINI_API_KEY` | Every AI feature |
| `SUPABASE_SERVICE_ROLE_KEY` | Invitations, usage records, the admin console and the daily usage snapshot |
| `GITHUB_ISSUES_TOKEN` | Letting Edie file GitHub issues (Issues read/write on this repository only) |
| `CRON_SECRET` | The daily jobs. They refuse to run without it |
| `APP_URL` | Invitation links, once the app has its own domain |
| `ADMIN_SESSION_SECRET` | The admin console |
| `ADMIN_EMAILS` | Individual admin sign-in: a comma-separated list. Each person also needs two-step sign-in |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | The older shared admin login. Ignored once `ADMIN_EMAILS` is set |
| `VITE_USAGE_TRACKING_ENABLED` | Usage counts. Off unless set to `true` |
| `AI_ENABLED`, `EDIE_ENABLED` | Off switches: set to `false` to stop all AI, or only Edie |

Settings for choosing and tuning AI models are described in [CLAUDE.md](CLAUDE.md).

## How it's built

- **Frontend:** React 19, TypeScript, Vite 6 and Tailwind CSS 3, in `src/`.
- **Backend:** Vercel serverless functions in the root `api/` folder. The current plan allows 12, so related
  endpoints share a file.
- **Data and sign-in:** Supabase (Postgres with row-level security, Storage and Auth).
- **AI:** Google Gemini, called only from `api/` through one shared layer (`api/_lib/ai/`).

```
api/                  Serverless functions (shared code in _lib/, tests in _tests/)
src/
  App.tsx             Routes and app state
  pages/  components/  contexts/
  lib/                Business rules, mostly pure functions with tests beside them
  repositories/       Data access: cloud/ (Supabase) and filesystem/ (linked folder)
  services/           Calls to api/ and Supabase
supabase/migrations/  Database changes, in order
docs/user-manual/     The user manual, which Edie answers from
docs/plans/           Plans and their status
scripts/ai-eval/      AI model comparison
```

## Making changes

- Branch from `main` and open a pull request. GitHub runs the type check, tests, build, a dependency check
  and CodeQL.
- Merging to `main` deploys to production.
- **Migrations aren't applied automatically.** Apply a new one before deploying code that needs it. There is
  one database for development and production, so test the migration elsewhere first.
- When you change what users see, update [docs/user-manual/](docs/user-manual/) in the same pull request.
  Edie repeats whatever it says.

## More documentation

- [User manual](docs/user-manual/): how each page works, written for users
- [CLAUDE.md](CLAUDE.md): detailed technical notes, also read by AI coding tools
- [Pre-release security](docs/plans/pre-release-security.md): what's done and what's left before launch
- [Usage reports](docs/reporting/queries.md): database queries for usage and AI cost
- [AI model comparison](scripts/ai-eval/README.md)
- [MVP_PLAN.md](MVP_PLAN.md): the original plan, kept for history

## License

Private project. All rights reserved.
