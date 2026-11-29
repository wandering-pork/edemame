import { describe, it, expect } from 'vitest';
import type { DocumentChecklistItem } from '../types';
import {
  groupChecklist, validateCategoryName, renameCategory, removeCategory, renameItem, removeItem, addItemToCategory,
} from './checklistEdit';

const item = (id: string, category: string | undefined, label = id): DocumentChecklistItem => ({
  id, caseId: 'c1', label, status: 'pending', category,
});
const items = [item('a', 'Identity'), item('b', 'Skills'), item('c', 'Identity'), item('d', undefined)];

describe('groupChecklist', () => {
  it('groups by category in order of first appearance and keeps uncategorised items together', () => {
    const groups = groupChecklist(items);
    expect(groups.map(g => g.category)).toEqual(['Identity', 'Skills', 'Uncategorised']);
    expect(groups[0].items.map(i => i.id)).toEqual(['a', 'c']);
  });

  it('lists still-empty categories after the real ones, without duplicating a real one', () => {
    const groups = groupChecklist(items, ['Health', 'Skills']);
    expect(groups.map(g => g.category)).toEqual(['Identity', 'Skills', 'Uncategorised', 'Health']);
    expect(groups[3].items).toEqual([]);
  });
});

describe('validateCategoryName', () => {
  it('rejects blank names and case-insensitive duplicates', () => {
    expect(validateCategoryName('  ', ['Identity'])).toMatch(/Enter/);
    expect(validateCategoryName('identity', ['Identity'])).toMatch(/already exists/);
  });

  it('allows keeping the current name and a new one', () => {
    expect(validateCategoryName('Identity', ['Identity', 'Skills'], 'Identity')).toBeNull();
    expect(validateCategoryName('Health', ['Identity'])).toBeNull();
  });
});

describe('edits', () => {
  it('renames a category on all of its items only', () => {
    const next = renameCategory(items, 'Identity', ' Who they are ');
    expect(next.filter(i => i.category === 'Who they are').map(i => i.id)).toEqual(['a', 'c']);
    expect(next.find(i => i.id === 'b')?.category).toBe('Skills');
  });

  it('removes a whole category, including the uncategorised bucket', () => {
    expect(removeCategory(items, 'Identity').map(i => i.id)).toEqual(['b', 'd']);
    expect(removeCategory(items, 'Uncategorised').map(i => i.id)).toEqual(['a', 'b', 'c']);
  });

  it('renames an item but ignores a blank name', () => {
    expect(renameItem(items, 'a', ' Passport ').find(i => i.id === 'a')?.label).toBe('Passport');
    expect(renameItem(items, 'a', '   ')).toBe(items);
  });

  it('removes one item', () => {
    expect(removeItem(items, 'b').map(i => i.id)).toEqual(['a', 'c', 'd']);
  });

  it('adds a manual item to a category and ignores a blank label', () => {
    const next = addItemToCategory(items, { caseId: 'c1', category: 'Skills', label: ' Reference ', documentTypeCode: 'REF' });
    const added = next[next.length - 1];
    expect(added).toMatchObject({ label: 'Reference', category: 'Skills', status: 'pending', manuallyAdded: true, documentTypeCode: 'REF' });
    expect(addItemToCategory(items, { caseId: 'c1', category: 'Skills', label: ' ' })).toBe(items);
  });
});
