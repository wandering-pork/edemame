// Admin console sign-in (docs/plans/admin-console.md, "What was built").
//
// Two ways in, chosen by env. Either way POST /api/admin/login sets an HttpOnly
// cookie holding an HMAC-SHA256-signed token, and every other /api/admin/*
// endpoint calls requireAdmin() first.
//
// 1. Individual (ADMIN_EMAILS set, comma-separated): each person signs in with
//    their own Edamame account, which must have two-step sign-in. The token
//    carries their email, re-checked against ADMIN_EMAILS on every request, and
//    admin_audit_log records what they open. The shared login stops working.
// 2. Shared (ADMIN_EMAILS unset): one ADMIN_USERNAME + ADMIN_PASSWORD, `{ exp }`
//    token. Kept so nobody is locked out before ADMIN_EMAILS is set.
//
// Fails closed: if ADMIN_USERNAME, ADMIN_PASSWORD or ADMIN_SESSION_SECRET is
// unset, or ADMIN_PASSWORD is shorter than MIN_PASSWORD_LENGTH, every admin
// endpoint answers 503 "Admin console isn't configured" and nothing else.
//
// These env vars are server-only (never VITE_-prefixed) and are never logged
// or returned in a response.
//
// The signing key is HMAC(ADMIN_SESSION_SECRET, ADMIN_PASSWORD), so rotating
// EITHER the session secret or the password signs every existing session out.
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import type { IncomingMessage, ServerResponse } from 'http';

export interface AdminRequest extends IncomingMessage {
  method?: string;
  body?: unknown;
  query?: Record<string, string | string[] | undefined>;
  headers: Record<string, string | string[] | undefined>;
}

export interface AdminResponse extends ServerResponse {
  status(code: number): AdminResponse;
  json(data: unknown): AdminResponse;
  send(body: string): AdminResponse;
}

export const COOKIE_NAME = 'edamame_admin';
/** The cookie is only ever sent to the admin API, never to the SPA or other endpoints. */
export const COOKIE_PATH = '/api/admin';
export const SESSION_TTL_SECONDS = 8 * 60 * 60;
export const MIN_PASSWORD_LENGTH = 16;
export const FAILED_LOGIN_DELAY_MS = 500;
/** Longest username/password we bother hashing; anything longer is a plain failure. */
export const MAX_CREDENTIAL_LENGTH = 512;

export const NOT_CONFIGURED_MESSAGE = "Admin console isn't configured";

export interface AdminConfig {
  username: string;
  password: string;
  sessionSecret: string;
  /** Set (lowercase) when the console uses individual sign-ins; username and password are then empty. */
  emails?: string[];
}

export type EnvLike = Record<string, string | undefined>;

/** The admin config from env, or null when the console must stay closed. */
export function readAdminConfig(env: EnvLike = process.env): AdminConfig | null {
  const username = env.ADMIN_USERNAME;
  const password = env.ADMIN_PASSWORD;
  const sessionSecret = env.ADMIN_SESSION_SECRET;
  if (env.ADMIN_EMAILS?.trim()) {
    const emails = env.ADMIN_EMAILS.split(',').map((e) => e.trim().toLowerCase()).filter((e) => e.includes('@'));
    return sessionSecret && emails.length > 0 ? { username: '', password: '', sessionSecret, emails } : null;
  }
  if (!username || !password || !sessionSecret) return null;
  if (password.length < MIN_PASSWORD_LENGTH) return null;
  return { username, password, sessionSecret };
}

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * Constant-time credential check. Both sides are hashed to 32-byte sha256
 * digests first, so timingSafeEqual always compares equal-length buffers and
 * the input's length can't leak through an early return. Both comparisons are
 * always made (no short-circuit), so timing doesn't reveal which one failed.
 */
export function credentialsMatch(config: AdminConfig, username: unknown, password: unknown): boolean {
  const u = typeof username === 'string' && username.length <= MAX_CREDENTIAL_LENGTH ? username : '';
  const p = typeof password === 'string' && password.length <= MAX_CREDENTIAL_LENGTH ? password : '';
  const userOk = timingSafeEqual(sha256(u), sha256(config.username));
  const passOk = timingSafeEqual(sha256(p), sha256(config.password));
  const inputsValid = u.length > 0 && p.length > 0;
  return userOk && passOk && inputsValid;
}

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64url(value: string): Buffer | null {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) return null;
  return Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

function signingKey(config: AdminConfig): Buffer {
  return createHmac('sha256', config.sessionSecret).update(config.password, 'utf8').digest();
}

function mac(config: AdminConfig, payload: string): Buffer {
  return createHmac('sha256', signingKey(config)).update(payload, 'utf8').digest();
}

