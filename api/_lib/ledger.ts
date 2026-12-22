// Platform usage ledger writer (Usage tracking U.2, docs/plans/usage-tracking-and-ai-costs.md).
//
// Every usage event — an AI call, an app event — is written here, to the `platform_events` table
// (supabase/migrations/20261207000000_platform_usage_ledger.sql), by the server only, using the
// service role (api/_lib/firms.ts's serviceRoleRest). The browser never writes ledger rows, and
// user/firm/storage mode always come from the verified session (accountContext), never a request
// body.
//
// Ground rules this file enforces:
// - No client details, ever: `metadata` is stripped to a per-type allow-list (ALLOWED_METADATA),
//   and values must be short strings (ids/enums), finite numbers or booleans. Nested objects are
//   dropped, except `app_opened.counts`, which keeps only known numeric count keys.
// - Logging never breaks the feature: recordEvent() and accountContext() never throw. A failure
//   is console.error'd and swallowed.
// - Idempotent: every row has an `event_id` (generated if missing); inserts use
//   `Prefer: resolution=ignore-duplicates`, so a retry with the same id is a no-op.
import { randomUUID } from 'crypto';
import { serviceRoleRest } from './firms';

export const LEDGER_EVENT_TYPES = [
  'ai_call',
  'app_opened',
  'case_opened',
  'case_closed',
  'client_created',
  'storage_mode_set',
  'page_viewed',
] as const;
export type LedgerEventType = (typeof LEDGER_EVENT_TYPES)[number];

// `edie_scope` is Edie's topic check (api/_lib/edieScope.ts). It's a feature of its own so it can
// have its own model (AI_MODEL_EDIE_SCOPE), but its calls are recorded on the Edie request's tracker,
// so in practice they're folded into that request's one `edie` event (tokens, cost, metadata.turns)
// rather than logged as separate `edie_scope` events.
export const AI_FEATURES = ['edie', 'edie_scope', 'eligibility', 'task_plan', 'task_additions', 'passport_scan'] as const;
export type AiFeature = (typeof AI_FEATURES)[number];

export type StorageMode = 'local' | 'cloud';

/** Metadata keys kept per event type. Anything else is dropped before insert. */
export const ALLOWED_METADATA: Readonly<Record<LedgerEventType, readonly string[]>> = {
  ai_call: ['caseId', 'attempts', 'fallbackUsed', 'turns', 'aborted'],
  app_opened: ['counts'],
  case_opened: ['caseId', 'visaSubclass', 'templateId'],
  case_closed: ['caseId', 'outcome'],
  client_created: [],
  storage_mode_set: ['from', 'to'],
  page_viewed: ['page'],
};

/**
 * `page_viewed.page`: an area of the app, never a URL (a URL can carry a case or client id).
 * Anything else is dropped by sanitizeMetadata(). Keep in step with src/lib/pageViews.ts.
 */
export const TRACKED_PAGES = [
  'dashboard',
  'team',
  'team_members',
  'clients',
  'visa_advisor',
  'rule_updates',
  'cases',
  'case_details',
  'templates',
  'configuration',
  'settings',
] as const;
export type TrackedPage = (typeof TRACKED_PAGES)[number];

/** `app_opened.counts` (local mode): the only nested object allowed, numbers only. */
export const APP_OPENED_COUNT_KEYS = ['cases_total', 'cases_open', 'clients_total', 'files_total'] as const;

// Ids, subclasses and enum values are short. A long string is more likely free text (a name, a
// description) that slipped in, so it's dropped rather than stored.
const MAX_STRING_LENGTH = 100;

type MetadataValue = string | number | boolean | Record<string, number>;

export interface LedgerEventInput {
  type: string;
  userId: string;
  storageMode: StorageMode;
  firmId?: string | null;
  /** Idempotency key. Generated if missing. */
  eventId?: string;
  /** ISO timestamp; the database defaults to now() if omitted. */
  occurredAt?: string;
  feature?: string | null;
  model?: string | null;
  inputTokens?: number | null;
  cachedTokens?: number | null;
  outputTokens?: number | null;
  thinkingTokens?: number | null;
  costUsd?: number | null;
  pricingVersion?: string | null;
  ok?: boolean | null;
  metadata?: Record<string, unknown> | null;
}

/** The row as inserted into `platform_events` (snake_case columns). */
export interface LedgerRow {
  event_id: string;
  occurred_at?: string;
  user_id: string;
  firm_id: string | null;
  storage_mode: StorageMode;
  type: LedgerEventType;
  feature: AiFeature | null;
  model: string | null;
  input_tokens: number | null;
  cached_tokens: number | null;
  output_tokens: number | null;
  thinking_tokens: number | null;
  cost_usd: number | null;
  pricing_version: string | null;
  ok: boolean | null;
  metadata: Record<string, MetadataValue>;
}

/** The REST transport, injectable for tests. Defaults to the service-role PostgREST helper. */
export type RestFn = typeof serviceRoleRest;
export interface LedgerDeps {
  rest?: RestFn;
}

