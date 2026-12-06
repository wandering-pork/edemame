import React, { useState } from 'react';
import { Plus, Trash2, X, Check } from 'lucide-react';
import type { DocumentChecklistItem } from '../../types';
import { DocumentTypePicker } from '../DocumentTypePicker';
import { useDocumentTypes } from '@/contexts/DocumentTypeContext';
import { suggestDocumentTypeCode } from '../../lib/documentTypes';
import {
  groupChecklist, validateCategoryName, renameCategory, removeCategory, renameItem, removeItem, addItemToCategory,
} from '../../lib/checklistEdit';

interface ChecklistDraftEditorProps {
  items: DocumentChecklistItem[];
  onChange: (items: DocumentChecklistItem[]) => void;
  caseId: string;
  /** Categories to offer even though they have no items yet — they only stay once an item is added. */
  initialEmptyCategories?: string[];
}

const inputCls =
  'px-2.5 py-1.5 bg-paper-2 dark:bg-plate-card border border-ink/15 dark:border-plate-ink/20 rounded-lg text-ink dark:text-plate-ink outline-none focus:border-edamame';

/**
 * Edits a checklist draft in place: rename categories and items, add or delete
 * either, and set each item's Document Type. Used by the Checklist tab's Edit
 * mode and by the review step of the Document Checklist Generator, so both
 * behave the same. Nothing is persisted here — the owner decides when the
 * draft is saved or discarded.
 */
