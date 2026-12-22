import React, { useId, useState } from 'react';
import { format, parseISO } from 'date-fns';
import { v4 as uuidv4 } from 'uuid';
import type { Case, Client, Deadline, InfoRequest, Task, VisaGrant } from '../../types';
import { usePracticeRecords } from '../../contexts/PracticeRecordsContext';
import {
  CHECK_IN_STEP_KEY, DEFAULT_REPLY_DAYS, INFO_REQUEST_LABELS, buildAfterLodgementTimeline, buildCheckInTask,
  buildRefusalTasks, isWithDepartment, missingItems, requestDueOn, validateInfoRequest,
} from '../../lib/afterLodgement';
import { DEADLINE_KIND_LABELS } from '../../lib/deadlines';
import { addDaysISO, toLocalISODate } from '../../lib/dates';
import { isTaskClosed } from '../../lib/taskStatus';
import { cardCls, chip, chipTone, errorText, faintText, inputCls, labelCls, primaryBtn, secondaryBtn, softText, textBtn } from '../../lib/formStyles';
import { VisaGrantForm } from '../VisaGrantForm';

/** What App.tsx does for each answer from the Department. All of them throw if saving fails. */
export interface AfterLodgementActions {
  onRecordRequest: (caseItem: Case, request: InfoRequest, deadline: Deadline) => Promise<void>;
  onUpdateRequest: (request: InfoRequest) => Promise<void>;
  onChangeReplyDate: (request: InfoRequest, dueOn: string) => Promise<void>;
  onReplySent: (caseItem: Case, request: InfoRequest) => Promise<void>;
  onGranted: (caseItem: Case, grant: VisaGrant) => Promise<void>;
  onRefused: (caseItem: Case, reviewDeadline: Deadline, tasks: Task[]) => Promise<void>;
  onUndoRefusal: (caseItem: Case) => Promise<void>;
  onStartCheckIns: (task: Task) => Promise<void>;
}

/** The deadline that goes with a request, sharing its reply date. */
export function deadlineForRequest(request: InfoRequest, clientId: string): Deadline {
  return {
    id: request.deadlineId!,
    kind: request.kind,
    title: DEADLINE_KIND_LABELS[request.kind],
    dueDate: request.dueOn,
    triggeredOn: request.receivedOn,
    caseId: request.caseId,
    clientId,
    status: 'open',
    createdAt: request.createdAt,
  };
}

const fmt = (iso: string) => format(parseISO(iso), 'd MMM yyyy');
const SAVE_FAILED = "Couldn't save. Check your connection and try again.";

/** Runs one save at a time and turns a failure into a message the person can act on. */
function useSaver() {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (work: () => Promise<void>, after?: () => void) => {
    setSaving(true);
    setError(null);
    try {
      await work();
      after?.();
    } catch (err) {
      console.error('After lodgement: save failed', err);
      setError(SAVE_FAILED);
    } finally {
      setSaving(false);
    }
  };
  return { saving, error, setError, run };
}

interface Props {
  caseItem: Case;
  /** The person applying: whose visa it will be. */
  applicant: Client;
  tasks: Task[];
  deadlines: Deadline[];
  visaSubclass?: string;
  usePhases: boolean;
  ownerName?: string;
  actions: AfterLodgementActions;
}

type OpenForm = 'info' | 'granted' | 'refused' | null;

