import { describe, expect, it } from 'vitest';
import { EDIE_PAGES, PAGE_MODULES } from '../../api/_lib/userManual';
import { MAX_HISTORY_MESSAGES, MAX_MESSAGE_CHARS, MESSAGE_TOO_LONG_ERROR } from '../../api/_lib/edieInput';
import { EDIE_SKILL_PROMPTS as SERVER_SKILL_PROMPTS } from '../../api/_lib/edieScope';
import {
  EDIE_SKILL_PROMPTS,
  EDIE_MAX_HISTORY_MESSAGES,
  EDIE_MAX_MESSAGE_CHARS,
  EDIE_MESSAGE_TOO_LONG,
  ediePageForPath,
  firstNameOf,
  type EdiePage,
} from './ediePage';

describe('ediePageForPath', () => {
  it.each([
    ['/dashboard', 'dashboard'],
    ['/cases', 'case-manager'],
    ['/cases/abc-123', 'case-details'],
    ['/clients', 'clients'],
    ['/team', 'team'],
    ['/team-members', 'team'],
    ['/visa-advisor', 'visa-advisor'],
    ['/rule-updates', 'rule-updates'],
    ['/templates', 'work-plans'],
    ['/configuration', 'configuration'],
    ['/settings', 'settings'],
    ['/somewhere-else', undefined],
    ['/', undefined],
  ])('%s -> %s', (path, page) => {
    expect(ediePageForPath(path)).toBe(page);
  });

  it('only ever names pages the server knows', () => {
    const paths = ['/dashboard', '/cases', '/cases/x', '/clients', '/team', '/team-members', '/visa-advisor', '/templates', '/configuration', '/settings'];
    for (const p of paths) expect(EDIE_PAGES).toContain(ediePageForPath(p));
  });

  it('has the same page list as the server', () => {
    const client: Record<EdiePage, true> = {
      dashboard: true, 'case-manager': true, 'case-details': true, clients: true, team: true,
      'visa-advisor': true, 'rule-updates': true, 'work-plans': true, configuration: true, search: true, settings: true,
    };
    expect(Object.keys(client).sort()).toEqual([...EDIE_PAGES].sort());
    expect(Object.keys(PAGE_MODULES).sort()).toEqual([...EDIE_PAGES].sort());
  });
});

describe('skills (E3)', () => {
  it("are the server's allow-list, word for word, so the topic check recognises them", () => {
    expect(EDIE_SKILL_PROMPTS).toEqual(SERVER_SKILL_PROMPTS);
  });
});

describe('limits', () => {
  it('match the server', () => {
    expect(EDIE_MAX_MESSAGE_CHARS).toBe(MAX_MESSAGE_CHARS);
    expect(EDIE_MAX_HISTORY_MESSAGES).toBe(MAX_HISTORY_MESSAGES);
    expect(EDIE_MESSAGE_TOO_LONG).toBe(MESSAGE_TOO_LONG_ERROR);
  });
});

describe('firstNameOf', () => {
  it('keeps only the first word', () => {
    expect(firstNameOf('  Jane Mary Citizen ')).toBe('Jane');
    expect(firstNameOf('Arjun')).toBe('Arjun');
    expect(firstNameOf('')).toBeUndefined();
    expect(firstNameOf(undefined)).toBeUndefined();
  });
});
