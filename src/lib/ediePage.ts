// What the browser tells Edie (/api/focus-chat) about where it's open and what it may see.
// Edie guardrails E1 (docs/plans/edie-guardrails.md). The server enforces every limit here
// (api/_lib/edieInput.ts, api/_lib/userManual.ts); these copies only give faster feedback.

/** Pages Edie knows a user manual module for. Mirrors api/_lib/userManual.ts's EDIE_PAGES (a test checks). */
export type EdiePage =
  | 'dashboard'
  | 'case-manager'
  | 'case-details'
  | 'clients'
  | 'team'
  | 'visa-advisor'
  | 'rule-updates'
  | 'work-plans'
  | 'configuration'
  | 'search'
  | 'settings';

/** Longest message Edie accepts (the server answers 413 over this). */
export const EDIE_MAX_MESSAGE_CHARS = 4000;
/** The browser sends at most this many messages; the server keeps no more than this either. */
export const EDIE_MAX_HISTORY_MESSAGES = 12;
export const EDIE_MESSAGE_TOO_LONG =
  'That message is too long for Edie. Please shorten it to 4,000 characters or fewer.';

/**
 * Case Details' fixed Edie skills that send a message, by id, with the exact text they send. Sent
 * with the request's `skill` field so the server's topic check (api/_lib/edieScope.ts, which
 * mirrors this list; a test checks they match) recognises them: it skips the check only when the id
 * is on its allow-list AND the message is exactly that text. "Draft cover letter" and "Draft
 * consultation checklist" are kept for now (Edie guardrails Decision 6, pending the owner's decision):
 * they're the registered agent's own work product, not ghostwriting for a client.
 */
export const EDIE_SKILL_PROMPTS = {
  summarise_case: 'Summarise where this case is up to, what is outstanding, and what I should do next.',
  cover_letter: 'Please help me draft a cover letter for this immigration case.',
  consultation_checklist: 'Draft a consultation checklist for this case.',
} as const;
export type EdieSkillId = keyof typeof EDIE_SKILL_PROMPTS;

/** The Edie page for an app route, or undefined for a route with no manual module of its own. */
export function ediePageForPath(pathname: string): EdiePage | undefined {
  const [first, second] = pathname.split('/').filter(Boolean);
  switch (first) {
    case 'dashboard': return 'dashboard';
    case 'cases': return second ? 'case-details' : 'case-manager';
    case 'clients': return 'clients';
    case 'team':
    case 'team-members': return 'team';
    case 'visa-advisor': return 'visa-advisor';
    case 'rule-updates': return 'rule-updates';
    case 'templates': return 'work-plans';
    case 'configuration': return 'configuration';
    case 'settings': return 'settings';
    default: return undefined;
  }
}

/**
 * The only case facts sent to Edie (api/_lib/edieInput.ts's CaseContext): the applicant's first
 * name only, never a surname, date of birth, passport number or contact details. The server
 * validates and caps every field again.
 */
export interface EdieCaseContext {
  caseTitle?: string;
  visaType?: string;
  stage?: string;
  onHold?: boolean;
  progress?: { done: number; total: number };
  nextTaskTitle?: string;
  documents?: { collected: number; total: number };
  applicantFirstName?: string;
}

/** First word of a full name ("Jane Citizen" -> "Jane"), or undefined. */
export function firstNameOf(fullName: string | undefined): string | undefined {
  const first = fullName?.trim().split(/\s+/)[0];
  return first || undefined;
}
