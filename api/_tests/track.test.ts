import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../_lib/auth', () => ({ verifySupabaseUser: vi.fn() }));
vi.mock('../_lib/ledger', async importOriginal => {
  const actual = await importOriginal<typeof import('../_lib/ledger')>();
  return { ...actual, accountContext: vi.fn(), recordEvent: vi.fn(async () => true), recentAppEventCount: vi.fn(async () => 0) };
});

import handler, { MAX_EVENTS, clampOccurredAt } from '../track';
import { verifySupabaseUser } from '../_lib/auth';
import { MAX_APP_EVENTS_PER_DAY, accountContext, buildLedgerRow, recentAppEventCount, recordEvent, type LedgerEventInput } from '../_lib/ledger';

const USER = '11111111-1111-1111-1111-111111111111';
const OTHER_USER = '99999999-9999-9999-9999-999999999999';
const FIRM = '22222222-2222-2222-2222-222222222222';
const NOW = Date.parse('2026-12-07T10:00:00.000Z');

function mockRes() {
  const res: any = { statusCode: 0, body: undefined };
  res.status = vi.fn((code: number) => { res.statusCode = code; return res; });
  res.json = vi.fn((data: unknown) => { res.body = data; return res; });
  return res;
}

async function call(body: unknown, method = 'POST') {
  const res = mockRes();
  await handler({ method, body, headers: { authorization: 'Bearer t' } } as any, res);
  return res;
}

const recorded = () => vi.mocked(recordEvent).mock.calls.map(c => c[0] as LedgerEventInput);

function evt(over: Record<string, unknown> = {}) {
  return { event_id: 'e1', type: 'client_created', occurred_at: new Date(NOW).toISOString(), metadata: {}, ...over };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.mocked(verifySupabaseUser).mockResolvedValue({ userId: USER, accessToken: 't', email: null, fullName: null });
  vi.mocked(accountContext).mockResolvedValue({ storageMode: 'cloud', firmId: FIRM, trackingOptOut: false });
  vi.mocked(recordEvent).mockClear();
  vi.mocked(recordEvent).mockResolvedValue(true);
  vi.mocked(recentAppEventCount).mockResolvedValue(0);
});
afterEach(() => {
  vi.useRealTimers();
});

