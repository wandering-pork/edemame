import { describe, it, expect } from 'vitest';
import { splitFileName, validateDocumentBaseName, buildFileName, uniqueFileName, documentFilePath } from './documentRename';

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

describe('uniqueFileName', () => {
  it('keeps a free name and numbers a taken one, ignoring case', () => {
    expect(uniqueFileName('passport.pdf', ['lease.pdf'])).toBe('passport.pdf');
    expect(uniqueFileName('passport.pdf', ['Passport.PDF'])).toBe('passport (2).pdf');
    expect(uniqueFileName('passport.pdf', ['passport.pdf', 'passport (2).pdf'])).toBe('passport (3).pdf');
    expect(uniqueFileName('README', ['README'])).toBe('README (2)');
  });
});

describe('documentFilePath', () => {
  // The characters Supabase Storage accepts in an object key.
  const STORAGE_KEY = /^(\w|\/|!|-|\.|\*|'|\(|\)| |&|\$|@|=|;|:|\+|,|\?)*$/;

  it('never gives two documents the same path, even with the same name', () => {
    expect(documentFilePath('c1', 'd1', 'passport.pdf')).toBe('documents/c1/d1/passport.pdf');
    expect(documentFilePath('c1', 'd2', 'passport.pdf')).toBe('documents/c1/d2/passport.pdf');
  });

  it('is always a key storage accepts, and keeps the extension', () => {
    for (const name of ['护照.pdf', 'Đơn xin thị thực.pdf', 'José #1 [final] 50%.pdf', '../../x/y.pdf', `${'a'.repeat(300)}.pdf`, '.pdf']) {
      const path = documentFilePath('c1', 'd1', name);
      expect(path, name).toMatch(STORAGE_KEY);
      expect(path.split('/'), name).toHaveLength(4);
      expect(path.endsWith('.pdf'), name).toBe(true);
    }
    expect(documentFilePath('c1', 'd1', 'José.pdf')).toBe('documents/c1/d1/Jose.pdf');
  });
});
