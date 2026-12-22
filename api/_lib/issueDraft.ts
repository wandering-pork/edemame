// Edie drafts a GitHub issue, the person confirms, and only then is it posted to the PUBLIC repo.
// Signing the draft (HMAC over user + title + body + expiry) means api/file-github-issue.ts only
// ever posts something Edie wrote for that same person, not whatever text a request contains.
import { createHmac, timingSafeEqual } from "crypto";
import { scrubPii } from "./pii";

export const MAX_ISSUE_TITLE = 200;
export const MAX_ISSUE_BODY = 5000;
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

export interface IssueDraft { title: string; body: string }
export interface SignedIssueDraft extends IssueDraft { expiresAt?: number; signature?: string }

const isGithub = (url: string) => /^https:\/\/([a-z0-9-]+\.)?github\.com([/?#]|$)/i.test(url);

/** Removes @mentions (they notify strangers) and any link that isn't to github.com. */
export function cleanIssueText(text: string): string {
  return text
    .replace(/!?\[([^\]]*)\]\(\s*<?([^\s)>]+)>?[^)]*\)/g, (whole, label: string, url: string) => (isGithub(url) ? whole : label))
    .replace(/\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^\s)>\]"']+/gi, (url) => (isGithub(url) ? url : "[link removed]"))
    .replace(/(^|[^\w/])@(?=[A-Za-z0-9])/g, "$1");
}

/** What will be posted, exactly as the person sees it on the card. Safe to run twice. */
export function prepareIssue(draft: IssueDraft): IssueDraft & { redactions: number } {
  const title = scrubPii(draft.title);
  const body = scrubPii(draft.body);
  return {
    title: cleanIssueText(title.text).replace(/\s+/g, " ").trim().slice(0, MAX_ISSUE_TITLE),
    body: cleanIssueText(body.text).trim().slice(0, MAX_ISSUE_BODY),
    redactions: title.redactionCount + body.redactionCount,
  };
}

/** Derived from the token that filing needs anyway, so there's no extra secret to set up. */
function sign(userId: string, draft: IssueDraft, expiresAt: number): string | null {
  const secret = process.env.GITHUB_ISSUES_TOKEN;
  if (!secret) return null;
  const key = createHmac("sha256", secret).update("edamame-issue-draft-v1").digest();
  return createHmac("sha256", key).update(JSON.stringify([userId, draft.title, draft.body, expiresAt])).digest("base64url");
}

export function signIssueDraft(userId: string, draft: IssueDraft, now = Date.now()): SignedIssueDraft {
  const { title, body } = prepareIssue(draft);
  const expiresAt = now + DRAFT_TTL_MS;
  const signature = sign(userId, { title, body }, expiresAt);
  return signature ? { title, body, expiresAt, signature } : { title, body };
}

export function verifyIssueDraft(userId: string, draft: SignedIssueDraft, now = Date.now()): boolean {
  if (typeof draft.expiresAt !== "number" || !(draft.expiresAt > now) || typeof draft.signature !== "string") return false;
  const expected = sign(userId, draft, draft.expiresAt);
  if (!expected) return false;
  const a = Buffer.from(draft.signature);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
