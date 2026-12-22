import { supabase } from '@/lib/supabaseClient';
import type { RuleChange } from '@/types';

// Offline dev sign-in has no real session, so there's nothing to read as.
const DEV_OFFLINE_AUTH = import.meta.env.DEV && import.meta.env.VITE_DEV_OFFLINE_AUTH === 'true';

// Named columns, not '*': signed-in users have no read access to checked_by (a staff name).
const COLUMNS = 'id, title, summary, kind, subclasses, jurisdiction, effective_on, applies_to, source_name, source_url, quote, task_title, task_description, status, published_at';

/** Every published (or later withdrawn) rule change. Platform-wide, so the same in both storage modes. */
export async function fetchRuleChanges(): Promise<RuleChange[]> {
  if (DEV_OFFLINE_AUTH) return [];
  const { data, error } = await supabase
    .from('rule_changes')
    .select(COLUMNS)
    .order('published_at', { ascending: false })
    .limit(500);
  if (error) throw error;
  return (data ?? []).map((r: any) => ({
    id: r.id,
    title: r.title,
    summary: r.summary,
    kind: r.kind,
    subclasses: r.subclasses ?? [],
    jurisdiction: r.jurisdiction,
    effectiveOn: r.effective_on ?? undefined,
    appliesTo: r.applies_to,
    sourceName: r.source_name,
    sourceUrl: r.source_url,
    quote: r.quote,
    taskTitle: r.task_title ?? undefined,
    taskDescription: r.task_description ?? undefined,
    status: r.status,
    publishedAt: r.published_at,
  }));
}
