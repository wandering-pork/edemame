/**
 * Whether a link in Edie's reply may be clickable: GitHub (issue links) or our own site. Anything
 * else is shown as plain text, so text pasted into a chat can't make Edie present a harmful link.
 */
export function isTrustedEdieLink(url: string, ownHost: string = window.location.host): boolean {
  try {
    const { protocol, host } = new URL(url);
    if (host === ownHost) return true;
    return protocol === 'https:' && (host === 'github.com' || host === 'edemame.vercel.app');
  } catch {
    return false;
  }
}
