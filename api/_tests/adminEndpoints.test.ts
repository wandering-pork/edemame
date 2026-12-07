// Tests for the admin report endpoints (api/admin/*.ts) and api/_lib/adminReports.ts.
// Lives in api/_tests/ because Vercel deploys every .ts file under api/admin/ as a function.
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { COOKIE_NAME, readAdminConfig, signSession, type AdminConfig } from '../_lib/adminAuth';
import { csvField, parseAccountRef, parseMonth, parseRange, toCsv, type RestFn } from '../_lib/adminReports';
import { createAdminOverviewHandler } from '../admin/overview';
import { createAdminAccountsHandler, ACCOUNT_CSV_COLUMNS } from '../admin/accounts';
import { createAdminAccountHandler } from '../admin/account';
import { createAdminAiCostsHandler } from '../admin/ai-costs';
import { createAdminAlertsHandler } from '../admin/alerts';

// Test-only fixture values, not real credentials.
const ENV = {
  ADMIN_USERNAME: 'test-admin',
  ADMIN_PASSWORD: 'test-password-0123456789',
  ADMIN_SESSION_SECRET: 'test-session-secret',
};
const CONFIG = readAdminConfig(ENV) as AdminConfig;
const NOW = Date.parse('2026-12-07T10:00:00Z');
const GOOD_COOKIE = `${COOKIE_NAME}=${signSession(CONFIG, NOW)}`;
const FIRM_ID = '11111111-2222-4333-8444-555555555555';

function mockRes() {
  const res: any = { statusCode: 0, body: undefined, headers: {} as Record<string, string> };
  res.status = vi.fn((code: number) => { res.statusCode = code; return res; });
  res.json = vi.fn((data: unknown) => { res.body = data; return res; });
  res.send = vi.fn((data: string) => { res.body = data; return res; });
  res.setHeader = vi.fn((name: string, value: string) => { res.headers[name.toLowerCase()] = value; return res; });
  return res;
}

function req(query: Record<string, string> = {}, cookie: string | null = GOOD_COOKIE, method = 'GET'): any {
  const headers: Record<string, string> = { host: 'edemame.vercel.app' };
  if (cookie !== null) headers.cookie = cookie;
  return { method, headers, query };
}

const okJson = (data: unknown) => vi.fn<RestFn>(async () => new Response(JSON.stringify(data), { status: 200 }));

function deps(rest: RestFn) {
  return { env: () => ENV, now: () => NOW, rest, serviceConfigured: () => true };
}

let errorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => { errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => { errorSpy.mockRestore(); });

const ENDPOINTS = {
  overview: { make: createAdminOverviewHandler, query: {} },
  accounts: { make: createAdminAccountsHandler, query: {} },
  account: { make: createAdminAccountHandler, query: { kind: 'firm', id: FIRM_ID } },
  'ai-costs': { make: createAdminAiCostsHandler, query: {} },
  alerts: { make: createAdminAlertsHandler, query: {} },
} as const;

describe.each(Object.entries(ENDPOINTS))('GET /api/admin/%s', (_name, { make, query }) => {
  it('401s without a cookie and never calls the database', async () => {
    const rest = okJson({});
    const res = mockRes();
    await make(deps(rest))(req(query, null), res);
    expect(res.statusCode).toBe(401);
    expect(rest).not.toHaveBeenCalled();
  });

  it('401s with a tampered or expired cookie', async () => {
    const expired = `${COOKIE_NAME}=${signSession(CONFIG, NOW - 9 * 3600 * 1000)}`;
    for (const cookie of [`${COOKIE_NAME}=forged.token`, expired]) {
      const rest = okJson({});
      const res = mockRes();
      await make(deps(rest))(req(query, cookie), res);
      expect(res.statusCode).toBe(401);
      expect(rest).not.toHaveBeenCalled();
    }
  });

  it('503s when the console is not configured', async () => {
    const rest = okJson({});
    const res = mockRes();
    await make({ ...deps(rest), env: () => ({ ...ENV, ADMIN_PASSWORD: 'too-short' }) })(req(query), res);
    expect(res.statusCode).toBe(503);
    expect(rest).not.toHaveBeenCalled();
  });

  it('405s on POST', async () => {
    const rest = okJson({});
    const res = mockRes();
    await make(deps(rest))(req(query, GOOD_COOKIE, 'POST'), res);
    expect(res.statusCode).toBe(405);
    expect(rest).not.toHaveBeenCalled();
  });

  it('turns a missing report function into a clear 503 not_migrated error', async () => {
    const rest = vi.fn<RestFn>(async () => new Response(JSON.stringify({ code: 'PGRST202', message: 'Could not find the function' }), { status: 404 }));
    const res = mockRes();
    await make(deps(rest))(req(query), res);
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('not_migrated');
    expect(res.body.error).toContain('20261208000000_admin_reports.sql');
  });

  it('503s when the service role is not configured', async () => {
    const rest = okJson({});
    const res = mockRes();
    await make({ ...deps(rest), serviceConfigured: () => false })(req(query), res);
    expect(res.statusCode).toBe(503);
    expect(rest).not.toHaveBeenCalled();
  });

  it('sets no-store and noindex headers', async () => {
    const res = mockRes();
    await make(deps(okJson([])))(req(query), res);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-robots-tag']).toContain('noindex');
  });
});

