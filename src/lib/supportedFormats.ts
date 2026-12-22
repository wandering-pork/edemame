/**
 * Shared "what can Case Files / Document Compressor accept" definitions,
 * used by both the Case Files upload dropzone (DocumentUpload.tsx) and the
 * Document Compressor's local-PC file picker (DocumentCompressor.tsx) so
 * the two stay in sync rather than drifting into two different format
 * matrices.
 */

/** react-dropzone `accept` map: mime type -> allowed extensions. */
export const ACCEPTED_DOCUMENT_TYPES: Record<string, string[]> = {
  'application/pdf': ['.pdf'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/png': ['.png'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': ['.docx'],
};

/** Flat `<input accept>` string form of ACCEPTED_DOCUMENT_TYPES. */
export const ACCEPTED_DOCUMENT_EXTENSIONS = Object.values(ACCEPTED_DOCUMENT_TYPES).flat();

/** Human-readable list for error messages, e.g. "PDF, JPG, PNG, DOCX". */
export const SUPPORTED_FORMATS_LABEL = 'PDF, JPG, PNG, DOCX';

/**
 * Case Files' upload ceiling (CF-1). Raised from the old hard 5 MB block so
 * oversized-but-realistic scans/bundles have somewhere to land before being
 * run through the Document Compressor — DoHA's actual 5 MB limit is enforced
 * per output attachment by the compressor, not at the Case Files upload gate.
 */
export const CASE_FILES_MAX_BYTES = 50 * 1024 * 1024;

/**
 * MIME type for an accepted file, worked out from its extension when the
 * browser leaves it blank (common for .docx on a PC without Word). Cloud
 * storage rejects a file whose type isn't on its list, so it can't be blank.
 */
export function documentMimeType(fileName: string, reportedType: string): string {
  if (reportedType && reportedType !== 'application/octet-stream') return reportedType;
  const name = fileName.toLowerCase();
  const match = Object.entries(ACCEPTED_DOCUMENT_TYPES).find(([, exts]) => exts.some(ext => name.endsWith(ext)));
  return match ? match[0] : reportedType;
}

/** Whether a given file is one of the formats Case Files / Document Compressor can handle. */
export function isSupportedDocumentFile(file: { name: string; type: string }): boolean {
  const name = file.name.toLowerCase();
  if (file.type === 'application/pdf' || name.endsWith('.pdf')) return true;
  if (file.type === 'image/jpeg' || file.type === 'image/png' || /\.(jpe?g|png)$/.test(name)) return true;
  if (file.type.includes('wordprocessingml') || name.endsWith('.docx')) return true;
  return false;
}
