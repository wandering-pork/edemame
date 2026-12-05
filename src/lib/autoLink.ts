import type { Document, DocumentChecklistItem, DocumentType } from '../types';

/**
 * Document Checklist auto-link (GitHub issue #4 §4.3).
 *
 * A Case File whose Document Type matches a checklist item's
 * `documentTypeCode`, and whose Document Type has `autoLink` on in the firm's
 * Configurations, links itself to that item and flips it to Linked.
 *
 * This is a *display-time recalculation*, not a background process: it runs
 * when the Document Checklist tab is opened, when the Refresh button is
 * pressed, and immediately for a single item when its Document Type changes.
 *
 * Two rules are load-bearing:
 *  - **Never touch Verified or Waived items.** Those are human decisions and a
 *    later upload or config change must not silently overwrite them.
 *  - **Most recently uploaded file wins** when several share a Document Type,
 *    using `Document.uploadedAt` as the created time.
 *
 * Judgment call, not spelled out in the issue: an item already in **Linked**
 * status keeps the file it is linked to, unless that link is *stale* — the
 * document has since been deleted, or its Document Type no longer matches the
 * item's. The spec includes Linked items in the pass, but re-pointing a link a
 * user deliberately dragged into place every time a newer file is uploaded
 * would destroy manual work; refreshing only stale links honours both.
 */

/** Returns the auto-linkable document for an item, or undefined if there isn't one. */
function bestMatchFor(
  item: DocumentChecklistItem,
  documents: Document[],
  typesByCode: Map<string, DocumentType>,
): Document | undefined {
  const code = item.documentTypeCode;
  if (!code) return undefined;
  const type = typesByCode.get(code);
  if (!type?.autoLink) return undefined;

  const candidates = documents.filter(d => d.documentTypeCode === code);
  if (candidates.length === 0) return undefined;

  // Tie-break: most recently uploaded wins (§4.3).
  return candidates.reduce((newest, d) =>
    new Date(d.uploadedAt).getTime() > new Date(newest.uploadedAt).getTime() ? d : newest,
  );
}

/**
 * The file "Search for a match" offers for an item: the most recently uploaded
 * Case File with the item's Document Type. Unlike auto-link it doesn't need the
 * type's Auto-link switch on, because the agent asked for it explicitly.
 */
export function findMatchForItem(
  item: DocumentChecklistItem,
  documents: Document[],
): Document | undefined {
  const code = item.documentTypeCode;
  if (!code) return undefined;
  const candidates = documents.filter(d => d.documentTypeCode === code);
  if (candidates.length === 0) return undefined;
  return candidates.reduce((newest, d) =>
    new Date(d.uploadedAt).getTime() > new Date(newest.uploadedAt).getTime() ? d : newest,
  );
}

/**
 * Recalculates auto-link for a single item. Returns the item unchanged when
 * nothing applies, so callers can cheaply detect a no-op by identity.
 */
export function recalcAutoLinkForItem(
  item: DocumentChecklistItem,
  documents: Document[],
  typesByCode: Map<string, DocumentType>,
): DocumentChecklistItem {
  if (item.status === 'verified' || item.status === 'waived') return item;

  // The agent unlinked this item by hand: leave it alone. The one exception is a
  // link whose file has since been deleted, which would otherwise dangle.
  if (item.autoLinkOverridden) {
    if (item.linkedDocumentId && !documents.some(d => d.id === item.linkedDocumentId)) {
      return { ...item, linkedDocumentId: undefined, linkedManually: undefined, status: 'pending' };
    }
    return item;
  }

  if (item.status === 'linked' && item.linkedDocumentId) {
    const linked = documents.find(d => d.id === item.linkedDocumentId);
    // A link the agent made themselves is kept whatever the file's type is; only a deleted file releases it.
    const isStale = !linked || (!item.linkedManually && !!item.documentTypeCode && linked.documentTypeCode !== item.documentTypeCode);
    if (!isStale) return item;
  }

  const match = bestMatchFor(item, documents, typesByCode);
  if (!match) return item;
  if (item.linkedDocumentId === match.id && item.status === 'linked') return item;
  return { ...item, linkedDocumentId: match.id, status: 'linked', linkedManually: undefined };
}

/**
 * The Checklist tab's Refresh button: hand the items you unlinked back to
 * auto-link, put any "Linked" item that has no file behind it back to Pending,
 * then run the normal pass. Verified and Waived are never touched. A link you
 * made yourself (dragged in, or "Search for a match" — `linkedManually`) is kept
 * even when the file's Document Type differs, and only released when its file is
 * deleted. So fix a wrong file's type or link the right file first, then
 * Refresh. Returns the original array (by identity) when nothing changed.
 */
export function refreshAutoLinks(
  items: DocumentChecklistItem[],
  documents: Document[],
  documentTypes: DocumentType[],
): DocumentChecklistItem[] {
  const docIds = new Set(documents.map(d => d.id));
  let changed = false;
  const released = items.map(item => {
    // Verified and Waived record a person's decision; nothing here touches them.
    if (item.status === 'verified' || item.status === 'waived') return item;
    // "Linked" with no actual file behind it goes back to Pending.
    const dangling = item.status === 'linked' && (!item.linkedDocumentId || !docIds.has(item.linkedDocumentId));
    if (!item.autoLinkOverridden && !dangling) return item;
    changed = true;
    const { autoLinkOverridden: _released, ...rest } = item;
    return dangling ? { ...rest, status: 'pending' as const, linkedDocumentId: undefined, linkedManually: undefined } : rest;
  });
  const relinked = recalcAutoLinks(released, documents, documentTypes);
  return changed || relinked !== released ? relinked : items;
}

/**
 * Recalculates auto-link across a whole checklist. Returns the original array
 * (by identity) when nothing changed, so a caller can skip a state update — and
 * therefore skip a repository write — on a no-op pass.
 */
export function recalcAutoLinks(
  items: DocumentChecklistItem[],
  documents: Document[],
  documentTypes: DocumentType[],
): DocumentChecklistItem[] {
  const typesByCode = new Map(documentTypes.map(t => [t.code, t]));
  let changed = false;
  const next = items.map(item => {
    const updated = recalcAutoLinkForItem(item, documents, typesByCode);
    if (updated !== item) changed = true;
    return updated;
  });
  return changed ? next : items;
}