/** A signed session token: base64url(JSON {exp, email?}) "." base64url(HMAC). exp is in seconds. */
export function signSession(config: AdminConfig, nowMs: number, email?: string): string {
  const exp = Math.floor(nowMs / 1000) + SESSION_TTL_SECONDS;
  const payload = base64url(Buffer.from(JSON.stringify(email ? { exp, email } : { exp }), 'utf8'));
  return `${payload}.${base64url(mac(config, payload))}`;
}

/** True only for an untampered token whose expiry is in the future (and not beyond one TTL away). */
export function verifySession(config: AdminConfig, token: string | undefined, nowMs: number): boolean {
  return readSession(config, token, nowMs) !== null;
}

/** The session behind a valid token, or null. With individual sign-ins the email must still be on the list. */
export function readSession(config: AdminConfig, token: string | undefined, nowMs: number): { email: string | null } | null {
  if (!token || token.length > 1024) return null;
  const parts = token.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  const given = fromBase64url(sig);
  if (!given) return null;
  const expected = mac(config, payload);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const raw = fromBase64url(payload);
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString('utf8'));
  } catch {
    return null;
  }
  const exp = (parsed as { exp?: unknown } | null)?.exp;
  if (typeof exp !== 'number' || !Number.isFinite(exp)) return null;
  const nowSec = nowMs / 1000;
  if (!(exp > nowSec && exp <= nowSec + SESSION_TTL_SECONDS + 60)) return null;
  if (!config.emails) return { email: null };
  const email = (parsed as { email?: unknown }).email;
  return typeof email === 'string' && config.emails.includes(email) ? { email } : null;
}

/** Minimal Cookie header parser (no dependency). Later duplicates don't override the first. */
export function parseCookies(header: string | string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  const raw = Array.isArray(header) ? header.join('; ') : header;
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    const name = part.slice(0, eq).trim();
    if (!name || name in out) continue;
    let value = part.slice(eq + 1).trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) value = value.slice(1, -1);
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

function headerValue(req: AdminRequest, name: string): string {
  const v = req.headers[name];
  return (Array.isArray(v) ? v[0] : v) ?? '';
}

/** localhost / 127.0.0.1 / [::1] (vite dev, `vercel dev`): the only place the cookie isn't Secure. */
export function isLocalhost(req: AdminRequest): boolean {
  const host = headerValue(req, 'host').toLowerCase();
  return /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(host);
}

export function sessionCookie(token: string, req: AdminRequest): string {
  const parts = [
    `${COOKIE_NAME}=${token}`,
    `Path=${COOKIE_PATH}`,
    `Max-Age=${SESSION_TTL_SECONDS}`,
    'HttpOnly',
    'SameSite=Strict',
  ];
  if (!isLocalhost(req)) parts.push('Secure');
  return parts.join('; ');
}

export function clearedSessionCookie(req: AdminRequest): string {
  const parts = [
    `${COOKIE_NAME}=`,
    `Path=${COOKIE_PATH}`,
    'Max-Age=0',
    'Expires=Thu, 01 Jan 1970 00:00:00 GMT',
    'HttpOnly',
    'SameSite=Strict',
  ];
  if (!isLocalhost(req)) parts.push('Secure');
  return parts.join('; ');
}

/** Every admin response: never cached, never indexed. */
export function setAdminHeaders(res: AdminResponse): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
}

export interface AdminAuthDeps {
  env?: () => EnvLike;
  now?: () => number;
}

/**
 * The guard every data endpoint calls first. Sends 503 (not configured) or
 * 401 (no/invalid/expired session) and returns null; otherwise returns the config.
 */
export function requireAdmin(req: AdminRequest, res: AdminResponse, deps: AdminAuthDeps = {}): AdminConfig | null {
  setAdminHeaders(res);
  const config = readAdminConfig(deps.env ? deps.env() : process.env);
  if (!config) {
    res.status(503).json({ error: NOT_CONFIGURED_MESSAGE });
    return null;
  }
  const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
  const now = deps.now ? deps.now() : Date.now();
  if (!verifySession(config, token, now)) {
    // The code tells the sign-in page which form to show.
    res.status(401).json({ error: 'Not signed in', ...(config.emails ? { code: 'individual_login' } : {}) });
    return null;
  }
  return config;
}

/** The signed-in admin's email, or null (not signed in, or the shared login). */
export function adminEmail(req: AdminRequest, deps: AdminAuthDeps = {}): string | null {
  const config = readAdminConfig(deps.env ? deps.env() : process.env);
  if (!config?.emails) return null;
  return readSession(config, parseCookies(req.headers.cookie)[COOKIE_NAME], deps.now ? deps.now() : Date.now())?.email ?? null;
}
