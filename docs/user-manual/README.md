# Edamame User Manual

This folder is the source of truth that **Edie**, the case assistant (the chat in a case's Edie panel), reads from to
answer "how do I…" / training questions, and to judge whether the product is behaving as
documented. Content here is maintained by the product/support team — no code changes are needed
to update what the agent knows, just edit or add markdown files and redeploy.

## Conventions

- One markdown file per topic or feature (e.g. one file for "Generating tasks", one for
  "Uploading documents").
- Start every file with a single top-level heading (`# Topic Title`) — the agent uses this as the
  page's title when citing it in an answer.
- Organize files into subfolders that mirror the product's modules (e.g. `case-manager/`,
  `clients/`, `visa-advisor/`). Each top-level subfolder is a **module**, and Edie reads the module
  for the page it's open on (see "How this is wired up" below), so put a page where users would ask
  about it.
- Write for the end user (immigration lawyer / agency staff), not for developers. Describe what a
  feature does, where to find it, and step-by-step how to use it. Avoid internal implementation
  detail.
- Keep pages reasonably short and focused, and keep each module under 50,000 characters (a module
  over that is cut off, with a warning in the server logs and a failing unit test). `case-manager/`
  is the largest; split it if it grows past that.

## Keep it in sync with the product

Every time the app's user-facing behavior changes — a flow, a button, a new or removed feature —
update the relevant page(s) here in the same change/PR. Stale docs make the Case Manager Agent
confidently answer with outdated instructions, which is worse than having no docs at all. See the
root `CLAUDE.md`'s "Keeping the User Manual in Sync" section, which instructs AI coding agents
working in this repo to check this folder on every user-facing change.

## How this is wired up

`api/_lib/userManual.ts` builds what Edie reads on each message, for the system prompt sent to the
AI in [`api/focus-chat.ts`](../../api/focus-chat.ts):

- **On every page:** this README, `faq.md`, the `edie/` and `search/` modules, and a one-line index
  of every module (the summaries in `MODULE_SUMMARIES` in `userManual.ts`).
- **For the page Edie is open on:** that page's module in full, e.g. the Clients page gets
  `clients/` and a case gets `case-manager/` (`PAGE_MODULES` in `userManual.ts`). Settings gets
  `team/`.

If someone asks about a module that isn't loaded, the index lets Edie say which page covers it and
suggest asking there. **Adding a module** means adding its folder here plus an entry in
`MODULE_SUMMARIES` and, if it has a page, in `PAGE_MODULES` (a unit test fails until you do).

There is no separate build step — files are picked up at request time (cached per module per warm
serverless instance), so a normal deploy is enough to pick up edits made here.
