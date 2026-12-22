import { describe, expect, it } from 'vitest';
import { normaliseImportedDate, validateClientDetails } from './clientValidation';

const today = new Date(2026, 11, 22);

describe('validateClientDetails', () => {
  it('accepts blank fields and sensible values', () => {
    expect(validateClientDetails({}, today)).toEqual({});
    expect(validateClientDetails({ email: '', dob: '', passportExpiry: '' }, today)).toEqual({});
    expect(validateClientDetails({ email: ' maria@example.com ', dob: '1990-12-31', passportExpiry: '2031-01-01' }, today)).toEqual({});
  });

  it('rejects the values found in the app review', () => {
    const errors = validateClientDetails({ email: 'not-an-email', dob: '6969-01-01' }, today);
    expect(Object.keys(errors).sort()).toEqual(['dob', 'email']);
  });

  it('rejects impossible, ancient and future birth dates but accepts today', () => {
    for (const dob of ['1990-02-30', '0199-01-01', '12345-01-01', '31/12/1990', '2026-12-23']) {
      expect(validateClientDetails({ dob }, today).dob, dob).toBeTruthy();
    }
    expect(validateClientDetails({ dob: '2026-12-22' }, today)).toEqual({});
  });

  it('allows an expired passport but not an impossible expiry', () => {
    expect(validateClientDetails({ passportExpiry: '2020-01-01' }, today)).toEqual({});
    expect(validateClientDetails({ passportExpiry: '6969-01-01' }, today).passportExpiry).toBeTruthy();
  });
});

describe('normaliseImportedDate', () => {
  it('reads day-first dates and leaves everything else alone', () => {
    expect(normaliseImportedDate('31/12/1990')).toBe('1990-12-31');
    expect(normaliseImportedDate(' 3-4-1990 ')).toBe('1990-04-03');
    expect(normaliseImportedDate('1990-12-31')).toBe('1990-12-31');
    expect(normaliseImportedDate('Dec 1990')).toBe('Dec 1990');
  });
});
