/**
 * Renaming a Case File. Only the name before the extension is editable: the
 * extension has to keep matching the file's real format, and the stored bytes
 * (`Document.filePath`) never move, so a rename is a metadata change only.
 */

const INVALID_CHARS = /[\\/:*?"<>|]/;
const MAX_BASE_LENGTH = 150;

export function splitFileName(fileName: string): { base: string; ext: string } {
  const dot = fileName.lastIndexOf('.');
  if (dot <= 0 || dot === fileName.length - 1) return { base: fileName, ext: '' };
  return { base: fileName.slice(0, dot), ext: fileName.slice(dot) };
}

/** An error message for an unusable name, or null when it is fine. `siblings` are the other files' full names in the case. */
export function validateDocumentBaseName(base: string, ext: string, siblings: string[]): string | null {
  const trimmed = base.trim();
  if (!trimmed) return 'Enter a name';
  if (trimmed.length > MAX_BASE_LENGTH) return `Keep the name under ${MAX_BASE_LENGTH} characters`;
  if (INVALID_CHARS.test(trimmed)) return 'A name can’t contain \\ / : * ? " < > |';
  const full = `${trimmed}${ext}`.toLowerCase();
  if (siblings.some(s => s.toLowerCase() === full)) return 'A file with this name already exists';
  return null;
}

export function buildFileName(base: string, ext: string): string {
  return `${base.trim()}${ext}`;
}