describe('report RPC arguments', () => {
  it('overview passes the month (default: current UTC month)', async () => {
    const rest = okJson({ mau: 3 });
    const res = mockRes();
    await createAdminOverviewHandler(deps(rest))(req(), res);
    expect(rest).toHaveBeenCalledWith('rpc/admin_overview', { method: 'POST', body: { p_month: '2026-12-01' } });
    expect(res.body).toEqual({ data: { mau: 3 } });

    const res2 = mockRes();
    await createAdminOverviewHandler(deps(rest))(req({ month: '2026-11' }), res2);
    expect(rest).toHaveBeenLastCalledWith('rpc/admin_overview', { method: 'POST', body: { p_month: '2026-11-01' } });
  });

  it('overview 400s on a bad month', async () => {
    const rest = okJson({});
    for (const month of ['2026-13', '26-11', '2026-11-01', 'abc', '1999-01']) {
      const res = mockRes();
      await createAdminOverviewHandler(deps(rest))(req({ month }), res);
      expect(res.statusCode).toBe(400);
    }
    expect(rest).not.toHaveBeenCalled();
  });

  it('account validates kind and id, and 404s when the function returns null', async () => {
    for (const query of [{ kind: 'admin', id: FIRM_ID }, { kind: 'firm', id: 'not-a-uuid' }, { kind: 'firm' }, {}]) {
      const rest = okJson({});
      const res = mockRes();
      await createAdminAccountHandler(deps(rest))(req(query as Record<string, string>), res);
      expect(res.statusCode).toBe(400);
      expect(rest).not.toHaveBeenCalled();
    }
    const rest = okJson(null);
    const res = mockRes();
    await createAdminAccountHandler(deps(rest))(req({ kind: 'user', id: FIRM_ID.toUpperCase() }), res);
    expect(rest).toHaveBeenCalledWith('rpc/admin_account_detail', { method: 'POST', body: { p_kind: 'user', p_id: FIRM_ID } });
    expect(res.statusCode).toBe(404);
  });

  it('ai-costs defaults to the last 30 days and validates the range', async () => {
    const rest = okJson({ daily: [] });
    const res = mockRes();
    await createAdminAiCostsHandler(deps(rest))(req(), res);
    expect(rest).toHaveBeenCalledWith('rpc/admin_ai_costs', { method: 'POST', body: { p_from: '2026-11-08', p_to: '2026-12-07' } });
    for (const query of [{ from: '2026-12-08', to: '2026-12-01' }, { from: '2026-02-30' }, { from: '2024-01-01', to: '2026-01-01' }, { to: 'yesterday' }]) {
      const r = okJson({});
      const res2 = mockRes();
      await createAdminAiCostsHandler(deps(r))(req(query as Record<string, string>), res2);
      expect(res2.statusCode).toBe(400);
      expect(r).not.toHaveBeenCalled();
    }
  });

  it('alerts calls admin_alerts with no arguments', async () => {
    const rest = okJson([]);
    const res = mockRes();
    await createAdminAlertsHandler(deps(rest))(req(), res);
    expect(rest).toHaveBeenCalledWith('rpc/admin_alerts', { method: 'POST', body: {} });
    expect(res.body).toEqual({ data: [] });
  });

  it('passes other database errors through as 502', async () => {
    const rest = vi.fn<RestFn>(async () => new Response(JSON.stringify({ code: '22023', message: 'Invalid date range' }), { status: 400 }));
    const res = mockRes();
    await createAdminAlertsHandler(deps(rest))(req(), res);
    expect(res.statusCode).toBe(502);
    expect(res.body.detail).toBe('Invalid date range');
  });
});

