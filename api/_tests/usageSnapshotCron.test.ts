// Tests for api/cron/[job].ts: the dispatcher (api/_lib/cron/router.ts) and its
// usage-snapshot and keepalive jobs (api/_lib/cron/). Lives in api/_tests/ (not
// next to the handlers) because Vercel would deploy any .ts file under api/cron/
// as a function.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { utcDate, type RestFn } from '../_lib/cron/usageSnapshot';
import { createCronRouter, cronJobFor } from '../_lib/cron/router';
import cronFunction from '../cron/[job]';

const SECRET = 'cron-secret';
const NOW = new Date('2026-12-07T17:00:05Z');

function mockRes() {
  const res: any = { statusCode: 0, body: undefined };
  res.status = vi.fn((code: number) => { res.statusCode = code; return res; });
  res.json = vi.fn((data: unknown) => { res.body = data; return res; });
  return res;
}

function req(auth?: string, job = 'usage-snapshot'): any {
  return { method: 'GET', headers: auth === undefined ? {} : { authorization: auth }, query: { job }, url: `/api/cron/${job}` };
}

let errorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => { errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { errorSpy.mockRestore(); });

function handlerWith(rest: RestFn, secret: string | null = SECRET) {
  return createCronRouter({ usageSnapshot: { rest, cronSecret: () => secret ?? undefined, now: () => NOW } });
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

describe('keepalive cron', () => {
  const SUPABASE = { VITE_SUPABASE_URL: 'https://example.supabase.co', VITE_SUPABASE_ANON_KEY: 'anon-key' };
  const okFetch = () => vi.fn<typeof fetch>(async () => new Response('[]', { status: 200 }));

  function keepalive(env: Record<string, string | undefined>, fetchFn: typeof fetch) {
    return createCronRouter({ keepalive: { env: () => env, fetch: fetchFn, now: () => NOW } });
  }

  it('401s on a missing or wrong Authorization header when CRON_SECRET is set, and never pings', async () => {
    for (const auth of [undefined, 'Bearer nope', SECRET, `Bearer ${SECRET} `]) {
      const fetchFn = okFetch();
      const res = mockRes();
      await keepalive({ ...SUPABASE, CRON_SECRET: SECRET }, fetchFn)(req(auth, 'keepalive'), res);
      expect(res.statusCode).toBe(401);
      expect(fetchFn).not.toHaveBeenCalled();
    }
  });

  it('pings Supabase with the right secret', async () => {
    const fetchFn = okFetch();
    const res = mockRes();
    await keepalive({ ...SUPABASE, CRON_SECRET: SECRET }, fetchFn)(req(`Bearer ${SECRET}`, 'keepalive'), res);
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(fetchFn).toHaveBeenCalledWith('https://example.supabase.co/rest/v1/profiles?select=user_id&limit=1', {
      headers: { apikey: 'anon-key', Authorization: 'Bearer anon-key' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ ok: true, pingedAt: NOW.toISOString() });
  });

  it('stays open when CRON_SECRET is unset (unchanged behaviour; it only does an anon read)', async () => {
    const fetchFn = okFetch();
    const res = mockRes();
    await keepalive({ ...SUPABASE }, fetchFn)(req(undefined, 'keepalive'), res);
    expect(res.statusCode).toBe(200);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it('500s when Supabase env vars are missing or the ping fails', async () => {
    const res = mockRes();
    await keepalive({ CRON_SECRET: SECRET }, okFetch())(req(`Bearer ${SECRET}`, 'keepalive'), res);
    expect(res.statusCode).toBe(500);

    const failing = vi.fn<typeof fetch>(async () => new Response('down', { status: 503 }));
    const res2 = mockRes();
    await keepalive({ ...SUPABASE, CRON_SECRET: SECRET }, failing)(req(`Bearer ${SECRET}`, 'keepalive'), res2);
    expect(res2.statusCode).toBe(500);
    expect(res2.body).toEqual({ ok: false, error: 'down' });
  });

  it('serves the legacy /api/keepalive URL (rewritten in vercel.json) with the same auth', async () => {
    const fetchFn = okFetch();
    const router = keepalive({ ...SUPABASE, CRON_SECRET: SECRET }, fetchFn);
    const legacy = (auth?: string): any => ({ method: 'GET', headers: auth ? { authorization: auth } : {}, url: '/api/keepalive' });

    const denied = mockRes();
    await router(legacy('Bearer nope'), denied);
    expect(denied.statusCode).toBe(401);
    expect(fetchFn).not.toHaveBeenCalled();

    const ok = mockRes();
    await router(legacy(`Bearer ${SECRET}`), ok);
    expect(ok.statusCode).toBe(200);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });
});

describe('api/cron/[job].ts dispatch', () => {
  it('exports the router as the default function', () => {
    expect(typeof cronFunction).toBe('function');
  });

  it('reads the job from req.query.job first, then from the URL, including the legacy keepalive path', () => {
    expect(cronJobFor({ query: { job: 'keepalive' }, url: '/api/cron/usage-snapshot' } as any)).toBe('keepalive');
    expect(cronJobFor({ url: '/api/cron/usage-snapshot?x=1' } as any)).toBe('usage-snapshot');
    expect(cronJobFor({ url: '/api/keepalive' } as any)).toBe('keepalive');
    expect(cronJobFor({ url: '/api/keepalive?x=1' } as any)).toBe('keepalive');
    for (const url of ['/api/cron/', '/api/cron/a/b', '/api/keepalive/extra', '/api/other']) {
      expect(cronJobFor({ url } as any)).toBeUndefined();
    }
  });

  it.each(['nope', '__proto__', 'constructor', 'usage_snapshot', 'KEEPALIVE'])('404s on unknown job %j without running anything', async (job) => {
    const rest = vi.fn<RestFn>();
    const fetchFn = vi.fn<typeof fetch>();
    const router = createCronRouter({
      usageSnapshot: { rest, cronSecret: () => SECRET, now: () => NOW },
      keepalive: { env: () => ({}), fetch: fetchFn },
    });
    const res = mockRes();
    await router(req(`Bearer ${SECRET}`, job), res);
    expect(res.statusCode).toBe(404);
    expect(res.body).toEqual({ error: 'Not found' });
    expect(rest).not.toHaveBeenCalled();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('routes usage-snapshot from req.url alone and still enforces its secret', async () => {
    const rest = vi.fn<RestFn>(async () => new Response('2', { status: 200 }));
    const router = handlerWith(rest);
    const denied = mockRes();
    await router({ method: 'GET', headers: {}, url: '/api/cron/usage-snapshot' } as any, denied);
    expect(denied.statusCode).toBe(401);
    expect(rest).not.toHaveBeenCalled();

    const ok = mockRes();
    await router({ method: 'GET', headers: { authorization: `Bearer ${SECRET}` }, url: '/api/cron/usage-snapshot' } as any, ok);
    expect(ok.statusCode).toBe(200);
    expect(ok.body).toEqual({ ok: true, asOf: '2026-12-07', firms: 2 });
  });
});
