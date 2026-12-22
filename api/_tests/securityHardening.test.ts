// The pre-release security PR: signed issue drafts, invite link origin, two-step sign-in on the
// API, individual admin sign-ins, passport upload checks and ledger membership.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COOKIE_NAME, SESSION_TTL_SECONDS, readAdminConfig, signSession, verifySession, type AdminConfig } from '../_lib/adminAuth';
import { createAdminRouter } from '../_lib/admin/router';
import { requestOrigin } from '../_lib/firms';
import { DRAFT_TTL_MS, MAX_ISSUE_BODY, MAX_ISSUE_TITLE, cleanIssueText, signIssueDraft, verifyIssueDraft } from '../_lib/issueDraft';

const NOW = Date.parse('2026-12-22T10:00:00Z');

function mockRes() {
  const res: any = { statusCode: 0, body: undefined, headers: {} as Record<string, string> };
  res.status = (c: number) => { res.statusCode = c; return res; };
  res.json = (d: unknown) => { res.body = d; return res; };
  res.setHeader = (n: string, v: string) => { res.headers[n.toLowerCase()] = v; return res; };
  return res;
}

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe('issue drafts', () => {
  beforeEach(() => vi.stubEnv('GITHUB_ISSUES_TOKEN', 'test-token'));
  const draft = { title: 'Potential defect: x', body: 'Steps to see it' };

  it('accepts only the same text, for the same person, within a day', () => {
    const s = signIssueDraft('u1', draft, NOW);
    expect(verifyIssueDraft('u1', s, NOW)).toBe(true);
    expect(verifyIssueDraft('u1', s, NOW + DRAFT_TTL_MS)).toBe(false);
    expect(verifyIssueDraft('u2', s, NOW)).toBe(false);
    expect(verifyIssueDraft('u1', { ...s, body: 'spam' }, NOW)).toBe(false);
    expect(verifyIssueDraft('u1', { ...s, title: 'spam' }, NOW)).toBe(false);
    expect(verifyIssueDraft('u1', { ...s, expiresAt: s.expiresAt! + 1 }, NOW)).toBe(false);
    expect(verifyIssueDraft('u1', draft, NOW)).toBe(false);
  });

  it('removes mentions and outside links, keeps GitHub ones, and caps the length', () => {
    expect(cleanIssueText('Ask @octocat about [this](https://evil.example/x) and www.evil.example'))
      .toBe('Ask octocat about this and [link removed]');
    expect(cleanIssueText('See https://github.com/wandering-pork/edemame/issues/4 or [#4](https://github.com/a/b)'))
      .toBe('See https://github.com/wandering-pork/edemame/issues/4 or [#4](https://github.com/a/b)');
    expect(cleanIssueText('https://github.com.evil.example/x')).toBe('[link removed]');
    const long = signIssueDraft('u1', { title: 'a'.repeat(999), body: 'b'.repeat(9999) }, NOW);
    expect([long.title.length, long.body.length]).toEqual([MAX_ISSUE_TITLE, MAX_ISSUE_BODY]);
  });
});

describe('invite link origin', () => {
  const env = { VERCEL_ENV: 'preview', VERCEL_URL: 'edemame-abc.vercel.app' };
  it('uses our own addresses and ignores a forged one', () => {
    expect(requestOrigin({ origin: 'https://edemame-abc.vercel.app' }, env)).toBe('https://edemame-abc.vercel.app');
    expect(requestOrigin({ origin: 'https://evil.example', host: 'evil.example' }, env)).toBe('https://edemame.vercel.app');
    expect(requestOrigin({ origin: 'https://evil.example' }, { ...env, APP_URL: 'https://app.example/' })).toBe('https://app.example');
    expect(requestOrigin({ origin: 'http://localhost:3000' }, env)).toBe('https://edemame.vercel.app');
    expect(requestOrigin({ origin: 'http://localhost:3000' }, {})).toBe('http://localhost:3000');
  });
});

