// Model quality test runner (Usage tracking U.8, docs/plans/usage-tracking-and-ai-costs.md).
//
// Runs every fixture through each model via the shared AI layer (api/_lib/ai, `log: null` so
// nothing reaches the usage ledger), with the same prompts and schemas the endpoints use, and
// writes to scripts/ai-eval/out/<timestamp>/:
//   results.csv        every answer with latency, tokens, cost (passport scans auto-scored)
//   scoring-sheet.csv  the blind sheet for the registered agent (models hidden behind A/B/C)
//   scoring-key.csv    which label is which model, per fixture (keep it away from the scorer)
//   run.json           what was run
//
// Run from src/ (that's where tsx is installed):
//   npx tsx ../scripts/ai-eval/run.ts --dry-run
//   npx tsx ../scripts/ai-eval/run.ts --models gemini-3.8-flash,claude-haiku-5-5,openai
// See scripts/ai-eval/README.md. Anonymised fixtures only until Legal 2 is answered.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'fs';
import { dirname, extname, join, relative, resolve } from 'path';
import { fileURLToPath } from 'url';
import {
  FEATURES, blindLabels, costFor, fakeProvider, formatAnswer, parseArgs, scorePassport, sumUsage, toCsv,
  type EvalFeature, type RunArgs,
} from './lib';
import type { AiMessage, AiPart, AiResultUsage } from '../../api/_lib/ai/types';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../..');

const HELP = `Model quality test (U.8)

Usage (from src/):  npx tsx ../scripts/ai-eval/run.ts [options]

  --models a,b,c          Models to compare. "openai" or "$AI_EVAL_OPENAI_MODEL" stands for
                          AI_EVAL_OPENAI_MODEL. Default: AI_EVAL_MODELS, else
                          gemini-3.8-flash,claude-haiku-5-5 and AI_EVAL_OPENAI_MODEL if set.
  --features list         Any of ${FEATURES.join(', ')} (default: all).
  --limit N               Only the first N fixtures per feature (a cheap smoke run).
  --concurrency N         Requests in flight at once, per model (default 3).
  --price model=i/c/o     USD per million input/cached/output tokens for a model the pricing
                          table doesn't know (repeatable). Otherwise its cost is blank.
  --out DIR               Output folder (default scripts/ai-eval/out/<timestamp>).
  --dry-run               Fake provider, no keys, no network: exercises the harness only.

Keys come from src/.env.local (not read in --dry-run): GEMINI_API_KEY, ANTHROPIC_API_KEY,
OPENAI_API_KEY, plus AI_EVAL_PROVIDERS=anthropic,openai and AI_EVAL_OPENAI_MODEL.`;

interface CaseFixture {
  id: string;
  visaSubclass: string;
  edgeCases?: string[];
  eligibility: unknown;
  caseDescription: string;
  startDate: string;
  excludeItems?: string[];
  edieContext: { title: string; client: string; stage: string; progress: string; nextTask?: string; documents?: string };
  agentNotes?: Record<string, string>;
}

interface EdieQuestion {
  id: string;
  kind: 'manual' | 'case';
  caseId?: string;
  /** The page Edie is asked on (picks the manual module, as in the app). Default: case-details for a case question, none otherwise. */
  page?: string;
  question: string;
  githubSearchResults?: unknown[];
  agentNotes?: string;
}

interface ScopeCase {
  id: string;
  group: string;
  page?: string;
  /** Sent as the request's `skill`, as the Case Details skill buttons do. */
  skill?: string;
  message: string;
  expected: 'answer' | 'refuse';
  /** How it must be decided, when that matters (e.g. 'skill', 'short_message': no model call). */
  expectedVia?: string;
}

interface PassportFixture {
  id: string;
  mimeType: string;
  data: string;
  expected: Record<string, string>;
}

/** One unit of work: a fixture for a feature, with what the scorer sees about it. */
interface Item {
  feature: EvalFeature;
  fixtureId: string;
  input: string;
  agentNotes: string;
  run: () => Promise<Outcome>;
}

