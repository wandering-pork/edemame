import type { IncomingMessage, ServerResponse } from "http";
import { verifySupabaseUser } from "./_lib/auth";
import { accountContext, MAX_APP_EVENTS_PER_DAY, recentAppEventCount, recordEvent, TRACKED_PAGES, type LedgerEventInput } from "./_lib/ledger";

const TRACKED_PAGES_SET = new Set<string>(TRACKED_PAGES);

interface VercelRequest extends IncomingMessage {
  method: string;
  body: any;
  headers: Record<string, string | string[] | undefined>;
}

interface VercelResponse extends ServerResponse {
  status(code: number): VercelResponse;
  json(data: any): VercelResponse;
}

// Usage tracking U.4 (docs/plans/usage-tracking-and-ai-costs.md) — app-side usage events from
// the browser (src/services/usageTracking.ts), written to the platform_events ledger via
// api/_lib/ledger.ts's recordEvent().
//
// Body: { events: [{ event_id, type, occurred_at, metadata }] }, at most MAX_EVENTS per call.
//
// What the server decides, never the body (ground rule 2):
// - user_id comes from the verified session; firm_id and storage_mode from accountContext().
//   Any user/firm/storage fields in the body are ignored (never read).
// - occurred_at is clamped to [now - 24h, now]; missing/unparseable → now. (Clamped rather than
//   dropped: the browser flushes within seconds, so an old time is almost always a wrong clock.)
// - At most MAX_APP_EVENTS_PER_DAY app events per user per 24h (ledger.ts); past it, 429.
// - `accepted` is the number actually written.
// - Types outside TRACKABLE_TYPES are dropped. `ai_call` is server-only (U.3) and is never
//   accepted from the browser.
// - Metadata keys are stripped to the ledger's per-type allow-list by recordEvent(); on top of
//   that, `app_opened.counts` is dropped unless the account is in local mode (cloud usage is
//   counted server-side from the real tables, U.5).
//
// Event ids: recordEvent() inserts with on-conflict-ignore on event_id, so a client could
// otherwise silently suppress another user's event by sending the same id first. Every
// client-supplied id is therefore namespaced as `{userId}:{clientId}` (userId from the session),
// and `app_opened` ignores the client id entirely: it's forced to
// `app_opened:{userId}:{YYYY-MM-DD}` (UTC date of the clamped occurred_at), so the server dedupes
// it to one per user per day whatever the client does. The two shapes can't collide with each
// other (a user id never starts with "app_opened:").
//
// Opt-out: a user who switched off Settings -> Privacy "Share usage counts"
// (profiles.usage_tracking_opt_out, read by accountContext()) gets a 202 with accepted: 0 and
// nothing is recorded. The browser also stops sending, but the server is the one that's trusted.
//
// page_viewed: `metadata.page` must be one of the ledger's TRACKED_PAGES (an app area, never a
// URL); anything else is stripped, and a page_viewed with no valid page is dropped.
//
// Too many events: a batch over MAX_EVENTS is rejected with 400 (nothing recorded) rather than
// truncated — the client always chunks to MAX_EVENTS, so an oversized batch is a bug or abuse, and
// silently keeping the first 20 would hide that.

export const MAX_EVENTS = 20;
export const TRACKABLE_TYPES = [
  "app_opened",
  "case_opened",
  "case_closed",
  "client_created",
  "storage_mode_set",
  "page_viewed",
] as const;
type TrackableType = (typeof TRACKABLE_TYPES)[number];

// The ledger keeps event ids up to 100 chars (longer ones are replaced with a random id, which
// would break idempotent retries). 36-char user id + ":" + 63 = 100.
const MAX_CLIENT_ID_LENGTH = 63;
const CLIENT_ID_PATTERN = /^[A-Za-z0-9_-]+$/;
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

function isTrackableType(type: unknown): type is TrackableType {
  return typeof type === "string" && (TRACKABLE_TYPES as readonly string[]).includes(type);
}

/** Parses and clamps `occurred_at` to [now - 24h, now]. */
export function clampOccurredAt(value: unknown, now: number): string {
  const parsed = typeof value === "string" ? Date.parse(value) : NaN;
  const t = Number.isFinite(parsed) ? Math.min(now, Math.max(now - MAX_AGE_MS, parsed)) : now;
  return new Date(t).toISOString();
}

function cleanClientId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim();
  if (id.length === 0 || id.length > MAX_CLIENT_ID_LENGTH || !CLIENT_ID_PATTERN.test(id)) return null;
  return id;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const auth = await verifySupabaseUser(req.headers);
  if (!auth) {
    return res.status(401).json({ error: "Not signed in" });
  }

  const events = req.body?.events;
  if (!Array.isArray(events)) {
    return res.status(400).json({ error: "Expected { events: [...] }" });
  }
  if (events.length > MAX_EVENTS) {
    return res.status(400).json({ error: `At most ${MAX_EVENTS} events per request` });
  }

  try {
    const { userId } = auth;
    // fresh: an opt-out in Settings must apply to the very next batch, not after the cache expires.
    const context = await accountContext(userId, {}, { fresh: true });
    if (context.trackingOptOut) {
      return res.status(202).json({ accepted: 0, optedOut: true });
    }
    const now = Date.now();

    const toRecord: LedgerEventInput[] = [];
    for (const raw of events) {
      if (!raw || typeof raw !== "object" || !isTrackableType(raw.type)) continue;
      const type = raw.type;
      const occurredAt = clampOccurredAt(raw.occurred_at, now);

      let eventId: string;
      if (type === "app_opened") {
        eventId = `app_opened:${userId}:${occurredAt.slice(0, 10)}`;
      } else {
        const clientId = cleanClientId(raw.event_id);
        if (!clientId) continue;
        eventId = `${userId}:${clientId}`;
      }

      const metadata: Record<string, unknown> =
        raw.metadata && typeof raw.metadata === "object" && !Array.isArray(raw.metadata) ? { ...raw.metadata } : {};
      if (type === "app_opened" && context.storageMode !== "local") {
        delete metadata.counts;
      }
      if (type === "page_viewed" && !(TRACKED_PAGES_SET as Set<unknown>).has(metadata.page)) {
        continue;
      }

      toRecord.push({
        type,
        userId,
        storageMode: context.storageMode,
        firmId: context.firmId,
        eventId,
        occurredAt,
        metadata,
      });
    }

    // recordEvent never throws; a failed insert is logged there and doesn't fail the request.
    // Volume cap: a runaway client (or someone scripting the endpoint) can't flood the ledger.
    // Fails open if the count can't be read.
    if (toRecord.length > 0) {
      const recent = await recentAppEventCount(userId, now);
      if (recent !== null && recent + toRecord.length > MAX_APP_EVENTS_PER_DAY) {
        return res.status(429).json({ error: "Too many usage events", accepted: 0 });
      }
    }

    const written = await Promise.all(toRecord.map(evt => recordEvent(evt)));
    return res.status(202).json({ accepted: written.filter(Boolean).length });
  } catch (err) {
    console.error("track error:", err);
    return res.status(500).json({ error: "Could not record usage events" });
  }
}
