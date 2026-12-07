// Tests for api/_lib/adminAuth.ts and the login / logout / me actions of
// api/admin.ts (handlers in api/_lib/admin/), driven through the dispatcher.
// Lives in api/_tests/ (not api/admin/) because Vercel deploys every .ts file
// under api/admin/ as a function.
import { describe, expect, it, vi } from 'vitest';
import {
  COOKIE_NAME,
  FAILED_LOGIN_DELAY_MS,
  SESSION_TTL_SECONDS,
  credentialsMatch,
  parseCookies,
  readAdminConfig,
  requireAdmin,
  signSession,
  verifySession,
  type AdminConfig,
} from '../_lib/adminAuth';

// Wrap timingSafeEqual so the constant-time path can be asserted.
const { timingSafeEqualSpy } = vi.hoisted(() => ({ timingSafeEqualSpy: { fn: null as any } }));
vi.mock('crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('crypto')>();
  timingSafeEqualSpy.fn = vi.fn(actual.timingSafeEqual);
  return { ...actual, default: { ...actual, timingSafeEqual: timingSafeEqualSpy.fn }, timingSafeEqual: timingSafeEqualSpy.fn };
});
import { createAdminRouter, type AdminRouterDeps } from '../_lib/admin/router';
import { callerIpHash } from '../_lib/admin/login';

/** One action of the admin dispatcher, routed via req.query.action as Vercel does for api/admin.ts. */
const adminAction = (action: string, d: AdminRouterDeps = {}) => {
  const router = createAdminRouter(d);
  return (r: any, res: any) => router({ ...r, query: { ...r.query, action } }, res);
};
const createAdminLoginHandler = (d: AdminRouterDeps) => adminAction('login', d);
const logoutHandler = adminAction('logout');
const createAdminMeHandler = (d: AdminRouterDeps) => adminAction('me', d);

// Test-only fixture values, not real credentials.
const ENV = {
  ADMIN_USERNAME: 'test-admin',
  ADMIN_PASSWORD: 'test-password-0123456789',
  ADMIN_SESSION_SECRET: 'test-session-secret',
};
const CONFIG = readAdminConfig(ENV) as AdminConfig;
const NOW = Date.parse('2026-12-07T10:00:00Z');

function mockRes() {
  const res: any = { statusCode: 0, body: undefined, headers: {} as Record<string, string> };
  res.status = vi.fn((code: number) => { res.statusCode = code; return res; });
  res.json = vi.fn((data: unknown) => { res.body = data; return res; });
  res.send = vi.fn((data: string) => { res.body = data; return res; });
  res.setHeader = vi.fn((name: string, value: string) => { res.headers[name.toLowerCase()] = value; return res; });
  return res;
}

function req(opts: { method?: string; body?: unknown; cookie?: string; host?: string } = {}): any {
  const headers: Record<string, string> = { host: opts.host ?? 'edemame.vercel.app' };
  if (opts.cookie !== undefined) headers.cookie = opts.cookie;
  return { method: opts.method ?? 'GET', body: opts.body, headers, query: {} };
}

describe('readAdminConfig (fail closed)', () => {
  it('returns the config when all three vars are set and the password is long enough', () => {
    expect(readAdminConfig(ENV)).toEqual({ username: 'test-admin', password: ENV.ADMIN_PASSWORD, sessionSecret: 'test-session-secret' });
  });
  it.each(['ADMIN_USERNAME', 'ADMIN_PASSWORD', 'ADMIN_SESSION_SECRET'] as const)('returns null when %s is unset', (key) => {
    expect(readAdminConfig({ ...ENV, [key]: undefined })).toBeNull();
    expect(readAdminConfig({ ...ENV, [key]: '' })).toBeNull();
  });
  it('returns null when the password is shorter than 16 characters', () => {
    expect(readAdminConfig({ ...ENV, ADMIN_PASSWORD: '123456789012345' })).toBeNull();
    expect(readAdminConfig({ ...ENV, ADMIN_PASSWORD: '1234567890123456' })).not.toBeNull();
  });
});

