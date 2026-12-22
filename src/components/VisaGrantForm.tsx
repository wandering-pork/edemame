import React, { useId, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import type { Client, VisaGrant } from '../types';
import { useVisaConfig } from '../contexts/VisaConfigContext';
import { subclassOptions } from '../lib/visaTypes';
import { COMMON_VISA_CONDITIONS, validateVisaGrant } from '../lib/visaGrants';
import { errorText, faintText, inputCls, labelCls, primaryBtn, secondaryBtn } from '../lib/formStyles';

interface Props {
  /** The visa being edited, or the known parts of a new one. */
  initial?: Partial<VisaGrant>;
  /** Given when the person has to choose whose visa it is. */
  clients?: Client[];
  saveLabel: string;
  onSave: (grant: VisaGrant) => Promise<void>;
  onCancel: () => void;
}

/** Records one visa a client holds. Used when a case is granted, and for visas added by hand. */
export const VisaGrantForm: React.FC<Props> = ({ initial: given, clients, saveLabel, onSave, onCancel }) => {
  const initial: Partial<VisaGrant> = given ?? {};
  const { visaTypes } = useVisaConfig();
  const uid = useId();
  // Kept across retries, so saving again after a failure can't record the visa twice.
  const [id] = useState(initial.id ?? uuidv4());
  const [clientId, setClientId] = useState(initial.clientId ?? '');
  const [visaSubclass, setVisaSubclass] = useState(initial.visaSubclass ?? '');
  const [grantedOn, setGrantedOn] = useState(initial.grantedOn ?? '');
  const [expiresOn, setExpiresOn] = useState(initial.expiresOn ?? '');
  const [noEndDate, setNoEndDate] = useState(!!initial.id && !initial.expiresOn);
  const [conditions, setConditions] = useState<string[]>(initial.conditions ?? []);
  const [otherCondition, setOtherCondition] = useState('');
  const [notes, setNotes] = useState(initial.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const toggle = (code: string) =>
    setConditions(prev => (prev.includes(code) ? prev.filter(c => c !== code) : [...prev, code]));
  const typedCodes = otherCondition.split(/[\s,]+/).map(c => c.trim()).filter(Boolean);
  const extraCodes = conditions.filter(c => !COMMON_VISA_CONDITIONS.some(x => x.code === c));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clientId) { setError('Choose the client.'); return; }
    const problem = validateVisaGrant({ visaSubclass, grantedOn, expiresOn, noEndDate });
    if (problem) { setError(problem); return; }
    setSaving(true);
    setError(null);
    try {
      await onSave({
        id,
        clientId,
        caseId: initial.caseId,
        visaSubclass,
        grantedOn: grantedOn || undefined,
        expiresOn: noEndDate ? undefined : expiresOn,
        conditions: [...new Set([...conditions, ...typedCodes])],
        notes: notes.trim() || undefined,
        createdAt: initial.createdAt ?? new Date().toISOString(),
      });
    } catch (err) {
      console.error('Could not save the visa:', err);
      setError("Couldn't save. Check your connection and try again.");
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {clients && (
          <div className="sm:col-span-2">
            <label htmlFor={`${uid}-client`} className={labelCls}>Client</label>
            <select id={`${uid}-client`} value={clientId} onChange={e => setClientId(e.target.value)} className={inputCls}>
              <option value="">Choose a client</option>
              {[...clients].sort((a, b) => a.name.localeCompare(b.name)).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
        )}
        <div className="sm:col-span-2">
          <label htmlFor={`${uid}-visa`} className={labelCls}>Visa</label>
          <select id={`${uid}-visa`} value={visaSubclass} onChange={e => setVisaSubclass(e.target.value)} className={inputCls}>
            <option value="">Choose the visa</option>
            {subclassOptions(visaTypes, visaSubclass || undefined).map(o => <option key={o.code} value={o.code}>{o.label}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={`${uid}-granted`} className={labelCls}>Granted on</label>
          <input id={`${uid}-granted`} type="date" value={grantedOn} onChange={e => setGrantedOn(e.target.value)} className={inputCls} />
        </div>
        <div>
          <label htmlFor={`${uid}-expires`} className={labelCls}>Expires on</label>
          <input id={`${uid}-expires`} type="date" value={noEndDate ? '' : expiresOn} disabled={noEndDate} onChange={e => setExpiresOn(e.target.value)} className={inputCls} />
          <label className={`mt-1.5 flex items-center gap-2 ${faintText}`}>
            <input type="checkbox" checked={noEndDate} onChange={e => setNoEndDate(e.target.checked)} className="accent-edamame-600" />
            No end date
          </label>
        </div>
      </div>

      <fieldset>
        <legend className={labelCls}>Conditions to tell the client about</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5">
          {COMMON_VISA_CONDITIONS.map(c => (
            <label key={c.code} className="flex items-center gap-2 text-[12.5px] text-ink dark:text-plate-ink">
              <input type="checkbox" checked={conditions.includes(c.code)} onChange={() => toggle(c.code)} className="accent-edamame-600" />
              <span><strong>{c.code}</strong> {c.label}</span>
            </label>
          ))}
          {extraCodes.map(code => (
            <label key={code} className="flex items-center gap-2 text-[12.5px] text-ink dark:text-plate-ink">
              <input type="checkbox" checked onChange={() => toggle(code)} className="accent-edamame-600" />
              <strong>{code}</strong>
            </label>
          ))}
        </div>
        <input
          aria-label="Other condition codes"
          value={otherCondition}
          onChange={e => setOtherCondition(e.target.value)}
          placeholder="Other codes, e.g. 8107, 8503"
          className={`${inputCls} mt-2 sm:max-w-xs`}
        />
        <p className={`mt-1 ${faintText}`}>Short labels only. The grant letter is what counts.</p>
      </fieldset>

      <div>
        <label htmlFor={`${uid}-notes`} className={labelCls}>Notes (optional)</label>
        <input id={`${uid}-notes`} value={notes} onChange={e => setNotes(e.target.value)} className={inputCls} />
      </div>

      <p className={faintText}>
        Edamame reminds you 6 months and 2 months before the visa expires, then again in the last two weeks. The reminders stay on after the case is closed.
      </p>
      {error && <p role="alert" className={errorText}>{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={saving} className={primaryBtn}>{saving ? 'Saving…' : saveLabel}</button>
        <button type="button" disabled={saving} onClick={onCancel} className={secondaryBtn}>Cancel</button>
      </div>
    </form>
  );
};
