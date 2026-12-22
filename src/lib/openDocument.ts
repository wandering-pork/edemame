/** The only types opened in a tab. SVG and HTML aren't here: they could run scripts as this site. */
const VIEWABLE: Record<string, string> = {
  pdf: 'application/pdf',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
};

/** The type to open a file as, from its name, or null when it should be downloaded instead. */
export function viewableType(fileName: string): string | null {
  const ext = /\.([a-z0-9]+)$/i.exec(fileName)?.[1]?.toLowerCase() ?? '';
  return Object.prototype.hasOwnProperty.call(VIEWABLE, ext) ? VIEWABLE[ext] : null;
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Opens a stored file in a new tab if it's a PDF or photo, and downloads anything else. A blob: URL
 * belongs to our own site, so the type is set here and never taken from the file, which could claim
 * to be a web page.
 */
export function openDocumentBlob(blob: Blob, fileName: string): void {
  const type = viewableType(fileName);
  if (!type) return downloadBlob(blob, fileName);
  const url = URL.createObjectURL(new Blob([blob], { type }));
  window.open(url, '_blank');
  // Delay revoke so the new tab can load
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
