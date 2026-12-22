// Admin console: Rule updates. The one screen that writes. A rule starts as a draft only admins see;
// publishing shows it to every firm. Published rules can't be edited, only withdrawn.
import React, { useCallback, useId, useState } from 'react';
import { adminApi, type AdminRule, type AdminRuleDraft } from '../../services/adminApi';
import { APPLIES_TO_LABELS, RULE_KIND_LABELS } from '../../lib/ruleUpdates';
import { SYSTEM_VISA_TYPES, displaySubclassCode } from '../../lib/visaTypes';
import { EmptyState, ErrorPanel, PageHeader, Skeleton, Tag, When, buttonSecondary, focusRing, inputClass, linkClass, panelClass, useAdminData } from './adminUi';

const primary = `inline-flex h-9 items-center rounded-lg bg-ink px-4 text-sm font-semibold text-paper hover:bg-ink/85 disabled:opacity-60 ${focusRing}`;
const areaClass = `${inputClass.replace('h-9 ', '')} w-full py-2`;
const SUBCLASSES = [...new Set(SYSTEM_VISA_TYPES.map(v => v.subclass))];
const TONES = { draft: 'neutral', published: 'good', withdrawn: 'bad' } as const;

const EMPTY: AdminRuleDraft = {
  title: '', summary: '', kind: 'other', subclasses: [], jurisdiction: 'AU', effective_on: null, applies_to: 'unknown',
  source_name: '', source_url: '', quote: '', task_title: null, task_description: null,
};

export const RulesScreen: React.FC = () => {
  const load = useCallback(() => adminApi.rules(), []);
  const { data, error, loading, reload } = useAdminData(load);
  const [editing, setEditing] = useState<AdminRule | 'new' | null>(null);
  const done = () => { setEditing(null); void reload(); };

  return (
    <>
      <PageHeader
        title="Rule updates"
        description="Immigration rule changes shown to every firm. Save a draft, have someone check it against the source, then publish it."
        actions={editing === null && <button type="button" onClick={() => setEditing('new')} className={primary}>New rule update</button>}
      />
      {editing !== null && (
        <RuleForm key={editing === 'new' ? 'new' : editing.id} rule={editing === 'new' ? null : editing} onDone={done} onCancel={() => setEditing(null)} />
      )}
      {error ? <ErrorPanel error={error} onRetry={reload} /> : loading && !data ? <Skeleton label="Loading rule updates" /> : data && data.length === 0 ? (
        editing === null && <EmptyState title="No rule updates yet">Firms see nothing until you publish one.</EmptyState>
      ) : (
        <ul className="space-y-3">
          {data?.map(r => <RuleItem key={r.id} rule={r} onEdit={() => setEditing(r)} onChanged={reload} />)}
        </ul>
      )}
    </>
  );
};

const RuleItem: React.FC<{ rule: AdminRule; onEdit: () => void; onChanged: () => Promise<void> }> = ({ rule, onEdit, onChanged }) => {
  const [asking, setAsking] = useState<'publish' | 'withdraw' | 'delete' | null>(null);
  const [checkedBy, setCheckedBy] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const uid = useId();

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await work();
      setAsking(null);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <li className={`${panelClass} p-5`}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-[15px] font-semibold text-ink">{rule.title}</h2>
        <Tag tone={TONES[rule.status]}>{rule.status[0].toUpperCase() + rule.status.slice(1)}</Tag>
      </div>
      {rule.summary && <p className="mt-1 max-w-[80ch] whitespace-pre-line text-sm text-ink-soft">{rule.summary}</p>}
      {rule.quote && <blockquote className="mt-2 max-w-[80ch] whitespace-pre-line border-l-2 border-ink/15 pl-3 text-sm text-ink-soft">{rule.quote}</blockquote>}
      <p className="mt-2 text-xs text-ink-soft">
        {rule.subclasses.length ? rule.subclasses.map(displaySubclassCode).join(', ') : 'All visas'} ({rule.jurisdiction})
        {' · '}{APPLIES_TO_LABELS[rule.applies_to as keyof typeof APPLIES_TO_LABELS]}
        {rule.effective_on && ` · starts ${rule.effective_on}`}
        {rule.source_url && <>{' · '}<a href={rule.source_url} target="_blank" rel="noopener noreferrer" className={linkClass}>{rule.source_name || 'Source'}</a></>}
      </p>
      <p className="mt-1 text-xs text-ink-soft">{rule.task_title ? `Task offered: ${rule.task_title}` : 'Information only, no task'}</p>
      {rule.published_at && <p className="mt-1 text-xs text-ink-faint">Checked by {rule.checked_by}, published <When value={rule.published_at} /></p>}

      {asking === null ? (
        <div className="mt-3 flex flex-wrap gap-2">
          {rule.status === 'draft' && <>
            <button type="button" onClick={onEdit} className={buttonSecondary}>Edit</button>
            <button type="button" onClick={() => setAsking('publish')} className={buttonSecondary}>Publish</button>
            <button type="button" onClick={() => setAsking('delete')} className={buttonSecondary}>Delete draft</button>
          </>}
          {rule.status === 'published' && <button type="button" onClick={() => setAsking('withdraw')} className={buttonSecondary}>Withdraw</button>}
        </div>
      ) : (
        <form
          className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-4"
          onSubmit={e => {
            e.preventDefault();
            void run(() => asking === 'publish' ? adminApi.publishRule(rule.id, checkedBy) : asking === 'withdraw' ? adminApi.withdrawRule(rule.id) : adminApi.deleteRule(rule.id));
          }}
        >
          <p className="text-sm text-ink">
            {asking === 'publish' && "Every firm will see this straight away, and it can't be edited afterwards, only withdrawn."}
            {asking === 'withdraw' && "Firms that did nothing with it stop seeing it. Firms that added its task see that it was withdrawn. This can't be undone."}
            {asking === 'delete' && "Delete this draft? This can't be undone."}
          </p>
          {asking === 'publish' && (
            <div className="mt-3">
              <label htmlFor={`${uid}-by`} className="block text-sm font-medium text-ink">Who checked it against the source?</label>
              <input id={`${uid}-by`} value={checkedBy} onChange={e => setCheckedBy(e.target.value)} required maxLength={120} className={`${inputClass} mt-1 w-full max-w-xs`} />
            </div>
          )}
          {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
          <div className="mt-3 flex gap-2">
            <button type="submit" disabled={busy} className={primary}>{busy ? 'Working…' : { publish: 'Publish to every firm', withdraw: 'Withdraw', delete: 'Delete draft' }[asking]}</button>
            <button type="button" disabled={busy} onClick={() => { setAsking(null); setError(''); }} className={buttonSecondary}>Cancel</button>
          </div>
        </form>
      )}
    </li>
  );
};

