import type { Case, Notification, RuleApplication, RuleAppliesTo, RuleChange, RuleChangeKind, RuleDecision, Task } from '../types';
import { caseStageGroup, isCaseClosed } from './caseStage';
import { addDaysISO } from './dates';

/** Shown on every rule update. It must never read as legal verification. */
export const RULE_CHECK_LABEL = 'Checked by Edamame for compatibility. Review against the source before applying.';

export const RULE_KIND_LABELS: Record<RuleChangeKind, string> = {
  fee: 'Fee',
  threshold: 'Threshold',
  occupation_list: 'Occupation list',
  evidence: 'Evidence',
  process: 'Process',
  form: 'Form',
  other: 'Other',
};

export const APPLIES_TO_LABELS: Record<RuleAppliesTo, string> = {
  new_applications: 'New applications only',
  lodged_too: 'New and already lodged applications',
  unknown: 'Not stated in the source',
};

export interface AffectedCase {
  caseItem: Case;
  lodged: boolean;
  /** Ticked to begin with. */
  preselected: boolean;
  /** Why it isn't ticked. */
  note?: string;
  /** Set once the task has been added to this case. */
  application?: RuleApplication;
}

/**
 * Open cases for the visas a change names, not-yet-lodged first. Which start
 * ticked follows who the change applies to: a lodged application is generally
 * assessed under the rules in force when it was lodged, but transitional
 * rules differ, so the agent always decides.
 */
export function affectedCases(
  rule: RuleChange,
  cases: Case[],
  subclassOf: (c: Case) => string | undefined,
  applications: RuleApplication[],
): AffectedCase[] {
  const applied = new Map(applications.filter(a => a.ruleChangeId === rule.id).map(a => [a.caseId, a]));
  return cases
    .filter(c => !isCaseClosed(c) && rule.subclasses.includes(subclassOf(c) ?? ''))
    .map(c => {
      const lodged = caseStageGroup(c.stage) === 'with_department';
      const application = applied.get(c.id);
      const preselected = !application && (rule.appliesTo === 'lodged_too' || (rule.appliesTo === 'new_applications' && !lodged));
      const note = application || preselected
        ? undefined
        : rule.appliesTo === 'unknown'
          ? "The source doesn't say who this applies to, so check before ticking."
          : 'Already lodged. This change is for new applications, so it usually doesn\'t apply.';
      return { caseItem: c, lodged, preselected, note, application };
    })
    .sort((a, b) => Number(a.lodged) - Number(b.lodged) || a.caseItem.title.localeCompare(b.caseItem.title));
}

export type RuleState = 'new' | 'applied' | 'dismissed' | 'noted';

export function ruleState(ruleId: string, decisions: RuleDecision[], applications: RuleApplication[]): RuleState {
  if (applications.some(a => a.ruleChangeId === ruleId)) return 'applied';
  return decisions.find(d => d.ruleChangeId === ruleId)?.status ?? 'new';
}

/** Withdrawn changes only stay visible to a firm that acted on them. */
export function visibleRules(rules: RuleChange[], decisions: RuleDecision[], applications: RuleApplication[]): RuleChange[] {
  return rules
    .filter(r => r.status === 'published' || ruleState(r.id, decisions, applications) !== 'new')
    .sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));
}

const RULE_TASK_DUE_DAYS = 7;

export function buildRuleTask(rule: RuleChange, c: Case, today: string, newId: () => string): Task {
  return {
    id: newId(),
    caseId: c.id,
    title: rule.taskTitle ?? rule.title,
    description: [
      rule.taskDescription,
      `From the rule update "${rule.title}". Source: ${rule.sourceName}, ${rule.sourceUrl}`,
    ].filter(Boolean).join('\n\n'),
    date: addDaysISO(today, RULE_TASK_DUE_DAYS),
    status: 'not_started',
    isCompleted: false,
    priorityOrder: 0,
    generatedByAi: false,
    assignedTo: c.caseOwner,
  };
}

const NOTIFY_WITHIN_DAYS = 30;

/** One notification per person for each recent change that touches an open case and nobody has dealt with. */
export function buildRuleAlerts(
  rules: RuleChange[],
  cases: Case[],
  subclassOf: (c: Case) => string | undefined,
  decisions: RuleDecision[],
  applications: RuleApplication[],
  existing: Pick<Notification, 'id'>[],
  userId: string,
  now: Date,
): Notification[] {
  const have = new Set(existing.map(n => n.id));
  const since = new Date(now.getTime() - NOTIFY_WITHIN_DAYS * 86_400_000).toISOString();
  return rules
    .filter(r => r.status === 'published' && new Date(r.publishedAt).toISOString() >= since)
    .filter(r => ruleState(r.id, decisions, applications) === 'new')
    .flatMap(r => {
      const id = `rule:${r.id}:${userId}`;
      const n = affectedCases(r, cases, subclassOf, applications).length;
      if (have.has(id) || n === 0) return [];
      return [{
        id,
        title: 'Rule update',
        message: `"${r.title}" may affect ${n} open case${n === 1 ? '' : 's'}. See Rule Updates.`,
        type: 'info' as const,
        read: false,
        createdAt: now.toISOString(),
      }];
    });
}