describe('credentialsMatch', () => {
  it('accepts the right username and password', () => {
    expect(credentialsMatch(CONFIG, 'test-admin', ENV.ADMIN_PASSWORD)).toBe(true);
  });
  it('rejects a wrong password, wrong username, empty or non-string input', () => {
    expect(credentialsMatch(CONFIG, 'test-admin', 'wrong-password-0123456789')).toBe(false);
    expect(credentialsMatch(CONFIG, 'someone', ENV.ADMIN_PASSWORD)).toBe(false);
    expect(credentialsMatch(CONFIG, 'test-admin', ENV.ADMIN_PASSWORD.slice(0, -1))).toBe(false);
    expect(credentialsMatch(CONFIG, '', '')).toBe(false);
    expect(credentialsMatch(CONFIG, undefined, undefined)).toBe(false);
    expect(credentialsMatch(CONFIG, 42, { toString: () => ENV.ADMIN_PASSWORD })).toBe(false);
    expect(credentialsMatch(CONFIG, 'test-admin', 'x'.repeat(10_000))).toBe(false);
  });
  it('always compares fixed-length digests, for both fields, even when the username is wrong', () => {
    const spy = timingSafeEqualSpy.fn as ReturnType<typeof vi.fn>;
    spy.mockClear();
    {
      credentialsMatch(CONFIG, 'nope', 'short');
      credentialsMatch(CONFIG, 'test-admin', 'a much much longer wrong password than the real one');
      expect(spy).toHaveBeenCalledTimes(4);
      for (const call of spy.mock.calls) {
        expect((call[0] as Buffer).length).toBe(32);
        expect((call[1] as Buffer).length).toBe(32);
      }
    }
  });
});

describe('session tokens', () => {
  it('verifies a fresh token and rejects it after 8 hours', () => {
    const token = signSession(CONFIG, NOW);
    expect(verifySession(CONFIG, token, NOW)).toBe(true);
    expect(verifySession(CONFIG, token, NOW + (SESSION_TTL_SECONDS - 1) * 1000)).toBe(true);
    expect(verifySession(CONFIG, token, NOW + SESSION_TTL_SECONDS * 1000)).toBe(false);
  });
  it('rejects a tampered payload or signature', () => {
    const token = signSession(CONFIG, NOW);
    const [payload, sig] = token.split('.');
    const forged = Buffer.from(JSON.stringify({ exp: Math.floor(NOW / 1000) + 10 * SESSION_TTL_SECONDS })).toString('base64url');
    expect(verifySession(CONFIG, `${forged}.${sig}`, NOW)).toBe(false);
    const flipped = sig.slice(0, -1) + (sig.endsWith('A') ? 'B' : 'A');
    expect(verifySession(CONFIG, `${payload}.${flipped}`, NOW)).toBe(false);
    expect(verifySession(CONFIG, `${payload}.`, NOW)).toBe(false);
    expect(verifySession(CONFIG, payload, NOW)).toBe(false);
    expect(verifySession(CONFIG, `${token}.extra`, NOW)).toBe(false);
    expect(verifySession(CONFIG, '', NOW)).toBe(false);
    expect(verifySession(CONFIG, undefined, NOW)).toBe(false);
  });
  it('rejects a token signed with a different secret or before a password rotation', () => {
    const token = signSession(CONFIG, NOW);
    expect(verifySession({ ...CONFIG, sessionSecret: 'other-secret' }, token, NOW)).toBe(false);
    expect(verifySession({ ...CONFIG, password: 'rotated-password-0123456789' }, token, NOW)).toBe(false);
  });
});