/** Overview card for a case that's with the Department, or has heard back from it. */
export const AfterLodgement: React.FC<Props> = ({ caseItem, applicant, tasks, deadlines, visaSubclass, usePhases, ownerName, actions }) => {
  const { infoRequests, visaGrants } = usePracticeRecords();
  const [form, setForm] = useState<OpenForm>(null);
  const { saving, error, run } = useSaver();

  const requests = infoRequests.items.filter(r => r.caseId === caseItem.id);
  const grants = visaGrants.items.filter(g => g.caseId === caseItem.id);
  const openRequests = requests.filter(r => !r.replySentOn);
  const timeline = buildAfterLodgementTimeline(caseItem, requests, grants, deadlines, fmt);
  const refused = caseItem.stage === 'decision' && caseItem.outcome === 'refused';
  const waiting = isWithDepartment(caseItem) && !refused;
  const needsVisaDates = caseItem.stage === 'closed' && caseItem.outcome === 'granted' && grants.length === 0;
  const checkIn = tasks.find(t => t.stepKey === CHECK_IN_STEP_KEY && !isTaskClosed(t));

  if (!waiting && !refused && !needsVisaDates && timeline.length === 0) return null;

  return (
    <section aria-label="After lodgement" className={cardCls}>
      <h2 className="text-[12px] font-semibold text-ink-soft dark:text-plate-ink-soft mb-3">After lodgement</h2>

      {openRequests.map(r => (
        <OpenRequest key={r.id} request={r} caseItem={caseItem} dueOn={requestDueOn(r, deadlines)} actions={actions} />
      ))}

      {waiting && form === null && (
        <div className="mb-4">
          <p className="text-[14px] font-bold text-ink dark:text-plate-ink mb-2">Heard from the Department?</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => setForm('info')} className={secondaryBtn}>They want more information</button>
            <button type="button" onClick={() => setForm('granted')} className={secondaryBtn}>Visa granted</button>
            <button type="button" onClick={() => setForm('refused')} className={secondaryBtn}>Visa refused</button>
          </div>
        </div>
      )}

      {needsVisaDates && form === null && (
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <p className={softText}>This case was granted, but the visa's dates aren't recorded, so there are no expiry reminders.</p>
          <button type="button" onClick={() => setForm('granted')} className={secondaryBtn}>Add the visa's dates</button>
        </div>
      )}

      {form === 'info' && (
        <RequestForm caseItem={caseItem} clientId={applicant.id} actions={actions} onDone={() => setForm(null)} />
      )}
      {form === 'granted' && (
        <div className="mb-4">
          <p className="text-[14px] font-bold text-ink dark:text-plate-ink mb-3">Visa granted to {applicant.name}</p>
          <VisaGrantForm
            initial={{ clientId: applicant.id, caseId: caseItem.id, visaSubclass: visaSubclass ?? '', grantedOn: needsVisaDates ? '' : toLocalISODate() }}
            saveLabel={needsVisaDates ? 'Save visa' : 'Save visa and close case'}
            onSave={async grant => {
              if (needsVisaDates) await visaGrants.save(grant);
              else await actions.onGranted(caseItem, grant);
              setForm(null);
            }}
            onCancel={() => setForm(null)}
          />
        </div>
      )}
      {form === 'refused' && (
        <RefusalForm caseItem={caseItem} applicant={applicant} usePhases={usePhases} actions={actions} onDone={() => setForm(null)} />
      )}

      {refused && (
        <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className={`${chip} ${chipTone.bad}`}>Decision: refused</span>
          <p className={softText}>The case stays open while you decide what to do next. Close it when you're finished.</p>
          <button type="button" disabled={saving} onClick={() => run(() => actions.onUndoRefusal(caseItem))} className={textBtn}>
            Recorded by mistake? Put it back to Lodged
          </button>
        </div>
      )}

      {timeline.length > 0 && (
        <ol className="space-y-2">
          {timeline.map(e => (
            <li key={e.id} className="grid grid-cols-[92px_1fr] gap-3 text-[12.5px]">
              <span className="text-ink-faint dark:text-plate-ink-faint tabular-nums">{fmt(e.date)}</span>
              <span className="text-ink dark:text-plate-ink">
                <span className={e.open ? 'font-bold' : ''}>{e.title}</span>
                {e.detail && <span className="text-ink-soft dark:text-plate-ink-soft">. {e.detail}</span>}
              </span>
            </li>
          ))}
        </ol>
      )}

      {waiting && (
        <div className={`${timeline.length > 0 ? 'mt-4 pt-3 border-t border-ink/10 dark:border-plate-ink/15' : ''} flex flex-wrap items-center gap-x-3 gap-y-2`}>
          {checkIn ? (
            <p className={softText}>
              Next check-in with {applicant.name}: <strong className="text-ink dark:text-plate-ink">{fmt(checkIn.date)}</strong>. Marking it done sets the next one, 4 weeks later.
            </p>
          ) : (
            <>
              <p className={softText}>While you wait, a check-in every 4 weeks keeps {applicant.name} from wondering what's happening.</p>
              <button
                type="button"
                disabled={saving}
                onClick={() => run(() => actions.onStartCheckIns(buildCheckInTask(caseItem, applicant.name, toLocalISODate(), usePhases, uuidv4)))}
                className={textBtn}
              >
                Remind {ownerName ?? 'us'} every 4 weeks
              </button>
            </>
          )}
        </div>
      )}
      {error && <p role="alert" className={`mt-2 ${errorText}`}>{error}</p>}
    </section>
  );
};

// ---------------------------------------------------------------------------
// They want more information
// ---------------------------------------------------------------------------

