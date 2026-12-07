// The privacy policy's text, in one place: pages/Privacy.tsx renders it, Settings -> Privacy
// reuses RECORDED_EVENTS, and components/PrivacyNoticeBanner.tsx shows itself again whenever
// PRIVACY_NOTICE_VERSION goes up. Plan: docs/plans/privacy-notice.md.
//
// RECORDED_EVENTS must match what the server actually records (api/_lib/ledger.ts's
// LEDGER_EVENT_TYPES and ALLOWED_METADATA). privacyPolicy.test.ts checks the event list.
//
// DRAFT: not yet reviewed by a lawyer (P.5). The contact email is a placeholder until the
// sending domain exists.

/** Bump when the policy changes in a way users should be told about; the in-app notice reappears. */
export const PRIVACY_NOTICE_VERSION = 1;

export const PRIVACY_LAST_UPDATED = '9 December 2026';

/** Placeholder until the sending domain exists (see docs/plans/privacy-notice.md, open decision 1). */
export const PRIVACY_CONTACT_EMAIL = 'privacy@example.com';

/** True until a lawyer has reviewed the policy (P.5). Shows a "draft" line on the page. */
export const PRIVACY_POLICY_IS_DRAFT = true;

export interface RecordedEvent {
  /** The ledger event type (api/_lib/ledger.ts). */
  type: string;
  /** What it means, in plain words. */
  what: string;
  /** What's kept alongside it, beyond who, which firm, storage mode and when. */
  kept: string;
}

export const RECORDED_EVENTS: readonly RecordedEvent[] = [
  { type: 'app_opened', what: 'You opened the app (at most once a day)', kept: 'Local Storage only: how many cases, open cases and clients you have' },
  { type: 'page_viewed', what: 'You opened an area of the app, such as Clients or Templates', kept: 'Which area. Never the web address, so no case or client ids' },
  { type: 'case_opened', what: 'A case was created', kept: 'The case id, visa subclass and template' },
  { type: 'case_closed', what: 'A case was closed', kept: 'The case id and outcome (granted, refused and so on)' },
  { type: 'client_created', what: 'A client was added', kept: 'Nothing else' },
  { type: 'storage_mode_set', what: 'You chose or changed where your data is stored', kept: 'From and to (Local or Cloud)' },
  { type: 'ai_call', what: 'You used an AI feature (Edie, eligibility check, task plan, task suggestions, passport scan)', kept: 'Which feature and model, how much text was processed, the cost, and whether it worked' },
];

export interface PolicySection {
  id: string;
  heading: string;
  paragraphs: readonly string[];
  bullets?: readonly string[];
}

export const POLICY_SECTIONS: readonly PolicySection[] = [
  {
    id: 'who-we-are',
    heading: 'Who we are',
    paragraphs: [
      'Edamame Legal Flow ("Edamame", "we") is case and task management software for immigration practitioners in Australia and New Zealand. This policy explains what personal information we handle when you use it, and what we do with it.',
      `Questions or requests about your information: ${PRIVACY_CONTACT_EMAIL}.`,
    ],
  },
  {
    id: 'what-we-collect',
    heading: 'What we collect',
    paragraphs: ['What we hold depends on where you chose to store your data when you set up your account.'],
    bullets: [
      'Your account: your name, email address, firm name, and your password (held by our sign-in provider, never readable by us).',
      'Cloud Storage: the clients, cases, tasks, notes and files you enter are stored on our servers, so you and your firm can reach them from any device.',
      'Local Storage: your clients, cases, tasks, notes and files stay in the folder you linked on your own computer. We never receive them, except what you send to an AI feature (below).',
      'AI features: when you scan a passport, run an eligibility check, generate a task plan or ask Edie a question, the details in that request are sent to our AI provider to produce the answer.',
      'Usage records: counts of what you do in the app, described in the next section.',
    ],
  },
  {
    id: 'usage-records',
    heading: 'Usage records',
    paragraphs: [
      'We record what happens in the app, for example "opened a case" or "used Edie", so we can plan fair pricing, keep AI costs and limits under control, and see which parts of the app help people. These records hold ids, counts and categories only. They never contain client names, passport details, case titles, notes, documents or anything you type.',
      'Each record notes who did it, which firm (Cloud Storage), whether you use Local or Cloud Storage, and when. The table below lists every kind of record. For Cloud Storage firms we also count, once a day, how many cases, clients, tasks and files the firm has and how much storage it uses.',
      'You can stop sharing usage counts in Settings, under Privacy. AI feature use is still recorded when you do, because AI limits and billing depend on it.',
      'Edamame staff can see these records, along with the names and email addresses of account holders and firm names, in an internal console. They cannot see your clients or cases there.',
    ],
  },
  {
    id: 'why',
    heading: 'Why we use it',
    paragraphs: ['To provide the service you signed up for, to keep it secure and working, to apply plan limits and bill fairly, to control AI costs, and to work out what to improve. We do not sell your information or use it for advertising.'],
  },
  {
    id: 'who-we-share-with',
    heading: 'Who we share it with',
    paragraphs: ['We use a small number of suppliers to run Edamame. They handle information only to provide their service to us.'],
    bullets: [
      'Supabase: our database, file storage and sign-in.',
      'Vercel: hosting for the app and its server functions.',
      'Google (Gemini): the AI behind Edie, eligibility checks, task plans and passport scanning.',
      'GitHub: only if you ask Edie to report a problem and confirm it. Contact details are removed before the report is posted.',
    ],
  },
  {
    id: 'overseas',
    heading: 'Information sent overseas',
    paragraphs: ['Some of these suppliers process information outside Australia, including in the United States. AI requests in particular may be processed overseas. We are confirming the exact locations with each supplier and will list them here.'],
  },
  {
    id: 'how-long',
    heading: 'How long we keep it',
    paragraphs: ['We keep your information while your account is open. When a firm leaves, we will offer a download of its data before deleting it. Migration agents have their own duties to keep client records, so we will give notice before anything is deleted.'],
  },
  {
    id: 'your-choices',
    heading: 'Seeing, correcting or deleting your information',
    paragraphs: [
      `You can ask to see or correct the personal information we hold about you, or ask us to delete it, by emailing ${PRIVACY_CONTACT_EMAIL}. Local Storage users can delete their own data at any time by deleting the linked folder.`,
    ],
  },
  {
    id: 'security',
    heading: 'Security and data breaches',
    paragraphs: ['Information is encrypted in transit, and Cloud Storage data is kept private to your firm by database access rules. If a data breach is likely to cause serious harm, we will notify the people affected and the Office of the Australian Information Commissioner (OAIC) as the law requires.'],
  },
  {
    id: 'complaints',
    heading: 'Complaints',
    paragraphs: [`Please contact us first at ${PRIVACY_CONTACT_EMAIL} and we will respond within 30 days. If you are not satisfied, you can complain to the OAIC at oaic.gov.au.`],
  },
  {
    id: 'changes',
    heading: 'Changes to this policy',
    paragraphs: ['If we change this policy in a way that matters, we will tell you in the app. The date it was last updated is at the top.'],
  },
];
