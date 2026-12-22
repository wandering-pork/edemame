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

/** `fileName`, or "name (2).pdf", "name (3).pdf"… when the case already has that name (ignoring case). */
export function uniqueFileName(fileName: string, taken: string[]): string {
  const used = new Set(taken.map(n => n.toLowerCase()));
  if (!used.has(fileName.toLowerCase())) return fileName;
  const { base, ext } = splitFileName(fileName);
  let n = 2;
  while (used.has(`${base} (${n})${ext}`.toLowerCase())) n += 1;
  return `${base} (${n})${ext}`;
}

/**
 * Where a new document's file is stored (`Document.filePath`). The document's
 * own id is part of the path, so no two documents can ever share a file, even
 * after one is renamed or when two people upload at once. The last part is
 * only there to be readable: Supabase Storage refuses many characters
 * (including non-English letters), so accents are dropped and anything else
 * unusual becomes "_". What people see is always `Document.fileName`.
 */
export function documentFilePath(caseId: string, documentId: string, fileName: string): string {
  const { base, ext } = splitFileName(fileName);
  const safe = (s: string) =>
    s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Za-z0-9 ._()-]+/g, '_');
  return `documents/${caseId}/${documentId}/${safe(base).trim().slice(0, 100) || 'file'}${safe(ext)}`;
}
