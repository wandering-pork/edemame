// Settings -> Usage's "AI usage" block (Edie guardrails E2): the `ai_usage_summary()` RPC's rows
// (supabase/migrations/20261207000300_ai_turns.sql — totals per AI feature for the last 30 days,
// never individual requests) shaped for display. Pure, so it's unit-tested. E3
// (20261207000400_edie_scope_cooldown.sql) adds Edie's scope refusals and topic-check failures;
// before that migration is applied the columns are missing and read as 0.
//
// These numbers come from `ai_turns`, the AI limiter, so they're the same counts the limits are
// checked against. Cost isn't shown here: cost reporting lives in the server-side usage ledger.

export type AiUsageEndpoint = 'edie' | 'eligibility' | 'task_plan' | 'passport_scan';

/** One row from `ai_usage_summary()`. */
export interface AiUsageSummaryRow {
  scope: 'firm' | 'user';
  endpoint: string;
  turns: number | string;
  prompt_tokens: number | string;
  candidates_tokens: number | string;
  limit_hits: number | string;
  /** E3: turns Edie's topic check refused. Missing before 20261207000400 is applied. */
  scope_refusals?: number | string;
  /** E3: turns where the topic check itself couldn't run. Missing before 20261207000400. */
  scope_check_failures?: number | string;
}

export interface AiUsageLine {
  endpoint: AiUsageEndpoint;
  label: string;
  turns: number;
  tokens: number;
  limitHits: number;
  /** Off-topic messages Edie declined (Edie only; 0 for the other features). */
  scopeRefusals: number;
  /** Messages answered (or refused by keyword) without a working topic check (Edie only). */
  scopeCheckFailures: number;
}

export interface AiUsageSummary {
  /** 'firm': the whole firm's totals (owners/admins in Cloud mode); 'user': just this person's. */
  scope: 'firm' | 'user';
  /** One line per AI feature, always all four, in a fixed order. */
  lines: AiUsageLine[];
  totalTurns: number;
  totalTokens: number;
}

export const AI_USAGE_LABELS: Record<AiUsageEndpoint, string> = {
  edie: 'Edie messages',
  eligibility: 'Eligibility checks',
  task_plan: 'AI task plans and suggestions',
  passport_scan: 'Passport scans',
};

const ORDER: AiUsageEndpoint[] = ['edie', 'eligibility', 'task_plan', 'passport_scan'];

// Postgres bigint comes back from PostgREST as a number, but tolerate strings too.
const toNumber = (v: unknown): number => {
  const n = typeof v === 'string' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0;
};

/** Shapes the RPC's rows. `fallbackScope` applies when there are no rows at all (no AI use yet). */
export function summariseAiUsage(rows: AiUsageSummaryRow[] | null | undefined, fallbackScope: 'firm' | 'user' = 'user'): AiUsageSummary {
  const list = Array.isArray(rows) ? rows : [];
  const scope = list[0]?.scope === 'firm' || list[0]?.scope === 'user' ? list[0].scope : fallbackScope;
  const lines = ORDER.map((endpoint): AiUsageLine => {
    const row = list.find(r => r.endpoint === endpoint);
    return {
      endpoint,
      label: AI_USAGE_LABELS[endpoint],
      turns: toNumber(row?.turns),
      tokens: toNumber(row?.prompt_tokens) + toNumber(row?.candidates_tokens),
      limitHits: toNumber(row?.limit_hits),
      scopeRefusals: toNumber(row?.scope_refusals),
      scopeCheckFailures: toNumber(row?.scope_check_failures),
    };
  });
  return {
    scope,
    lines,
    totalTurns: lines.reduce((n, l) => n + l.turns, 0),
    totalTokens: lines.reduce((n, l) => n + l.tokens, 0),
  };
}