export const ChecklistDraftEditor: React.FC<ChecklistDraftEditorProps> = ({
  items, onChange, caseId, initialEmptyCategories = [],
}) => {
  const { documentTypes } = useDocumentTypes();
  const [emptyCategories, setEmptyCategories] = useState<string[]>(initialEmptyCategories);
  const [addingItemIn, setAddingItemIn] = useState<string | null>(null);
  const [newItemLabel, setNewItemLabel] = useState('');
  const [newItemType, setNewItemType] = useState<string | undefined>(undefined);
  const [addingCategory, setAddingCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [confirmDeleteCategory, setConfirmDeleteCategory] = useState<string | null>(null);
  const [error, setError] = useState<{ scope: string; message: string } | null>(null);

  const groups = groupChecklist(items, emptyCategories);
  const names = groups.map(g => g.category);

  const commitCategoryName = (from: string, input: HTMLInputElement) => {
    if (input.value.trim() === from) { input.value = from; return; }
    const message = validateCategoryName(input.value, names, from);
    if (message) {
      setError({ scope: `cat:${from}`, message });
      input.value = from;
      return;
    }
    setError(null);
    const to = input.value.trim();
    onChange(renameCategory(items, from, to));
    setEmptyCategories(prev => prev.map(c => (c === from ? to : c)));
  };

  const commitItemName = (id: string, current: string, input: HTMLInputElement) => {
    if (!input.value.trim()) { input.value = current; return; }
    onChange(renameItem(items, id, input.value));
  };

  const deleteItem = (item: DocumentChecklistItem, category: string, isLastInCategory: boolean) => {
    onChange(removeItem(items, item.id));
    // Deleting the last item leaves the category in place, so it can be refilled or deleted on purpose.
    if (isLastInCategory) setEmptyCategories(prev => (prev.includes(category) ? prev : [...prev, category]));
  };

  const deleteCategory = (category: string) => {
    onChange(removeCategory(items, category));
    setEmptyCategories(prev => prev.filter(c => c !== category));
    setConfirmDeleteCategory(null);
  };

  const closeAddItem = () => {
    setAddingItemIn(null);
    setNewItemLabel('');
    setNewItemType(undefined);
  };

  const submitNewItem = (category: string) => {
    if (!newItemLabel.trim()) return;
    onChange(addItemToCategory(items, {
      caseId,
      category,
      label: newItemLabel,
      documentTypeCode: newItemType || suggestDocumentTypeCode(newItemLabel, documentTypes),
    }));
    setEmptyCategories(prev => prev.filter(c => c !== category));
    closeAddItem();
  };

  const closeAddCategory = () => {
    setAddingCategory(false);
    setNewCategoryName('');
    setError(null);
  };

  const submitNewCategory = () => {
    const message = validateCategoryName(newCategoryName, names);
    if (message) { setError({ scope: 'new-category', message }); return; }
    setEmptyCategories(prev => [...prev, newCategoryName.trim()]);
    setAddingItemIn(newCategoryName.trim());
    closeAddCategory();
  };

  return (
    <div className="space-y-5">
      {groups.map(({ category, items: groupItems }) => {
        const categoryError = error?.scope === `cat:${category}` ? error.message : null;
        return (
          <div key={category}>
            <div className="flex items-center gap-2 mb-1.5">
              <input
                key={category}
                defaultValue={category}
                aria-label="Category name"
                onBlur={e => commitCategoryName(category, e.currentTarget)}
                onKeyDown={e => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                  if (e.key === 'Escape') { e.currentTarget.value = category; e.currentTarget.blur(); }
                }}
                className={`${inputCls} flex-1 min-w-0 text-[12.5px] font-bold`}
              />
              {confirmDeleteCategory === category ? (
                <div className="flex items-center gap-1.5 text-[11px] flex-shrink-0">
                  <span className="text-red-600 dark:text-red-400 font-semibold">
                    Delete {groupItems.length} {groupItems.length === 1 ? 'item' : 'items'}?
                  </span>
                  <button type="button" onClick={() => deleteCategory(category)} className="px-2 py-1 rounded-md bg-red-600 hover:bg-red-700 text-white font-bold">Delete</button>
                  <button type="button" onClick={() => setConfirmDeleteCategory(null)} className="px-2 py-1 rounded-md text-ink-soft dark:text-plate-ink-soft hover:bg-ink/5 dark:hover:bg-plate-ink/10 font-bold">Keep</button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => (groupItems.length === 0 ? deleteCategory(category) : setConfirmDeleteCategory(category))}
                  title="Delete category"
                  aria-label={`Delete category ${category}`}
                  className="p-1.5 rounded-md text-ink-soft/50 dark:text-plate-ink-soft/50 hover:text-red-500 dark:hover:text-red-400 hover:bg-red-500/[0.08] flex-shrink-0"
                >
                  <Trash2 size={14} />
                </button>
              )}
            </div>
            {categoryError && <p className="text-[11px] text-red-600 dark:text-red-400 mb-1.5">{categoryError}</p>}

            <div className="rounded-xl border border-ink/15 dark:border-plate-ink/20">
              {groupItems.map(item => (
                <div key={item.id} className="flex items-center gap-2 px-3 py-2 border-b border-ink/10 dark:border-plate-ink/15">
                  <input
                    key={item.label}
                    defaultValue={item.label}
                    aria-label="Document name"
                    onBlur={e => commitItemName(item.id, item.label, e.currentTarget)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') e.currentTarget.blur();
                      if (e.key === 'Escape') { e.currentTarget.value = item.label; e.currentTarget.blur(); }
                    }}
                    className={`${inputCls} flex-1 min-w-0 text-[12.5px] font-semibold`}
                  />
                  <DocumentTypePicker
                    value={item.documentTypeCode}
                    onChange={code => onChange(items.map(i => (i.id === item.id ? { ...i, documentTypeCode: code } : i)))}
                    placeholder="Set type"
                    compact
                    className="w-48 flex-shrink-0"
                  />
                  <button
                    type="button"
                    onClick={() => deleteItem(item, category, groupItems.length === 1)}
                    title="Delete item"
                    aria-label={`Delete ${item.label}`}
                    className="p-1.5 rounded-md text-ink-soft/50 dark:text-plate-ink-soft/50 hover:text-red-500 dark:hover:text-red-400 hover:bg-red-500/[0.08] flex-shrink-0"
                  >
                    <Trash2 size={13} />
                  </button>
                </div>
              ))}

              {addingItemIn === category ? (
                <div className="flex flex-col sm:flex-row sm:items-center gap-2 px-3 py-2.5 bg-paper dark:bg-plate/40 rounded-b-xl">
                  <input
                    autoFocus
                    value={newItemLabel}
                    onChange={e => setNewItemLabel(e.target.value)}
                    onKeyDown={e => {
                      if (e.key === 'Enter') { e.preventDefault(); submitNewItem(category); }
                      if (e.key === 'Escape') closeAddItem();
                    }}
                    placeholder="Document name"
                    aria-label="New document name"
                    className={`${inputCls} flex-1 min-w-0 text-[12.5px]`}
                  />
                  <DocumentTypePicker
                    value={newItemType}
                    onChange={setNewItemType}
                    placeholder="Document type"
                    compact
                    className="sm:w-48 flex-shrink-0"
                  />
                  <div className="flex items-center gap-1 flex-shrink-0">
                    <button
                      type="button"
                      onClick={() => submitNewItem(category)}
                      disabled={!newItemLabel.trim()}
                      aria-label="Add item"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-edamame hover:bg-edamame-600 disabled:opacity-40 text-white text-[11.5px] font-bold"
                    >
                      <Check size={12} /> Add
                    </button>
                    <button
                      type="button"
                      onClick={closeAddItem}
                      title="Cancel"
                      aria-label="Cancel adding item"
                      className="p-1.5 rounded-md text-ink-soft/60 dark:text-plate-ink-soft/60 hover:text-ink dark:hover:text-plate-ink hover:bg-ink/5 dark:hover:bg-plate-ink/10"
                    >
                      <X size={14} />
                    </button>
                  </div>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => { setAddingItemIn(category); setNewItemLabel(''); setNewItemType(undefined); }}
                  className="w-full flex items-center gap-1.5 px-3 py-2 text-[11.5px] font-bold text-ink-faint dark:text-plate-ink-faint hover:text-edamame hover:bg-edamame/[0.05] rounded-b-xl transition-colors"
                >
                  <Plus size={12} /> Add item
                </button>
              )}
            </div>
          </div>
        );
      })}

      {addingCategory ? (
        <div>
          <div className="flex items-center gap-2">
            <input
              autoFocus
              value={newCategoryName}
              onChange={e => setNewCategoryName(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') { e.preventDefault(); submitNewCategory(); }
                if (e.key === 'Escape') closeAddCategory();
              }}
              placeholder="Category name"
              aria-label="New category name"
              className={`${inputCls} flex-1 min-w-0 text-[12.5px] font-bold`}
            />
            <button
              type="button"
              onClick={submitNewCategory}
              disabled={!newCategoryName.trim()}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-edamame hover:bg-edamame-600 disabled:opacity-40 text-white text-[11.5px] font-bold"
            >
              <Check size={12} /> Add
            </button>
            <button
              type="button"
              onClick={closeAddCategory}
              title="Cancel"
              aria-label="Cancel adding category"
              className="p-1.5 rounded-md text-ink-soft/60 dark:text-plate-ink-soft/60 hover:text-ink dark:hover:text-plate-ink hover:bg-ink/5 dark:hover:bg-plate-ink/10"
            >
              <X size={14} />
            </button>
          </div>
          {error?.scope === 'new-category' && <p className="text-[11px] text-red-600 dark:text-red-400 mt-1.5">{error.message}</p>}
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setAddingCategory(true)}
          className="inline-flex items-center gap-1.5 text-[12px] font-bold px-3 py-2 rounded-xl border border-dashed border-ink/20 dark:border-plate-ink/25 text-ink-soft dark:text-plate-ink-soft hover:border-edamame hover:text-edamame transition-colors"
        >
          <Plus size={13} /> Add category
        </button>
      )}
    </div>
  );
};

export default ChecklistDraftEditor;
