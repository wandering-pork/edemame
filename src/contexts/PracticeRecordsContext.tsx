import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { IRepository } from '../repositories/types';
import { fetchRuleChanges } from '../services/ruleUpdatesService';
import type { InfoRequest, RuleApplication, RuleChange, RuleDecision, VisaGrant } from '../types';
import { useRepositories } from './RepositoryContext';

/** One stored list with its saves. A save that fails throws and leaves the list as it was. */
export interface RecordList<T> {
  items: T[];
  save: (item: T) => Promise<void>;
  /** Like save, but the store may refuse a record that already exists. */
  add: (item: T) => Promise<void>;
  remove: (id: string) => Promise<void>;
}

interface PracticeRecords {
  infoRequests: RecordList<InfoRequest>;
  visaGrants: RecordList<VisaGrant>;
  ruleDecisions: RecordList<RuleDecision>;
  ruleApplications: RecordList<RuleApplication>;
  /** Published by Edamame, the same for every firm. */
  ruleChanges: RuleChange[];
  /** True until the first load finishes. */
  loading: boolean;
  /** The rule changes couldn't be loaded (e.g. offline), as opposed to there being none. */
  rulesFailed: boolean;
  /** Some of the other lists couldn't be loaded, so they may look emptier than they are. */
  recordsFailed: boolean;
  refresh: () => Promise<void>;
}

const Context = createContext<PracticeRecords | null>(null);

function useRecordList<T extends { id: string }>(repo: IRepository<T>) {
  const [items, setItems] = useState<T[]>([]);
  // Bumped as each write starts and ends, so a refresh that overlapped one is dropped, not applied over it.
  const writes = useRef(0);
  const load = useCallback(async () => {
    const before = writes.current;
    const rows = await repo.getAll();
    if (writes.current === before) setItems(rows);
  }, [repo]);
  const list = useMemo<RecordList<T>>(() => {
    const write = async (work: () => Promise<unknown>, apply: (prev: T[]) => T[]) => {
      writes.current++;
      try {
        await work();
        setItems(apply);
      } finally {
        writes.current++;
      }
    };
    const put = (item: T) => (prev: T[]) => (prev.some(x => x.id === item.id) ? prev.map(x => (x.id === item.id ? item : x)) : [...prev, item]);
    return {
      items,
      save: item => write(() => repo.update(item), put(item)),
      add: item => write(() => repo.create(item), put(item)),
      remove: id => write(() => repo.delete(id), prev => prev.filter(x => x.id !== id)),
    };
  }, [items, repo]);
  return { list, load };
}

/**
 * Records shared by several pages that aren't part of a case itself:
 * Department requests, the visas clients hold, and rule updates with what the
 * firm did about them. Loaded separately from cases and tasks so a failure
 * here never stops the app from opening.
 */
export function PracticeRecordsProvider({ children }: { children: React.ReactNode }) {
  const repos = useRepositories();
  const { list: infoRequests, load: loadRequests } = useRecordList(repos.infoRequests);
  const { list: visaGrants, load: loadGrants } = useRecordList(repos.visaGrants);
  const { list: ruleDecisions, load: loadDecisions } = useRecordList(repos.ruleDecisions);
  const { list: ruleApplications, load: loadApplications } = useRecordList(repos.ruleApplications);
  const [ruleChanges, setRuleChanges] = useState<RuleChange[]>([]);
  const [rulesFailed, setRulesFailed] = useState(false);
  const [recordsFailed, setRecordsFailed] = useState(false);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    const [rules, ...records] = await Promise.allSettled([
      fetchRuleChanges().then(setRuleChanges),
      loadRequests(), loadGrants(), loadDecisions(), loadApplications(),
    ]);
    [rules, ...records].forEach(r => { if (r.status === 'rejected') console.error('Failed to load practice records:', r.reason); });
    setRulesFailed(rules.status === 'rejected');
    setRecordsFailed(records.some(r => r.status === 'rejected'));
    setLoading(false);
  }, [loadRequests, loadGrants, loadDecisions, loadApplications]);

  useEffect(() => { void refresh(); }, [refresh]);

  const value = useMemo<PracticeRecords>(
    () => ({ infoRequests, visaGrants, ruleDecisions, ruleApplications, ruleChanges, loading, rulesFailed, recordsFailed, refresh }),
    [infoRequests, visaGrants, ruleDecisions, ruleApplications, ruleChanges, loading, rulesFailed, recordsFailed, refresh],
  );
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function usePracticeRecords(): PracticeRecords {
  const value = useContext(Context);
  if (!value) throw new Error('usePracticeRecords must be used within PracticeRecordsProvider');
  return value;
}
