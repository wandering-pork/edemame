import { describe, expect, it } from 'vitest';
import { RECORDED_EVENTS } from './privacyPolicy';
import { LEDGER_EVENT_TYPES } from '../../api/_lib/ledger';

describe('privacy policy', () => {
  it('describes every kind of usage record the server keeps, and nothing else', () => {
    expect(RECORDED_EVENTS.map((e) => e.type).sort()).toEqual([...LEDGER_EVENT_TYPES].sort());
  });
});