describe('two-step sign-in on the API', () => {
  const token = (aal: string) => `h.${Buffer.from(JSON.stringify({ aal })).toString('base64url')}.s`;
  const verify = async (aal: string, factors: unknown[]) => {
    vi.resetModules();
    vi.stubEnv('VITE_SUPABASE_URL', 'https://x.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ id: 'u1', email: 'a@b.test', factors }), { status: 200 })));
    const { verifySupabaseUser } = await import('../_lib/auth');
    return verifySupabaseUser({ authorization: `Bearer ${token(aal)}` });
  };
  it('refuses a password-only session once an authenticator app is set up', async () => {
    expect(await verify('aal1', [{ status: 'verified' }])).toBeNull();
    expect(await verify('aal2', [{ status: 'verified' }])).toMatchObject({ userId: 'u1', aal: 'aal2' });
    expect(await verify('aal1', [])).toMatchObject({ userId: 'u1' });
    expect(await verify('aal1', [{ status: 'unverified' }])).toMatchObject({ userId: 'u1' });
  });
});

describe('individual admin sign-ins', () => {
  const ENV = { ADMIN_SESSION_SECRET: 'secret', ADMIN_EMAILS: 'Ana@edamame.test, ben@edamame.test', ADMIN_USERNAME: 'shared', ADMIN_PASSWORD: 'test-password-0123456789' };
  const CONFIG = readAdminConfig(ENV) as AdminConfig;
  const user = (over = {}) => ({ userId: 'u1', accessToken: 't', email: 'ana@edamame.test', fullName: 'Ana', emailConfirmed: true, aal: 'aal2', ...over });

  const run = async (action: string, opts: { who?: unknown; body?: unknown; cookie?: string; method?: string; query?: object } = {}) => {
    const rest = vi.fn(async (_path: string, _opts?: any) => new Response('[]', { status: 200 }));
    const res = mockRes();
    await createAdminRouter({ env: () => ENV, now: () => NOW, delay: async () => {}, rest: rest as any, serviceConfigured: () => true, verifyUser: async () => (opts.who ?? null) as any })(
      { method: opts.method ?? 'POST', body: opts.body, headers: { host: 'edemame.vercel.app', cookie: opts.cookie }, query: { ...opts.query, action } } as any, res);
    return { res, audit: rest.mock.calls.filter(([p]) => p === 'admin_audit_log').map(([, o]) => o.body) };
  };

  it('lets in a listed, confirmed person who used a code, and records it', async () => {
    const { res, audit } = await run('login', { who: user() });
    expect(res.statusCode).toBe(200);
    expect(res.headers['set-cookie']).toContain('HttpOnly');
    expect(audit).toEqual([{ admin_email: 'ana@edamame.test', action: 'login' }]);
  });

  it('refuses everyone else, including the old shared login', async () => {
    for (const [who, status] of [[null, 401], [user({ email: 'eve@x.test' }), 403], [user({ emailConfirmed: false }), 403], [user({ aal: 'aal1' }), 403]] as const) {
      const { res } = await run('login', { who, body: { username: 'shared', password: ENV.ADMIN_PASSWORD } });
      expect(res.statusCode).toBe(status);
      expect(res.headers['set-cookie']).toBeUndefined();
    }
  });

  it('ends a session when the person leaves the list, and rejects shared-login cookies', () => {
    const token = signSession(CONFIG, NOW, 'ana@edamame.test');
    expect(verifySession(CONFIG, token, NOW)).toBe(true);
    expect(verifySession(CONFIG, token, NOW + SESSION_TTL_SECONDS * 1000)).toBe(false);
    expect(verifySession({ ...CONFIG, emails: ['ben@edamame.test'] }, token, NOW)).toBe(false);
    expect(verifySession(CONFIG, signSession(CONFIG, NOW), NOW)).toBe(false);
    const shared = readAdminConfig({ ...ENV, ADMIN_EMAILS: '' }) as AdminConfig;
    expect(verifySession(CONFIG, signSession(shared, NOW), NOW)).toBe(false);
  });

  it('stays closed when the list has no usable address', () => {
    expect(readAdminConfig({ ...ENV, ADMIN_EMAILS: 'nobody' })).toBeNull();
  });

  it('records who opened an account and who changed a rule', async () => {
    const cookie = `${COOKIE_NAME}=${signSession(CONFIG, NOW, 'ana@edamame.test')}`;
    expect((await run('account', { method: 'GET', cookie, query: { kind: 'firm', id: 'f1' } })).audit)
      .toEqual([{ admin_email: 'ana@edamame.test', action: 'view account', target: 'firm:f1' }]);
    expect((await run('rules', { cookie, body: { action: 'publish', id: 'r1' } })).audit)
      .toEqual([{ admin_email: 'ana@edamame.test', action: 'change rules', target: 'publish:r1' }]);
    expect((await run('overview', { method: 'GET', cookie })).audit).toEqual([]);
    const me = await run('me', { method: 'GET', cookie });
    expect(me.res.body).toEqual({ signedIn: true, email: 'ana@edamame.test' });
    expect((await run('me', { method: 'GET' })).res.body).toEqual({ error: 'Not signed in', code: 'individual_login' });
  });
});
