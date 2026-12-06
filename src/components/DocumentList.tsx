import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useRepositories } from '@/contexts/RepositoryContext';
import { useFirm } from '@/contexts/FirmContext';
import { canDeleteFirmData } from '@/lib/firmDirectory';
import { format } from 'date-fns';
import { FileText, Image, Download, Trash2, File, Eye, AlertTriangle, Package, Pencil, Check, X } from 'lucide-react';
import type { Document, Aspect820 } from '../types';
import { ASPECTS_820, ASPECT_ORDER_820 } from '../lib/aspects820';
import { DocumentTypeBadge, DocumentTypePicker } from './DocumentTypePicker';
import { DOHA_MAX_BYTES } from '../lib/documentCompressor';
import { splitFileName, validateDocumentBaseName, buildFileName } from '../lib/documentRename';

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getFileIcon(fileType: string) {
  if (fileType.startsWith('image/')) return Image;
  if (fileType === 'application/pdf' || fileType.includes('wordprocessing')) return FileText;
  return File;
}

function isImage(fileType: string) {
  return fileType.startsWith('image/');
}

function isPdf(fileType: string) {
  return fileType === 'application/pdf';
}

interface DocumentListProps {
  caseId: string;
  /** Increment this value to trigger a refresh (e.g., after an upload). */
  refreshKey?: number;
  /** When '820', adds an Aspect column with a badge + reassign dropdown per document. */
  visaSubclass?: string;
  /** Document ids to hide — e.g. files already attached to a checklist item elsewhere on the page. */
  excludeIds?: string[];
  /** Called after a document is deleted, so a caller keeping its own document list in state (e.g. the case-details rail) can stay in sync. */
  onDeleted?: (id: string) => void;
  /** Called after a document's name or Document Type is edited, for the same reason as `onDeleted`. */
  onUpdated?: (doc: Document) => void;
  /** Opens the Document Compressor pre-loaded with this one file — the "Compress" quick action on an oversized row. */
  onCompressDoc?: (doc: Document) => void;
}

const thCls = 'px-3 py-2 text-left text-[10.5px] font-bold uppercase tracking-wide text-ink-faint dark:text-plate-ink-faint whitespace-nowrap';
const iconBtnCls = 'p-1.5 rounded-md text-ink-faint dark:text-plate-ink-faint hover:bg-ink/5 dark:hover:bg-plate-ink/10 transition-colors';

/**
 * Case Files as a table: Document Name, Document Type, Size, Uploaded. Only
 * the name and Document Type are editable (pencil → inline edit); everything
 * else is read-only. A rename keeps the file's extension and never moves the
 * stored bytes.
 */
