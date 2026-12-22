import React, { useEffect, useMemo, useState } from 'react';
import { format, parseISO } from 'date-fns';
import { Link } from 'react-router-dom';
import { v4 as uuidv4 } from 'uuid';
import type { Case, Client, RuleChange, WorkflowTemplate } from '../types';
import { usePracticeRecords } from '../contexts/PracticeRecordsContext';
import { useFirm } from '../contexts/FirmContext';
import { useStorageMode } from '../contexts/RepositoryContext';
import { APPLIES_TO_LABELS, RULE_CHECK_LABEL, RULE_KIND_LABELS, affectedCases, ruleState, visibleRules } from '../lib/ruleUpdates';
import { displaySubclassCode } from '../lib/visaTypes';
import { cardCls, chip, chipTone, errorText, faintText, primaryBtn, secondaryBtn, softText, textBtn } from '../lib/formStyles';
import { LimitedAccessNote } from '../components/LimitedAccessNote';

interface Props {
  cases: Case[];
  clients: Client[];
  templates: WorkflowTemplate[];
  onApply: (rule: RuleChange, caseIds: string[]) => Promise<void>;
  onUndoApply: (rule: RuleChange) => Promise<void>;
}

const fmt = (iso: string) => format(parseISO(iso), 'd MMM yyyy');
const visasOf = (r: RuleChange) => (r.subclasses.length ? r.subclasses.map(displaySubclassCode).join(', ') : 'All visas');