const RuleForm: React.FC<{ rule: AdminRule | null; onDone: () => void; onCancel: () => void }> = ({ rule, onDone, onCancel }) => {
  const uid = useId();
  const [draft, setDraft] = useState<AdminRuleDraft>(() => {
    if (!rule) return EMPTY;
    return Object.fromEntries(Object.keys(EMPTY).map(k => [k, rule[k as keyof AdminRuleDraft]])) as unknown as AdminRuleDraft;
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = <K extends keyof AdminRuleDraft>(key: K, value: AdminRuleDraft[K]) => setDraft(d => ({ ...d, [key]: value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await adminApi.saveRule(draft, rule?.id);
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save.");
      setBusy(false);
    }
  };

  const field = (key: 'title' | 'source_name' | 'source_url' | 'task_title', label: string, hint?: string, type = 'text') => (
    <div>
      <label htmlFor={`${uid}-${key}`} className="block text-sm font-medium text-ink">{label}</label>
      <input id={`${uid}-${key}`} type={type} value={draft[key] ?? ''} onChange={e => set(key, e.target.value)} className={`${inputClass} mt-1 w-full`} />
      {hint && <p className="mt-1 text-xs text-ink-faint">{hint}</p>}
    </div>
  );
  const area = (key: 'summary' | 'quote' | 'task_description', label: string, hint?: string) => (
    <div>
      <label htmlFor={`${uid}-${key}`} className="block text-sm font-medium text-ink">{label}</label>
      <textarea id={`${uid}-${key}`} rows={3} value={draft[key] ?? ''} onChange={e => set(key, e.target.value)} className={`${areaClass} mt-1`} />
      {hint && <p className="mt-1 text-xs text-ink-faint">{hint}</p>}
    </div>
  );
  const select = (key: 'kind' | 'applies_to' | 'jurisdiction', label: string, options: Record<string, string>) => (
    <div>
      <label htmlFor={`${uid}-${key}`} className="block text-sm font-medium text-ink">{label}</label>
      <select id={`${uid}-${key}`} value={draft[key]} onChange={e => set(key, e.target.value)} className={`${inputClass} mt-1 w-full`}>
        {Object.entries(options).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </div>
  );

  return (
    <form onSubmit={submit} className={`${panelClass} mb-8 grid gap-4 p-6`}>
      <h2 className="text-[15px] font-semibold text-ink">{rule ? 'Edit draft' : 'New rule update'}</h2>
      {field('title', 'Title', 'Short and plain, e.g. "Student visa: proof of funds goes up".')}
      {area('summary', 'What changed, in plain words')}
      <div className="grid gap-4 sm:grid-cols-2">
        {select('kind', 'Type of change', RULE_KIND_LABELS)}
        {select('applies_to', 'Who it applies to', APPLIES_TO_LABELS)}
        {select('jurisdiction', 'Country', { AU: 'Australia', NZ: 'New Zealand' })}
        <div>
          <label htmlFor={`${uid}-effective`} className="block text-sm font-medium text-ink">Starts on</label>
          <input id={`${uid}-effective`} type="date" value={draft.effective_on ?? ''} onChange={e => set('effective_on', e.target.value || null)} className={`${inputClass} mt-1 w-full`} />
        </div>
      </div>
      <fieldset>
        <legend className="text-sm font-medium text-ink">Visas</legend>
        <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
          {[...new Set([...SUBCLASSES, ...draft.subclasses])].map(s => (
            <label key={s} className="flex items-center gap-1.5 text-sm text-ink">
              <input
                type="checkbox"
                checked={draft.subclasses.includes(s)}
                onChange={e => set('subclasses', e.target.checked ? [...draft.subclasses, s] : draft.subclasses.filter(x => x !== s))}
              />
              {displaySubclassCode(s)}
            </label>
          ))}
        </div>
        <p className="mt-1 text-xs text-ink-faint">Leave all unticked for something that isn&rsquo;t about one visa. No cases are listed for those.</p>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        {field('source_name', 'Source', 'e.g. Department of Home Affairs')}
        {field('source_url', 'Link to the source', 'Must start with https://', 'url')}
      </div>
      {area('quote', 'Quote from the source', 'The exact words that say what changed. Keep it short.')}
      {field('task_title', 'Task to offer for affected cases (optional)', 'Leave empty if there is nothing to do.')}
      {!!draft.task_title?.trim() && area('task_description', 'What the task involves (optional)')}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className={primary}>{busy ? 'Saving…' : 'Save draft'}</button>
        <button type="button" disabled={busy} onClick={onCancel} className={buttonSecondary}>Cancel</button>
      </div>
    </form>
  );
};