export const DocumentList: React.FC<DocumentListProps> = ({ caseId, refreshKey, visaSubclass, excludeIds, onDeleted, onUpdated, onCompressDoc }) => {
  const repos = useRepositories();
  // RLS is the real enforcement (see the firms migration's delete policies on
  // `documents`) — this only hides the control for a role that would be
  // rejected server-side anyway. `role` is null in local mode, where deletes
  // stay allowed (single user, always their own data).
  const { role } = useFirm();
  const canDelete = canDeleteFirmData(role);
  const [documents, setDocuments] = useState<Document[]>([]);
  const [loading, setLoading] = useState(true);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [thumbnails, setThumbnails] = useState<{ [key: string]: string }>({});
  const [editingTagId, setEditingTagId] = useState<string | null>(null);
  const show820Tags = visaSubclass === '820';

  // ---- Inline edit of name + Document Type ----
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBase, setEditBase] = useState('');
  const [editType, setEditType] = useState<string | undefined>(undefined);
  const [editError, setEditError] = useState<string | null>(null);
  const [savingEdit, setSavingEdit] = useState(false);
  const savingRef = useRef(false);

  const loadDocuments = useCallback(async () => {
    setLoading(true);
    const docs = await repos.documents.getByCaseId(caseId);
    // Newest first
    docs.sort((a, b) => new Date(b.uploadedAt).getTime() - new Date(a.uploadedAt).getTime());
    setDocuments(docs);
    setLoading(false);

    // Generate image thumbnails
    const newThumbs: Record<string, string> = {};
    for (const doc of docs) {
      if (isImage(doc.fileType)) {
        try {
          const blob = await repos.documents.getFileData(doc);
          if (blob) {
            newThumbs[doc.id] = URL.createObjectURL(blob);
          }
        } catch {
          // skip thumbnail on error
        }
      }
    }
    setThumbnails(prev => {
      // Revoke old URLs
      Object.keys(prev).forEach(key => URL.revokeObjectURL(prev[key]));
      return newThumbs;
    });
  }, [repos.documents, caseId]);

  useEffect(() => {
    loadDocuments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadDocuments, refreshKey]);

  // Cleanup blob URLs on unmount
  useEffect(() => {
    return () => {
      Object.keys(thumbnails).forEach(key => URL.revokeObjectURL(thumbnails[key]));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleDownload = async (doc: Document) => {
    const blob = await repos.documents.getFileData(doc);
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = doc.fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handlePreview = async (doc: Document) => {
    const blob = await repos.documents.getFileData(doc);
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank');
    // Delay revoke so the new tab can load
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const handleAssignAspect = async (doc: Document, next: Aspect820 | undefined) => {
    const updated: Document = { ...doc, aspectTag: next };
    await repos.documents.update(updated);
    setDocuments(prev => prev.map(d => (d.id === doc.id ? updated : d)));
    setEditingTagId(null);
    onUpdated?.(updated);
  };

  const startEdit = (doc: Document) => {
    setEditingId(doc.id);
    setEditBase(splitFileName(doc.fileName).base);
    setEditType(doc.documentTypeCode);
    setEditError(null);
    setConfirmDeleteId(null);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditError(null);
  };

  const saveEdit = async (doc: Document) => {
    // Enter bypasses the disabled Save button, so guard here too. A ref, not state: two fast
    // key presses can both run before a state update lands.
    if (savingRef.current) return;
    const { ext } = splitFileName(doc.fileName);
    const siblings = documents.filter(d => d.id !== doc.id).map(d => d.fileName);
    const message = validateDocumentBaseName(editBase, ext, siblings);
    if (message) { setEditError(message); return; }
    savingRef.current = true;
    setSavingEdit(true);
    try {
      const updated: Document = { ...doc, fileName: buildFileName(editBase, ext), documentTypeCode: editType };
      await repos.documents.update(updated);
      setDocuments(prev => prev.map(d => (d.id === doc.id ? updated : d)));
      onUpdated?.(updated);
      setEditingId(null);
      setEditError(null);
    } catch (err) {
      console.error('Failed to update document', err);
      setEditError('Couldn’t save your changes. Please try again.');
    } finally {
      savingRef.current = false;
      setSavingEdit(false);
    }
  };

  const handleDelete = async (id: string) => {
    await repos.documents.delete(id);
    setDocuments(prev => prev.filter(d => d.id !== id));
    setConfirmDeleteId(null);
    onDeleted?.(id);
    // Cleanup thumbnail if exists
    if (thumbnails[id]) {
      URL.revokeObjectURL(thumbnails[id]);
      setThumbnails(prev => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }
  };

  if (loading) {
    return (
      <div className="text-sm text-ink-faint dark:text-plate-ink-faint py-4 text-center">
        Loading documents...
      </div>
    );
  }

  const visibleDocuments = excludeIds && excludeIds.length > 0
    ? documents.filter(d => !excludeIds.includes(d.id))
    : documents;

  if (visibleDocuments.length === 0) {
    return (
      <div className="text-sm text-ink-faint dark:text-plate-ink-faint py-6 text-center border border-dashed border-ink/15 dark:border-plate-ink/20 rounded-lg">
        No documents attached to this case yet.
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-ink/15 dark:border-plate-ink/20 overflow-x-auto">
      <table className="w-full text-left border-collapse">
        <thead className="bg-paper dark:bg-plate border-b border-ink/10 dark:border-plate-ink/15">
          <tr>
            <th className={thCls}>Document Name</th>
            <th className={thCls}>Document Type</th>
            <th className={thCls}>Size</th>
            <th className={thCls}>Uploaded</th>
            {show820Tags && <th className={thCls}>Aspect</th>}
            <th className={`${thCls} text-right`}><span className="sr-only">Actions</span></th>
          </tr>
        </thead>
        <tbody>
          {visibleDocuments.map(doc => {
            const IconComponent = getFileIcon(doc.fileType);
            const canPreview = isImage(doc.fileType) || isPdf(doc.fileType);
            const oversized = doc.fileSize > DOHA_MAX_BYTES;
            const isEditing = editingId === doc.id;
            const { ext } = splitFileName(doc.fileName);

            return (
              <tr key={doc.id} className="border-b border-ink/10 dark:border-plate-ink/15 last:border-b-0 align-top hover:bg-ink/[0.02] dark:hover:bg-plate-ink/[0.03] transition-colors">
                {/* Document Name */}
                <td className="px-3 py-2.5 min-w-[220px]">
                  <div className="flex items-start gap-2.5">
                    {thumbnails[doc.id] ? (
                      <img
                        src={thumbnails[doc.id]}
                        alt=""
                        className="w-9 h-9 rounded object-cover border border-ink/10 dark:border-plate-ink/15 shrink-0"
                      />
                    ) : (
                      <div className="w-9 h-9 rounded bg-ink/[0.05] dark:bg-plate-ink/10 flex items-center justify-center shrink-0">
                        <IconComponent className="w-4 h-4 text-ink-soft dark:text-plate-ink-soft" />
                      </div>
                    )}
                    <div className="min-w-0 flex-1">
                      {isEditing ? (
                        <>
                          <div className="flex items-center gap-1">
                            <input
                              autoFocus
                              value={editBase}
                              onChange={e => { setEditBase(e.target.value); setEditError(null); }}
                              onKeyDown={e => {
                                if (e.key === 'Enter') { e.preventDefault(); void saveEdit(doc); }
                                if (e.key === 'Escape') cancelEdit();
                              }}
                              aria-label="Document name"
                              className="min-w-0 flex-1 px-2 py-1 text-[12.5px] bg-paper-2 dark:bg-plate-card border border-ink/15 dark:border-plate-ink/20 rounded-md text-ink dark:text-plate-ink outline-none focus:border-edamame"
                            />
                            {ext && <span className="text-[12px] text-ink-faint dark:text-plate-ink-faint">{ext}</span>}
                          </div>
                          {editError && <p className="mt-1 text-[11px] text-red-600 dark:text-red-400">{editError}</p>}
                        </>
                      ) : (
                        <p className="text-[13px] font-medium text-ink dark:text-plate-ink break-words">{doc.fileName}</p>
                      )}
                      {oversized && (
                        <p
                          title="This file is over 5MB and will be rejected by the Department of Home Affairs."
                          className="mt-1 flex items-center gap-1.5 text-[11px] font-semibold text-amber-600 dark:text-amber-400"
                        >
                          <AlertTriangle className="w-3 h-3 shrink-0" />
                          <span>Over 5MB — will be rejected by DoHA.</span>
                          {onCompressDoc && (
                            <button
                              type="button"
                              onClick={() => onCompressDoc(doc)}
                              className="inline-flex items-center gap-1 underline decoration-amber-400 underline-offset-2 hover:text-amber-700 dark:hover:text-amber-300 transition-colors"
                            >
                              <Package className="w-3 h-3" /> Compress
                            </button>
                          )}
                        </p>
                      )}
                    </div>
                  </div>
                </td>

                {/* Document Type */}
                <td className="px-3 py-2.5 min-w-[170px]">
                  {isEditing ? (
                    <DocumentTypePicker value={editType} onChange={setEditType} placeholder="Set type" compact className="w-48" />
                  ) : doc.documentTypeCode ? (
                    <DocumentTypeBadge code={doc.documentTypeCode} />
                  ) : (
                    <span className="text-[12px] text-ink-faint dark:text-plate-ink-faint">—</span>
                  )}
                </td>

                {/* Size */}
                <td className="px-3 py-2.5 whitespace-nowrap text-[12px] text-ink-soft dark:text-plate-ink-soft">{formatFileSize(doc.fileSize)}</td>

                {/* Uploaded */}
                <td className="px-3 py-2.5 whitespace-nowrap text-[12px] text-ink-soft dark:text-plate-ink-soft">
                  {format(new Date(doc.uploadedAt), 'dd MMM yyyy, h:mm a')}
                </td>

                {/* 820 aspect tag */}
                {show820Tags && (
                  <td className="px-3 py-2.5">
                    {editingTagId === doc.id ? (
                      <select
                        autoFocus
                        value={doc.aspectTag ?? ''}
                        onChange={(e) => handleAssignAspect(doc, (e.target.value || undefined) as Aspect820 | undefined)}
                        onBlur={() => setEditingTagId(null)}
                        className="text-[11px] font-semibold px-2 py-0.5 rounded-md border border-ink/20 dark:border-plate-ink/25 bg-paper-2 dark:bg-plate-card text-ink dark:text-plate-ink focus:outline-none focus:ring-2 focus:ring-edamame/30"
                      >
                        <option value="">— Untagged —</option>
                        {ASPECT_ORDER_820.map(k => (
                          <option key={k} value={k}>{ASPECTS_820[k].label}</option>
                        ))}
                      </select>
                    ) : doc.aspectTag ? (
                      <button
                        type="button"
                        onClick={() => setEditingTagId(doc.id)}
                        title={`Aspect: ${ASPECTS_820[doc.aspectTag].label} — click to reassign`}
                        className="inline-flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-[0.1em] pl-1.5 pr-2 py-0.5 rounded-sm border-l-2 transition-all hover:brightness-110 dark:hover:brightness-125"
                        style={{
                          color: ASPECTS_820[doc.aspectTag].color,
                          backgroundColor: `${ASPECTS_820[doc.aspectTag].color}14`,
                          borderLeftColor: ASPECTS_820[doc.aspectTag].color,
                        }}
                      >
                        {ASPECTS_820[doc.aspectTag].label}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setEditingTagId(doc.id)}
                        title="Click to tag with an aspect of the relationship"
                        className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-[0.1em] px-1.5 py-0.5 rounded-sm border border-dashed border-ink/20 dark:border-plate-ink/25 text-ink-faint dark:text-plate-ink-faint hover:text-edamame hover:border-edamame/60 transition-colors"
                      >
                        + Tag aspect
                      </button>
                    )}
                  </td>
                )}

                {/* Actions */}
                <td className="px-3 py-2.5">
                  <div className="flex items-center justify-end gap-0.5">
                    {isEditing ? (
                      <>
                        <button
                          type="button"
                          onClick={() => void saveEdit(doc)}
                          disabled={savingEdit}
                          title="Save"
                          aria-label="Save changes"
                          className={`${iconBtnCls} text-edamame hover:text-edamame-600 disabled:opacity-40`}
                        >
                          <Check className="w-4 h-4" />
                        </button>
                        <button type="button" onClick={cancelEdit} title="Cancel" aria-label="Cancel editing" className={iconBtnCls}>
                          <X className="w-4 h-4" />
                        </button>
                      </>
                    ) : (
                      <>
                        {canPreview && (
                          <button onClick={() => handlePreview(doc)} title="Preview" aria-label="Preview" className={`${iconBtnCls} hover:text-edamame`}>
                            <Eye className="w-4 h-4" />
                          </button>
                        )}
                        <button onClick={() => handleDownload(doc)} title="Download" aria-label="Download" className={`${iconBtnCls} hover:text-edamame`}>
                          <Download className="w-4 h-4" />
                        </button>
                        <button onClick={() => startEdit(doc)} title="Edit name and document type" aria-label="Edit" className={`${iconBtnCls} hover:text-edamame`}>
                          <Pencil className="w-4 h-4" />
                        </button>
                        {canDelete && (confirmDeleteId === doc.id ? (
                          <div className="flex items-center gap-1 ml-1">
                            <button
                              onClick={() => handleDelete(doc.id)}
                              className="px-2 py-1 text-xs rounded bg-red-600 text-white hover:bg-red-700 transition-colors"
                            >
                              Confirm
                            </button>
                            <button
                              onClick={() => setConfirmDeleteId(null)}
                              className="px-2 py-1 text-xs rounded bg-ink/10 dark:bg-plate-ink/15 text-ink-soft dark:text-plate-ink-soft hover:bg-ink/15 dark:hover:bg-plate-ink/25 transition-colors"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            onClick={() => setConfirmDeleteId(doc.id)}
                            title="Delete"
                            aria-label="Delete"
                            className={`${iconBtnCls} hover:text-red-600`}
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        ))}
                      </>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};

export default DocumentList;