/** Published rule changes, and which of the firm's cases each may affect. Nothing changes until someone applies it. */
export const RuleUpdates: React.FC<Props> = ({ cases, clients, templates, onApply, onUndoApply }) => {
  const { ruleChanges, ruleDecisions, ruleApplications, loading, rulesFailed, recordsFailed, refresh } = usePracticeRecords();
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const subclassOf = useMemo(() => {
    const byId = new Map(templates.map(t => [t.id, t.visaSubclass]));
    return (c: Case) => c.visaSubclass ?? (c.templateId ? byId.get(c.templateId) : undefined);
  }, [templates]);
  const rules = visibleRules(ruleChanges, ruleDecisions.items, ruleApplications.items);
  const selected = rules.find(r => r.id === selectedId) ?? rules[0];

  const statusFor = (r: RuleChange): { label: string; tone: keyof typeof chipTone } => {
    if (r.status === 'withdrawn') return { label: 'Withdrawn', tone: 'bad' };
    const state = ruleState(r.id, ruleDecisions.items, ruleApplications.items);
    if (state !== 'new') return { label: 'Done', tone: 'good' };
    const n = affectedCases(r, cases, subclassOf, ruleApplications.items).length;
    if (!r.taskTitle || n === 0) return { label: 'For information', tone: 'quiet' };
    return { label: `${n} ${n === 1 ? 'case' : 'cases'} to look at`, tone: 'warn' };
  };

  return (
    <div className="p-4 pt-16 md:pt-8 md:p-8 lg:p-10 bg-paper dark:bg-plate min-h-screen page-enter">
      <div className="max-w-[1240px] mx-auto">
        <h1 className="text-[26px] font-extrabold text-ink dark:text-plate-ink tracking-[-0.035em]">Rule Updates</h1>
        <p className="text-[13px] text-ink-soft dark:text-plate-ink-soft mt-1">
          Changes to immigration rules, and which of your cases they may affect. Nothing changes until you apply it.
        </p>
        <LimitedAccessNote className="mt-2" />
        {(rulesFailed || recordsFailed) && (
          <p role="alert" className={`mt-4 ${errorText}`}>
            {rulesFailed ? "Couldn't load rule updates." : "Couldn't load what your firm has already done, so some of these may look new."}{' '}
            <button type="button" onClick={() => void refresh()} className="underline">Try again</button>
          </p>
        )}

        {!selected ? (
          !rulesFailed && (
            <div className={`${cardCls} mt-6 !p-10 text-center`}>
              <p className="text-[14px] font-bold text-ink dark:text-plate-ink">{loading ? 'Loading…' : 'No rule updates yet'}</p>
              {!loading && <p className={`mt-1 ${softText}`}>When Edamame publishes a rule change, it appears here with your cases for that visa.</p>}
            </div>
          )
        ) : (
          <div className="mt-6 grid grid-cols-1 lg:grid-cols-[340px_minmax(0,1fr)] gap-4 items-start">
            <ul className="space-y-2">
              {rules.map(r => {
                const status = statusFor(r);
                const on = r.id === selected.id;
                return (
                  <li key={r.id}>
                    <button
                      type="button"
                      aria-current={on}
                      onClick={() => setSelectedId(r.id)}
                      className={`focus-ring w-full text-left rounded-xl border p-3.5 ${on ? 'border-edamame-600 bg-edamame-50/60 dark:bg-edamame-900/20' : 'border-ink/15 dark:border-plate-ink/20 bg-paper-2 dark:bg-plate-card hover:border-edamame-500'}`}
                    >
                      <span className="block text-[13.5px] font-bold text-ink dark:text-plate-ink">{r.title}</span>
                      <span className={`block mt-0.5 ${softText}`}>{visasOf(r)}{r.effectiveOn ? ` · starts ${fmt(r.effectiveOn)}` : ''}</span>
                      <span className={`mt-2 ${chip} ${chipTone[status.tone]}`}>{status.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
            <RuleDetail key={selected.id} rule={selected} cases={cases} clients={clients} subclassOf={subclassOf} onApply={onApply} onUndoApply={onUndoApply} />
          </div>
        )}
      </div>
    </div>
  );
};

const RuleDetail: React.FC<Omit<Props, 'templates'> & { rule: RuleChange; subclassOf: (c: Case) => string | undefined }> = ({ rule, cases, clients, subclassOf, onApply, onUndoApply }) => {
  const { ruleDecisions, ruleApplications, refresh } = usePracticeRecords();
  const { role, memberNameFor } = useFirm();
  const local = useStorageMode() === 'local';
  // The database only lets Owners and Admins answer for the whole firm.
  const canDecide = local || role === 'owner' || role === 'admin';
  const affected = affectedCases(rule, cases, subclassOf, ruleApplications.items);
  const [ticked, setTicked] = useState<Set<string>>(() => new Set(affected.filter(a => a.preselected).map(a => a.caseItem.id)));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A case that has since been closed, or given the task by someone else, must not stay ticked.
  const open = affected.filter(a => !a.application);
  const openIds = open.map(a => a.caseItem.id).join('|');
  useEffect(() => {
    const ids = new Set(openIds.split('|'));
    setTicked(prev => new Set([...prev].filter(id => ids.has(id))));
  }, [openIds]);

  const state = ruleState(rule.id, ruleDecisions.items, ruleApplications.items);
  const decision = ruleDecisions.items.find(d => d.ruleChangeId === rule.id);
  const applications = ruleApplications.items.filter(a => a.ruleChangeId === rule.id);
  const withdrawn = rule.status === 'withdrawn';
  const canAddTasks = !!rule.taskTitle && !withdrawn && open.length > 0 && !decision;

  const run = async (work: () => Promise<void>, message: string) => {
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (err) {
      console.error('Rule update action failed:', err);
      setError(message);
      // Part of it may have saved: show what's really there.
      await refresh();
    } finally {
      setBusy(false);
    }
  };
  const decide = (status: 'dismissed' | 'noted') => run(
    () => ruleDecisions.save({ id: `rd:${rule.id}:${uuidv4()}`, ruleChangeId: rule.id, status, decidedAt: new Date().toISOString() }),
    "Couldn't save. Someone else at your firm may have just answered this one.",
  );
  const by = (userId: string | undefined, iso: string) => {
    const name = userId ? memberNameFor(userId) : null;
    return `${name ? ` by ${name}` : ''}, ${fmt(iso)}`;
  };
  const nameOf = (c: Case) => clients.find(cl => cl.id === (c.applicantId || c.clientId))?.name ?? 'Unknown client';

  return (
    <article className={cardCls}>
      <h2 className="text-[19px] font-extrabold tracking-[-0.02em] text-ink dark:text-plate-ink">{rule.title}</h2>
      {withdrawn && (
        <p role="note" className={`mt-2 ${errorText}`}>
          Edamame has withdrawn this update. {applications.length > 0 && 'Check whether the tasks below are still needed.'}
        </p>
      )}
      <p className="mt-2 text-[13.5px] leading-relaxed text-ink dark:text-plate-ink whitespace-pre-line">{rule.summary}</p>
      <dl className="mt-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
        {([
          ['Starts', rule.effectiveOn ? fmt(rule.effectiveOn) : 'Not stated'],
          ['Applies to', APPLIES_TO_LABELS[rule.appliesTo]],
          ['Visas', `${visasOf(rule)} (${rule.jurisdiction})`],
          ['Type', RULE_KIND_LABELS[rule.kind]],
        ] as const).map(([k, v]) => (
          <div key={k}>
            <dt className={faintText}>{k}</dt>
            <dd className="text-[13px] font-semibold text-ink dark:text-plate-ink">{v}</dd>
          </div>
        ))}
      </dl>
      <figure className="mt-4">
        <blockquote className="pl-3 border-l-2 border-ink/20 dark:border-plate-ink/25 text-[13px] text-ink-soft dark:text-plate-ink-soft whitespace-pre-line">{rule.quote}</blockquote>
        <figcaption className="mt-1.5 text-[12.5px]">
          <a href={rule.sourceUrl} target="_blank" rel="noopener noreferrer" className={textBtn}>{rule.sourceName} (opens in a new tab)</a>
        </figcaption>
      </figure>
      <p className={`mt-3 ${faintText}`}>{RULE_CHECK_LABEL}</p>

      <div className="mt-5 pt-4 border-t border-ink/10 dark:border-plate-ink/15">
        {state !== 'new' && (
          <div role="status" className="mb-4 flex flex-wrap items-center gap-3 rounded-lg bg-emerald-500/[0.1] px-4 py-3">
            <p className="text-[13px] font-semibold text-ink dark:text-plate-ink">
              {state === 'applied'
                ? `Task added to ${applications.length} ${applications.length === 1 ? 'case' : 'cases'}${by(applications[0].userId, applications[0].appliedAt)}.`
                : decision && `${state === 'dismissed' ? 'Marked as not affecting your firm' : 'Read'}${by(decision.userId, decision.decidedAt)}.`}
            </p>
            {(state === 'applied' || canDecide) && (
              <button
                type="button"
                disabled={busy}
                onClick={() => run(() => (state === 'applied' ? onUndoApply(rule) : ruleDecisions.remove(decision!.id)), "Couldn't undo all of it. Please try again.")}
                className={textBtn}
              >
                Undo
              </button>
            )}
            {state === 'applied' && <span className={faintText}>Undo removes the task from each case, except where it's already done.</span>}
          </div>
        )}

        {affected.length > 0 ? (
          <>
            <h3 className="text-[13px] font-bold text-ink dark:text-plate-ink">Your open cases for {rule.subclasses.length === 1 ? 'this visa' : 'these visas'}</h3>
            {canAddTasks && <p className={`mt-0.5 ${softText}`}>The task: <strong>{rule.taskTitle}</strong>{rule.taskDescription && `. ${rule.taskDescription}`}</p>}
            <ul className="mt-2 divide-y divide-ink/10 dark:divide-plate-ink/15">
              {affected.map(({ caseItem, lodged, note, application }) => (
                <li key={caseItem.id} className="py-2.5 flex items-start gap-3">
                  {canAddTasks && !application && (
                    <input
                      type="checkbox"
                      aria-label={`Add the task to ${caseItem.title}`}
                      checked={ticked.has(caseItem.id)}
                      disabled={busy}
                      onChange={() => setTicked(prev => {
                        const next = new Set(prev);
                        if (!next.delete(caseItem.id)) next.add(caseItem.id);
                        return next;
                      })}
                      className="mt-1 accent-edamame-600"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <Link to={`/cases/${caseItem.id}`} className="text-[13px] font-semibold text-ink dark:text-plate-ink hover:underline">{nameOf(caseItem)}: {caseItem.title}</Link>
                    {canAddTasks && note && <p className={faintText}>{note}</p>}
                  </div>
                  <span className={`${chip} ${application ? chipTone.good : chipTone.quiet}`}>{application ? 'Task added' : lodged ? 'Lodged' : 'Not lodged yet'}</span>
                </li>
              ))}
            </ul>
          </>
        ) : state === 'new' && (
          <p className={softText}>
            {rule.subclasses.length === 0 ? 'For your information only. It isn\'t about one particular visa.' : 'You have no open cases for this visa.'}
          </p>
        )}

        {error && <p role="alert" className={`mt-3 ${errorText}`}>{error}</p>}
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {canAddTasks && (
            <button
              type="button"
              disabled={busy || ticked.size === 0}
              onClick={() => run(() => onApply(rule, [...ticked]), "Couldn't add the task to every case. The list shows which ones have it.")}
              className={primaryBtn}
            >
              {ticked.size === 0 ? 'Choose a case' : `Add task to ${ticked.size} ${ticked.size === 1 ? 'case' : 'cases'}`}
            </button>
          )}
          {state === 'new' && !withdrawn && canDecide && (
            <button type="button" disabled={busy} onClick={() => decide(canAddTasks ? 'dismissed' : 'noted')} className={secondaryBtn}>
              {canAddTasks ? "Doesn't affect us" : 'Got it'}
            </button>
          )}
        </div>
      </div>
    </article>
  );
};
