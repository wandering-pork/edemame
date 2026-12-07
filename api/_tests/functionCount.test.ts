// Guard: the Vercel Hobby plan allows at most 12 serverless functions per
// deployment, and the build fails outright past that ("No more than 12
// Serverless Functions can be added to a Deployment on the Hobby plan").
// Vercel deploys every .ts/.js file under api/ as a function, except paths with
// a segment starting with `_` (api/_lib/, api/_tests/). Before adding a new
// endpoint file, fold related endpoints into one `[param].ts` dynamic route
// that dispatches to handlers in api/_lib/ (see api/admin/[action].ts,
// api/cron/[job].ts and api/_lib/routeParam.ts).
import { readdirSync } from 'fs';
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
        'api/_tests/ or api/_lib/, or fold related endpoints into one [param].ts dynamic route (like ' +
        `api/admin/[action].ts). Current files:\n  ${files.join('\n  ')}`,
    ).toBeLessThanOrEqual(HOBBY_FUNCTION_LIMIT);
  });

  it('ignores underscore paths and counts test files outside them', () => {
    const files = deployableFunctions();
    expect(files.some((f) => f.split('/').some((seg) => seg.startsWith('_')))).toBe(false);
    expect(files).toContain('admin/[action].ts');
    expect(files).toContain('cron/[job].ts');
  });
});