describe('parseCookies', () => {
  it('parses several cookies, keeps the first duplicate, ignores junk', () => {
    expect(parseCookies('a=1; edamame_admin=tok.sig; a=2; junk; =x')).toEqual({ a: '1', edamame_admin: 'tok.sig' });
    expect(parseCookies(undefined)).toEqual({});
  });
});

describe('POST /api/admin/login', () => {
  const delay = vi.fn(async () => {});
  const login = createAdminLoginHandler({ env: () => ENV, now: () => NOW, delay, serviceConfigured: () => false });

  it('sets an HttpOnly, Secure, SameSite=Strict cookie scoped to /api/admin on success', async () => {
    const res = mockRes();
    await login(req({ method: 'POST', body: { username: 'test-admin', password: ENV.ADMIN_PASSWORD } }), res);
    expect(res.statusCode).toBe(200);
    const cookie: string = res.headers['set-cookie'];
    expect(cookie.startsWith(`${COOKIE_NAME}=`)).toBe(true);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Strict');
    expect(cookie).toContain('Path=/api/admin');
    expect(cookie).toContain(`Max-Age=${SESSION_TTL_SECONDS}`);
    const token = cookie.split(';')[0].slice(COOKIE_NAME.length + 1);
    expect(verifySession(CONFIG, token, NOW)).toBe(true);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('omits Secure on localhost', async () => {
    const res = mockRes();
    await login(req({ method: 'POST', host: 'localhost:3000', body: { username: 'test-admin', password: ENV.ADMIN_PASSWORD } }), res);
    expect(res.statusCode).toBe(200);
    expect(res.headers['set-cookie']).not.toContain('Secure');
  });

  it('accepts a JSON string body', async () => {
    const res = mockRes();
    await login(req({ method: 'POST', body: JSON.stringify({ username: 'test-admin', password: ENV.ADMIN_PASSWORD }) }), res);
    expect(res.statusCode).toBe(200);
  });

  it('401s after the fixed delay on a wrong password, and sets no cookie', async () => {
    delay.mockClear();
    const res = mockRes();
    await login(req({ method: 'POST', body: { username: 'test-admin', password: 'wrong-password-0123456789' } }), res);
    expect(res.statusCode).toBe(401);
    expect(delay).toHaveBeenCalledWith(FAILED_LOGIN_DELAY_MS);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('401s on a missing body', async () => {
    const res = mockRes();
    await login(req({ method: 'POST' }), res);
    expect(res.statusCode).toBe(401);
  });

  it('405s on GET', async () => {
    const res = mockRes();
    await login(req({ method: 'GET' }), res);
    expect(res.statusCode).toBe(405);
  });

  it('503s when unconfigured or the password is too short, even with "matching" input', async () => {
    for (const env of [{}, { ...ENV, ADMIN_SESSION_SECRET: undefined }, { ...ENV, ADMIN_PASSWORD: 'short-password' }]) {
      const handler = createAdminLoginHandler({ env: () => env, now: () => NOW, delay });
      const res = mockRes();
      await handler(req({ method: 'POST', body: { username: 'test-admin', password: 'short-password' } }), res);
      expect(res.statusCode).toBe(503);
      expect(res.body).toEqual({ error: "Admin console isn't configured" });
      expect(res.headers['set-cookie']).toBeUndefined();
    }
  });
});

describe('POST /api/admin/logout', () => {
  it('clears the cookie', async () => {
    const res = mockRes();
    await logoutHandler(req({ method: 'POST' }), res);
    expect(res.statusCode).toBe(200);
    expect(res.headers['set-cookie']).toContain(`${COOKIE_NAME}=;`);
    expect(res.headers['set-cookie']).toContain('Max-Age=0');
    expect(res.headers['set-cookie']).toContain('Path=/api/admin');
  });
  it('405s on GET', async () => {
    const res = mockRes();
    await logoutHandler(req({ method: 'GET' }), res);
    expect(res.statusCode).toBe(405);
  });
});

describe('requireAdmin / GET /api/admin/me', () => {
  const me = createAdminMeHandler({ env: () => ENV, now: () => NOW });
  const good = `${COOKIE_NAME}=${signSession(CONFIG, NOW)}`;

  it('200s with a valid cookie', async () => {
    const res = mockRes();
    await me(req({ cookie: good }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toEqual({ signedIn: true });
  });
  it('401s with no cookie, a tampered cookie, or an expired one', async () => {
    const expired = `${COOKIE_NAME}=${signSession(CONFIG, NOW - (SESSION_TTL_SECONDS + 1) * 1000)}`;
    for (const cookie of [undefined, `${COOKIE_NAME}=nope.nope`, good + 'x', expired, `other=${signSession(CONFIG, NOW)}`]) {
      const res = mockRes();
      await me(req({ cookie }), res);
      expect(res.statusCode).toBe(401);
    }
  });
  it('503s when unconfigured, even with a cookie that was valid before', async () => {
    const res = mockRes();
    expect(requireAdmin(req({ cookie: good }), res, { env: () => ({ ...ENV, ADMIN_USERNAME: undefined }), now: () => NOW })).toBeNull();
    expect(res.statusCode).toBe(503);
  });
});

describe('admin sign-in attempt limit', () => {
  const delay = vi.fn(async () => {});
  const good = { username: 'test-admin', password: ENV.ADMIN_PASSWORD };
  const post = (body: unknown, ip = '203.0.113.7') =>
    ({ method: 'POST', body, headers: { host: 'edemame.vercel.app', 'x-forwarded-for': `${ip}, 10.0.0.1` }, query: {} });
  const limited = (gate: unknown, rest = vi.fn(async (path: string) =>
    new Response(JSON.stringify(path === 'rpc/admin_login_attempt' ? gate : null), { status: 200 }))) => ({
    rest,
    handler: createAdminLoginHandler({ env: () => ENV, now: () => NOW, delay, serviceConfigured: () => true, rest: rest as any }),
  });

  it('records the attempt with a hashed IP before checking the password, and clears it on success', async () => {
    const { rest, handler } = limited({ allowed: true, attempt_id: 42 });
    const res = mockRes();
    await handler(post(good), res);
    expect(res.statusCode).toBe(200);
    const [path, opts] = rest.mock.calls[0] as unknown as [string, { body: { p_ip_hash: string } }];
    expect(path).toBe('rpc/admin_login_attempt');
    expect(opts.body.p_ip_hash).toBe(callerIpHash(post(good) as any));
    expect(opts.body.p_ip_hash).not.toContain('203.0.113.7');
    expect(rest).toHaveBeenLastCalledWith('rpc/admin_login_succeeded', { method: 'POST', body: { p_attempt_id: 42 } });
  });

  it('429s past the limit, even with the right password, and sets no cookie', async () => {
    const { handler } = limited({ allowed: false, attempt_id: 43 });
    const res = mockRes();
    await handler(post(good), res);
    expect(res.statusCode).toBe(429);
    expect(res.headers['retry-after']).toBe('900');
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  it('a wrong password keeps its attempt on the count', async () => {
    const { rest, handler } = limited({ allowed: true, attempt_id: 44 });
    const res = mockRes();
    await handler(post({ username: 'test-admin', password: 'wrong-password-0123456789' }), res);
    expect(res.statusCode).toBe(401);
    expect(rest).toHaveBeenCalledTimes(1);
  });

  it('fails open when the limiter is unavailable', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { handler } = limited(null, vi.fn(async () => new Response('missing', { status: 404 })));
    const res = mockRes();
    await handler(post(good), res);
    expect(res.statusCode).toBe(200);
    errorSpy.mockRestore();
  });

  it('hashes different IPs differently', () => {
    expect(callerIpHash(post(good, '198.51.100.1') as any)).not.toBe(callerIpHash(post(good, '198.51.100.2') as any));
  });
});