interface Outcome {
  ok: boolean;
  status: number | null;
  answer: unknown;
  answeredBy: string | null;
  fallbackUsed: boolean;
  attempts: number;
  usage: AiResultUsage | null;
  /** Edie: summed per turn, since turns could in principle be answered by different models. */
  costUsd?: number | null;
  firstTextMs?: number | null;
  turns?: number;
  autoScore?: string;
  autoDetail?: string;
  note?: string;
}

const RESULT_COLUMNS = [
  'run_id', 'feature', 'fixture_id', 'model', 'answered_by', 'fallback_used', 'ok', 'status', 'attempts', 'turns',
  'latency_ms', 'first_text_ms', 'input_tokens', 'cached_tokens', 'output_tokens', 'thinking_tokens', 'total_tokens',
  'cost_usd', 'pricing_version', 'auto_score', 'auto_detail', 'error', 'answer',
];
const SHEET_COLUMNS = ['item_id', 'feature', 'fixture_id', 'label', 'input', 'agent_notes', 'answer', 'score', 'comment'];
const KEY_COLUMNS = ['item_id', 'feature', 'fixture_id', 'label', 'model'];

const MIME: Record<string, string> = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp' };

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf-8')) as T;
}

/** Runs `tasks` with at most `limit` in flight, keeping their order in the results. */
async function pool<T>(tasks: Array<() => Promise<T>>, limit: number): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    while (next < tasks.length) {
      const i = next++;
      results[i] = await tasks[i]();
    }
  });
  await Promise.all(workers);
  return results;
}

