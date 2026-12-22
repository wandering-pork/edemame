import { describe, expect, it } from 'vitest';
import { isTrustedEdieLink } from './edieLinks';
import { cleanCode, mfaErrorMessage, nextAuthenticatorName } from './mfa';
import { viewableType } from './openDocument';

describe('isTrustedEdieLink', () => {
  it('allows GitHub and our own site only', () => {
    const ok = (u: string) => isTrustedEdieLink(u, 'localhost:3000');
    expect(ok('https://github.com/wandering-pork/edemame/issues/1')).toBe(true);
    expect(ok('https://edemame.vercel.app/cases')).toBe(true);
    expect(ok('http://localhost:3000/cases')).toBe(true);
    expect(ok('https://github.com.evil.example/')).toBe(false);
    expect(ok('https://github.com@evil.example/')).toBe(false);
    expect(ok('http://github.com/x')).toBe(false);
    expect(ok('not a url')).toBe(false);
  });
});

describe('viewableType', () => {
  it('opens PDFs and photos, and downloads anything that could run as a page', () => {
    expect(viewableType('Passport.PDF')).toBe('application/pdf');
    expect(viewableType('a.jpeg')).toBe('image/jpeg');
    for (const name of ['a.html', 'a.svg', 'a.docx', 'a.pdf.html', 'noext', 'a.constructor']) expect(viewableType(name)).toBeNull();
  });
});

describe('two-step helpers', () => {
  it('tidies codes and picks an unused name', () => {
    expect(cleanCode('123 456')).toBe('123456');
    expect(cleanCode('12a34567')).toBe('123456');
    expect(nextAuthenticatorName([])).toBe('Authenticator 1');
    expect(nextAuthenticatorName(['Authenticator 2'])).toBe('Authenticator 3');
  });
  it('explains a wrong code in plain words', () => {
    expect(mfaErrorMessage('Invalid TOTP code entered')).toMatch(/didn't work/);
    expect(mfaErrorMessage(undefined)).toMatch(/connection/);
  });
});
