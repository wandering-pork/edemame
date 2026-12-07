// Tests for api/cron/usage-snapshot.ts. Lives in api/_lib/ (not next to the
// handler) because Vercel would deploy any .ts file under api/cron/ as a function.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createUsageSnapshotHandler, utcDate, type RestFn } from '../cron/usage-snapshot';

const SECRET = 'cron-secret';
const NOW = new Date('2026-12-07T17:00:05Z');

function mockRes() {
  const res: any = { statusCode: 0, body: undefined };
  res.status = vi.fn((code: number) => { res.statusCode = code; return res; });
  res.json = vi.fn((data: unknown) => { res.body = data; return res; });
  return res;
}

function req(auth?: string): any {
  return { method: 'GET', headers: auth === undefined ? {} : { authorization: auth } };
}

let errorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => { errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { errorSpy.mockRestore(); });

function handlerWith(rest: RestFn, secret: string | null = SECRET) {
  return createUsageSnapshotHandler({ rest, cronSecret: () => secret ?? undefined, now: () => NOW });
}

describe('usage-snapshot cron', () => {
  it('401s without an Authorization header and never calls the RPC', async () => {
    const rest = vi.fn<RestFn>();
    const res = mockRes();
    await handlerWith(rest)(req(), res);
    expect(res.statusCode).toBe(401);
    expect(rest).not.toHaveBeenCalled();
  });

  it('401s with the wrong secret', async () => {
    const rest = vi.fn<RestFn>();
    const res = mockRes();
    await handlerWith(rest)(req('Bearer nope'), res);
    expect(res.statusCode).toBe(401);
    expect(rest).not.toHaveBeenCalled();
  });

  it('fails closed when CRON_SECRET is not configured', async () => {
    const rest = vi.fn<RestFn>();
    const res = mockRes();
    await handlerWith(rest, null)(req('Bearer '), res);
    expect(res.statusCode).toBe(500);
    expect(rest).not.toHaveBeenCalled();
  });

  it('calls snapshot_all_firms once with the UTC date and reports the firm count', async () => {
    const rest = vi.fn<RestFn>(async () => new Response('3', { status: 200 }));
    const res = mockRes();
    await handlerWith(rest)(req(`Bearer ${SECRET}`), res);
    expect(rest).toHaveBeenCalledTimes(1);
    expect(rest).toHaveBeenCalledWith('rpc/snapshot_all_firms', { method: 'POST', body: { p_as_of: '2026-12-07' } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, asOf: '2026-12-07', firms: 3 });
  });

  it('returns 500 (not a crash) when the RPC responds with an error', async () => {
    const rest = vi.fn<RestFn>(async () => new Response('{"message":"function does not exist"}', { status: 404 }));
    const res = mockRes();
    await handlerWith(rest)(req(`Bearer ${SECRET}`), res);
    expect(res.statusCode).toBe(500);
    expect(res.body.ok).toBe(false);
    expect(errorSpy).toHaveBeenCalled();
  });

  it('returns 500 (not a crash) when the RPC call throws', async () => {
    const rest = vi.fn<RestFn>(async () => { throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured on the server'); });
    const res = mockRes();
    await handlerWith(rest)(req(`Bearer ${SECRET}`), res);
    expect(res.statusCode).toBe(500);
    expect(res.body.ok).toBe(false);
  });
});

describe('utcDate', () => {
  it('uses the UTC calendar date, not local time', () => {
    expect(utcDate(new Date('2026-12-07T23:30:00Z'))).toBe('2026-12-07');
    expect(utcDate(new Date('2026-12-08T00:10:00+11:00'))).toBe('2026-12-07');
  });
});
