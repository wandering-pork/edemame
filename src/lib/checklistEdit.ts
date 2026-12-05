import { v4 as uuidv4 } from 'uuid';
import type { DocumentChecklistItem } from '../types';

/**
 * Pure rules for editing a checklist draft (Edit mode on the Checklist tab, and
 * the review step of the Document Checklist Generator). A category is not a
 * stored thing of its own: it is just the `category` text on its items, so
 * renaming one rewrites its items and an empty category exists only in the
 * editor until an item is added to it.
 */

export const UNCATEGORISED = 'Uncategorised';

export interface ChecklistGroup {
  category: string;
  items: DocumentChecklistItem[];
}

/** Items grouped by category in order of first appearance, followed by any still-empty categories. */
export function groupChecklist(items: DocumentChecklistItem[], emptyCategories: string[] = []): ChecklistGroup[] {
  const groups = new Map<string, DocumentChecklistItem[]>();
  for (const item of items) {
    const category = item.category || UNCATEGORISED;
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category)!.push(item);
  }
  for (const category of emptyCategories) {
    if (!groups.has(category)) groups.set(category, []);
  }
  return Array.from(groups, ([category, groupItems]) => ({ category, items: groupItems }));
}

/** An error message for an unusable category name, or null when it is fine. `current` is the name being renamed, if any. */
export function validateCategoryName(name: string, existing: string[], current?: string): string | null {
  const trimmed = name.trim();
  if (!trimmed) return 'Enter a category name';
  const clash = existing.some(e => e !== current && e.trim().toLowerCase() === trimmed.toLowerCase());
  return clash ? 'That category already exists' : null;
}

export function renameCategory(items: DocumentChecklistItem[], from: string, to: string): DocumentChecklistItem[] {
  const next = to.trim();
  return items.map(i => ((i.category || UNCATEGORISED) === from ? { ...i, category: next } : i));
}

export function removeCategory(items: DocumentChecklistItem[], category: string): DocumentChecklistItem[] {
  return items.filter(i => (i.category || UNCATEGORISED) !== category);
}

export function renameItem(items: DocumentChecklistItem[], id: string, label: string): DocumentChecklistItem[] {
  const next = label.trim();
  if (!next) return items;
  return items.map(i => (i.id === id ? { ...i, label: next } : i));
}

export function removeItem(items: DocumentChecklistItem[], id: string): DocumentChecklistItem[] {
  return items.filter(i => i.id !== id);
}

export function addItemToCategory(
  items: DocumentChecklistItem[],
  opts: { caseId: string; category: string; label: string; documentTypeCode?: string },
): DocumentChecklistItem[] {
  const label = opts.label.trim();
  if (!label) return items;
  return [
    ...items,
    {
      id: uuidv4(),
      caseId: opts.caseId,
      label,
      status: 'pending',
      category: opts.category,
      manuallyAdded: true,
      documentTypeCode: opts.documentTypeCode,
    },
  ];
}

/**
 * Applies an Edit-mode draft onto the live checklist. The draft decides the
 * structure and what you edited (which items exist, their names, categories,
 * descriptions and Document Types); the live checklist decides link state
 * (status, linked file, the unlink/hand-link flags), so links the automatic pass
 * made while you were editing aren't lost on Save.
 */
export function mergeChecklistEdit(
  current: DocumentChecklistItem[],
  draft: DocumentChecklistItem[],
): DocumentChecklistItem[] {
  const liveById = new Map(current.map(i => [i.id, i]));
  return draft.map(item => {
    const live = liveById.get(item.id);
    if (!live) return item;
    return {
      ...item,
      status: live.status,
      linkedDocumentId: live.linkedDocumentId,
      autoLinkOverridden: live.autoLinkOverridden,
      linkedManually: live.linkedManually,
    };
  });
}
