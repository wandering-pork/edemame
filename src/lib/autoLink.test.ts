import { describe, it, expect } from 'vitest';
import type { Document, DocumentChecklistItem, DocumentType } from '../types';
import { recalcAutoLinkForItem, recalcAutoLinks, findMatchForItem, refreshAutoLinks } from './autoLink';

const type = (code: string, autoLink = true): DocumentType => ({
  id: `t-${code}`, code, description: code, category: 'Identity', isSystemDefault: false, autoLink,
});
const doc = (id: string, documentTypeCode: string, uploadedAt: string): Document => ({
  id, caseId: 'c1', fileName: `${id}.pdf`, filePath: `${id}.pdf`, fileType: 'application/pdf', fileSize: 10, uploadedAt, documentTypeCode,
});
const item = (patch: Partial<DocumentChecklistItem> = {}): DocumentChecklistItem => ({
  id: 'i1', caseId: 'c1', label: 'Passport', status: 'pending', documentTypeCode: 'PPT', ...patch,
});
const typesByCode = new Map([['PPT', type('PPT')], ['BIRTH', type('BIRTH', false)]]);

describe('recalcAutoLinkForItem', () => {
  it('links the newest matching file', () => {
    const docs = [doc('a', 'PPT', '2026-01-01T00:00:00Z'), doc('b', 'PPT', '2026-02-01T00:00:00Z')];
    expect(recalcAutoLinkForItem(item(), docs, typesByCode)).toMatchObject({ linkedDocumentId: 'b', status: 'linked' });
  });

  it('leaves an item the agent unlinked by hand alone', () => {
    const docs = [doc('a', 'PPT', '2026-01-01T00:00:00Z')];
    const overridden = item({ autoLinkOverridden: true });
    expect(recalcAutoLinkForItem(overridden, docs, typesByCode)).toBe(overridden);
  });

  it('keeps an overridden item linked to a file the agent dragged in', () => {
    const docs = [doc('a', 'PPT', '2026-01-01T00:00:00Z'), doc('b', 'PPT', '2026-02-01T00:00:00Z')];
    const dragged = item({ autoLinkOverridden: true, status: 'linked', linkedDocumentId: 'a' });
    expect(recalcAutoLinkForItem(dragged, docs, typesByCode)).toBe(dragged);
  });

  it('clears an overridden item whose linked file was deleted', () => {
    const gone = item({ autoLinkOverridden: true, status: 'linked', linkedDocumentId: 'deleted' });
    expect(recalcAutoLinkForItem(gone, [], typesByCode)).toMatchObject({ linkedDocumentId: undefined, status: 'pending', autoLinkOverridden: true });
  });

  it('re-links an item set back to Pending while its file is still attached', () => {
    const docs = [doc('a', 'PPT', '2026-01-01T00:00:00Z')];
    const reset = item({ status: 'pending', linkedDocumentId: 'a' });
    expect(recalcAutoLinkForItem(reset, docs, typesByCode)).toMatchObject({ linkedDocumentId: 'a', status: 'linked' });
  });

  it('does not re-link a Pending item when its type has Auto-link off', () => {
    const docs = [doc('a', 'BIRTH', '2026-01-01T00:00:00Z')];
    const reset = item({ documentTypeCode: 'BIRTH', status: 'pending', linkedDocumentId: 'a' });
    expect(recalcAutoLinkForItem(reset, docs, typesByCode)).toBe(reset);
  });

  it('keeps a hand-made link to a file of a different type, but releases it when the file is deleted', () => {
    const odd = [doc('o', 'OTH', '2026-01-01T00:00:00Z'), doc('b', 'PPT', '2026-02-01T00:00:00Z')];
    const manual = item({ status: 'linked', linkedDocumentId: 'o', linkedManually: true });
    expect(recalcAutoLinkForItem(manual, odd, typesByCode)).toBe(manual);
    expect(recalcAutoLinkForItem(manual, [odd[1]], typesByCode)).toMatchObject({ linkedDocumentId: 'b', status: 'linked' });
  });

  it('still replaces an auto-made link to a file of a different type', () => {
    const odd = [doc('o', 'OTH', '2026-01-01T00:00:00Z'), doc('b', 'PPT', '2026-02-01T00:00:00Z')];
    const auto = item({ status: 'linked', linkedDocumentId: 'o' });
    expect(recalcAutoLinkForItem(auto, odd, typesByCode)).toMatchObject({ linkedDocumentId: 'b' });
  });

  it('never touches verified or waived items', () => {
    const verified = item({ status: 'verified' });
    expect(recalcAutoLinkForItem(verified, [doc('a', 'PPT', '2026-01-01T00:00:00Z')], typesByCode)).toBe(verified);
  });

  it('does not re-link after a pass over a list containing an overridden item', () => {
    const items = [item({ autoLinkOverridden: true })];
    expect(recalcAutoLinks(items, [doc('a', 'PPT', '2026-01-01T00:00:00Z')], [type('PPT')])).toBe(items);
  });
});

