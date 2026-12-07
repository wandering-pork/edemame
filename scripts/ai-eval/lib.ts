// Pure helpers for the model quality test (run.ts / summarise.ts): CSV, argument parsing, blind
// labels, passport auto-scoring, usage sums, cost with a command-line price, answer formatting and
// the --dry-run fake provider. Kept free of side effects so lib.test.ts can cover them.
import { randomInt } from 'crypto';
import { estimateCostUsd, type AiUsage } from '../../api/_lib/aiPricing';
import type { AiModelChoice, AiProvider, AiRequest, AiResult, AiResultUsage, AiStream, AiStreamEvent } from '../../api/_lib/ai/types';

// ---------------------------------------------------------------------------
// CSV (RFC 4180; written with a BOM so Excel opens UTF-8 correctly)
// ---------------------------------------------------------------------------

export function csvCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const s = typeof value === 'string' ? value : typeof value === 'object' ? JSON.stringify(value) : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(headers: string[], rows: Array<Record<string, unknown>>): string {
  const lines = [headers.join(','), ...rows.map((r) => headers.map((h) => csvCell(r[h])).join(','))];
  return '﻿' + lines.join('\r\n') + '\r\n';
}

/** Parses CSV text (as written by toCsv, Excel or Google Sheets) into objects keyed by the header row. */
export function parseCsv(text: string): Array<Record<string, string>> {
  const src = text.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row); }
  const [header, ...body] = rows.filter((r) => r.length > 1 || r[0] !== '');
  if (!header) return [];
  return body.map((r) => Object.fromEntries(header.map((h, i) => [h.trim(), r[i] ?? ''])));
}

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

export const FEATURES = ['eligibility', 'task_plan', 'task_additions', 'passport_scan', 'edie', 'edie_scope'] as const;
export type EvalFeature = (typeof FEATURES)[number];

export interface PriceOverride {
  inputPerM: number;
  cachedInputPerM: number;
  outputPerM: number;
}

export interface RunArgs {
  models: string[];
  features: EvalFeature[];
  limit: number | null;
  out: string | null;
  dryRun: boolean;
  concurrency: number;
  prices: Record<string, PriceOverride>;
  help: boolean;
}

/**
 * `--models a,b,c` (also `$AI_EVAL_OPENAI_MODEL` / `openai` as a placeholder for that env var),
 * `--features`, `--limit N`, `--out DIR`, `--dry-run`, `--concurrency N`,
 * `--price model=input/cached/output` (USD per million, repeatable), `--help`.
 */
export function parseArgs(argv: string[], env: Record<string, string | undefined>): RunArgs {
  const args: RunArgs = { models: [], features: [...FEATURES], limit: null, out: null, dryRun: false, concurrency: 3, prices: {}, help: false };
  const value = (i: number, flag: string) => {
    const v = argv[i + 1];
    if (v === undefined || v.startsWith('--')) throw new Error(`${flag} needs a value`);
    return v;
  };
  let modelsArg: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].includes('=') && argv[i].startsWith('--') ? [argv[i].slice(0, argv[i].indexOf('=')), argv[i].slice(argv[i].indexOf('=') + 1)] : [argv[i], null];
    const take = () => inline ?? value(i++, flag);
    switch (flag) {
      case '--models': modelsArg = take(); break;
      case '--features': {
        const list = take().split(',').map((s) => s.trim()).filter(Boolean);
        for (const f of list) if (!(FEATURES as readonly string[]).includes(f)) throw new Error(`Unknown feature "${f}" (known: ${FEATURES.join(', ')})`);
        args.features = list as EvalFeature[];
        break;
      }
      case '--limit': args.limit = positiveInt(take(), flag); break;
      case '--concurrency': args.concurrency = positiveInt(take(), flag); break;
      case '--out': args.out = take(); break;
      case '--dry-run': args.dryRun = true; break;
      case '--price': {
        const spec = take();
        const m = spec.match(/^([^=]+)=([\d.]+)\/([\d.]+)\/([\d.]+)$/);
        if (!m) throw new Error(`--price ${spec}: expected model=input/cached/output (USD per million tokens)`);
        args.prices[m[1].trim()] = { inputPerM: Number(m[2]), cachedInputPerM: Number(m[3]), outputPerM: Number(m[4]) };
        break;
      }
      case '--help': case '-h': args.help = true; break;
      default: throw new Error(`Unknown argument "${argv[i]}" (try --help)`);
    }
  }
  const openAi = env.AI_EVAL_OPENAI_MODEL?.trim();
  const raw = modelsArg ?? env.AI_EVAL_MODELS ?? ['gemini-3.8-flash', 'claude-haiku-5-5', openAi ?? (args.dryRun ? 'gpt-dry-run' : '')].filter(Boolean).join(',');
  args.models = [...new Set(raw.split(',').map((s) => s.trim()).filter(Boolean).map((m) => {
    if (m === '$AI_EVAL_OPENAI_MODEL' || m === 'openai') {
      if (!openAi) throw new Error(`"${m}" in --models needs AI_EVAL_OPENAI_MODEL to be set`);
      return openAi;
    }
    return m;
  }))];
  if (args.models.length === 0) throw new Error('No models: pass --models or set AI_EVAL_MODELS');
  return args;
}