export function isLedgerEventType(type: unknown): type is LedgerEventType {
  return typeof type === 'string' && (LEDGER_EVENT_TYPES as readonly string[]).includes(type);
}

function cleanScalar(value: unknown): string | number | boolean | undefined {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string') {
    const v = value.trim();
    return v.length > 0 && v.length <= MAX_STRING_LENGTH ? v : undefined;
  }
  return undefined;
}

function cleanCounts(value: unknown): Record<string, number> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const src = value as Record<string, unknown>;
  const out: Record<string, number> = {};
  for (const key of APP_OPENED_COUNT_KEYS) {
    const n = src[key];
    if (typeof n === 'number' && Number.isFinite(n) && n >= 0) out[key] = Math.round(n);
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** Keeps only the allow-listed keys for `type`, with scalar values (or numeric `counts`). */
export function sanitizeMetadata(type: LedgerEventType, metadata: unknown): Record<string, MetadataValue> {
  const out: Record<string, MetadataValue> = {};
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return out;
  const src = metadata as Record<string, unknown>;
  for (const key of ALLOWED_METADATA[type]) {
    if (!Object.prototype.hasOwnProperty.call(src, key)) continue;
    let cleaned = type === 'app_opened' && key === 'counts' ? cleanCounts(src[key]) : cleanScalar(src[key]);
    if (type === 'page_viewed' && key === 'page' && !(TRACKED_PAGES as readonly unknown[]).includes(cleaned)) cleaned = undefined;
    if (cleaned !== undefined) out[key] = cleaned;
  }
  return out;
}

const toCount = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null;

const toText = (v: unknown): string | null => {
  const s = cleanScalar(v);
  return typeof s === 'string' ? s : null;
};

/**
 * Validates and normalizes an event into a ledger row, or returns `null` (with the reason logged)
 * if it can't be recorded: unknown type, missing user, or bad storage mode.
 */
export function buildLedgerRow(evt: LedgerEventInput): LedgerRow | null {
  if (!evt || !isLedgerEventType(evt.type)) {
    console.error('ledger: unknown event type, not recorded:', evt?.type);
    return null;
  }
  if (typeof evt.userId !== 'string' || !evt.userId) {
    console.error('ledger: event has no userId, not recorded:', evt.type);
    return null;
  }
  if (evt.storageMode !== 'local' && evt.storageMode !== 'cloud') {
    console.error('ledger: event has an invalid storageMode, not recorded:', evt.type);
    return null;
  }
  const type = evt.type;
  const isAi = type === 'ai_call';

  let feature: AiFeature | null = null;
  if (isAi && evt.feature != null) {
    if ((AI_FEATURES as readonly string[]).includes(evt.feature)) feature = evt.feature as AiFeature;
    else console.error('ledger: unknown ai_call feature, recorded as null:', evt.feature);
  }

  let occurredAt: string | undefined;
  if (evt.occurredAt) {
    const t = Date.parse(evt.occurredAt);
    if (Number.isFinite(t)) occurredAt = new Date(t).toISOString();
  }

  const eventId = toText(evt.eventId) ?? randomUUID();
  const costUsd = isAi && typeof evt.costUsd === 'number' && Number.isFinite(evt.costUsd) ? evt.costUsd : null;

  const row: LedgerRow = {
    event_id: eventId,
    user_id: evt.userId,
    firm_id: evt.storageMode === 'cloud' ? toText(evt.firmId) : null,
    storage_mode: evt.storageMode,
    type,
    feature,
    model: isAi ? toText(evt.model) : null,
    input_tokens: isAi ? toCount(evt.inputTokens) : null,
    cached_tokens: isAi ? toCount(evt.cachedTokens) : null,
    output_tokens: isAi ? toCount(evt.outputTokens) : null,
    thinking_tokens: isAi ? toCount(evt.thinkingTokens) : null,
    cost_usd: costUsd,
    pricing_version: isAi && costUsd !== null ? toText(evt.pricingVersion) : null,
    ok: isAi && typeof evt.ok === 'boolean' ? evt.ok : null,
    metadata: sanitizeMetadata(type, evt.metadata),
  };
  if (occurredAt) row.occurred_at = occurredAt;
  return row;
}

/**
 * Inserts one event into `platform_events`. Never throws: an invalid event or a failed insert is
 * console.error'd and the function resolves to `false`; `true` means the insert was accepted (or
 * ignored as a duplicate). Callers normally don't need to await the result.
 */
export async function recordEvent(evt: LedgerEventInput, deps: LedgerDeps = {}): Promise<boolean> {
  try {
    const row = buildLedgerRow(evt);
    if (!row) return false;
    const rest = deps.rest ?? serviceRoleRest;
    const res = await rest('platform_events?on_conflict=event_id', {
      method: 'POST',
      body: row,
      headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      console.error(`ledger: insert failed (${row.type}):`, res.status, text.slice(0, 300));
      return false;
    }
    return true;
  } catch (error) {
    console.error('ledger: insert threw:', error instanceof Error ? error.message : String(error));
    return false;
  }
}

// --- Volume cap for browser-sent events ------------------------------------------------------

/** At most this many app events (not ai_call) per user in any 24 hours; api/track refuses past it. */
export const MAX_APP_EVENTS_PER_DAY = 2000;

/**
 * How many app events (everything but ai_call) this user has in the ledger from the last 24 hours.
 * 24 hours because api/track accepts occurred_at up to 24h back, so a shorter window could be
 * dodged by backdating. Null when the count can't be read: callers then let the batch through.
 */
export async function recentAppEventCount(userId: string, now: number, deps: LedgerDeps = {}): Promise<number | null> {
  try {
    const rest = deps.rest ?? serviceRoleRest;
    const since = new Date(now - 24 * 3600 * 1000).toISOString();
    const res = await rest(
      `platform_events?user_id=eq.${encodeURIComponent(userId)}&type=neq.ai_call&occurred_at=gte.${encodeURIComponent(since)}&select=event_id`,
      { method: 'HEAD', headers: { Prefer: 'count=exact', Range: '0-0' } },
    );
    const range = res.headers.get('content-range');
    const total = range ? Number(range.split('/')[1]) : NaN;
    if (!res.ok && res.status !== 206) {
      console.error('ledger: event count failed:', res.status);
      return null;
    }
    return Number.isFinite(total) ? total : null;
  } catch (error) {
    console.error('ledger: event count threw:', error instanceof Error ? error.message : String(error));
    return null;
  }
}

// --- Account context ------------------------------------------------------------------------

export interface AccountContext {
  storageMode: StorageMode;
  /** The firm the user is currently acting as. Always null in local mode. */
  firmId: string | null;
  /**
   * Settings -> Privacy "Share usage counts" is off (profiles.usage_tracking_opt_out). api/track
   * drops app events for this user; AI calls are still recorded (limits and billing need them).
   */
  trackingOptOut: boolean;
}

/**
 * Used when the user has no profile row yet (hasn't finished onboarding) or the lookup fails.
 * Local mode, no firm: firm-scoped cloud data can't exist without a profile pointing at a firm.
 */
export const DEFAULT_ACCOUNT_CONTEXT: AccountContext = { storageMode: 'local', firmId: null, trackingOptOut: false };

const CONTEXT_TTL_MS = 60_000;
const contextCache = new Map<string, { value: AccountContext; expires: number }>();

/** Test hook: clears the per-instance account-context cache. */
export function clearAccountContextCache(): void {
  contextCache.clear();
}

/**
 * The user's storage mode and current firm, read from `profiles` with the service role and cached
 * per function instance for 60s (`fresh: true` skips the cache and refreshes it: api/track uses it so
 * a usage-counts opt-out applies straight away). `userId` must come from a verified session
 * (api/_lib/auth.ts's verifySupabaseUser), never a request body. Never throws: falls back to
 * DEFAULT_ACCOUNT_CONTEXT (not cached on a failed lookup, so the next call retries).
 */
export async function accountContext(
  userId: string,
  deps: LedgerDeps = {},
  options: { fresh?: boolean } = {},
): Promise<AccountContext> {
  const now = Date.now();
  const hit = contextCache.get(userId);
  if (!options.fresh && hit && hit.expires > now) return { ...hit.value };

  try {
    const rest = deps.rest ?? serviceRoleRest;
    const res = await rest(
      `profiles?user_id=eq.${encodeURIComponent(userId)}&select=*&limit=1`,
    );
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      console.error('ledger: profile lookup failed:', res.status, text.slice(0, 300));
      return { ...DEFAULT_ACCOUNT_CONTEXT };
    }
    // select=* rather than naming usage_tracking_opt_out, so this keeps working if that column's
    // migration (20261209000000) isn't applied yet: the field is just missing and reads as false.
    const rows = (await res.json()) as Array<{ storage_mode?: string; current_firm_id?: string | null; usage_tracking_opt_out?: boolean | null }>;
    const profile = Array.isArray(rows) ? rows[0] : undefined;
    const storageMode: StorageMode = profile?.storage_mode === 'cloud' ? 'cloud' : 'local';
    // current_firm_id is a preference the user can set to any firm, so usage only counts toward a
    // firm they're an active member of.
    let firmId = storageMode === 'cloud' ? profile?.current_firm_id ?? null : null;
    if (firmId) {
      const member = await rest(
        `firm_members?firm_id=eq.${encodeURIComponent(firmId)}&user_id=eq.${encodeURIComponent(userId)}&status=eq.active&select=user_id&limit=1`,
      );
      if (!member.ok) {
        console.error('ledger: membership lookup failed:', member.status);
        return { ...DEFAULT_ACCOUNT_CONTEXT };
      }
      if (((await member.json()) as unknown[]).length === 0) firmId = null;
    }
    const value: AccountContext = {
      storageMode,
      firmId,
      trackingOptOut: profile?.usage_tracking_opt_out === true,
    };
    contextCache.set(userId, { value, expires: now + CONTEXT_TTL_MS });
    return { ...value };
  } catch (error) {
    console.error('ledger: profile lookup threw:', error instanceof Error ? error.message : String(error));
    return { ...DEFAULT_ACCOUNT_CONTEXT };
  }
}