const RequestForm: React.FC<{ caseItem: Case; clientId: string; actions: AfterLodgementActions; onDone: () => void }> = ({ caseItem, clientId, actions, onDone }) => {
  const uid = useId();
  const [ids] = useState(() => ({ request: uuidv4(), deadline: uuidv4() }));
  const [kind, setKind] = useState<InfoRequest['kind']>('s56_response');
  const [receivedOn, setReceivedOn] = useState(toLocalISODate());
  const [dueOn, setDueOn] = useState(addDaysISO(toLocalISODate(), DEFAULT_REPLY_DAYS));
  const [dueEdited, setDueEdited] = useState(false);
  const [itemsText, setItemsText] = useState('');
  const { saving, error, setError, run } = useSaver();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const problem = validateInfoRequest({ receivedOn, dueOn });
    if (problem) { setError(problem); return; }
    const request: InfoRequest = {
      id: ids.request,
      caseId: caseItem.id,
      kind,
      receivedOn,
      dueOn,
      deadlineId: ids.deadline,
      items: itemsText.split('\n').map(l => l.trim()).filter(Boolean).map(label => ({ id: uuidv4(), label, received: false })),
      createdAt: new Date().toISOString(),
    };
    void run(() => actions.onRecordRequest(caseItem, request, deadlineForRequest(request, clientId)), onDone);
  };

  return (
    <form onSubmit={submit} className="mb-4 space-y-3">
      <p className="text-[14px] font-bold text-ink dark:text-plate-ink">The Department wants more information</p>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div>
          <label htmlFor={`${uid}-kind`} className={labelCls}>Type of letter</label>
          <select id={`${uid}-kind`} value={kind} onChange={e => setKind(e.target.value as InfoRequest['kind'])} className={inputCls}>
            {(Object.keys(INFO_REQUEST_LABELS) as InfoRequest['kind'][]).map(k => <option key={k} value={k}>{INFO_REQUEST_LABELS[k]}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={`${uid}-received`} className={labelCls}>Letter received</label>
          <input
            id={`${uid}-received`}
            type="date"
            value={receivedOn}
            onChange={e => {
              setReceivedOn(e.target.value);
              if (!dueEdited && e.target.value) setDueOn(addDaysISO(e.target.value, DEFAULT_REPLY_DAYS));
            }}
            className={inputCls}
          />
        </div>
        <div>
          <label htmlFor={`${uid}-due`} className={labelCls}>Reply due</label>
          <input id={`${uid}-due`} type="date" value={dueOn} onChange={e => { setDueOn(e.target.value); setDueEdited(true); }} className={inputCls} />
        </div>
      </div>
      <p className={faintText}>{DEFAULT_REPLY_DAYS} days is only the starting suggestion. Change it to match the letter.</p>
      <div>
        <label htmlFor={`${uid}-items`} className={labelCls}>What did they ask for? One item per line</label>
        <textarea id={`${uid}-items`} rows={3} value={itemsText} onChange={e => setItemsText(e.target.value)} placeholder={'Updated bank statements\nLetter from the financial sponsor'} className={inputCls} />
      </div>
      {error && <p role="alert" className={errorText}>{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={saving} className={primaryBtn}>{saving ? 'Saving…' : 'Save request'}</button>
        <button type="button" disabled={saving} onClick={onDone} className={secondaryBtn}>Cancel</button>
      </div>
    </form>
  );
};

const OpenRequest: React.FC<{ request: InfoRequest; caseItem: Case; dueOn: string; actions: AfterLodgementActions }> = ({ request, caseItem, dueOn, actions }) => {
  const uid = useId();
  const [newItem, setNewItem] = useState('');
  const { saving, error, setError, run } = useSaver();
  const missing = missingItems(request).length;
  const overdue = dueOn < toLocalISODate();

  const addItem = (e: React.FormEvent) => {
    e.preventDefault();
    const label = newItem.trim();
    if (!label) return;
    void run(() => actions.onUpdateRequest({ ...request, items: [...request.items, { id: uuidv4(), label, received: false }] }), () => setNewItem(''));
  };

  return (
    <div className="mb-4 rounded-lg border border-amber-300/60 dark:border-amber-700/40 bg-amber-50/60 dark:bg-amber-900/10 p-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <p className="text-[14px] font-bold text-ink dark:text-plate-ink mr-auto">{INFO_REQUEST_LABELS[request.kind]}</p>
        <label htmlFor={`${uid}-due`} className={overdue ? errorText : softText}>{overdue ? 'Reply was due' : 'Reply due'}</label>
        <input
          id={`${uid}-due`}
          type="date"
          value={dueOn}
          disabled={saving}
          onChange={e => {
            const next = e.target.value;
            if (!next) return;
            if (next < request.receivedOn) { setError('The reply date is before the letter arrived.'); return; }
            void run(() => actions.onChangeReplyDate(request, next));
          }}
          className={`${inputCls} !w-auto`}
        />
      </div>

      {request.items.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {request.items.map(item => (
            <li key={item.id}>
              <label className="flex items-center gap-2.5 text-[13px] text-ink dark:text-plate-ink">
                <input
                  type="checkbox"
                  checked={item.received}
                  disabled={saving}
                  onChange={() => run(() => actions.onUpdateRequest({
                    ...request,
                    items: request.items.map(i => (i.id === item.id ? { ...i, received: !i.received } : i)),
                  }))}
                  className="accent-edamame-600"
                />
                <span className="flex-1">{item.label}</span>
                <span className={`${chip} ${item.received ? chipTone.good : chipTone.warn}`}>{item.received ? 'Received' : 'Waiting on client'}</span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={addItem} className="mt-3 flex gap-2 max-w-md">
        <input aria-label="Add something they asked for" value={newItem} onChange={e => setNewItem(e.target.value)} placeholder="Add something they asked for" className={inputCls} />
        <button type="submit" disabled={saving || !newItem.trim()} className={secondaryBtn}>Add</button>
      </form>

      {missing > 0 && (
        <p className={`mt-3 ${softText}`}>
          {missing} {missing === 1 ? 'item is' : 'items are'} still missing. You can send anyway if the client is asking for more time.
        </p>
      )}
      {error && <p role="alert" className={`mt-2 ${errorText}`}>{error}</p>}
      <button type="button" disabled={saving} onClick={() => run(() => actions.onReplySent(caseItem, request))} className={`mt-3 ${primaryBtn}`}>
        {missing > 0 ? 'Mark reply sent anyway' : 'Mark reply sent'}
      </button>
    </div>
  );
};

// ---------------------------------------------------------------------------
// Visa refused
// ---------------------------------------------------------------------------

const RefusalForm: React.FC<{ caseItem: Case; applicant: Client; usePhases: boolean; actions: AfterLodgementActions; onDone: () => void }> = ({ caseItem, applicant, usePhases, actions, onDone }) => {
  const uid = useId();
  // Fixed ids, so trying again after a failure doesn't add the deadline or tasks twice.
  const [ids] = useState(() => ({ deadline: uuidv4(), tasks: [uuidv4(), uuidv4()] }));
  const [refusedOn, setRefusedOn] = useState(toLocalISODate());
  const [reviewBy, setReviewBy] = useState('');
  const { saving, error, setError, run } = useSaver();

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!refusedOn) { setError('Add the date of the decision.'); return; }
    if (!reviewBy) { setError('Add the last day to apply for review. It is in the refusal letter.'); return; }
    if (reviewBy < refusedOn) { setError('The last day to apply for review is before the decision.'); return; }
    let next = 0;
    const tasks = buildRefusalTasks(caseItem, applicant.name, toLocalISODate(), reviewBy, usePhases, () => ids.tasks[next++]);
    const deadline: Deadline = {
      id: ids.deadline,
      kind: 'review_application',
      title: 'Last day to apply for review',
      dueDate: reviewBy,
      triggeredOn: refusedOn,
      caseId: caseItem.id,
      clientId: applicant.id,
      status: 'open',
      createdAt: new Date().toISOString(),
    };
    void run(() => actions.onRefused(caseItem, deadline, tasks), onDone);
  };

  return (
    <form onSubmit={submit} className="mb-4 space-y-3">
      <p className="text-[14px] font-bold text-ink dark:text-plate-ink">Visa refused</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-xl">
        <div>
          <label htmlFor={`${uid}-refused`} className={labelCls}>Date of the decision</label>
          <input id={`${uid}-refused`} type="date" value={refusedOn} onChange={e => setRefusedOn(e.target.value)} className={inputCls} />
        </div>
        <div>
          <label htmlFor={`${uid}-review`} className={labelCls}>Last day to apply for review</label>
          <input id={`${uid}-review`} type="date" value={reviewBy} onChange={e => setReviewBy(e.target.value)} className={inputCls} />
        </div>
      </div>
      <p className={softText}>
        Copy the review date from the refusal letter. Edamame never guesses this date, because missing it can't usually be fixed.
      </p>
      <p className={faintText}>
        Saving adds two tasks, "Explain the decision to the client" and "Decide: review, new application or stop". The case stays open.
      </p>
      {error && <p role="alert" className={errorText}>{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={saving} className={primaryBtn}>{saving ? 'Saving…' : 'Save decision'}</button>
        <button type="button" disabled={saving} onClick={onDone} className={secondaryBtn}>Cancel</button>
      </div>
    </form>
  );
};
