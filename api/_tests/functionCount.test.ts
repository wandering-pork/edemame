// Guard: the Vercel Hobby plan allows at most 12 serverless functions per
// deployment, and the build fails outright past that ("No more than 12
// Serverless Functions can be added to a Deployment on the Hobby plan").
// Vercel deploys every .ts/.js file under api/ as a function, except paths with
// a segment starting with `_` (api/_lib/, api/_tests/). Before adding a new
// endpoint file, fold related endpoints into one file plus a vercel.json rewrite (action as a query parameter; NOT a bracket [param].ts file, which the generic /api rewrite does not resolve)
// that dispatches to handlers in api/_lib/ (see api/admin.ts,
// api/cron.ts and api/_lib/routeParam.ts).
import { readdirSync, readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

export const HOBBY_FUNCTION_LIMIT = 12;

const API_DIR = path.resolve(__dirname, '..');

/** Every file Vercel would deploy as a function, relative to api/, '/'-separated. */
export function deployableFunctions(dir = API_DIR, rel = ''): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue;
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...deployableFunctions(path.join(dir, entry.name), childRel));
    } else if (/\.(ts|js|mjs|cjs|tsx|jsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(childRel);
    }
  }
  return out.sort();
}

describe('Vercel serverless function count', () => {
  it(`stays within the Hobby plan limit of ${HOBBY_FUNCTION_LIMIT}`, () => {
    const files = deployableFunctions();
    expect(
      files.length,
      `api/ has ${files.length} deployable function files, over the Vercel Hobby plan's limit of ` +
        `${HOBBY_FUNCTION_LIMIT} per deployment (the build fails past it). Every .ts/.js file under api/ ` +
        'outside a path segment starting with "_" counts, test files included: put tests and helpers in ' +
        'api/_tests/ or api/_lib/, or fold related endpoints into one file + a vercel.json rewrite (like ' +
        `api/admin.ts). Current files:\n  ${files.join('\n  ')}`,
    ).toBeLessThanOrEqual(HOBBY_FUNCTION_LIMIT);
  });

  it('ignores underscore paths and counts test files outside them', () => {
    const files = deployableFunctions();
    expect(files.some((f) => f.split('/').some((seg) => seg.startsWith('_')))).toBe(false);
    expect(files).toContain('admin.ts');
    expect(files).toContain('cron.ts');
  });
});

describe('vercel.json routes the consolidated functions', () => {
  // Plain files + explicit rewrites: the generic `/api/(.*)` rewrite only maps a URL to a file of the
  // same path, so /api/admin/me would otherwise fall through to index.html (seen on a real preview).
  const config = JSON.parse(
    readFileSync(path.resolve(__dirname, '../../vercel.json'), 'utf8'),
  ) as { rewrites: { source: string; destination: string }[]; crons: { path: string }[] };
  const sources = config.rewrites.map((r) => r.source);
  const generic = sources.indexOf('/api/(.*)');

  it.each([
    ['/api/admin/:action', '/api/admin?action=:action'],
    ['/api/cron/:job', '/api/cron?job=:job'],
    ['/api/keepalive', '/api/cron?job=keepalive'],
  ])('rewrites %s to %s before the generic /api rewrite', (source, destination) => {
    const i = sources.indexOf(source);
    expect(i).toBeGreaterThanOrEqual(0);
    expect(config.rewrites[i].destination).toBe(destination);
    expect(i).toBeLessThan(generic);
  });

  it('schedules both cron jobs through /api/cron/', () => {
    expect(config.crons.map((c) => c.path).sort()).toEqual(['/api/cron/keepalive', '/api/cron/usage-snapshot']);
  });
});
