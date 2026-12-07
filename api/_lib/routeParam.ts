// Reads the dynamic segment of a consolidated `[param].ts` Vercel function
// (api/admin/[action].ts, api/cron/[job].ts).
//
// Why these exist: the Vercel Hobby plan allows at most 12 serverless
// functions per deployment, and every .ts file under api/ (outside a path
// segment starting with `_`) counts as one. Related endpoints therefore share
// one `[param].ts` function that dispatches to handlers in api/_lib/, keeping
// every public URL the same. api/_tests/functionCount.test.ts guards the limit.
//
// Vercel passes the dynamic segment in req.query[name] for Node functions; as
// a fallback (e.g. a runtime that doesn't populate req.query) the segment is
// parsed from req.url: the single path segment after `prefix`, query string
// and trailing slash ignored.

export interface RoutedRequest {
  url?: string;
  query?: Record<string, string | string[] | undefined>;
}

/** The request's pathname ('/api/admin/me' for '/api/admin/me?x=1'), or undefined. */
export function requestPath(url: string | undefined): string | undefined {
  if (typeof url !== 'string' || url === '') return undefined;
  try {
    return new URL(url, 'http://localhost').pathname;
  } catch {
    return undefined;
  }
}

/** The one path segment after `prefix` (which must end in '/'), decoded, or undefined. */
export function segmentAfter(url: string | undefined, prefix: string): string | undefined {
  const path = requestPath(url);
  if (!path || !path.startsWith(prefix)) return undefined;
  const rest = path.slice(prefix.length).replace(/\/+$/, '');
  if (rest === '' || rest.includes('/')) return undefined;
  try {
    return decodeURIComponent(rest);
  } catch {
    return undefined;
  }
}

/** req.query[name] if it's a non-empty string (first value of an array), else the URL segment after `prefix`. */
export function readRouteParam(req: RoutedRequest, name: string, prefix: string): string | undefined {
  const raw = req.query?.[name];
  const fromQuery = Array.isArray(raw) ? raw[0] : raw;
  if (typeof fromQuery === 'string' && fromQuery !== '') return fromQuery;
  return segmentAfter(req.url, prefix);
}
