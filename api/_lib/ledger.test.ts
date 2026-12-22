import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  accountContext,
  recentAppEventCount,
  buildLedgerRow,
  clearAccountContextCache,
  DEFAULT_ACCOUNT_CONTEXT,
  recordEvent,
  sanitizeMetadata,
  type RestFn,
} from './ledger';

const USER = '11111111-1111-1111-1111-111111111111';
const FIRM = '22222222-2222-2222-2222-222222222222';

function okRest() {
  return vi.fn<RestFn>(async () => new Response(null, { status: 201 }));
}

let errorSpy: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  clearAccountContextCache();
});
afterEach(() => {
  errorSpy.mockRestore();
});

describe('sanitizeMetadata', () => {
  it('keeps only allow-listed keys for the type', () => {
    expect(sanitizeMetadata('case_opened', {
      caseId: 'c1', visaSubclass: '189', templateId: 'tpl-189',
      title: 'Smith partner visa', clientName: 'Jane Smith',
    })).toEqual({ caseId: 'c1', visaSubclass: '189', templateId: 'tpl-189' });
    expect(sanitizeMetadata('client_created', { clientId: 'x', name: 'Jane' })).toEqual({});
  });

  it('drops nested objects, arrays, long strings and non-finite numbers', () => {
    expect(sanitizeMetadata('ai_call', {
      caseId: { id: 'c1' }, attempts: Infinity, fallbackUsed: true, turns: ['a'],
    })).toEqual({ fallbackUsed: true });
    expect(sanitizeMetadata('case_closed', { caseId: 'x'.repeat(500), outcome: 'granted' })).toEqual({ outcome: 'granted' });
  });

  it('keeps app_opened.counts as known numeric keys only', () => {
    expect(sanitizeMetadata('app_opened', {
      counts: { cases_total: 4, cases_open: 2, clients_total: 'three', files_total: 9, secret: 1, nested: { a: 1 } },
      other: 1,
    })).toEqual({ counts: { cases_total: 4, cases_open: 2, files_total: 9 } });
    expect(sanitizeMetadata('app_opened', { counts: 'lots' })).toEqual({});
  });
});

describe('buildLedgerRow', () => {
  it('rejects an unknown type', () => {
    expect(buildLedgerRow({ type: 'tab_switched', userId: USER, storageMode: 'cloud' })).toBeNull();
  });

  it('generates an event_id when missing and keeps a given one', () => {
    const generated = buildLedgerRow({ type: 'client_created', userId: USER, storageMode: 'local' });
    expect(generated?.event_id).toMatch(/^[0-9a-f-]{36}$/);
    const given = buildLedgerRow({ type: 'client_created', userId: USER, storageMode: 'local', eventId: 'evt-1' });
    expect(given?.event_id).toBe('evt-1');
  });

  it('never stores a firm in local mode, and AI columns only on ai_call', () => {
    const row = buildLedgerRow({
      type: 'case_opened', userId: USER, storageMode: 'local', firmId: FIRM, model: 'gemini-3.8-flash', inputTokens: 5,
    });
    expect(row?.firm_id).toBeNull();
    expect(row?.model).toBeNull();
    expect(row?.input_tokens).toBeNull();
  });
});

describe('recordEvent', () => {
  it('inserts with ignore-duplicates and the stripped row', async () => {
    const rest = okRest();
    const ok = await recordEvent({
      type: 'ai_call', userId: USER, storageMode: 'cloud', firmId: FIRM, eventId: 'evt-42',
      feature: 'eligibility', model: 'gemini-3.8-flash', inputTokens: 100, cachedTokens: 0, outputTokens: 20,
      thinkingTokens: null, costUsd: 0.0001, pricingVersion: 'v1', ok: true,
      metadata: { caseId: 'c1', prompt: 'my client Jane Smith…' },
    }, { rest });

    expect(ok).toBe(true);
    expect(rest).toHaveBeenCalledTimes(1);
    const [path, opts] = rest.mock.calls[0];
    expect(path).toContain('platform_events');
    expect(opts?.method).toBe('POST');
    expect(opts?.headers?.Prefer).toContain('resolution=ignore-duplicates');
    const body = opts?.body as Record<string, unknown>;
    expect(body.event_id).toBe('evt-42');
    expect(body.firm_id).toBe(FIRM);
    expect(body.feature).toBe('eligibility');
    expect(body.thinking_tokens).toBeNull();
    expect(body.metadata).toEqual({ caseId: 'c1' });
  });

  it('does not call the network for an unknown type', async () => {
    const rest = okRest();
    expect(await recordEvent({ type: 'nope', userId: USER, storageMode: 'cloud' }, { rest })).toBe(false);
    expect(rest).not.toHaveBeenCalled();
  });

  it('never throws when the insert fails or the transport throws', async () => {
    const failing = vi.fn<RestFn>(async () => new Response('boom', { status: 500 }));
    await expect(recordEvent({ type: 'client_created', userId: USER, storageMode: 'local' }, { rest: failing }))
      .resolves.toBe(false);

    const throwing = vi.fn<RestFn>(async () => { throw new Error('SUPABASE_SERVICE_ROLE_KEY is not configured'); });
    await expect(recordEvent({ type: 'client_created', userId: USER, storageMode: 'local' }, { rest: throwing }))
      .resolves.toBe(false);
    expect(errorSpy).toHaveBeenCalled();
  });
});

