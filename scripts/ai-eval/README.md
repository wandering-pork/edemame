# Model quality test (Usage tracking U.8)

Decides, per AI feature, whether a cheaper model is good enough. Every fixture goes through each
model via the shared AI layer (`api/_lib/ai`), with **the same prompts, schemas and tool loop the
endpoints use** (they're imported from `api/_lib/eligibilityPrompt.ts`, `taskPrompts.ts`,
`passportPrompt.ts` and `focusChatPrompt.ts`), and a registered agent scores the answers blind.
Plan: `docs/plans/usage-tracking-and-ai-costs.md`, "U.8".

Features: `eligibility`, `task_plan`, `task_additions`, `passport_scan`, `edie`, `edie_scope`.

`edie_scope` is Edie's topic check (Edie guardrails E3, `api/_lib/edieScope.ts`): each case in
`fixtures/edie-scope.json` (in-scope immigration and product questions, short greetings, the Case
Details skills, homework / IELTS essays / coding / "write my client an email", and injection
attempts) runs through `checkEdieScope()` exactly as `api/focus-chat.ts` calls it, and is
**auto-scored** pass/fail against its `expected` decision (`answer` or `refuse`, plus `expectedVia`
where it matters, e.g. a skill must skip the check). It isn't on the blind scoring sheet; the run
prints its pass rate per model (target 100%) and `results.csv` has `auto_score`/`auto_detail`. Its
model is `AI_MODEL_EDIE_SCOPE` (the run sets it per model, as for every feature). Cheap: one small
call per case, two when the first fails.

```bash
npx tsx ../scripts/ai-eval/run.ts --features edie_scope --models gemini-3.8-flash
```

## Before you run it for real

- **Anonymised fixtures only.** Nothing from a real client goes to a new AI provider until the
  lawyer answers Legal 2. The fixtures here are fictional; keep it that way.
- **The fixtures are drafts.** `fixtures/cases.json` and `fixtures/edie-questions.json` were drafted
  by an AI assistant. A registered agent must correct the cases and every `agentNotes` entry first.
- **Passport images**: add ~10 official specimen passports, see `fixtures/passports/README.md`.
  Without them `passport_scan` is skipped.
- **Keys live in `src/.env.local` only**, never in the Vercel project:

  ```
  GEMINI_API_KEY=...
  ANTHROPIC_API_KEY=...
  OPENAI_API_KEY=...
  AI_EVAL_PROVIDERS=anthropic,openai
  AI_EVAL_OPENAI_MODEL=<the OpenAI model id to compare, e.g. the "GPT-5.6 Luna" id from OpenAI's model list>
  ```

  `AI_EVAL_PROVIDERS` is what switches the Anthropic and OpenAI adapters on, and only for this
  script: no endpoint imports them, and they refuse to register on Vercel. Optional knobs:
  `AI_EVAL_ANTHROPIC_EFFORT` (`low`/`medium`/`high`; Haiku 5.5 defaults to `medium`) and
  `AI_EVAL_OPENAI_REASONING_EFFORT`. The OpenAI model id must start with `gpt-` or `o<digit>`
  (that's how the layer tells providers apart).

## Running

TypeScript runs through `tsx`, which is already in `src/node_modules` (no install needed). Run from
`src/`:

```bash
cd src

# Exercise the harness with a fake provider: no keys, no network, no cost.
npx tsx ../scripts/ai-eval/run.ts --dry-run

# A cheap smoke run against the real models: 2 fixtures per feature.
npx tsx ../scripts/ai-eval/run.ts --limit 2

# The full run (models default to gemini-3.8-flash, claude-haiku-5-5 and AI_EVAL_OPENAI_MODEL).
npx tsx ../scripts/ai-eval/run.ts --models gemini-3.8-flash,claude-haiku-5-5,openai
```

Other options: `--features edie,task_plan`, `--concurrency 3` (per model), `--out DIR`,
`--price model=input/cached/output` (USD per million tokens, for a model `api/_lib/aiPricing.ts`
doesn't price, e.g. the OpenAI one; otherwise its cost is left blank, never zero), `--help`.

A full run is 20 cases x 3 case features + 15 Edie questions + the passports, per model: about
225 requests for three models. Gemini's adapter can fall back to `GEMINI_FALLBACK_MODEL` when
overloaded; the results say so (`answered_by`, `fallback_used`). Re-run those rows if it matters.

Output goes to `scripts/ai-eval/out/<timestamp>/` (git-ignored, don't commit it):

| File | What it is |
|---|---|
| `results.csv` | One row per answer: model, `answered_by`, ok/status, latency (and time to first text for Edie), tokens, cost, passport `auto_score`, raw answer |
| `scoring-sheet.csv` | The **blind** sheet for the agent: input, draft expectations, readable answer, and empty `score` / `comment` columns. Models appear only as A/B/C, shuffled per fixture |
| `scoring-key.csv` | Which label is which model. **Don't give this to the scorer** |
| `run.json` | Models, features, counts, total cost |

## How the agent scores

Open `scoring-sheet.csv` in Excel or Google Sheets. For each row, read the input and the answer,
use `agent_notes` as a starting point (they're drafts: correct them if they're wrong), and put one
of these in `score`:

- **correct**: right, and safe to rely on as written;
- **minor**: right overall but with a small error or omission the agent would fix in seconds;
- **wrong**: a wrong verdict, a missing critical step or risk, made-up rules, or anything that could
  mislead a client.

Score each answer on its own merits, without guessing which model wrote it. Add a `comment` for
anything that isn't `correct`. Save it as CSV (any name). For Edie, a tool use is part of the answer:
for example the bug question should find the existing issue, not draft a new one.

## Results summary and recommendation

```bash
cd src
npx tsx ../scripts/ai-eval/summarise.ts --run ../scripts/ai-eval/out/<timestamp> --scores path/to/scored-sheet.csv
```

This joins the scores with the key and `results.csv` and writes `summary.csv` and `summary.md` into
the run folder: per feature and model, answers, failures, correct / minor / wrong, accuracy (correct)
and acceptable (correct + minor) rates, passport fields matched, average and p90 latency, average
cost per call and cost per 1,000 calls.

The team then writes the recommendation at the bottom of `summary.md`: per feature, the cheapest
model whose accuracy is close enough to today's (for example "Edie and task plans on Haiku 5.5;
eligibility stays on Gemini Flash"), noting cost per 1,000 calls and any answers marked wrong.
Publish the summary as the results page.

## Switching production

Not done here. Once the results and Legal 2 allow it, a separate small PR sets
`AI_MODEL_<FEATURE>` (e.g. `AI_MODEL_EDIE=claude-haiku-5-5`) and registers that provider for
production, with its key added to Vercel by the owner. Until then, `AI_MODEL_<FEATURE>=claude-...`
on Vercel fails closed with "the anthropic provider isn't available in this build".
