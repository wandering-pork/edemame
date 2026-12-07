import { describe, expect, it } from 'vitest';
import { pageForPath, TRACKED_PAGES } from './pageViews';
import { TRACKED_PAGES as SERVER_PAGES } from '../../api/_lib/ledger';

describe('pageForPath', () => {
  it('maps each app route to its area', () => {
    expect(pageForPath('/dashboard')).toBe('dashboard');
    expect(pageForPath('/team-members')).toBe('team_members');
    expect(pageForPath('/visa-advisor')).toBe('visa_advisor');
    expect(pageForPath('/settings/')).toBe('settings');
  });

  it('never keeps an id from the URL', () => {
    expect(pageForPath('/cases/3f1c2a9e-0000-4000-8000-000000000000')).toBe('case_details');
  });

  it('ignores routes that are not app areas', () => {
    expect(pageForPath('/')).toBeNull();
    expect(pageForPath('/onboarding')).toBeNull();
    expect(pageForPath('/cases/abc/extra')).toBeNull();
  });

  it('uses the same page names the server accepts', () => {
    expect([...TRACKED_PAGES].sort()).toEqual([...SERVER_PAGES].sort());
  });
});
