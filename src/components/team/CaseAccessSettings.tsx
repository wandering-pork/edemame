import React, { useState } from 'react';
import type { Case, Client, MemberCaseAccess, Task } from '../../types';
import { useFirm } from '../../contexts/FirmContext';
import { supabase } from '../../lib/supabaseClient';
import { accessReasonLabel, caseAccessReason } from '../../lib/caseAccess';
import { chip, chipTone, errorText, faintText, primaryBtn, secondaryBtn, softText } from '../../lib/formStyles';

const OPTIONS: { value: MemberCaseAccess; label: string; detail: string }[] = [
  { value: 'all', label: 'All cases', detail: 'Everyone in the firm can open every client and case.' },
  { value: 'own', label: 'Only their own cases', detail: 'Cases they own, and cases where they have been given a task.' },
];

const PREVIEW_ROWS = 8;

/** Settings > Firm: which cases Members can see, with a preview per person. Owners change it; the database enforces it. */
export const CaseAccessSettings: React.FC<{ cases: Case[]; clients: Client[]; tasks: Task[] }> = ({ cases, clients, tasks }) => {
  const { firm, role, members, refreshDirectory } = useFirm();
  const [draft, setDraft] = useState<MemberCaseAccess | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!firm) return null;

  const live = firm.memberCaseAccess;
  const mode = draft ?? live;
  const dirty = mode !== live;
  const canEdit = role === 'owner';
  const canPreview = role === 'owner' || role === 'admin';
  const people = members.filter(m => m.status === 'active').map(m => ({ ...m, name: m.fullName?.trim() || m.email }));
  const plainMembers = people.filter(p => p.role === 'member');
  const seenBy = (p: (typeof people)[number], setting: MemberCaseAccess) =>
    cases.map(c => ({ c, reason: caseAccessReason(p, c, tasks, setting) })).filter(x => x.reason !== null);

  const preview = people.find(p => p.userId === previewId) ?? plainMembers[0] ?? people[0];
  const seen = preview ? seenBy(preview, mode) : [];
  const hidden = cases.length - seen.length;
  const losing = plainMembers.map(p => ({ name: p.name, after: seenBy(p, 'own').length })).filter(p => p.after < cases.length);

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      // .select(): an update the database quietly refuses returns no rows rather than an error.
      const { data, error: err } = await supabase.from('firms').update({ member_case_access: mode }).eq('id', firm.id).select('id');
      if (err) throw err;
      if (!data?.length) throw new Error('No firm updated');
      await refreshDirectory();
      setDraft(null);
      setSaved(true);
    } catch (e) {
      console.error('Could not change case access:', e);
      setError("Couldn't save this setting. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="pt-4 border-t border-ink/10 dark:border-plate-ink/15">
      <h3 className="text-sm font-bold text-ink dark:text-plate-ink">Which cases can Members see?</h3>
      <div role="radiogroup" aria-label="Which cases can Members see?" className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-3">
        {OPTIONS.map(o => (
          <label
            key={o.value}
            className={`flex gap-3 rounded-lg border p-3 ${canEdit ? 'cursor-pointer' : ''} ${mode === o.value ? 'border-edamame-600 bg-edamame-50/60 dark:bg-edamame-900/20' : 'border-ink/15 dark:border-plate-ink/20'}`}
          >
            <input
              type="radio"
              name="member-case-access"
              checked={mode === o.value}
              disabled={!canEdit || saving}
              onChange={() => { setDraft(o.value); setSaved(false); }}
              className="mt-0.5 shrink-0 self-start accent-edamame-600"
            />
            <span>
              <span className="block text-[13px] font-bold text-ink dark:text-plate-ink">{o.label}</span>
              <span className={`block ${softText}`}>{o.detail}</span>
            </span>
          </label>
        ))}
      </div>
      <p className={`mt-2 ${faintText}`}>
        Owners and Admins always see everything. The limit also covers clients, files, search, Team View and Edie.
        {!canEdit && ' Only an Owner can change this.'}
      </p>

      {dirty && (
        <div className="mt-3 rounded-lg border border-amber-300 bg-amber-50 dark:border-amber-500/40 dark:bg-amber-500/10 px-4 py-3">
          <p className="text-[12.5px] text-amber-900 dark:text-amber-300">
            {mode === 'all'
              ? `Every Member will be able to open all ${cases.length} cases.`
              : losing.length === 0
                ? 'No Member loses access to anything today.'
                : losing.length <= 3
                  ? `${losing.map(p => `${p.name} will go from ${cases.length} cases to ${p.after}`).join('. ')}. Nothing is deleted or reassigned.`
                  : `${losing.length} Members will see fewer cases. Check them in the preview below. Nothing is deleted or reassigned.`}
          </p>
          {error && <p role="alert" className={`mt-2 ${errorText}`}>{error}</p>}
          <div className="mt-3 flex gap-2">
            <button type="button" onClick={save} disabled={saving} className={primaryBtn}>{saving ? 'Saving…' : 'Save change'}</button>
            <button type="button" onClick={() => { setDraft(null); setError(null); }} disabled={saving} className={secondaryBtn}>Cancel</button>
          </div>
        </div>
      )}
      {saved && !dirty && <p role="status" className="mt-3 text-[12.5px] font-semibold text-edamame-700 dark:text-edamame-400">Saved. It applies to everyone straight away.</p>}

      {canPreview && preview && cases.length > 0 && (
        <div className="mt-5">
          <h4 className="text-xs font-semibold text-ink-soft dark:text-plate-ink-soft">Preview what someone sees</h4>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {people.map(p => (
              <button
                key={p.userId}
                type="button"
                aria-pressed={p.userId === preview.userId}
                onClick={() => setPreviewId(p.userId)}
                className={`focus-ring px-3 py-1.5 rounded-full border text-[12px] font-semibold ${p.userId === preview.userId ? 'border-ink bg-ink text-paper dark:border-plate-ink dark:bg-plate-ink dark:text-plate' : 'border-ink/15 dark:border-plate-ink/20 text-ink-soft dark:text-plate-ink-soft'}`}
              >
                {p.name}
              </button>
            ))}
          </div>
          <ul className="mt-3 divide-y divide-ink/10 dark:divide-plate-ink/15">
            {seen.slice(0, PREVIEW_ROWS).map(({ c, reason }) => (
              <li key={c.id} className="py-2 flex items-center gap-3 text-[12.5px]">
                <span className="min-w-0 truncate text-ink dark:text-plate-ink">
                  <strong>{clients.find(cl => cl.id === (c.applicantId || c.clientId))?.name ?? 'Unknown client'}</strong> · {c.title}
                </span>
                <span className={`ml-auto ${chip} ${chipTone.quiet}`}>{accessReasonLabel(reason, preview, c.id, tasks)}</span>
              </li>
            ))}
          </ul>
          <p className={`mt-1 ${softText}`}>
            {seen.length > PREVIEW_ROWS && `And ${seen.length - PREVIEW_ROWS} more. `}
            {hidden > 0
              ? `${hidden} ${seen.length > 0 ? 'other ' : ''}${hidden === 1 ? 'case is' : 'cases are'} hidden from ${preview.name}.`
              : `${preview.name} can see all ${cases.length} ${cases.length === 1 ? 'case' : 'cases'}.`}
          </p>
        </div>
      )}
    </div>
  );
};
