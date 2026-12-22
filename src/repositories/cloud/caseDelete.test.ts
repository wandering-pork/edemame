import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  calls: [] as string[],
  docRows: [] as any[],
  removed: [] as string[][],
  uploads: [] as { path: string; type: string }[],
  removeError: null as Error | null,
}));

vi.mock('@/lib/supabaseClient', () => ({
  supabase: {
    from: (table: string) => {
      let op = 'select';
      const query: any = {
        select: () => query,
        delete: () => { op = 'delete'; return query; },
        upsert: () => { op = 'upsert'; return query; },
        eq: () => query,
        order: () => query,
        range: () => query,
        then: (resolve: any) => {
          h.calls.push(`${table}.${op}`);
          return Promise.resolve({ data: op === 'select' ? h.docRows : null, error: null }).then(resolve);
        },
      };
      return query;
    },
    storage: {
      from: () => ({
        remove: async (paths: string[]) => {
          h.calls.push('storage.remove');
          h.removed.push(paths);
          return { data: [], error: h.removeError };
        },
        upload: async (path: string, body: Blob) => {
          h.uploads.push({ path, type: body.type });
          return { data: {}, error: null };
        },
      }),
    },
  },
}));

import { createCloudRepositories } from './index';

const repos = createCloudRepositories('user-1', 'firm-1');
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

beforeEach(() => {
  Object.assign(h, { calls: [], docRows: [], removed: [], uploads: [], removeError: null });
});

describe('deleting a cloud case', () => {
  it("removes the case's uploaded files, in both possible folders, before the case", async () => {
    h.docRows = [
      { id: 'd1', case_id: 'c1', user_id: 'user-2', file_path: 'documents/c1/passport.pdf' },
      { id: 'd2', case_id: 'c1', user_id: null, file_path: 'documents/c1/lease.docx' },
    ];
    await repos.cases.delete('c1');
    expect(h.removed.flat()).toEqual([
      'firm-1/documents/c1/passport.pdf',
      'user-2/documents/c1/passport.pdf',
      'firm-1/documents/c1/lease.docx',
    ]);
    expect(h.calls).toEqual(['documents.select', 'storage.remove', 'cases.delete']);
  });

  it('keeps the case when its files could not be removed, so it can be retried', async () => {
    h.docRows = [{ id: 'd1', case_id: 'c1', user_id: 'user-1', file_path: 'documents/c1/passport.pdf' }];
    h.removeError = new Error('storage down');
    await expect(repos.cases.delete('c1')).rejects.toThrow('storage down');
    expect(h.calls).not.toContain('cases.delete');
  });

  it('skips storage for a case with no files', async () => {
    await repos.cases.delete('c1');
    expect(h.calls).toEqual(['documents.select', 'cases.delete']);
  });
});

describe('uploading to the cloud', () => {
  it('gives a Word file its type when the browser reports none', async () => {
    const doc: any = { id: 'd1', caseId: 'c1', fileName: 'Letter.DOCX', filePath: 'documents/c1/Letter.DOCX', fileType: '', fileSize: 1, uploadedAt: '' };
    await repos.documents.create(doc, new Blob(['x'], { type: '' }));
    expect(h.uploads).toEqual([{ path: 'firm-1/documents/c1/Letter.DOCX', type: DOCX }]);
  });
});
