// Usage tracking U.4 (docs/plans/usage-tracking-and-ai-costs.md): app-side usage events, sent to
// the root-level api/track.ts, which writes them to the server-only platform_events ledger.
//
// - Off unless VITE_USAGE_TRACKING_ENABLED === 'true' (read on every call): until then every
//   function here is a no-op and nothing is sent or stored.
// - Events carry ids, counts and enum values only — never names, titles or descriptions. The
//   server re-strips metadata to a per-type allow-list anyway and decides user/firm/storage mode
//   from the session, so nothing here is trusted.
// - Batched: events queue up and go in one POST ~2s after the first one, chunked to the server's
//   20-per-request cap, and on `pagehide` via fetch(..., { keepalive: true }) so a reload or tab
//   close (e.g. right after a storage-mode switch) doesn't lose them.
// - A failed send is retried once, then dropped. Nothing here ever throws or shows an error:
//   usage tracking must never break the app.
import { supabase } from '@/lib/supabaseClient';

import type { TrackedPage } from '@/lib/pageViews';

export type TrackEventType = 'app_opened' | 'case_opened' | 'case_closed' | 'client_created' | 'storage_mode_set' | 'page_viewed';
export type TrackMetadata = Record<string, string | number | boolean | Record<string, number> | null | undefined>;

export interface AppOpenedCounts {
  cases_total: number;
  cases_open: number;
  clients_total: number;
  files_total?: number;
}

interface QueuedEvent {
  event_id: string;
  type: TrackEventType;
  occurred_at: string;
  metadata: TrackMetadata;
}

const ENDPOINT = '/api/track';
export const FLUSH_DELAY_MS = 2000;
export const RETRY_DELAY_MS = 1000;
const MAX_BATCH = 20; // api/track.ts's MAX_EVENTS
const MAX_QUEUE = 200; // drop the oldest beyond this rather than grow without bound
const FLUSH_WAIT_CAP_MS = 2500;

let queue: QueuedEvent[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
let cachedToken: string | null = null;
let pagehideInstalled = false;
let optedOut = false;
let lastPage: TrackedPage | null = null;

export function isUsageTrackingEnabled(): boolean {
  return import.meta.env.VITE_USAGE_TRACKING_ENABLED === 'true' && !optedOut;
}

/**
 * Settings -> Privacy "Share usage counts" (profiles.usage_tracking_opt_out). While opted out,
 * nothing is queued or sent, and anything already queued is dropped. api/track enforces the same
 * thing server-side, so this is only about not sending what the server would discard.
 */
export function setUsageTrackingOptOut(value: boolean): void {
  optedOut = value;
  if (value) {
    queue = [];
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }
}

function newEventId(): string {
  return crypto.randomUUID();
}

async function getAccessToken(): Promise<string | null> {
  try {
    const { data } = await supabase.auth.getSession();
    cachedToken = data.session?.access_token ?? null;
  } catch {
    // keep whatever we had
  }
  return cachedToken;
}

function cleanMetadata(metadata: TrackMetadata | undefined): TrackMetadata {
  const out: TrackMetadata = {};
  if (!metadata) return out;
  for (const [k, v] of Object.entries(metadata)) {
    if (v !== undefined && v !== null) out[k] = v;
  }
  return out;
}

async function postBatch(events: QueuedEvent[], token: string, keepalive: boolean): Promise<boolean> {
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ events }),
      keepalive,
    });
    return res.ok;
  } catch {
    return false;
  }
}

const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

async function sendWithRetry(events: QueuedEvent[]): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) await sleep(RETRY_DELAY_MS);
    const token = await getAccessToken();
    if (token && (await postBatch(events, token, false))) return;
  }
  // Two failures: drop the batch silently.
}

/** Sends everything queued now. Resolves when done; never rejects. */
async function flush(): Promise<void> {
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  const pending = queue;
  queue = [];
  try {
    for (let i = 0; i < pending.length; i += MAX_BATCH) {
      await sendWithRetry(pending.slice(i, i + MAX_BATCH));
    }
  } catch {
    // never surface
  }
}

/**
 * Flushes the queue now and waits (capped at a couple of seconds) — for callers about to reload the
 * page, e.g. the Settings storage-mode switch. Never rejects.
 */
export async function flushUsageEvents(): Promise<void> {
  if (!isUsageTrackingEnabled() || queue.length === 0) return;
  await Promise.race([flush(), sleep(FLUSH_WAIT_CAP_MS)]);
}

function onPageHide() {
  try {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (queue.length === 0 || !cachedToken) return;
    const pending = queue;
    queue = [];
    for (let i = 0; i < pending.length; i += MAX_BATCH) {
      void postBatch(pending.slice(i, i + MAX_BATCH), cachedToken, true);
    }
  } catch {
    // never surface
  }
}

function installPagehide() {
  if (pagehideInstalled || typeof window === 'undefined' || typeof window.addEventListener !== 'function') return;
  window.addEventListener('pagehide', onPageHide);
  pagehideInstalled = true;
}

/** Queues one usage event. No-op unless VITE_USAGE_TRACKING_ENABLED is 'true'. Never throws. */
export function track(type: TrackEventType, metadata?: TrackMetadata): void {
  try {
    if (!isUsageTrackingEnabled()) return;
    installPagehide();
    queue.push({ event_id: newEventId(), type, occurred_at: new Date().toISOString(), metadata: cleanMetadata(metadata) });
    if (queue.length > MAX_QUEUE) queue.splice(0, queue.length - MAX_QUEUE);
    // Warm the token cache so a pagehide before the timer fires can still send synchronously.
    void getAccessToken();
    if (!timer) timer = setTimeout(() => { void flush(); }, FLUSH_DELAY_MS);
  } catch {
    // never surface
  }
}

function localDateString(d = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

const appOpenedKey = (userId: string) => `edamame:usage:app-opened:${userId}`;

/**
 * Sends `app_opened` at most once per user per local day. The last-sent date is kept in
 * localStorage (a tiny marker, no app data). `counts` are only meaningful in local mode — the
 * server drops them for cloud accounts.
 */
export function trackAppOpened(userId: string, counts?: AppOpenedCounts): void {
  try {
    if (!isUsageTrackingEnabled() || !userId) return;
    const today = localDateString();
    const key = appOpenedKey(userId);
    try {
      if (localStorage.getItem(key) === today) return;
      localStorage.setItem(key, today);
    } catch {
      // Storage unavailable: send anyway; the server dedupes to one per user per day.
    }
    track('app_opened', counts ? { counts: { ...counts } as Record<string, number> } : undefined);
  } catch {
    // never surface
  }
}

/**
 * Sends `page_viewed` for an app area (see lib/pageViews.ts), skipping a repeat of the page that
 * was just sent (a re-render or a same-page navigation isn't a new visit).
 */
export function trackPageView(page: TrackedPage | null): void {
  try {
    if (!page || page === lastPage) return;
    // Only remember a page that was actually queued: while tracking is off nothing is sent, so
    // turning it back on records the page the person is on.
    if (!isUsageTrackingEnabled()) return;
    lastPage = page;
    track('page_viewed', { page });
  } catch {
    // never surface
  }
}

/** Test hook: resets module state. */
export function __resetUsageTrackingForTests(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  queue = [];
  cachedToken = null;
  optedOut = false;
  lastPage = null;
  if (pagehideInstalled && typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide);
  pagehideInstalled = false;
}