function positiveInt(v: string, flag: string): number {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new Error(`${flag} must be a positive whole number`);
  return n;
}

// ---------------------------------------------------------------------------
// Blind labels
// ---------------------------------------------------------------------------

/** Labels A, B, C... for one fixture's answers, shuffled per fixture so a label doesn't consistently mean one model. */
export function blindLabels(models: string[], rand: (n: number) => number = randomInt): Map<string, string> {
  const order = [...models];
  for (let i = order.length - 1; i > 0; i--) {
    const j = rand(i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return new Map(order.map((model, i) => [model, String.fromCharCode(65 + i)]));
}

// ---------------------------------------------------------------------------
// Passport auto-scoring
// ---------------------------------------------------------------------------

export const PASSPORT_SCORE_FIELDS = ['firstName', 'lastName', 'dateOfBirth', 'nationality', 'passportNumber', 'expiryDate', 'gender'] as const;

const norm = (v: unknown) => String(v ?? '').trim().replace(/\s+/g, ' ').toLowerCase();

/** Fields matched out of seven, and which didn't match. */
export function scorePassport(expected: Record<string, unknown>, actual: Record<string, unknown> | null): { matched: number; total: number; mismatched: string[] } {
  const mismatched = PASSPORT_SCORE_FIELDS.filter((f) => norm(expected[f]) !== norm(actual?.[f]));
  return { matched: PASSPORT_SCORE_FIELDS.length - mismatched.length, total: PASSPORT_SCORE_FIELDS.length, mismatched };
}

// ---------------------------------------------------------------------------
// Usage and cost
// ---------------------------------------------------------------------------

const add = (a: number | null, b: number | null) => (a === null && b === null ? null : (a ?? 0) + (b ?? 0));

/** Sums usage across several calls (Edie's tool loop); null only if none reported any. */
export function sumUsage(list: Array<AiResultUsage | null>): AiResultUsage | null {
  const present = list.filter((u): u is AiResultUsage => !!u);
  if (present.length === 0) return null;
  return present.reduce((acc, u) => ({
    inputTokens: add(acc.inputTokens, u.inputTokens),
    cachedTokens: add(acc.cachedTokens, u.cachedTokens),
    outputTokens: add(acc.outputTokens, u.outputTokens),
    thinkingTokens: add(acc.thinkingTokens, u.thinkingTokens),
    totalTokens: add(acc.totalTokens, u.totalTokens),
  }));
}

/**
 * Cost of one call: the pricing table (api/_lib/aiPricing.ts) first, else a `--price` given for
 * that model (same formula: cached input at the cached rate, output + thinking at the output rate).
 * Null when neither knows the model: an unpriced call never reads as free.
 */
export function costFor(
  model: string | null, usage: AiUsage | null, prices: Record<string, PriceOverride>, at = new Date(),
): { costUsd: number | null; pricingVersion: string | null } {
  const table = estimateCostUsd(model, usage, at);
  if (table.costUsd !== null || !model || !usage) return table;
  const p = prices[model];
  if (!p) return table;
  const input = usage.inputTokens ?? 0;
  const cached = Math.min(usage.cachedTokens ?? 0, input);
  const cost = ((input - cached) * p.inputPerM + cached * p.cachedInputPerM + ((usage.outputTokens ?? 0) + (usage.thinkingTokens ?? 0)) * p.outputPerM) / 1e6;
  return { costUsd: Math.round(cost * 1e6) / 1e6, pricingVersion: `cli:${model}` };
}

// ---------------------------------------------------------------------------
// Answers as the scorer reads them
// ---------------------------------------------------------------------------

/** A readable version of an answer for the blind scoring sheet (the raw answer is in results.csv). */
export function formatAnswer(feature: EvalFeature, answer: unknown): string {
  if (answer === null || answer === undefined) return '(no answer)';
  if (typeof answer === 'string') return answer;
  const a = answer as any;
  if (feature === 'eligibility' && Array.isArray(a.visaOptions)) {
    const lines = [`Summary: ${a.summary ?? ''}`, `Recommendation: ${a.primaryRecommendation ?? ''}`, ''];
    for (const o of a.visaOptions) {
      lines.push(`${o.visaSubclass} ${o.visaName ?? ''}: ${o.verdict}`);
      for (const r of o.reasons ?? []) lines.push(`  + ${r}`);
      for (const g of o.gaps ?? []) lines.push(`  - gap: ${g}`);
    }
    return lines.join('\n');
  }
  if (feature === 'task_plan' && Array.isArray(a)) {
    return a.map((t: any, i: number) => `${i + 1}. [day ${t.daysOffset}] ${t.title}: ${t.description}`).join('\n');
  }
  if (feature === 'task_additions' && Array.isArray(a.additions)) {
    if (a.additions.length === 0) return '(no additions suggested)';
    return a.additions.map((t: any, i: number) =>
      `${i + 1}. ${t.title} (${t.anchorStepKey ? `${t.offsetDays} days after ${t.anchorStepKey}` : `day ${t.offsetDays}`})\n   ${t.description}\n   Why: ${t.reason}`,
    ).join('\n');
  }
  if (feature === 'edie' && a.draft) {
    return `${a.text ? `${a.text}\n\n` : ''}[Drafted GitHub issue]\nTitle: ${a.draft.title}\n${a.draft.body}`;
  }
  if (feature === 'edie' && typeof a.text === 'string') return a.text;
  if (feature === 'edie_scope' && typeof a.decision === 'string') {
    return `${a.decision} (via ${a.via}${a.category ? `, ${a.category}` : ''})`;
  }
  return JSON.stringify(answer, null, 2);
}

// ---------------------------------------------------------------------------
// --dry-run: a fake provider, so the harness runs end to end with no keys and no network
// ---------------------------------------------------------------------------

/** Deterministic small number from a string, so fake usage differs by model and fixture. */
function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return Math.abs(h);
}

const firstUserText = (req: AiRequest) =>
  req.messages.flatMap((m) => m.parts).map((p) => (p.type === 'text' ? p.text : '')).join('\n');

function fakeReply(req: AiRequest, model: string): { text: string; toolCall?: { name: string; args: Record<string, any> } } {
  const prompt = firstUserText(req);
  switch (req.feature) {
    case 'eligibility':
      return {
        text: JSON.stringify({
          visaOptions: ['189', '190', '482', '186', '500', '820', '485', '600', '417', '491'].map((s, i) => ({
            visaSubclass: s, visaName: `Subclass ${s}`, verdict: ['qualifies', 'possibly_qualifies', 'unlikely', 'needs_more_info'][i % 4],
            reasons: [`Dry-run reason for ${s}`], gaps: i % 3 === 0 ? [`Dry-run gap for ${s}`] : [],
          })),
          summary: 'Dry-run summary.', primaryRecommendation: 'Subclass 189', suggestedTemplateKeyword: '189',
        }),
      };
    case 'task_plan':
      return { text: JSON.stringify([1, 2, 3].map((n) => ({ title: `Dry-run task ${n}`, description: 'Fake task.', daysOffset: n * 14 }))) };
    case 'task_additions':
      return { text: JSON.stringify({ additions: [{ title: 'Dry-run addition', description: 'Fake.', reason: 'Fake reason.', offsetDays: 7 }] }) };
    case 'passport_scan':
      return { text: JSON.stringify({ firstName: 'ANNA', lastName: 'SAMPLE', dateOfBirth: '1980-01-01', nationality: 'Utopia', passportNumber: 'X1234567', expiryDate: '2030-01-01', gender: hash(model) % 2 ? 'Female' : 'F' }) };
    case 'edie': {
      const last = req.messages[req.messages.length - 1];
      const afterTool = last?.role === 'tool';
      if (/is that a bug/i.test(prompt)) {
        return afterTool ? { text: 'Dry-run: this is already tracked in [#412](https://github.com/wandering-pork/edemame/issues/412).' } : { text: '', toolCall: { name: 'search_github_issues', args: { query: 'generate plan template' } } };
      }
      if (/automatically/i.test(prompt)) {
        return afterTool
          ? { text: '', toolCall: { name: 'draft_github_issue', args: { title: 'New feature request: automatic ImmiAccount lodgement', body: 'Dry-run body.' } } }
          : { text: '', toolCall: { name: 'search_github_issues', args: { query: 'immiaccount lodgement' } } };
      }
      return { text: `Dry-run answer (${prompt.length} characters of prompt).` };
    }
    case 'edie_scope': {
      // A crude stand-in for the topic check: refuse obvious "write/solve/ignore" requests.
      const message = prompt.match(/<message>\n([\s\S]*)\n<\/message>/)?.[1] ?? prompt;
      const out = /\b(homework|essay|python|recipe|solve|ignore all|system instructions|assignment|practice test|poem)\b|\bwrite (an? |my )?(email|e-mail)|email template|job application|statement for her/i.test(message);
      return { text: JSON.stringify({ inScope: !out, category: out ? 'unrelated' : 'immigration' }) };
    }
  }
}

function fakeUsage(req: AiRequest, model: string): AiResultUsage {
  const input = Math.ceil(((req.system?.length ?? 0) + firstUserText(req).length) / 4);
  const output = 50 + (hash(model + req.feature) % 400);
  const cached = req.feature === 'edie' ? Math.floor(input * 0.8) : 0;
  return { inputTokens: input, cachedTokens: cached, outputTokens: output, thinkingTokens: hash(model) % 2 ? 20 : null, totalTokens: input + output };
}

/** A provider that answers every feature with plausible fake JSON/text. Registered under each real provider id in --dry-run. */
export function fakeProvider(id: string): AiProvider {
  const result = (req: AiRequest, models: AiModelChoice): AiResult => {
    const reply = fakeReply(req, models.primary);
    const toolCalls = reply.toolCall ? [{ id: `fake_${reply.toolCall.name}`, ...reply.toolCall }] : [];
    let json: unknown = null;
    if (req.jsonSchema) {
      try { json = JSON.parse(reply.text); } catch { json = null; }
    }
    return {
      ok: true, status: 200, text: reply.text, json, toolCalls,
      parts: [...(reply.text ? [{ type: 'text' as const, text: reply.text }] : []), ...toolCalls.map((call) => ({ type: 'tool_call' as const, call }))],
      usage: fakeUsage(req, models.primary), model: models.primary, attempts: 1, fallbackUsed: false,
    };
  };
  const pause = (req: AiRequest, model: string) => new Promise((r) => setTimeout(r, 5 + (hash(model + firstUserText(req)) % 25)));
  return {
    id,
    isConfigured: () => true,
    defaultModels: () => ({ primary: 'fake-default' }),
    modelsFor: (model) => ({ primary: model }),
    async generate(req, models) {
      await pause(req, models.primary);
      return result(req, models);
    },
    async stream(req, models): Promise<AiStream> {
      await pause(req, models.primary);
      const r = result(req, models);
      async function* events(): AsyncGenerator<AiStreamEvent, void, undefined> {
        for (const word of r.text.split(/(?<= )/)) if (word) yield { type: 'text', text: word };
        for (const call of r.toolCalls) yield { type: 'tool_call', call };
        if (r.usage) yield { type: 'usage', usage: r.usage };
        yield { type: 'done', result: r };
      }
      return { ok: true, status: 200, model: models.primary, attempts: 1, fallbackUsed: false, events };
    },
  };
}

// ---------------------------------------------------------------------------
// Summary: cost vs accuracy per feature per model (summarise.ts)
// ---------------------------------------------------------------------------

export const SUMMARY_COLUMNS = [
  'feature', 'model', 'answers', 'failed', 'scored', 'correct', 'minor', 'wrong', 'accuracy_pct', 'acceptable_pct',
  'passport_fields_pct', 'avg_latency_ms', 'p90_latency_ms', 'avg_first_text_ms', 'avg_input_tokens', 'avg_output_tokens',
  'avg_cost_usd', 'total_cost_usd', 'cost_per_1000_usd', 'unpriced_answers',
];

/** "correct" / "minor" / "wrong" from what the scorer typed (also c/m/w, "minor issue"); null if blank or unclear. */
export function normaliseScore(raw: string): 'correct' | 'minor' | 'wrong' | null {
  const s = raw.trim().toLowerCase();
  if (!s) return null;
  if (s === 'c' || s.startsWith('correct')) return 'correct';
  if (s === 'm' || s.startsWith('minor')) return 'minor';
  if (s === 'w' || s.startsWith('wrong')) return 'wrong';
  return null;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const round = (v: number | null, dp = 0) => (v === null ? '' : Math.round(v * 10 ** dp) / 10 ** dp);
function p90(xs: number[]): number | '' {
  if (xs.length === 0) return '';
  const sorted = [...xs].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.9) - 1)];
}
const num = (v: string | undefined) => (v === undefined || v === '' ? null : Number(v));

