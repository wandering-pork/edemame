// Guard: the app-wide security headers in vercel.json and the script-free
// HTML shell they depend on.
//
// The Content-Security-Policy only allows scripts from our own origin
// (`script-src 'self'`). That works because src/index.html has no inline
// scripts and no third-party scripts: Tailwind is compiled at build time
// (src/tailwind.config.js) rather than loaded from cdn.tailwindcss.com. Adding
// an inline <script>, an import map or a CDN script to index.html would be
// blocked in production, so these tests fail first.
import { readFileSync } from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..', '..');

interface HeaderRule {
  source: string;
  headers: { key: string; value: string }[];
}

const vercel = JSON.parse(readFileSync(path.join(ROOT, 'vercel.json'), 'utf8')) as { headers: HeaderRule[] };
const html = readFileSync(path.join(ROOT, 'src', 'index.html'), 'utf8');

function appWideHeaders(): Map<string, string> {
  const rule = vercel.headers.find((h) => h.source === '/(.*)');
  if (!rule) throw new Error('vercel.json has no "/(.*)" header rule');
  return new Map(rule.headers.map((h) => [h.key.toLowerCase(), h.value]));
}

function cspDirectives(): Map<string, string[]> {
  const csp = appWideHeaders().get('content-security-policy') ?? '';
  const out = new Map<string, string[]>();
  for (const part of csp.split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) out.set(name, values);
  }
  return out;
}

describe('app-wide security headers (vercel.json)', () => {
  it('applies every baseline header to all routes', () => {
    const headers = appWideHeaders();
    for (const key of [
      'content-security-policy',
      'strict-transport-security',
      'x-content-type-options',
      'x-frame-options',
      'referrer-policy',
      'permissions-policy',
      'cross-origin-opener-policy',
    ]) {
      expect(headers.has(key), `missing ${key}`).toBe(true);
    }
    expect(headers.get('x-content-type-options')).toBe('nosniff');
    expect(headers.get('x-frame-options')).toBe('DENY');
  });

  it('is the first header rule, so route-specific rules can only add to it', () => {
    expect(vercel.headers[0].source).toBe('/(.*)');
  });

  it('only allows scripts from our own origin, plus Cloudflare Turnstile', () => {
    const csp = cspDirectives();
    // Turnstile guards the homepage's Visa Advisor trial (src/lib/useTurnstile.ts). Its script
    // loads only when the trial sheet opens, and it renders in an iframe from the same origin.
    expect(csp.get('script-src')).toEqual(["'self'", 'https://challenges.cloudflare.com']);
    expect(csp.get('frame-src')).toEqual(['https://challenges.cloudflare.com']);
    const all = [...csp.values()].flat();
    expect(all).not.toContain("'unsafe-eval'");
    expect(csp.get('default-src')).toEqual(["'self'"]);
  });

  it('blocks framing, plugins and base-tag hijacking', () => {
    const csp = cspDirectives();
    expect(csp.get('frame-ancestors')).toEqual(["'none'"]);
    expect(csp.get('object-src')).toEqual(["'none'"]);
    expect(csp.get('base-uri')).toEqual(["'self'"]);
    expect(csp.get('form-action')).toEqual(["'self'"]);
  });

  it('lets the app reach Supabase and Google Fonts', () => {
    const csp = cspDirectives();
    expect(csp.get('connect-src')).toContain('https://*.supabase.co');
    expect(csp.get('style-src')).toContain('https://fonts.googleapis.com');
    expect(csp.get('font-src')).toContain('https://fonts.gstatic.com');
  });
});

describe('src/index.html stays compatible with the CSP', () => {
  const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];

  it('has no inline scripts (including import maps)', () => {
    for (const [, attrs, body] of scriptTags) {
      expect(attrs, 'every <script> must load a file').toMatch(/\bsrc=/);
      expect(body.trim(), 'a <script src> must have no inline body').toBe('');
    }
  });

  it('loads no scripts from other origins', () => {
    for (const [, attrs] of scriptTags) {
      const src = /\bsrc=["']([^"']+)["']/.exec(attrs)?.[1] ?? '';
      expect(src.startsWith('/'), `script from another origin: ${src}`).toBe(true);
      expect(src.startsWith('//')).toBe(false);
    }
  });

  it('has no inline event handlers or inline <style> blocks', () => {
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    expect(html).not.toMatch(/<style\b/i);
  });
});