describe('refreshAutoLinks', () => {
  const docs = [doc('a', 'PPT', '2026-01-01T00:00:00Z'), doc('b', 'PPT', '2026-02-01T00:00:00Z')];
  const types = [type('PPT')];

  it('hands an unlinked, overridden item back to auto-link and links it', () => {
    const [result] = refreshAutoLinks([item({ autoLinkOverridden: true })], docs, types);
    expect(result).toMatchObject({ linkedDocumentId: 'b', status: 'linked' });
    expect(result.autoLinkOverridden).toBeUndefined();
  });

  it('keeps a file the agent dragged in, even though a newer file of the type exists', () => {
    const dragged = item({ autoLinkOverridden: true, status: 'linked', linkedDocumentId: 'a' });
    const [result] = refreshAutoLinks([dragged], docs, types);
    expect(result).toMatchObject({ linkedDocumentId: 'a', status: 'linked' });
  });

  it('does not re-link a wrong file once its Document Type has been changed', () => {
    const retyped = [doc('a', 'BIRTH', '2026-01-01T00:00:00Z')];
    const [result] = refreshAutoLinks([item({ autoLinkOverridden: true })], retyped, types);
    expect(result).toMatchObject({ status: 'pending' });
    expect(result.linkedDocumentId).toBeUndefined();
  });

  it('leaves verified and waived items alone', () => {
    const verified = item({ status: 'verified', autoLinkOverridden: true });
    const [result] = refreshAutoLinks([verified], docs, types);
    expect(result.status).toBe('verified');
    expect(result.linkedDocumentId).toBeUndefined();
  });

  it('resets a Linked item with no file behind it to Pending', () => {
    const noFile = item({ status: 'linked', linkedDocumentId: undefined, documentTypeCode: 'BIRTH' });
    const [result] = refreshAutoLinks([noFile], docs, types);
    expect(result).toMatchObject({ status: 'pending' });
    expect(result.linkedDocumentId).toBeUndefined();
  });

  it('resets a Linked item whose file was deleted, unless another file of its type can take over', () => {
    const gone = item({ status: 'linked', linkedDocumentId: 'deleted', documentTypeCode: 'BIRTH' });
    expect(refreshAutoLinks([gone], docs, types)[0]).toMatchObject({ status: 'pending' });
    expect(refreshAutoLinks([item({ status: 'linked', linkedDocumentId: 'deleted' })], docs, types)[0])
      .toMatchObject({ status: 'linked', linkedDocumentId: 'b' });
  });

  it('never resets a Verified or Waived item that has no file', () => {
    const verified = item({ status: 'verified', linkedDocumentId: undefined });
    const waived = item({ id: 'i2', status: 'waived', linkedDocumentId: 'deleted' });
    const result = refreshAutoLinks([verified, waived], docs, types);
    expect(result[0]).toBe(verified);
    expect(result[1]).toBe(waived);
  });

  it('keeps a Linked item whose file still exists', () => {
    const fine = item({ status: 'linked', linkedDocumentId: 'a' });
    expect(refreshAutoLinks([fine], docs, types)[0]).toMatchObject({ status: 'linked', linkedDocumentId: 'a' });
  });

  it('returns the same array when nothing needs to change', () => {
    const items = [item({ documentTypeCode: undefined })];
    expect(refreshAutoLinks(items, docs, types)).toBe(items);
  });
});

describe('findMatchForItem', () => {
  it('finds the newest file of the item\'s type even when that type has Auto-link off', () => {
    const docs = [doc('a', 'BIRTH', '2026-01-01T00:00:00Z'), doc('b', 'BIRTH', '2026-03-01T00:00:00Z')];
    expect(findMatchForItem(item({ documentTypeCode: 'BIRTH' }), docs)?.id).toBe('b');
  });

  it('returns nothing without a type or a matching file', () => {
    expect(findMatchForItem(item({ documentTypeCode: undefined }), [doc('a', 'PPT', '2026-01-01T00:00:00Z')])).toBeUndefined();
    expect(findMatchForItem(item(), [doc('a', 'BIRTH', '2026-01-01T00:00:00Z')])).toBeUndefined();
  });
});