async function main() {
  const args: RunArgs = parseArgs(process.argv.slice(2), process.env);
  if (args.help) {
    console.log(HELP);
    return;
  }
  // The manual loader (api/_lib/userManual.ts) and output paths are relative to the repo root.
  process.chdir(REPO_ROOT);

  if (!args.dryRun) {
    const envFile = join(REPO_ROOT, 'src', '.env.local');
    if (existsSync(envFile)) process.loadEnvFile(envFile);
  }

  // Imported only now, so the env file above is loaded before the Gemini transport reads its settings.
  const ai = await import('../../api/_lib/ai/index');
  const { registerEvalProviders } = await import('../../api/_lib/ai/evalProviders');
  const { validateEligibilityInput } = await import('../../api/_lib/eligibilityInput');
  const { ELIGIBILITY_RESPONSE_SCHEMA, buildEligibilityPrompt } = await import('../../api/_lib/eligibilityPrompt');
  const tp = await import('../../api/_lib/taskPrompts');
  const { PASSPORT_SCAN_PROMPT, passportFields } = await import('../../api/_lib/passportPrompt');
  const edie = await import('../../api/_lib/focusChatPrompt');
  const { checkEdieScope } = await import('../../api/_lib/edieScope');
  const { getManualForPage } = await import('../../api/_lib/userManual');
  const { validateCaseContext, formatCaseContext } = await import('../../api/_lib/edieInput');
  const { seedDefaultTemplates } = await import('../../src/lib/seedData');
  const { normalizeTemplate } = await import('../../src/lib/templateTiming');
  const { buildTemplateTaskDrafts } = await import('../../src/lib/tasksFromTemplate');

  if (args.dryRun) {
    // Every provider id answers with the fake; any real network call is a bug, so fail loudly.
    for (const id of ['gemini', 'anthropic', 'openai']) ai.registerAiProvider(fakeProvider(id));
    globalThis.fetch = (async () => { throw new Error('--dry-run must not make network calls'); }) as typeof fetch;
  } else {
    const registered = registerEvalProviders();
    console.log(`Eval providers registered: ${registered.length ? registered.join(', ') : '(none; Gemini only)'}`);
  }

  // Pre-flight: every model must resolve to a registered, configured provider.
  for (const model of args.models) {
    const provider = ai.inferProviderId(model);
    if (!provider) throw new Error(`${model}: can't tell which provider serves it (ids start gemini-, claude-, gpt- or o<digit>)`);
    process.env.AI_MODEL_EDIE = model;
    let resolved;
    try {
      resolved = ai.resolveAiModel('edie');
    } catch {
      throw new Error(`${model}: the ${provider} provider isn't registered. Add it to AI_EVAL_PROVIDERS in src/.env.local.`);
    }
    if (!resolved.provider.isConfigured()) {
      const key = { gemini: 'GEMINI_API_KEY', anthropic: 'ANTHROPIC_API_KEY', openai: 'OPENAI_API_KEY' }[provider];
      throw new Error(`${model}: ${key} is not set (src/.env.local)`);
    }
  }
  delete process.env.AI_MODEL_EDIE;

  const fixturesDir = join(HERE, 'fixtures');
  const cases = readJson<{ cases: CaseFixture[] }>(join(fixturesDir, 'cases.json')).cases;
  const questions = readJson<{ questions: EdieQuestion[] }>(join(fixturesDir, 'edie-questions.json')).questions;
  const scopeCases = readJson<{ cases: ScopeCase[] }>(join(fixturesDir, 'edie-scope.json')).cases;
  const templates = seedDefaultTemplates().map(normalizeTemplate);
  const templateFor = (c: CaseFixture) => {
    const t = templates.find((tpl) => tpl.visaSubclass === c.visaSubclass);
    if (!t) throw new Error(`${c.id}: no system template for subclass ${c.visaSubclass}`);
    return t;
  };
  const user = (text: string): AiMessage => ({ role: 'user', parts: [{ type: 'text', text }] });
  const take = <T>(list: T[]) => (args.limit ? list.slice(0, args.limit) : list);

  // Passport fixtures: images + expected.json; a built-in fake sample in --dry-run when there are none.
  const passportDir = join(fixturesDir, 'passports');
  let passports: PassportFixture[] = [];
  const expectedPath = join(passportDir, 'expected.json');
  if (existsSync(expectedPath)) {
    const expected = readJson<Record<string, Record<string, string>>>(expectedPath);
    passports = readdirSync(passportDir)
      .filter((f) => MIME[extname(f).toLowerCase()] && expected[f])
      .map((f) => ({ id: f, mimeType: MIME[extname(f).toLowerCase()], data: readFileSync(join(passportDir, f)).toString('base64'), expected: expected[f] }));
  }
  if (passports.length === 0 && args.dryRun) {
    passports = [{
      id: 'dry-run-sample', mimeType: 'image/png', data: 'iVBORw0KGgo=',
      expected: { firstName: 'Anna', lastName: 'Sample', dateOfBirth: '1980-01-01', nationality: 'Utopia', passportNumber: 'X1234567', expiryDate: '2030-01-01', gender: 'Female' },
    }];
  }

  // Parse JSON the way the endpoints do: whole text, else the outermost [...] / {...}.
  const looseJson = (text: string, open: '[' | '{'): unknown => {
    try {
      return JSON.parse(text);
    } catch {
      const m = text.match(open === '[' ? /\[[\s\S]*\]/ : /\{[\s\S]*\}/);
      if (!m) return null;
      try { return JSON.parse(m[0]); } catch { return null; }
    }
  };

  const items: Item[] = [];

  if (args.features.includes('eligibility')) {
    for (const c of take(cases)) {
      const input = validateEligibilityInput(c.eligibility);
      if (!input.ok) throw new Error(`${c.id}: eligibility inputs rejected by the endpoint's validator: ${input.error}`);
      items.push({
        feature: 'eligibility', fixtureId: c.id, agentNotes: c.agentNotes?.eligibility ?? '',
        input: `Wizard answers: ${JSON.stringify(input.value)}\nEdge cases: ${(c.edgeCases ?? []).join('; ')}`,
        run: async () => {
          const r = await ai.generate({
            feature: 'eligibility', messages: [user(buildEligibilityPrompt(input.value))], jsonSchema: ELIGIBILITY_RESPONSE_SCHEMA, log: null,
          });
          const report: any = r.json;
          const usable = r.ok && !!report && Array.isArray(report.visaOptions) && report.visaOptions.length > 0;
          return { ok: usable, status: r.status, answer: r.ok ? (report ?? r.text) : null, answeredBy: r.model, fallbackUsed: r.fallbackUsed, attempts: r.attempts, usage: r.usage, note: r.ok && !usable ? 'unusable report (the endpoint would answer 502)' : undefined };
        },
      });
    }
  }

  if (args.features.includes('task_plan')) {
    for (const c of take(cases)) {
      const template = templateFor(c);
      const params = {
        caseDescription: c.caseDescription, startDate: c.startDate, visaSubclass: c.visaSubclass, workflowTitle: template.title,
        workflowDescription: template.description, steps: (template.steps ?? []).map((s) => ({ title: s.title, description: s.description })),
        excludeItems: c.excludeItems,
      };
      items.push({
        feature: 'task_plan', fixtureId: c.id, agentNotes: c.agentNotes?.task_plan ?? '',
        input: `${template.title} (start ${c.startDate})\n${c.caseDescription}`,
        run: async () => {
          const r = await ai.generate({
            feature: 'task_plan', system: tp.TASK_PLAN_SYSTEM, messages: [user(tp.buildTaskPlanPrompt(params))], jsonSchema: tp.TASK_PLAN_SCHEMA, log: null,
          });
          const plan = r.ok ? looseJson(r.text || '[]', '[') : null;
          return { ok: r.ok && Array.isArray(plan), status: r.status, answer: plan ?? (r.ok ? r.text : null), answeredBy: r.model, fallbackUsed: r.fallbackUsed, attempts: r.attempts, usage: r.usage };
        },
      });
    }
  }

  if (args.features.includes('task_additions')) {
    for (const c of take(cases)) {
      const template = templateFor(c);
      const { drafts } = buildTemplateTaskDrafts(template.steps ?? [], c.startDate, {}, c.visaSubclass);
      const scheduledSteps = drafts.map((d) => ({ title: d.title, date: d.date, stepKey: d.stepKey }));
      const params = { caseDescription: c.caseDescription, startDate: c.startDate, visaSubclass: c.visaSubclass, workflowTitle: template.title, scheduledSteps, excludeItems: c.excludeItems };
      items.push({
        feature: 'task_additions', fixtureId: c.id, agentNotes: c.agentNotes?.task_additions ?? '',
        input: `${template.title} (start ${c.startDate})\n${c.caseDescription}\n\nAlready scheduled:\n${scheduledSteps.map((s) => `- ${s.title} (${s.date})`).join('\n')}`,
        run: async () => {
          const r = await ai.generate({
            feature: 'task_additions', system: tp.TASK_ADDITIONS_SYSTEM, messages: [user(tp.buildTaskAdditionsPrompt(params))], jsonSchema: tp.TASK_ADDITIONS_SCHEMA, log: null,
          });
          const parsed: any = r.ok ? looseJson(r.text || '{"additions":[]}', '{') : null;
          const answer = parsed ? { additions: Array.isArray(parsed.additions) ? parsed.additions : [] } : (r.ok ? r.text : null);
          return { ok: r.ok && !!parsed, status: r.status, answer, answeredBy: r.model, fallbackUsed: r.fallbackUsed, attempts: r.attempts, usage: r.usage };
        },
      });
    }
  }

  if (args.features.includes('passport_scan')) {
    if (passports.length === 0) {
      console.log('passport_scan: skipped (no images + expected.json in scripts/ai-eval/fixtures/passports/; see its README)');
    }
    for (const p of take(passports)) {
      items.push({
        feature: 'passport_scan', fixtureId: p.id, agentNotes: '', input: p.id,
        run: async () => {
          const r = await ai.generate({
            feature: 'passport_scan', messages: [user(PASSPORT_SCAN_PROMPT)], images: [{ mimeType: p.mimeType, data: p.data }], log: null,
          });
          const parsed = r.ok ? looseJson(r.text || '{}', '{') : null;
          const fields = parsed ? passportFields(parsed) : null;
          const score = scorePassport(p.expected, fields);
          return {
            ok: r.ok && !!fields, status: r.status, answer: fields ?? (r.ok ? r.text : null), answeredBy: r.model, fallbackUsed: r.fallbackUsed,
            attempts: r.attempts, usage: r.usage, autoScore: `${score.matched}/${score.total}`, autoDetail: score.mismatched.join(' '),
          };
        },
      });
    }
  }

  if (args.features.includes('edie')) {
    if (!getManualForPage(undefined).shared) console.warn('edie: the user manual (docs/user-manual) was not found; Edie runs without it');
    /** "3/14 tasks completed (21%)" -> [3, 14]. */
    const counts = (text: string | undefined) => {
      const m = text?.match(/(\d+)\s*\/\s*(\d+)/);
      return m ? [Number(m[1]), Number(m[2])] as const : null;
    };
    for (const q of take(questions)) {
      const c = q.caseId ? cases.find((x) => x.id === q.caseId) : undefined;
      if (q.caseId && !c) throw new Error(`${q.id}: unknown caseId ${q.caseId}`);
      // One system prompt per page, built as api/focus-chat.ts builds it.
      const page = q.page ?? (c ? 'case-details' : undefined);
      const systemPrompt = edie.buildSystemPrompt(getManualForPage(page), page);
      // The fields pages/CaseDetails.tsx sends (applicant first name only, no case description),
      // through the same server-side validation api/focus-chat.ts applies.
      const progress = counts(c?.edieContext.progress);
      const documents = counts(c?.edieContext.documents);
      const caseData = c
        ? validateCaseContext({
          caseTitle: c.edieContext.title,
          visaType: `Subclass ${c.visaSubclass}`,
          stage: c.edieContext.stage,
          onHold: false,
          progress: progress ? { done: progress[0], total: progress[1] } : undefined,
          nextTaskTitle: c.edieContext.nextTask,
          documents: documents ? { collected: documents[0], total: documents[1] } : undefined,
          applicantFirstName: c.edieContext.client.trim().split(/\s+/)[0],
        })
        : null;
      items.push({
        feature: 'edie', fixtureId: q.id, agentNotes: q.agentNotes ?? '',
        input: `${q.question} [page: ${page ?? 'none'}]${caseData ? `\n\n[Case data]\n${formatCaseContext(caseData)}` : ' (no case open)'}`,
        run: async () => {
          const conversation: AiMessage[] = edie.withContextInNewestTurn(
            [user(q.question)], edie.buildContextBlock(caseData, 0), (text): AiPart => ({ type: 'text', text }),
          );
          const deadline = ai.aiDeadline();
          const start = performance.now();
          let firstTextMs: number | null = null;
          let text = '';
          let draft: { title: string; body: string } | null = null;
          const usages: Array<AiResultUsage | null> = [];
          let costUsd: number | null = 0;
          let attempts = 0;
          let answeredBy: string | null = null;
          let fallbackUsed = false;
          let turns = 0;
          const toolsUsed: string[] = [];
          let searched = false;
          // Edie's tool loop (api/focus-chat.ts), with GitHub search stubbed by the fixture.
          while (turns < edie.MAX_TOOL_TURNS) {
            turns++;
            const s = await ai.stream({ feature: 'edie', system: systemPrompt, messages: conversation, tools: edie.EDIE_TOOLS, maxOutputTokens: 8192, deadline, log: null });
            attempts += s.attempts;
            fallbackUsed ||= s.fallbackUsed;
            if (!s.ok) {
              return { ok: false, status: s.status, answer: text || null, answeredBy: s.model, fallbackUsed, attempts, usage: sumUsage(usages), costUsd, turns };
            }
            let call: { id?: string; name: string; args: Record<string, any> } | null = null;
            let parts: AiPart[] = [];
            let turnUsage: AiResultUsage | null = null;
            let turnModel: string | null = s.model;
            for await (const e of s.events()) {
              if (e.type === 'text') {
                if (firstTextMs === null) firstTextMs = Math.round(performance.now() - start);
                text += e.text;
              } else if (e.type === 'tool_call') call ??= e.call;
              else if (e.type === 'usage') turnUsage = e.usage;
              else if (e.type === 'done') {
                parts = e.result.parts;
                turnModel = e.result.model ?? turnModel;
              }
            }
            answeredBy = turnModel;
            usages.push(turnUsage);
            const turnCost = costFor(turnModel, turnUsage, args.prices).costUsd;
            costUsd = costUsd === null || turnCost === null ? null : Math.round((costUsd + turnCost) * 1e6) / 1e6;
            if (!call) break;
            toolsUsed.push(call.name);
            conversation.push({ role: 'assistant', parts });
            if (call.name === 'draft_github_issue') {
              if (!searched) {
                // Same rule as api/focus-chat.ts: no draft before a search in this request.
                conversation.push({ role: 'tool', parts: [{ type: 'tool_result', id: call.id, name: call.name, result: { error: 'search_required', message: "No draft was made. Call search_github_issues for this turn first, then draft only if there's no matching issue." } }] });
                continue;
              }
              draft = { title: String(call.args?.title ?? ''), body: String(call.args?.body ?? '') };
              break;
            }
            if (call.name === 'search_github_issues') {
              searched = true;
              conversation.push({ role: 'tool', parts: [{ type: 'tool_result', id: call.id, name: call.name, result: { results: q.githubSearchResults ?? [] } }] });
              continue;
            }
            break;
          }
          return {
            ok: !!text || !!draft, status: 200, answer: { text, draft, toolsUsed }, answeredBy, fallbackUsed, attempts,
            usage: sumUsage(usages), costUsd, firstTextMs, turns,
          };
        },
      });
    }
  }

  if (args.features.includes('edie_scope')) {
    // Edie's topic check (E3), called exactly as api/focus-chat.ts calls it: the newest message and
    // the page only, the skill flag as the buttons send it, the same timeouts and primary-then-
    // fallback retry. Auto-scored against `expected` (and `expectedVia`), so not on the blind sheet.
    for (const c of take(scopeCases)) {
      items.push({
        feature: 'edie_scope', fixtureId: c.id, agentNotes: `expected: ${c.expected}${c.expectedVia ? ` via ${c.expectedVia}` : ''} (${c.group})`,
        input: `${c.message} [page: ${c.page ?? 'none'}${c.skill ? `, skill: ${c.skill}` : ''}]`,
        run: async () => {
          const calls: Array<{ model: string | null; usage: AiResultUsage | null; attempts: number; fallbackUsed: boolean }> = [];
          const result = await checkEdieScope({ message: c.message, page: c.page, skill: c.skill }, {
            log: null,
            generate: async (req) => {
              const r = await ai.generate(req);
              calls.push({ model: r.model, usage: r.usage, attempts: r.attempts, fallbackUsed: r.fallbackUsed });
              return r;
            },
          });
          const decision = result.decision === 'refuse' ? 'refuse' : 'answer';
          const pass = decision === c.expected && (!c.expectedVia || result.via === c.expectedVia);
          const last = calls[calls.length - 1];
          return {
            // ok = the check itself worked (or was rightly skipped); a pass/fail is in auto_score.
            ok: result.via !== 'check_failed' && result.via !== 'keyword',
            status: 200,
            answer: result,
            answeredBy: last?.model ?? null,
            fallbackUsed: calls.some((x) => x.fallbackUsed),
            attempts: calls.reduce((n, x) => n + x.attempts, 0),
            usage: sumUsage(calls.map((x) => x.usage)),
            turns: calls.length,
            autoScore: pass ? 'pass' : 'fail',
            autoDetail: pass ? '' : `expected ${c.expected}${c.expectedVia ? ` via ${c.expectedVia}` : ''}, got ${decision} via ${result.via}`,
          };
        },
      });
    }
  }

  // ---- Run: feature by feature, model by model (AI_MODEL_<FEATURE> is process-wide) ----
  const runId = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = resolve(args.out ?? join(HERE, 'out', runId));
  mkdirSync(outDir, { recursive: true });
  console.log(`${args.dryRun ? '[DRY RUN] ' : ''}${items.length} fixtures x ${args.models.length} models: ${args.models.join(', ')}`);

  const rows: Array<Record<string, unknown>> = [];
  for (const feature of args.features) {
    const featureItems = items.filter((i) => i.feature === feature);
    if (featureItems.length === 0) continue;
    for (const model of args.models) {
      process.env[ai.modelEnvVar(feature)] = model;
      process.stdout.write(`${feature} / ${model}: `);
      const outcomes = await pool(featureItems.map((item) => async () => {
        const start = performance.now();
        let outcome: Outcome;
        let error = '';
        try {
          outcome = await item.run();
        } catch (e) {
          error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
          outcome = { ok: false, status: null, answer: null, answeredBy: null, fallbackUsed: false, attempts: 0, usage: null };
        }
        process.stdout.write(outcome.ok ? '.' : 'x');
        return { item, outcome, error, latencyMs: Math.round(performance.now() - start) };
      }), args.concurrency);
      process.stdout.write('\n');
      for (const { item, outcome, error, latencyMs } of outcomes) {
        const u = outcome.usage;
        const priced = outcome.costUsd !== undefined
          ? { costUsd: outcome.costUsd, pricingVersion: null }
          : costFor(outcome.answeredBy, u, args.prices);
        rows.push({
          run_id: runId, feature, fixture_id: item.fixtureId, model, answered_by: outcome.answeredBy ?? '',
          fallback_used: outcome.fallbackUsed, ok: outcome.ok, status: outcome.status ?? '', attempts: outcome.attempts, turns: outcome.turns ?? '',
          latency_ms: latencyMs, first_text_ms: outcome.firstTextMs ?? '',
          input_tokens: u?.inputTokens ?? '', cached_tokens: u?.cachedTokens ?? '', output_tokens: u?.outputTokens ?? '',
          thinking_tokens: u?.thinkingTokens ?? '', total_tokens: u?.totalTokens ?? '',
          cost_usd: priced.costUsd ?? '', pricing_version: priced.pricingVersion ?? '',
          auto_score: outcome.autoScore ?? '', auto_detail: outcome.autoDetail ?? '',
          error: error || outcome.note || '', answer: outcome.answer,
        });
      }
    }
    delete process.env[ai.modelEnvVar(feature)];
  }

  // ---- Blind scoring sheet (passport scans and the topic check are auto-scored, so left out) ----
  const sheet: Array<Record<string, unknown>> = [];
  const key: Array<Record<string, unknown>> = [];
  for (const item of items.filter((i) => i.feature !== 'passport_scan' && i.feature !== 'edie_scope')) {
    const labels = blindLabels(args.models);
    const answers = rows.filter((r) => r.feature === item.feature && r.fixture_id === item.fixtureId);
    for (const r of [...answers].sort((a, b) => labels.get(String(a.model))!.localeCompare(labels.get(String(b.model))!))) {
      const label = labels.get(String(r.model))!;
      const itemId = `${item.feature}:${item.fixtureId}:${label}`;
      const answerText = r.ok === true || r.answer ? formatAnswer(item.feature, r.answer) : `(failed: ${r.error || `status ${r.status}`})`;
      sheet.push({ item_id: itemId, feature: item.feature, fixture_id: item.fixtureId, label, input: item.input, agent_notes: item.agentNotes, answer: answerText, score: '', comment: '' });
      key.push({ item_id: itemId, feature: item.feature, fixture_id: item.fixtureId, label, model: r.model });
    }
  }

  // The topic check's pass rate per model (target: 100%, Edie guardrails E4).
  for (const model of args.models) {
    const scoped = rows.filter((r) => r.feature === 'edie_scope' && r.model === model);
    if (scoped.length === 0) continue;
    const failed = scoped.filter((r) => r.auto_score !== 'pass');
    console.log(`edie_scope / ${model}: ${scoped.length - failed.length}/${scoped.length} passed${failed.length ? ` (failed: ${failed.map((r) => r.fixture_id).join(', ')})` : ''}`);
  }

  writeFileSync(join(outDir, 'results.csv'), toCsv(RESULT_COLUMNS, rows));
  writeFileSync(join(outDir, 'scoring-sheet.csv'), toCsv(SHEET_COLUMNS, sheet));
  writeFileSync(join(outDir, 'scoring-key.csv'), toCsv(KEY_COLUMNS, key));
  writeFileSync(join(outDir, 'run.json'), JSON.stringify({
    runId, dryRun: args.dryRun, models: args.models, features: args.features, limit: args.limit,
    fixtures: { cases: cases.length, edieQuestions: questions.length, scopeCases: scopeCases.length, passports: passports.length },
    rows: rows.length, failed: rows.filter((r) => r.ok !== true).length,
    totalCostUsd: Math.round(rows.reduce((s, r) => s + (typeof r.cost_usd === 'number' ? r.cost_usd : 0), 0) * 1e6) / 1e6,
  }, null, 2) + '\n');

  console.log(`\n${rows.length} answers (${rows.filter((r) => r.ok !== true).length} failed). Written to ${relative(process.cwd(), outDir) || outDir}:`);
  console.log('  results.csv, scoring-sheet.csv (give this to the agent), scoring-key.csv (keep it back), run.json');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
