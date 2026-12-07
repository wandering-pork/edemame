import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getSession = vi.fn();
vi.mock('@/lib/supabaseClient', () => ({ supabase: { auth: { getSession: () => getSession() } } }));

import {
  FLUSH_DELAY_MS,
  RETRY_DELAY_MS,
  __resetUsageTrackingForTests,
  flushUsageEvents,
  setUsageTrackingOptOut,
  track,
  trackAppOpened,
  trackPageView,
} from './usageTracking';

const fetchMock = vi.fn();
let store: Map<string, string>;

function sentBodies() {
  return fetchMock.mock.calls.map(c => JSON.parse((c[1] as RequestInit).body as string));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 7, 10, 0, 0));
  __resetUsageTrackingForTests();
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response(null, { status: 202 }));
  vi.stubGlobal('fetch', fetchMock);
  store = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
  });
  getSession.mockResolvedValue({ data: { session: { access_token: 'tok' } } });
  vi.stubEnv('VITE_USAGE_TRACKING_ENABLED', 'true');
});

afterEach(() => {
  __resetUsageTrackingForTests();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('usageTracking', () => {
  it('is a no-op when the flag is off', async () => {
    vi.stubEnv('VITE_USAGE_TRACKING_ENABLED', 'false');
    track('client_created');
    trackAppOpened('u1', { cases_total: 1, cases_open: 1, clients_total: 1 });
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS * 2);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(store.size).toBe(0);
  });

  it('queues events and sends them in a single POST after the delay', async () => {
    track('client_created');
    track('case_opened', { caseId: 'c1', visaSubclass: '189', templateId: undefined });
    expect(fetchMock).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/track');
    expect((init as RequestInit).headers).toMatchObject({ Authorization: 'Bearer tok' });
    const { events } = sentBodies()[0];
    expect(events.map((e: { type: string }) => e.type)).toEqual(['client_created', 'case_opened']);
    expect(events[1].metadata).toEqual({ caseId: 'c1', visaSubclass: '189' });
    expect(typeof events[0].event_id).toBe('string');
    expect(events[0].event_id).not.toBe(events[1].event_id);
  });

  it('chunks into batches of at most 20', async () => {
    for (let i = 0; i < 25; i++) track('client_created');
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS);
    expect(sentBodies().map(b => b.events.length)).toEqual([20, 5]);
  });

  it('sends app_opened once per user per day', async () => {
    trackAppOpened('u1', { cases_total: 3, cases_open: 2, clients_total: 4 });
    trackAppOpened('u1', { cases_total: 3, cases_open: 2, clients_total: 4 });
    trackAppOpened('u2');
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS);
    const events = sentBodies().flatMap(b => b.events);
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ type: 'app_opened', metadata: { counts: { cases_total: 3, cases_open: 2, clients_total: 4 } } });
    expect(events[1]).toMatchObject({ type: 'app_opened', metadata: {} });

    vi.setSystemTime(new Date(2026, 11, 8, 9, 0, 0));
    trackAppOpened('u1');
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS);
    expect(sentBodies().flatMap(b => b.events)).toHaveLength(3);
  });

  it('retries a failed send once, then drops it silently', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));
    expect(() => track('client_created')).not.toThrow();
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS + RETRY_DELAY_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS * 3);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('succeeds on the retry after a 5xx', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 503 }));
    track('client_created');
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS + RETRY_DELAY_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('stays silent when there is no session or getSession throws', async () => {
    getSession.mockRejectedValue(new Error('boom'));
    track('client_created');
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS + RETRY_DELAY_MS);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('flushUsageEvents sends immediately', async () => {
    track('storage_mode_set', { from: 'local', to: 'cloud' });
    await flushUsageEvents();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentBodies()[0].events[0].metadata).toEqual({ from: 'local', to: 'cloud' });
  });

  it('records a page view once per change of page', async () => {
    trackPageView('dashboard');
    trackPageView('dashboard');
    trackPageView('clients');
    trackPageView(null);
    trackPageView('dashboard');
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS);
    const { events } = sentBodies()[0];
    expect(events.map((e: { metadata?: { page?: string } }) => e.metadata?.page)).toEqual(['dashboard', 'clients', 'dashboard']);
    expect(events.every((e: { type: string }) => e.type === 'page_viewed')).toBe(true);
  });

  it('sends nothing once the person turns usage counts off, and drops what was queued', async () => {
    track('client_created');
    setUsageTrackingOptOut(true);
    track('client_created');
    trackPageView('settings');
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS * 2);
    expect(fetchMock).not.toHaveBeenCalled();
    setUsageTrackingOptOut(false);
    track('client_created');
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('records the current page when usage counts are turned back on', async () => {
    setUsageTrackingOptOut(true);
    trackPageView('cases');
    setUsageTrackingOptOut(false);
    trackPageView('cases');
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS);
    const { events } = sentBodies()[0];
    expect(events.map((e: { metadata?: { page?: string } }) => e.metadata?.page)).toEqual(['cases']);
  });
});
