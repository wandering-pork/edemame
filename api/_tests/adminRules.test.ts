// Tests for api/_lib/admin/rules.ts, the one admin endpoint that writes. Goes through the real dispatcher.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COOKIE_NAME, readAdminConfig, signSession, type AdminConfig } from '../_lib/adminAuth';
import type { RestFn } from '../_lib/adminReports';
import { createAdminRouter } from '../_lib/admin/router';
import { missingToPublish, parseRule } from '../_lib/admin/rules';

// Test-only fixture values, not real credentials.
const ENV = { ADMIN_USERNAME: 'test-admin', ADMIN_PASSWORD: 'test-password-0123456789', ADMIN_SESSION_SECRET: 'test-session-secret' };
const NOW = Date.parse('2026-12-22T10:00:00Z');
const COOKIE = `${COOKIE_NAME}=${signSession(readAdminConfig(ENV) as AdminConfig, NOW)}`;
const ID = '11111111-2222-4333-8444-555555555555';
const RULE = {
  title: ' Funds go up ', summary: 's', kind: 'evidence', subclasses: ['500', '500'], jurisdiction: 'AU', effective_on: '2027-02-01',
  applies_to: 'new_applications', source_name: 'Home Affairs', source_url: 'https://example.gov.au/x', quote: 'q', task_title: 'Check funds', task_description: '',
};

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
async function call(rest: RestFn, body: unknown, { cookie = COOKIE as string | null, method = 'POST' } = {}) {
  const res: any = { statusCode: 0, body: undefined };
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (data: unknown) => { res.body = data; return res; };
  res.setHeader = () => res;
  const req: any = { method, headers: { host: 'x', ...(cookie ? { cookie } : {}) }, query: { action: 'rules' }, body };
  await createAdminRouter({ env: () => ENV, now: () => NOW, rest, serviceConfigured: () => true })(req, res);
  return res;
}

let spy: ReturnType<typeof vi.spyOn>;
beforeEach(() => { spy = vi.spyOn(console, 'error').mockImplementation(() => {}); });
afterEach(() => spy.mockRestore());

describe('/api/admin/rules', () => {
  it('needs an admin session for reading and writing', async () => {
    const rest = vi.fn<RestFn>(async () => json([]));
    for (const method of ['GET', 'POST']) expect((await call(rest, { action: 'save', rule: RULE }, { cookie: null, method })).statusCode).toBe(401);
    expect(rest).not.toHaveBeenCalled();
  });

  it('refuses other methods', async () => {
    expect((await call(vi.fn<RestFn>(), {}, { method: 'DELETE' })).statusCode).toBe(405);
  });

  it('saves a new draft with only known columns, never a status', async () => {
    const rest = vi.fn<RestFn>(async () => json([{ id: ID }]));
    const res = await call(rest, { action: 'save', rule: { ...RULE, status: 'published', checked_by: 'x' } });
    expect(res.statusCode).toBe(200);
    const [path, opts] = rest.mock.calls[0];
    expect(path).toBe('rule_changes');
    expect(opts?.body).toMatchObject({ title: 'Funds go up', subclasses: ['500'], task_description: null });
    expect(opts?.body).not.toHaveProperty('status');
    expect(opts?.body).not.toHaveProperty('checked_by');
  });

  it('only edits drafts', async () => {
    const rest = vi.fn<RestFn>(async () => json([]));
    expect((await call(rest, { action: 'save', id: ID, rule: RULE })).statusCode).toBe(409);
    expect(rest.mock.calls[0][0]).toBe(`rule_changes?id=eq.${ID}&status=eq.draft`);
  });

  it('publishes only a complete draft, with the name of who checked it', async () => {
    const rest = vi.fn<RestFn>(async () => json([{ ...RULE, id: ID, updated_at: '2026-12-22T09:00:00+00:00' }]));
    expect((await call(rest, { action: 'publish', id: ID, checkedBy: ' ' })).statusCode).toBe(400);
    expect(rest).not.toHaveBeenCalled();
    expect((await call(rest, { action: 'publish', id: ID, checkedBy: 'Ana' })).statusCode).toBe(200);
    const [path, opts] = rest.mock.calls[1];
    expect(path).toContain('status=eq.draft&updated_at=eq.2026-12-22T09%3A00%3A00%2B00%3A00');
    expect(opts?.body).toMatchObject({ status: 'published', checked_by: 'Ana' });

    const incomplete = vi.fn<RestFn>(async () => json([{ ...RULE, quote: ' ' }]));
    const res = await call(incomplete, { action: 'publish', id: ID, checkedBy: 'Ana' });
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toContain('a quote from the source');
    expect(incomplete).toHaveBeenCalledTimes(1);
  });

  it('withdraws published rules and deletes only drafts', async () => {
    const rest = vi.fn<RestFn>(async () => json([{ id: ID }]));
    await call(rest, { action: 'withdraw', id: ID });
    await call(rest, { action: 'delete', id: ID });
    expect(rest.mock.calls.map(([p, o]) => [p, o?.method])).toEqual([
      [`rule_changes?id=eq.${ID}&status=eq.published`, 'PATCH'],
      [`rule_changes?id=eq.${ID}&status=eq.draft`, 'DELETE'],
    ]);
  });

  it('rejects a bad id or unknown action without touching the database', async () => {
    const rest = vi.fn<RestFn>();
    expect((await call(rest, { action: 'delete', id: 'x&status=eq.published' })).statusCode).toBe(400);
    expect((await call(rest, { action: 'delete' })).statusCode).toBe(400);
    expect((await call(rest, { action: 'nope', id: ID })).statusCode).toBe(400);
    expect(rest).not.toHaveBeenCalled();
  });

  it('says so when the table is missing', async () => {
    const res = await call(vi.fn<RestFn>(async () => json({ code: 'PGRST205' }, 404)), undefined, { method: 'GET' });
    expect(res.statusCode).toBe(503);
    expect(res.body.code).toBe('not_migrated');
  });
});

describe('parseRule', () => {
  it('rejects unsafe or impossible values', () => {
    for (const bad of [{ title: ' ' }, { source_url: 'javascript:alert(1)' }, { source_url: 'http://x.au' }, { kind: 'x' }, { effective_on: '2027-02-30' }, { subclasses: ['500);'] }, { subclasses: [] }]) {
      expect(parseRule({ ...RULE, ...bad }).ok).toBe(false);
    }
  });
  it('lets a draft be saved half-finished', () => {
    const parsed = parseRule({ title: 'x', kind: 'other', applies_to: 'unknown', jurisdiction: 'AU' });
    expect(parsed.ok && missingToPublish(parsed.row)).toHaveLength(4);
  });
});