describe('accounts CSV export', () => {
  const rows = [
    { account_kind: 'firm', account_id: FIRM_ID, firm_name: 'Smith, Jones & "Co"', storage_mode: 'cloud', members: 3, cases_opened: 2, active_users: 2, ai_calls: 10, ai_failures: 1, ai_cost_usd: 0.25, ai_calls_unpriced: 0, last_active: '2026-12-07T09:00:00+00:00' },
    { account_kind: 'user', account_id: FIRM_ID, firm_name: null, storage_mode: 'local', members: null, cases_opened: 0, active_users: 1, ai_calls: 0, ai_failures: 0, ai_cost_usd: 0, ai_calls_unpriced: 0, last_active: null },
  ];

  it('returns a CSV attachment with escaped fields', async () => {
    const rest = okJson(rows);
    const res = mockRes();
    await createAdminAccountsHandler(deps(rest))(req({ format: 'csv', month: '2026-12' }), res);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toContain('edamame-accounts-2026-12.csv');
    const lines = (res.body as string).trimEnd().split('\r\n');
    expect(lines[0]).toBe(ACCOUNT_CSV_COLUMNS.join(','));
    expect(lines[1]).toContain('"Smith, Jones & ""Co"""');
    expect(lines[2]).toBe(`user,${FIRM_ID},,local,,0,1,0,0,0,0,`);
  });

  it('400s on an unknown format', async () => {
    const res = mockRes();
    await createAdminAccountsHandler(deps(okJson(rows)))(req({ format: 'xml' }), res);
    expect(res.statusCode).toBe(400);
  });

  it('JSON is the default', async () => {
    const res = mockRes();
    await createAdminAccountsHandler(deps(okJson(rows)))(req(), res);
    expect(res.body).toEqual({ data: rows });
  });
});

describe('csvField / toCsv', () => {
  it('quotes commas, quotes and newlines', () => {
    expect(csvField('plain')).toBe('plain');
    expect(csvField('a,b')).toBe('"a,b"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField('line1\nline2')).toBe('"line1\nline2"');
    expect(csvField('cr\r')).toBe('"cr\r"');
  });
  it('neutralises spreadsheet formulas in strings but not numbers', () => {
    expect(csvField('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`);
    expect(csvField('+1')).toBe("'+1");
    expect(csvField('-1')).toBe("'-1");
    expect(csvField('@sum')).toBe("'@sum");
    expect(csvField(-1.5)).toBe('-1.5');
  });
  it('writes empty for null/undefined/non-finite', () => {
    expect(csvField(null)).toBe('');
    expect(csvField(undefined)).toBe('');
    expect(csvField(Number.NaN)).toBe('');
    expect(csvField(true)).toBe('true');
  });
  it('builds a CRLF document', () => {
    expect(toCsv(['a', 'b'], [{ a: 1, b: 'x' }])).toBe('a,b\r\n1,x\r\n');
  });
});

describe('param parsers', () => {
  it('parseMonth', () => {
    expect(parseMonth(undefined, NOW)).toEqual({ ok: true, value: '2026-12-01' });
    expect(parseMonth('2026-01', NOW)).toEqual({ ok: true, value: '2026-01-01' });
    expect(parseMonth('2026-00', NOW).ok).toBe(false);
  });
  it('parseRange', () => {
    expect(parseRange('2026-12-01', '2026-12-07', NOW)).toEqual({ ok: true, value: { from: '2026-12-01', to: '2026-12-07' } });
    expect(parseRange('2025-12-07', '2026-12-07', NOW).ok).toBe(true); // 365 days
    expect(parseRange('2025-12-05', '2026-12-07', NOW).ok).toBe(false); // 367 days
  });
  it('parseAccountRef', () => {
    expect(parseAccountRef('firm', FIRM_ID)).toEqual({ ok: true, value: { kind: 'firm', id: FIRM_ID } });
    expect(parseAccountRef('firm', `${FIRM_ID}x`).ok).toBe(false);
    expect(parseAccountRef("firm' or 1=1", FIRM_ID).ok).toBe(false);
  });
});