describe('accountContext', () => {
  it('reads storage mode and firm, and caches per user', async () => {
    const rest = vi.fn<RestFn>(async () =>
      new Response(JSON.stringify([{ storage_mode: 'cloud', current_firm_id: FIRM }]), { status: 200 }));
    expect(await accountContext(USER, { rest })).toEqual({ storageMode: 'cloud', firmId: FIRM, trackingOptOut: false });
    expect(await accountContext(USER, { rest })).toEqual({ storageMode: 'cloud', firmId: FIRM, trackingOptOut: false });
    // The profile, then whether they're an active member of that firm.
    expect(rest).toHaveBeenCalledTimes(2);
    expect(rest.mock.calls[1][0]).toContain(`firm_members?firm_id=eq.${FIRM}&user_id=eq.${USER}&status=eq.active`);
  });

  it("doesn't count usage toward a firm they aren't an active member of", async () => {
    const rest = vi.fn<RestFn>()
      .mockResolvedValueOnce(new Response(JSON.stringify([{ storage_mode: 'cloud', current_firm_id: FIRM }]), { status: 200 }))
      .mockResolvedValueOnce(new Response('[]', { status: 200 }));
    expect(await accountContext(USER, { rest })).toEqual({ storageMode: 'cloud', firmId: null, trackingOptOut: false });
  });

  it('fresh skips the cache, so an opt-out applies straight away', async () => {
    const rest = vi.fn<RestFn>()
      .mockResolvedValueOnce(new Response(JSON.stringify([{ storage_mode: 'cloud', current_firm_id: FIRM }]), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify([{ user_id: USER }]), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify([{ storage_mode: 'cloud', current_firm_id: FIRM, usage_tracking_opt_out: true }]), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify([{ user_id: USER }]), { status: 200 }));
    expect((await accountContext(USER, { rest })).trackingOptOut).toBe(false);
    expect((await accountContext(USER, { rest }, { fresh: true })).trackingOptOut).toBe(true);
    // ...and refreshes the cache for everyone else.
    expect((await accountContext(USER, { rest })).trackingOptOut).toBe(true);
    expect(rest).toHaveBeenCalledTimes(4);
  });

  it('defaults to local with no firm when there is no profile row', async () => {
    const rest = vi.fn<RestFn>(async () => new Response('[]', { status: 200 }));
    expect(await accountContext(USER, { rest })).toEqual(DEFAULT_ACCOUNT_CONTEXT);
  });

  it('ignores a firm id in local mode', async () => {
    const rest = vi.fn<RestFn>(async () =>
      new Response(JSON.stringify([{ storage_mode: 'local', current_firm_id: FIRM }]), { status: 200 }));
    expect(await accountContext(USER, { rest })).toEqual({ storageMode: 'local', firmId: null, trackingOptOut: false });
  });

  it('never throws, and does not cache a failed lookup', async () => {
    const throwing = vi.fn<RestFn>(async () => { throw new Error('network'); });
    expect(await accountContext(USER, { rest: throwing })).toEqual(DEFAULT_ACCOUNT_CONTEXT);
    const rest = vi.fn<RestFn>(async () =>
      new Response(JSON.stringify([{ storage_mode: 'cloud', current_firm_id: FIRM }]), { status: 200 }));
    expect(await accountContext(USER, { rest })).toEqual({ storageMode: 'cloud', firmId: FIRM, trackingOptOut: false });
  });
});

describe('recentAppEventCount', () => {
  const NOW_MS = Date.parse('2026-12-07T10:00:00Z');
  it('counts app events from the last 24 hours with a HEAD request', async () => {
    const rest = vi.fn<RestFn>(async () => new Response(null, { status: 206, headers: { 'content-range': '0-0/57' } }));
    expect(await recentAppEventCount(USER, NOW_MS, { rest })).toBe(57);
    const [path, opts] = rest.mock.calls[0];
    expect(path).toContain(`user_id=eq.${USER}`);
    expect(path).toContain('type=neq.ai_call');
    expect(path).toContain(encodeURIComponent('2026-12-06T10:00:00.000Z'));
    expect(opts).toMatchObject({ method: 'HEAD', headers: { Prefer: 'count=exact' } });
  });

  it('returns null when the count cannot be read', async () => {
    expect(await recentAppEventCount(USER, NOW_MS, { rest: vi.fn<RestFn>(async () => new Response('x', { status: 500 })) })).toBeNull();
    expect(await recentAppEventCount(USER, NOW_MS, { rest: vi.fn<RestFn>(async () => { throw new Error('down'); }) })).toBeNull();
  });
});
