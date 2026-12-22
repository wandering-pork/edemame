import { supabase } from '@/lib/supabaseClient';

/** Supabase Storage removes at most 1000 objects per request. */
const REMOVE_BATCH = 1000;

/**
 * Every place a document's file can live: the firm folder, plus the creator's
 * own folder used before firms existed. Removing a path that isn't there is
 * not an error, so callers always pass both.
 */
export function documentBlobPaths(firmId: string, doc: { filePath: string; userId?: string | null }): string[] {
  const paths = [`${firmId}/${doc.filePath}`];
  if (doc.userId) paths.push(`${doc.userId}/${doc.filePath}`);
  return paths;
}

export async function removeDocumentBlobs(paths: string[]): Promise<void> {
  const unique = [...new Set(paths)];
  for (let i = 0; i < unique.length; i += REMOVE_BATCH) {
    const { error } = await supabase.storage.from('documents').remove(unique.slice(i, i + REMOVE_BATCH));
    if (error) throw error;
  }
}
