import React, { useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import type { Case, Task } from '../../types';
import { useFirm } from '../../contexts/FirmContext';
import { accessReasonLabel, caseAccessReason, isLimitedMember } from '../../lib/caseAccess';
import { addDaysISO, toLocalISODate } from '../../lib/dates';
import { isCaseClosed } from '../../lib/caseStage';
import { cardCls, errorText, faintText, inputCls, primaryBtn, secondaryBtn, softText, textBtn } from '../../lib/formStyles';

interface Props {
  caseItem: Case;
  tasks: Task[];
  /** Stage for a new task, when this case's tasks have stages. */
  phase?: string;
  onAddTask: (task: Task) => Promise<void> | void;
}

/** "Who can see this case". Only shown in firms that limit Members to their own cases. */
export const CaseAccessCard: React.FC<Props> = ({ caseItem, tasks, phase, onAddTask }) => {
  const { firm, role, members } = useFirm();
  const [givingTo, setGivingTo] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (firm?.memberCaseAccess !== 'own' || members.length < 2) return null;
  const closed = isCaseClosed(caseItem);
  const people = members.filter(m => m.status === 'active').map(m => ({
    ...m,
    name: m.fullName?.trim() || m.email,
    reason: caseAccessReason(m, caseItem, tasks, 'own'),
  })).sort((a, b) => Number(!a.reason) - Number(!b.reason) || a.name.localeCompare(b.name));

  const give = async (e: React.FormEvent, userId: string) => {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    setError(null);
    try {
      await onAddTask({
        id: uuidv4(), caseId: caseItem.id, title: title.trim(), description: '', date: addDaysISO(toLocalISODate(), 7),
        status: 'not_started', isCompleted: false, priorityOrder: 0, generatedByAi: false, assignedTo: userId, phase,
      });
      setGivingTo(null);
      setTitle('');
    } catch (err) {
      console.error('Could not add the task:', err);
      setError("Couldn't add the task. Please try again.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-label="Who can see this case" className={cardCls}>
      <h2 className="text-[12px] font-semibold text-ink-soft dark:text-plate-ink-soft mb-2">Who can see this case</h2>
      <ul className="divide-y divide-ink/10 dark:divide-plate-ink/15">
        {people.map(p => (
          <li key={p.userId} className="py-2">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="text-[13px] font-semibold text-ink dark:text-plate-ink">{p.name}</span>
              <span className={`${softText} ml-auto`}>{accessReasonLabel(p.reason, p, caseItem.id, tasks)}</span>
              {!p.reason && !closed && givingTo !== p.userId && (
                <button type="button" onClick={() => { setGivingTo(p.userId); setTitle(''); setError(null); }} className={textBtn}>Give a task</button>
              )}
            </div>
            {givingTo === p.userId && (
              <form onSubmit={e => give(e, p.userId)} className="mt-2 flex flex-wrap gap-2">
                <input autoFocus aria-label={`Task for ${p.name}`} value={title} onChange={e => setTitle(e.target.value)} placeholder={`What should ${p.name} do?`} className={`${inputCls} flex-1 min-w-[180px]`} />
                <button type="submit" disabled={saving || !title.trim()} className={primaryBtn}>{saving ? 'Adding…' : 'Add task'}</button>
                <button type="button" disabled={saving} onClick={() => setGivingTo(null)} className={secondaryBtn}>Cancel</button>
              </form>
            )}
          </li>
        ))}
      </ul>
      {error && <p role="alert" className={`mt-2 ${errorText}`}>{error}</p>}
      <p className={`mt-2 ${faintText}`}>
        {closed
          ? 'This case is closed, so only its owner and your Owners and Admins can open it.'
          : `Giving someone a task lets them open the case. They keep access until the case is closed.${isLimitedMember(firm, role) ? '' : ' Change this rule in Settings, under Firm.'}`}
      </p>
    </section>
  );
};
