import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { format, parseISO } from 'date-fns';
import type { Case, Client, VisaGrant } from '../types';
import { usePracticeRecords } from '../contexts/PracticeRecordsContext';
import { useVisaConfig } from '../contexts/VisaConfigContext';
import { visaExpiryRows, type ExpiryWindow } from '../lib/visaGrants';
import { displaySubclassCode, formatSubclass } from '../lib/visaTypes';
import { cardCls, chip, chipTone, errorText, faintText, secondaryBtn, softText, textBtn } from '../lib/formStyles';
import { VisaGrantForm } from './VisaGrantForm';

const WINDOWS: { value: ExpiryWindow; label: string }[] = [
  { value: '3m', label: 'Next 3 months' },
  { value: '12m', label: 'Next 12 months' },
  { value: 'all', label: 'All' },
];

const daysLabel = (n: number | null) =>
  n === null ? 'No end date' : n < 0 ? `Expired ${-n} ${n === -1 ? 'day' : 'days'} ago` : n === 0 ? 'Expires today' : `${n} ${n === 1 ? 'day' : 'days'} left`;
const daysTone = (n: number | null) => (n === null ? 'quiet' : n <= 30 ? 'bad' : n <= 92 ? 'warn' : 'quiet');

/** Clients > Visa expiries: the visa each client holds now, soonest expiry first. */
export const VisaExpiries: React.FC<{ clients: Client[]; cases: Case[]; search: string }> = ({ clients, cases, search }) => {
  const navigate = useNavigate();
  const { visaGrants, loading, recordsFailed } = usePracticeRecords();
  const { visaTypes } = useVisaConfig();
  const [window, setWindow] = useState<ExpiryWindow>('12m');
  const [editing, setEditing] = useState<VisaGrant | 'new' | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const q = search.trim().toLowerCase();
  const rows = visaExpiryRows(visaGrants.items, clients, cases, window).filter(r => !q || r.client.name.toLowerCase().includes(q));

  const save = async (grant: VisaGrant) => { await visaGrants.save(grant); setEditing(null); };
  const remove = async (id: string) => {
    setError(null);
    try {
      await visaGrants.remove(id);
      setRemoving(null);
    } catch (err) {
      console.error('Could not remove the visa:', err);
      setError("Couldn't remove this visa. Please try again.");
    }
  };

  return (
    <div>
      <div className="flex flex-wrap items-center gap-2 mb-4">
        {WINDOWS.map(w => (
          <button
            key={w.value}
            type="button"
            aria-pressed={window === w.value}
            onClick={() => setWindow(w.value)}
            className={`btn-press focus-ring px-3.5 py-1.5 rounded-full border text-[12px] font-semibold ${window === w.value ? 'border-edamame-500 bg-edamame-50 dark:bg-edamame-900/20 text-edamame-700 dark:text-edamame-400' : 'border-ink/15 dark:border-plate-ink/20 text-ink-soft dark:text-plate-ink-soft hover:border-edamame-500'}`}
          >
            {w.label}
          </button>
        ))}
        <button type="button" onClick={() => setEditing('new')} className={`ml-auto ${secondaryBtn}`}>Add a visa</button>
      </div>

      {recordsFailed && <p role="alert" className={`mb-3 ${errorText}`}>Some visas couldn't be loaded, so this list may be missing some. Reload the page to try again.</p>}
      {error && <p role="alert" className={`mb-3 ${errorText}`}>{error}</p>}
      {editing === 'new' && (
        <div className={`${cardCls} mb-4`}>
          <h2 className="text-[14px] font-bold text-ink dark:text-plate-ink mb-3">Add a visa</h2>
          <VisaGrantForm clients={clients} saveLabel="Save visa" onSave={save} onCancel={() => setEditing(null)} />
        </div>
      )}

      <div className="bg-paper-2 dark:bg-plate-card rounded-xl border border-ink/15 dark:border-plate-ink/20 shadow-sm divide-y divide-ink/10 dark:divide-plate-ink/20">
        {rows.length === 0 ? (
          <p className={`p-8 text-center ${softText}`}>
            {loading ? 'Loading visas…' : q ? 'No visas match your search.' : visaGrants.items.length === 0
              ? 'No visas recorded yet. One appears here when a case is recorded as granted, or add one for a client who came to you with a visa.'
              : 'No visas expire in this period.'}
          </p>
        ) : rows.map(({ grant, client, daysLeft, openCase }) => (
          <div key={grant.id} className="px-5 py-3.5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <div className="min-w-0 flex-1 basis-48">
                <p className="text-[13px] font-semibold text-ink dark:text-plate-ink truncate">{client.name}</p>
                <p className={`${softText} truncate`}>{formatSubclass(grant.visaSubclass, visaTypes)}</p>
              </div>
              <div className="w-32 text-[12.5px] text-ink dark:text-plate-ink tabular-nums">{grant.expiresOn ? format(parseISO(grant.expiresOn), 'd MMM yyyy') : '—'}</div>
              <span className={`${chip} ${chipTone[daysTone(daysLeft)]}`}>{daysLabel(daysLeft)}</span>
              <div className="flex items-center gap-3 sm:w-72 sm:justify-end">
                {openCase ? (
                  <Link to={`/cases/${openCase.id}`} className={textBtn}>
                    {openCase.visaSubclass ? `${displaySubclassCode(openCase.visaSubclass)} case open` : 'Case open'}
                  </Link>
                ) : daysLeft !== null && (
                  <button type="button" onClick={() => navigate('/cases', { state: { newCaseClientId: client.id } })} className={textBtn}>Open next case</button>
                )}
                <button type="button" onClick={() => setEditing(grant)} className={textBtn}>Edit</button>
                <button type="button" onClick={() => setRemoving(grant.id)} className={textBtn}>Remove</button>
              </div>
            </div>
            {grant.conditions.length > 0 && <p className={`mt-1 ${faintText}`}>Conditions: {grant.conditions.join(', ')}</p>}
            {removing === grant.id && (
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <p className={softText}>Remove this visa and its reminders? This can't be undone.</p>
                <button type="button" onClick={() => remove(grant.id)} className="focus-ring rounded text-[12px] font-bold text-red-600 dark:text-red-400 hover:underline">Remove visa</button>
                <button type="button" onClick={() => setRemoving(null)} className={textBtn}>Keep it</button>
              </div>
            )}
            {editing !== 'new' && editing?.id === grant.id && (
              <div className="mt-3 pt-3 border-t border-ink/10 dark:border-plate-ink/15">
                <VisaGrantForm initial={grant} saveLabel="Save changes" onSave={save} onCancel={() => setEditing(null)} />
              </div>
            )}
          </div>
        ))}
      </div>
    </div>
  );
};
