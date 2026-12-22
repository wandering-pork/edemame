// Which app area a route belongs to, for the `page_viewed` usage event (services/usageTracking.ts).
// Only the area is ever sent, never the URL: /cases/:caseId becomes 'case_details', with no id.
// Keep the names in step with api/_lib/ledger.ts's TRACKED_PAGES (the server drops anything else).

export const TRACKED_PAGES = [
  'dashboard',
  'team',
  'team_members',
  'clients',
  'visa_advisor',
  'rule_updates',
  'cases',
  'case_details',
  'templates',
  'configuration',
  'settings',
] as const;
export type TrackedPage = (typeof TRACKED_PAGES)[number];

const EXACT: Record<string, TrackedPage> = {
  '/dashboard': 'dashboard',
  '/team': 'team',
  '/team-members': 'team_members',
  '/clients': 'clients',
  '/visa-advisor': 'visa_advisor',
  '/rule-updates': 'rule_updates',
  '/cases': 'cases',
  '/templates': 'templates',
  '/configuration': 'configuration',
  '/settings': 'settings',
};

/** The tracked area for an app pathname, or null for anything else (onboarding, unknown routes). */
export function pageForPath(pathname: string): TrackedPage | null {
  const path = pathname.replace(/\/+$/, '') || '/';
  if (EXACT[path]) return EXACT[path];
  if (/^\/cases\/[^/]+$/.test(path)) return 'case_details';
  return null;
}