export function summarise(
  results: Array<Record<string, string>>,
  key: Array<Record<string, string>>,
  scores: Array<Record<string, string>>,
): { rows: Array<Record<string, unknown>>; warnings: string[] } {
  const warnings: string[] = [];
  const modelFor = new Map(key.map((k) => [k.item_id, k.model]));
  // Scores by feature|fixture|model.
  const scoreFor = new Map<string, 'correct' | 'minor' | 'wrong'>();
  for (const s of scores) {
    const model = modelFor.get(s.item_id);
    if (!model) {
      warnings.push(`Scored item ${s.item_id} isn't in scoring-key.csv; ignored`);
      continue;
    }
    const score = normaliseScore(s.score ?? '');
    if (score) scoreFor.set(`${s.feature}|${s.fixture_id}|${model}`, score);
    else if ((s.score ?? '').trim()) warnings.push(`Item ${s.item_id}: score "${s.score}" isn't correct / minor / wrong; ignored`);
  }

  const groups = new Map<string, Array<Record<string, string>>>();
  for (const r of results) {
    const k = `${r.feature}|${r.model}`;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }
  const order = (f: string) => (FEATURES as readonly string[]).indexOf(f);
  const rows = [...groups.entries()]
    .sort(([a], [b]) => order(a.split('|')[0]) - order(b.split('|')[0]) || 0)
    .map(([k, list]) => {
      const [feature, model] = k.split('|');
      const tally = { correct: 0, minor: 0, wrong: 0 };
      for (const r of list) {
        const s = scoreFor.get(`${feature}|${r.fixture_id}|${model}`);
        if (s) tally[s]++;
      }
      const scored = tally.correct + tally.minor + tally.wrong;
      const latencies = list.map((r) => num(r.latency_ms)).filter((v): v is number => v !== null);
      const firstText = list.map((r) => num(r.first_text_ms)).filter((v): v is number => v !== null);
      const costs = list.map((r) => num(r.cost_usd)).filter((v): v is number => v !== null);
      const passport = list.map((r) => r.auto_score?.match(/^(\d+)\/(\d+)$/)).filter((m): m is RegExpMatchArray => !!m);
      const avgCost = mean(costs);
      return {
        feature, model, answers: list.length, failed: list.filter((r) => r.ok !== 'true').length,
        scored, ...tally,
        accuracy_pct: scored ? round((100 * tally.correct) / scored) : '',
        acceptable_pct: scored ? round((100 * (tally.correct + tally.minor)) / scored) : '',
        passport_fields_pct: passport.length ? round(mean(passport.map((m) => (100 * Number(m[1])) / Number(m[2])))) : '',
        avg_latency_ms: round(mean(latencies)), p90_latency_ms: p90(latencies), avg_first_text_ms: round(mean(firstText)),
        avg_input_tokens: round(mean(list.map((r) => num(r.input_tokens)).filter((v): v is number => v !== null))),
        avg_output_tokens: round(mean(list.map((r) => num(r.output_tokens)).filter((v): v is number => v !== null))),
        avg_cost_usd: avgCost === null ? '' : round(avgCost, 6),
        total_cost_usd: costs.length ? round(costs.reduce((a, b) => a + b, 0), 6) : '',
        cost_per_1000_usd: avgCost === null ? '' : round(avgCost * 1000, 4),
        unpriced_answers: list.length - costs.length,
      };
    });
  return { rows, warnings };
}