describe('api/track', () => {
  it('records nothing for a person who turned usage counts off', async () => {
    vi.mocked(accountContext).mockResolvedValue({ storageMode: 'cloud', firmId: FIRM, trackingOptOut: true });
    const res = await call({ events: [evt()] });
    expect(res.statusCode).toBe(202);
    expect(res.body).toEqual({ accepted: 0, optedOut: true });
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it('reads the opt-out fresh, not from the 60s cache', async () => {
    await call({ events: [evt()] });
    expect(accountContext).toHaveBeenCalledWith(USER, {}, { fresh: true });
  });

  it('reports only the events actually written', async () => {
    vi.mocked(recordEvent).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const res = await call({ events: [evt(), evt({ event_id: 'e2' })] });
    expect(res.body).toEqual({ accepted: 1 });
  });

  it('refuses a batch that would go over the daily cap, and fails open if the count is unknown', async () => {
    vi.mocked(recentAppEventCount).mockResolvedValueOnce(MAX_APP_EVENTS_PER_DAY - 1);
    const res = await call({ events: [evt(), evt({ event_id: 'e2' })] });
    expect(res.statusCode).toBe(429);
    expect(recordEvent).not.toHaveBeenCalled();

    vi.mocked(recentAppEventCount).mockResolvedValueOnce(null);
    const ok = await call({ events: [evt()] });
    expect(ok.statusCode).toBe(202);
    expect(ok.body).toEqual({ accepted: 1 });
  });

  it('records a page view for a known page and drops an unknown one', async () => {
    const res = await call({ events: [
      evt({ event_id: 'p1', type: 'page_viewed', metadata: { page: 'templates' } }),
      evt({ event_id: 'p2', type: 'page_viewed', metadata: { page: '/cases/secret-client-name' } }),
    ] });
    expect(res.body).toEqual({ accepted: 1 });
    expect(recorded().map(e => e.metadata)).toEqual([{ page: 'templates' }]);
  });

  it('rejects non-POST with 405', async () => {
    const res = await call({ events: [] }, 'GET');
    expect(res.statusCode).toBe(405);
  });

  it('returns 401 without a session and records nothing', async () => {
    vi.mocked(verifySupabaseUser).mockResolvedValue(null);
    const res = await call({ events: [evt()] });
    expect(res.statusCode).toBe(401);
    expect(recordEvent).not.toHaveBeenCalled();
  });

  it('records valid events and responds 202 with the accepted count', async () => {
    const res = await call({ events: [evt(), evt({ event_id: 'e2', type: 'case_opened', metadata: { caseId: 'c1' } })] });
    expect(res.statusCode).toBe(202);
    expect(res.body).toEqual({ accepted: 2 });
    expect(recorded().map(e => e.type)).toEqual(['client_created', 'case_opened']);
  });

  it('drops unknown types, including server-only ai_call', async () => {
    const res = await call({ events: [evt({ type: 'nope' }), evt({ type: 'ai_call' }), evt({ event_id: 'ok' })] });
    expect(res.body).toEqual({ accepted: 1 });
    expect(recorded().map(e => e.type)).toEqual(['client_created']);
  });

  it('ignores body-supplied user, firm and storage mode', async () => {
    await call({
      user_id: OTHER_USER,
      firm_id: 'evil-firm',
      events: [evt({ user_id: OTHER_USER, userId: OTHER_USER, firm_id: 'evil-firm', storage_mode: 'local' })],
    });
    const [e] = recorded();
    expect(e.userId).toBe(USER);
    expect(e.firmId).toBe(FIRM);
    expect(e.storageMode).toBe('cloud');
  });

  it('strips metadata to the allow-list (via the ledger)', async () => {
    await call({ events: [evt({
      type: 'case_opened',
      metadata: { caseId: 'c1', visaSubclass: '189', templateId: 'tpl-189', title: 'Smith partner visa', clientName: 'Jane' },
    })] });
    const row = buildLedgerRow(recorded()[0]);
    expect(row?.metadata).toEqual({ caseId: 'c1', visaSubclass: '189', templateId: 'tpl-189' });
  });

  it(`rejects more than ${MAX_EVENTS} events with 400 and records nothing`, async () => {
    const events = Array.from({ length: MAX_EVENTS + 1 }, (_, i) => evt({ event_id: `e${i}` }));
    const res = await call({ events });
    expect(res.statusCode).toBe(400);
    expect(recordEvent).not.toHaveBeenCalled();

    const ok = await call({ events: events.slice(0, MAX_EVENTS) });
    expect(ok.statusCode).toBe(202);
    expect(ok.body).toEqual({ accepted: MAX_EVENTS });
  });

  it('rejects a body without an events array', async () => {
    expect((await call({})).statusCode).toBe(400);
    expect((await call(null)).statusCode).toBe(400);
  });

  it('namespaces client event ids per user, so users cannot collide', async () => {
    await call({ events: [evt({ event_id: 'same-id' })] });
    vi.mocked(verifySupabaseUser).mockResolvedValue({ userId: OTHER_USER, accessToken: 't2', email: null, fullName: null });
    await call({ events: [evt({ event_id: 'same-id' })] });
    expect(recorded().map(e => e.eventId)).toEqual([`${USER}:same-id`, `${OTHER_USER}:same-id`]);
  });

  it('drops events with a missing, oversized or odd-character event_id', async () => {
    const res = await call({ events: [
      evt({ event_id: undefined }),
      evt({ event_id: 'x'.repeat(64) }),
      evt({ event_id: `${OTHER_USER}:e1` }),
      evt({ event_id: 42 }),
    ] });
    expect(res.body).toEqual({ accepted: 0 });
  });

  it('forces the app_opened id to one per user per UTC day', async () => {
    await call({ events: [evt({ type: 'app_opened', event_id: `app_opened:${OTHER_USER}:2026-12-07` })] });
    expect(recorded()[0].eventId).toBe(`app_opened:${USER}:2026-12-07`);
  });

  it('keeps app_opened counts in local mode only', async () => {
    const counts = { cases_total: 3, cases_open: 2, clients_total: 5 };
    await call({ events: [evt({ type: 'app_opened', metadata: { counts } })] });
    expect(recorded()[0].metadata).toEqual({});

    vi.mocked(recordEvent).mockClear();
    vi.mocked(accountContext).mockResolvedValue({ storageMode: 'local', firmId: null, trackingOptOut: false });
    await call({ events: [evt({ type: 'app_opened', metadata: { counts } })] });
    expect(recorded()[0].metadata).toEqual({ counts });
    expect(recorded()[0].storageMode).toBe('local');
  });

  it('clamps occurred_at to within the last 24h', async () => {
    await call({ events: [
      evt({ event_id: 'old', occurred_at: '2020-01-01T00:00:00Z' }),
      evt({ event_id: 'future', occurred_at: '2030-01-01T00:00:00Z' }),
      evt({ event_id: 'junk', occurred_at: 'not a date' }),
    ] });
    expect(recorded().map(e => e.occurredAt)).toEqual([
      new Date(NOW - 24 * 60 * 60 * 1000).toISOString(),
      new Date(NOW).toISOString(),
      new Date(NOW).toISOString(),
    ]);
    expect(clampOccurredAt('2026-12-07T09:00:00Z', NOW)).toBe('2026-12-07T09:00:00.000Z');
  });

  it('still responds 202 when a ledger write fails', async () => {
    vi.mocked(recordEvent).mockResolvedValueOnce(false);
    const res = await call({ events: [evt()] });
    expect(res.statusCode).toBe(202);
  });
});
