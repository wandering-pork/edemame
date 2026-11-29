import { describe, it, expect } from 'vitest';
import { splitFileName, validateDocumentBaseName, buildFileName } from './documentRename';

describe('splitFileName', () => {
  it('splits on the last dot', () => {
    expect(splitFileName('passport.scan.pdf')).toEqual({ base: 'passport.scan', ext: '.pdf' });
  });

  it('treats dotfiles, trailing dots and extensionless names as all base', () => {
    expect(splitFileName('.hidden')).toEqual({ base: '.hidden', ext: '' });
    expect(splitFileName('notes.')).toEqual({ base: 'notes.', ext: '' });
    expect(splitFileName('README')).toEqual({ base: 'README', ext: '' });
  });
});

describe('validateDocumentBaseName', () => {
  it('rejects blank and over-long names', () => {
    expect(validateDocumentBaseName('   ', '.pdf', [])).toMatch(/Enter a name/);
    expect(validateDocumentBaseName('a'.repeat(151), '.pdf', [])).toMatch(/under/);
  });

  it('rejects characters a file name cannot hold', () => {
    expect(validateDocumentBaseName('a/b', '.pdf', [])).toMatch(/can’t contain/);
    expect(validateDocumentBaseName('what?', '.pdf', [])).toMatch(/can’t contain/);
  });

  it('rejects a clash with another file, ignoring case, but not a different extension', () => {
    expect(validateDocumentBaseName('Passport', '.pdf', ['passport.PDF'])).toMatch(/already exists/);
    expect(validateDocumentBaseName('Passport', '.pdf', ['passport.png'])).toBeNull();
  });

  it('accepts a normal name', () => {
    expect(validateDocumentBaseName('Passport – Jane', '.pdf', ['other.pdf'])).toBeNull();
  });
});

describe('buildFileName', () => {
  it('trims the base and re-attaches the extension', () => {
    expect(buildFileName('  Passport ', '.pdf')).toBe('Passport.pdf');
  });
});
