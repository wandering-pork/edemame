import React, { useState, useMemo, useEffect, useRef, useCallback } from 'react';
import { Case, Client, Task, CaseStage, CaseOutcome, DocumentChecklistItem, ChecklistItemStatus, CaseOpenTab, CaseTabKind, WorkflowTemplate, Deadline, DeadlineKind, TeamMember } from '../types';
import { useRepositories } from '../contexts/RepositoryContext';
import { useFirm } from '../contexts/FirmContext';
import { canDeleteFirmData, firmJobTitleLabel } from '../lib/firmDirectory';
import { PersonPicker } from '../components/PersonPicker';
import type { PersonPickerPerson } from '../lib/personPicker';
import { CaseNotes } from '../components/CaseNotes';
import { DocumentUpload } from '../components/DocumentUpload';
import { DocumentList } from '../components/DocumentList';
import { FloatingMenu } from '../components/FloatingMenu';
import { PdfPackager } from '../components/PdfPackager';
import { BundleBuilder820 } from '../components/BundleBuilder820';
import { DocumentCompressor } from '../components/DocumentCompressor';
import { CASE_FILE_DRAG_MIME } from '../components/case-details/CaseRail';
import { CaseFilesDragList } from '../components/case-details/CaseFilesDragList';
import { createPortal } from 'react-dom';
import { EdiePanel, type EdieSkill, type EdieSuggestion } from '../components/edie/EdiePanel';
import { useEdieChat } from '../components/edie/useEdieChat';
import { EDIE_SKILL_PROMPTS, firstNameOf, type EdieSkillId } from '../lib/ediePage';
import { useEdie } from '../contexts/EdieContext';
import { EdieButton } from '../components/edie/EdieButton';
import { CaseOverview } from '../components/case-details/CaseOverview';
import { AfterLodgement, deadlineForRequest, type AfterLodgementActions } from '../components/case-details/AfterLodgement';
import { CaseAccessCard } from '../components/case-details/CaseAccessCard';
import { isWithDepartment } from '../lib/afterLodgement';
import { pathStages } from '../lib/progressPath';
import { currentFocusTask, taskTimeline, checklistBreakdown, suggestQuickActions } from '../lib/caseOverview';
import { DocumentChecklistGenerator, ADDITIONAL_DOCUMENTS_CATEGORY } from '../components/case-details/DocumentChecklistGenerator';
import { ChecklistDraftEditor } from '../components/case-details/ChecklistDraftEditor';
import { DocumentTypePicker, DocumentTypeBadge } from '../components/DocumentTypePicker';
import { EligibilityAssessmentModal } from '../components/visa-advisor/EligibilityAssessmentModal';
import { useDocumentTypes } from '../contexts/DocumentTypeContext';
import { recalcAutoLinks, recalcAutoLinkForItem, findMatchForItem, refreshAutoLinks } from '../lib/autoLink';
import { mergeChecklistEdit } from '../lib/checklistEdit';
import { SUPPORTED_SUBCLASSES, getCategoriesForSubclass } from '../lib/checklistTemplates';
import { loadCaseTabsState, saveCaseTabsState, restoreTabsOnEntry } from '../lib/caseTabsStore';
import { displayCaseNumber } from '../lib/caseNumber';
import { isTaskClosed, isWaiting, withStatus, statusChipFor, TASK_STATUS_LABELS, TASK_STATUS_ORDER } from '../lib/taskStatus';
import { CASE_STAGE_LABELS } from '../lib/caseStage';
import { caseStageName, phaseStagePositionLabel, reopenStage, updatesWouldLodge } from '../lib/caseStageSync';
import { allDeadlines, daysLeft, urgency, DEADLINE_KIND_LABELS, DEADLINE_KIND_ORDER } from '../lib/deadlines';
import { checklistAffectsRisk, computeCaseRisk } from '../lib/risk';
import { nextDeadlineFor, stagePositionLabel } from '../lib/caseSummary';
import { CaseSummaryStrip } from '../components/case-details/CaseSummaryStrip';
import { toLocalISODate, addDaysISO } from '../lib/dates';
import { countLabel } from '../lib/pluralize';
import { buildTemplateTaskDrafts, knownAnchorsFromDeadlines, templateHasTiming } from '../lib/tasksFromTemplate';
import { suggestAdditions, TaskSuggestion } from '../services/geminiService';
import { Link, useNavigate } from 'react-router-dom';
import { v4 as uuidv4 } from 'uuid';
import {
  Calendar,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Plus,
  Trash2,
  Edit2,
  Check,
  X,
  Save,
  ChevronDown,
  ChevronRight,
  Sparkles,
  MoreHorizontal,
  MoreVertical,
  ArrowLeft,
  FileText,
  RefreshCw,
  Columns2,
  LayoutGrid,
  UserPlus,
  Minimize2,
  Package,
  Layers,
  Pencil,
  Search,
} from 'lucide-react';
import { format } from 'date-fns';
import { toast } from 'sonner';
import type { Document, EligibilityAssessment } from '../types';
import { isConfirmedSubclass, subclassChip, subclassShortLabel } from '../lib/visaTypes';
import { SubclassSubstreamFields } from '../components/SubclassSubstreamFields';
import { useVisaConfig } from '../contexts/VisaConfigContext';
import { buildCasePhaseView, phaseChoicesForCase, phaseName } from '../lib/phaseGrouping';
import { PhaseTaskGroups } from '../components/case-details/PhaseTaskGroups';
import { ChangeVisaPlanDialog } from '../components/case-details/ChangeVisaPlanDialog';
import { buildPlanChange, needsPlanPrompt, type ExistingTasksChoice, type PlanChangeResult } from '../lib/visaPlanChange';
import { aiErrorMessage } from '../lib/aiErrors';

interface CaseDetailsProps {
  caseItem: Case;
  client: Client;
  applicant?: Client;
  visaSubclass?: string;
  tasks: Task[];
  /** Every case — used only for the "Assign to…" PersonPicker's workload counts. */
  allCases?: Case[];
  /** Active team members selectable in the "Assign to…" row action. */
  teamMembers?: TeamMember[];
  currentUserId?: string;
  onUpdateTask: (task: Task) => void;
  onDeleteTask: (taskId: string) => void;
  onAddTask: (task: Task) => void;
  /** Bulk add — used by "Generate plan from template" (Step 1 · 1E). */
  onAddTasks: (tasks: Task[]) => void;
  onMoveTaskDate: (
    taskId: string,
    newDate: string,
    offsetFuture: boolean,
    taskPatch?: { title?: string; description?: string; dateLocked?: boolean },
  ) => void;
  /** Every deadline currently loaded — filtered to this case (+ the client's passport-expiry deadline) below. */
  deadlines: Deadline[];
  onAddDeadline: (deadline: Deadline) => void;
  onUpdateDeadline: (deadline: Deadline) => void;
  onUpdateCase: (caseItem: Case) => void;
  /** Applies a confirmed subclass / Work Plan change in one batch (Work Plans step 4). */
  onChangeCasePlan: (change: PlanChangeResult) => Promise<void>;
  /** Overview → Mark stage complete: saves the stage's tasks in one batch. */
  onCompleteStage: (caseId: string, stageName: string, updates: Task[]) => Promise<void>;
  /** Deletes the case with its tasks and deadlines, and updates app state. */
  onDeleteCase: (caseId: string) => Promise<void>;
  /** What to do when the Department answers (Overview's After lodgement card). */
  afterLodgement: AfterLodgementActions;
  /** Every Work Plan — offered in the subclass-change window. */
  templates: WorkflowTemplate[];
  onBack: () => void;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------


const TEAM_ROLE_LABEL: Record<TeamMember['role'], string> = {
  partner: 'Partner',
  lawyer: 'Lawyer',
  assistant: 'Assistant',
};

const TAB_LABELS: Record<Exclude<CaseTabKind, 'workspace'>, string> = {
  tasks: 'Tasks',
  checklist: 'Document Checklist',
  notes: 'Notes',
  documents: 'Case Files',
  'checklist-generator': 'Document Checklist Generator',
  'document-compressor': 'Document Compressor',
  'bundle-builder-820': '820 Bundle Builder',
};

// Option D's fixed tab row (from option C). Tools (generator, compressor, bundle builder) open as modals, not tabs.
const CASE_FIXED_TABS: { kind: CaseTabKind; label: string }[] = [
  { kind: 'workspace', label: 'Overview' },
  { kind: 'tasks', label: 'Tasks' },
  { kind: 'documents', label: 'Case files' },
  { kind: 'checklist', label: 'Document Checklist' },
  { kind: 'notes', label: 'Notes' },
];

const CHECKLIST_STATUS_META: Record<ChecklistItemStatus, { cls: string; label: string }> = {
  verified: { cls: 'bg-emerald-500/[0.13] text-emerald-700 dark:text-emerald-400', label: 'Verified' },
  linked: { cls: 'bg-blue-500/[0.13] text-blue-700 dark:text-blue-400', label: 'Linked' },
  waived: { cls: 'bg-slate-500/[0.13] text-ink-soft dark:text-plate-ink-soft', label: 'Waived' },
  pending: { cls: 'bg-amber-500/[0.13] text-amber-700 dark:text-amber-400', label: 'Pending' },
};


// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export const CaseDetails: React.FC<CaseDetailsProps> = ({
  caseItem,
  client,
  applicant,
  visaSubclass,
  tasks,
  allCases = [],
  teamMembers = [],
  currentUserId,
  onUpdateTask,
  onDeleteTask,
  onAddTask,
  onAddTasks,
  onMoveTaskDate,
  deadlines,
  onAddDeadline,
  onUpdateDeadline,
  onUpdateCase,
  onChangeCasePlan,
  onCompleteStage,
  onDeleteCase,
  afterLodgement,
  templates,
  onBack
}) => {
  const repos = useRepositories();
  const navigate = useNavigate();
  const { documentTypes, byCode: documentTypesByCode } = useDocumentTypes();
  // RLS is the real enforcement (firms migration's "firm rows delete" policy
  // on `cases` is owner/agent only) — this only hides the control for a role
  // that would be rejected server-side anyway. `role` is null in local mode,
  // where deletes stay allowed (single user, always their own data).
  const { role: firmRole, allMembers, memberNameFor } = useFirm();
  const canDeleteCase = canDeleteFirmData(firmRole);

  // ---- Task state ----
  const [offsetModal, setOffsetModal] = useState<{ taskId: string, newDate: string } | null>(null);
  const [editingDate, setEditingDate] = useState<{ taskId: string, date: string } | null>(null);
  const [activeDropdown, setActiveDropdown] = useState<string | null>(null);
  const [assigningTaskId, setAssigningTaskId] = useState<string | null>(null);
  /** The ⋮ button the open task-row menu (or its Assign popover) hangs off. */
  const [rowMenuAnchor, setRowMenuAnchor] = useState<HTMLElement | null>(null);

  const assigneePeople = useMemo<PersonPickerPerson[]>(() => teamMembers.map(m => {
    const row = allMembers.find(r => r.userId === m.id);
    const jobTitle = (row && firmJobTitleLabel(row.jobTitle)) || TEAM_ROLE_LABEL[m.role];
    return { id: m.id, name: m.name, email: m.email, avatar: m.avatar, jobTitle, status: m.status };
  }), [teamMembers, allMembers]);
  const [isTaskModalOpen, setIsTaskModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<Task | null>(null);
  const [taskForm, setTaskForm] = useState({ title: '', description: '', date: format(new Date(), 'yyyy-MM-dd'), phase: '' });
  // When a task row's status menu picks "Not applicable", a reason must be
  // entered and confirmed inline before the status change is applied.
  const [naReasonDraft, setNaReasonDraft] = useState<{ taskId: string; reason: string } | null>(null);

  // ---- Generate-from-template / AI suggestions state (Step 1 · 1E) ----
  const [generatingPlan, setGeneratingPlan] = useState(false);
  const [suggesting, setSuggesting] = useState(false);
  const [suggestions, setSuggestions] = useState<TaskSuggestion[]>([]);
  const [suggestError, setSuggestError] = useState<string | null>(null);

  // ---- Deadline panel state ----
  const [showAddDeadline, setShowAddDeadline] = useState(false);
  const [deadlineForm, setDeadlineForm] = useState<{ kind: DeadlineKind; title: string; dueDate: string; notes: string }>({
    kind: 'other',
    title: '',
    dueDate: toLocalISODate(),
    notes: '',
  });
  // s56/s57 quick-add: the agent enters the received date, the due date defaults to
  // received + 28 days (editable — response periods vary by request) and must be confirmed.
  const [quickAddKind, setQuickAddKind] = useState<'s56_response' | 's57_response' | null>(null);
  const [quickAddForm, setQuickAddForm] = useState<{ receivedDate: string; dueDate: string }>({
    receivedDate: toLocalISODate(),
    dueDate: addDaysISO(toLocalISODate(), 28),
  });

  // ---- Case edit/delete state ----
  const [currentCase, setCurrentCase] = useState<Case>(caseItem);
  const [isEditingCase, setIsEditingCase] = useState(false);
  const [caseEditForm, setCaseEditForm] = useState({
    title: caseItem.title,
    description: caseItem.description,
    visaSubclass: caseItem.visaSubclass ?? visaSubclass ?? '',
    visaSubstream: caseItem.visaSubstream ?? '',
  });
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [docRefreshKey, setDocRefreshKey] = useState(0);

  // ---- Workspace tab state ----
  // 'workspace' is always available and isn't part of openTabs (it can't be closed/pinned).
  // Opening a View or Tool from the Workspace tab adds an entry to openTabs and focuses it.
  const [openTabs, setOpenTabs] = useState<CaseOpenTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string>('workspace');
  const [tabsLoaded, setTabsLoaded] = useState(false);
  const [workflowTemplate, setWorkflowTemplate] = useState<WorkflowTemplate | undefined>(undefined);
  const [showChecklistGenerator, setShowChecklistGenerator] = useState(false);
  const [collapsedCategories, setCollapsedCategories] = useState<Set<string>>(new Set());
  /** §4.4 — renders the Case Files tab's content beside the checklist for drag-to-link. */
  const [caseFilesSplit, setCaseFilesSplit] = useState(false);
  const [dragOverItemId, setDragOverItemId] = useState<string | null>(null);

  // ---- Top-bar menu state ----
  const [moreOpen, setMoreOpen] = useState(false);

  // ---- Closing a case ----
  // The Stage itself is read-only (it follows the tasks — lib/caseStageSync.ts);
  // closing needs an outcome picked first, from Case actions → Close case….
  const [outcomePickerOpen, setOutcomePickerOpen] = useState(false);
  const [outcomeDraft, setOutcomeDraft] = useState<CaseOutcome | ''>('');

  // ---- Edie (the panel itself is in the app shell; this case fills it) ----
  const edie = useEdie();
  const { claimPanel, setSuggestionCount } = edie;
  useEffect(() => claimPanel(), [claimPanel]);
  const edieInputRef = useRef<HTMLInputElement>(null);

  // ---- Document checklist state ----
  const [checklist, setChecklist] = useState<DocumentChecklistItem[]>([]);

  // ---- Documents state ----
  const [documents, setDocuments] = useState<Document[]>([]);

  // ---- PdfPackager state ----
  const [showPackager, setShowPackager] = useState(false);

  // ---- 820 Submission Bundle Builder state ----
  const [showBundleBuilder, setShowBundleBuilder] = useState(false);

  // ---- Document Compressor state ----
  const [showDocumentCompressor, setShowDocumentCompressor] = useState(false);
  /** CF-2: files handed off from an over-the-limit Case Files upload attempt, pre-loaded into the Document Compressor's local-PC source. */
  const [compressorInitialFiles, setCompressorInitialFiles] = useState<File[] | undefined>(undefined);
  /** "Compress" quick action on an oversized Case Files row — pre-selects that one document. */
  const [compressorInitialDocIds, setCompressorInitialDocIds] = useState<string[] | undefined>(undefined);

  // ---- Eligibility assessment state ----
  const [eligibilityAssessment, setEligibilityAssessment] = useState<EligibilityAssessment | null>(null);
  const [showEligibilityAssessment, setShowEligibilityAssessment] = useState(false);

  // ---- Chat state ----

  // ---- Derived values ----
  const caseTasks = useMemo(() => {
    return tasks
      .filter(t => t.caseId === caseItem.id)
      .sort((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime() || a.priorityOrder - b.priorityOrder);
  }, [tasks, caseItem.id]);

  // Case-linked stored deadlines, plus the client's passport-expiry deadline
  // (stored if the agent has one on record, derived/virtual otherwise) — see
  // lib/deadlines.ts's allDeadlines(). Client-level deadlines of any other
  // kind aren't included here; passport expiry is the only kind derived in
  // this slice (visa expiry becomes derived once Step 2 records grants).
  const caseDeadlines = useMemo(() => {
    const relevant = deadlines.filter(
      d => d.caseId === caseItem.id || (d.clientId === client.id && d.kind === 'passport_expiry'),
    );
    return allDeadlines(relevant, [client]).sort((a, b) => daysLeft(a, new Date()) - daysLeft(b, new Date()));
  }, [deadlines, caseItem.id, client]);

  // Tasks grouped by phase (Work Plans step 3) — drives the Overview progress path,
  // the Tasks tab, the current task and the read-only Phase in Case info.
  const { casePhases } = useVisaConfig();
  const phaseView = useMemo(
    () => buildCasePhaseView(caseTasks, casePhases, workflowTemplate?.steps, visaSubclass),
    [caseTasks, casePhases, workflowTemplate, visaSubclass],
  );
  const progressStages = useMemo(
    () => pathStages(phaseView, casePhases, { visaSubclass, closed: currentCase.stage === 'closed' }),
    [phaseView, casePhases, visaSubclass, currentCase.stage],
  );
  const phaseChoices = useMemo(
    () => phaseChoicesForCase(caseTasks, casePhases, workflowTemplate?.steps, visaSubclass),
    [caseTasks, casePhases, workflowTemplate, visaSubclass],
  );

  const completedTasks = caseTasks.filter(isTaskClosed);
  const pendingTasks = caseTasks.filter(t => !isTaskClosed(t));

  const hasOverdue = pendingTasks.some(t => !isWaiting(t) && new Date(t.date) < new Date());
  const uploadedCount = checklist.filter(c => c.status === 'linked' || c.status === 'verified').length;
  const overdueCount = pendingTasks.filter(t => new Date(t.date) < new Date()).length;

  // ── Case summary strip: At Risk + next deadline (Step 1's case info at a glance) ──
  const caseRisk = useMemo(
    () => computeCaseRisk(currentCase, caseTasks, deadlines, checklistAffectsRisk(currentCase.stage) ? checklist : undefined, new Date(), workflowTemplate?.steps),
    [currentCase, caseTasks, deadlines, checklist, workflowTemplate],
  );
  /** For the "Mark stage complete" confirm: documents still pending if these updates would lodge the case. */
  const outstandingDocsAtLodgement = useCallback((updates: Task[]) => {
    const pending = checklist.filter(c => c.status === 'pending').length;
    if (pending === 0) return 0;
    return updatesWouldLodge(currentCase.stage, caseTasks, updates, casePhases, workflowTemplate?.steps, visaSubclass) ? pending : 0;
  }, [checklist, currentCase.stage, caseTasks, casePhases, workflowTemplate, visaSubclass]);
  const nextDeadline = useMemo(() => nextDeadlineFor(caseDeadlines, new Date()), [caseDeadlines]);

  // ---- Effects ----

  // Keep currentCase in sync if caseItem prop changes
  React.useEffect(() => {
    setCurrentCase(caseItem);
  }, [caseItem]);

  // Load this case's checklist. It is only ever created by the agent, with Generate — never automatically.
  const [checklistLoaded, setChecklistLoaded] = useState(false);
  useEffect(() => {
    let cancelled = false;
    setChecklistLoaded(false);
    repos.checklist.getByCaseId(caseItem.id).then(items => {
      if (cancelled) return;
      setChecklist(items);
      setChecklistLoaded(true);
    });
    return () => { cancelled = true; };
  }, [caseItem.id, repos.checklist]);

  // Persist checklist changes
  useEffect(() => {
    if (!checklistLoaded) return;
    repos.checklist.setForCase(caseItem.id, checklist);
  }, [checklist, checklistLoaded, caseItem.id, repos.checklist]);

  // Load documents on mount
  useEffect(() => {
    repos.documents.getByCaseId(caseItem.id)
      .then(setDocuments)
      .catch(() => setDocuments([]));
  }, [caseItem.id, repos.documents, docRefreshKey]);

  // Load the case's workflow template (firm-level customisation merged into generated checklists)
  useEffect(() => {
    let cancelled = false;
    if (!caseItem.templateId) { setWorkflowTemplate(undefined); return; }
    repos.templates.getById(caseItem.templateId).then(t => {
      if (!cancelled) setWorkflowTemplate(t);
    }).catch(() => { if (!cancelled) setWorkflowTemplate(undefined); });
    return () => { cancelled = true; };
  }, [caseItem.templateId, repos.templates]);

  // Load the eligibility assessment this case was opened from (Visa Advisor), if any.
  useEffect(() => {
    let cancelled = false;
    repos.eligibility.getByCaseId(caseItem.id).then(assessments => {
      if (cancelled) return;
      const latest = [...assessments].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      setEligibilityAssessment(latest ?? null);
    }).catch(() => { if (!cancelled) setEligibilityAssessment(null); });
    return () => { cancelled = true; };
  }, [caseItem.id, repos.eligibility]);

  // Restore only pinned tabs + the last active tab on entry to this case; discard the rest.
  useEffect(() => {
    setTabsLoaded(false);
    const saved = loadCaseTabsState(caseItem.id);
    const restored = restoreTabsOnEntry(saved);
    setOpenTabs(restored.tabs);
    setActiveTabId(restored.activeTabId);
    setTabsLoaded(true);
  }, [caseItem.id]);

  // Persist tab state on every change (once initial restore has happened)
  useEffect(() => {
    if (!tabsLoaded) return;
    saveCaseTabsState(caseItem.id, { tabs: openTabs, activeTabId });
  }, [openTabs, activeTabId, tabsLoaded, caseItem.id]);


  // ---- Checklist handlers ----
  const [checklistStatusMenuId, setChecklistStatusMenuId] = useState<string | null>(null);
  const [checklistMenuAnchor, setChecklistMenuAnchor] = useState<HTMLElement | null>(null);

  const updateChecklistStatus = (id: string, status: ChecklistItemStatus) => {
    setChecklist(prev => prev.map(item => item.id === id ? { ...item, status } : item));
  };

  // Link an existing Case Files document to a checklist item — dragged in from the CASE FILES rail.
  // Files are linked from the case's already-connected local/cloud folder, never uploaded through this tab.
  const handleChecklistLinkDocument = (item: DocumentChecklistItem, documentId: string) => {
    setChecklist(prev => prev.map(c => c.id === item.id ? { ...c, linkedDocumentId: documentId, status: 'linked', linkedManually: true } : c));
  };

  // Detach the linked file from a checklist item (the file itself is left in the case's document store).
  // Marked overridden so auto-link doesn't just link the same file straight back.
  const handleChecklistUnlink = (item: DocumentChecklistItem) => {
    setChecklist(prev => prev.map(c => c.id === item.id ? { ...c, linkedDocumentId: undefined, linkedManually: undefined, status: 'pending', autoLinkOverridden: true } : c));
    setDocRefreshKey(k => k + 1);
  };

  // "Search for a match" on an unlinked, overridden item: link the newest file of the item's Document Type.
  const handleChecklistSearchMatch = (item: DocumentChecklistItem) => {
    const match = findMatchForItem(item, documents);
    if (!match) {
      toast.info('No matching file in Case Files yet');
      return;
    }
    setChecklist(prev => prev.map(c => c.id === item.id ? { ...c, linkedDocumentId: match.id, status: 'linked', linkedManually: true } : c));
  };

  // ---- Checklist Edit mode (rename / add / delete categories and items) ----
  const [checklistDraft, setChecklistDraft] = useState<DocumentChecklistItem[] | null>(null);
  const startChecklistEdit = () => setChecklistDraft(checklist);
  const cancelChecklistEdit = () => setChecklistDraft(null);
  const saveChecklistEdit = () => {
    if (!checklistDraft) return;
    // Keep links the automatic pass made while editing; a new item can already have a matching file waiting.
    setChecklist(prev => recalcAutoLinks(mergeChecklistEdit(prev, checklistDraft), documents, documentTypes));
    setChecklistDraft(null);
  };

  /**
   * §4.2 — the Document Type on an item is editable at any time, and changing
   * it triggers an immediate auto-link recalculation for that item alone
   * (unlike the whole-tab pass below, which waits for an open or a refresh).
   */
  const handleChecklistTypeChange = (itemId: string, code: string) => {
    setChecklist(prev =>
      prev.map(item =>
        item.id === itemId
          ? recalcAutoLinkForItem({ ...item, documentTypeCode: code }, documents, documentTypesByCode)
          : item,
      ),
    );
  };

  /** The automatic pass: runs when the tab opens or the files/types change. It respects items the agent unlinked by hand. */
  const runAutoLinkPass = useCallback(() => {
    setChecklist(prev => recalcAutoLinks(prev, documents, documentTypes));
  }, [documents, documentTypes]);

  /**
   * §4.3.1 — the on-demand Refresh button. Unlike the automatic pass it also hands
   * hand-unlinked items back to auto-link, so fix a wrong file's Document Type (or drag the
   * right file in) before pressing it — a link you made yourself is kept.
   */
  const handleRefreshChecklist = () => {
    setChecklist(prev => refreshAutoLinks(prev, documents, documentTypes));
  };

  // §4.3.1 — re-run the auto-link pass whenever the Document Checklist tab is
  // opened (and when the files or firm config it depends on change while it's
  // open). recalcAutoLinks returns the same array identity on a no-op, so this
  // does not loop through the "persist checklist changes" effect.
  useEffect(() => {
    if (activeTabId !== 'tab:checklist' || !checklistLoaded) return;
    runAutoLinkPass();
  }, [activeTabId, checklistLoaded, runAutoLinkPass]);

  const toggleCategoryCollapsed = (category: string) => {
    setCollapsedCategories(prev => {
      const next = new Set(prev);
      if (next.has(category)) next.delete(category); else next.add(category);
      return next;
    });
  };

  const handleGeneratedChecklist = (items: DocumentChecklistItem[]) => {
    // Generate and Re-generate both replace the whole checklist with the reviewed one.
    setChecklist(recalcAutoLinks(items, documents, documentTypes));
    setChecklistDraft(null);
    setShowChecklistGenerator(false);
    openOrFocusTab('checklist', 'Document Checklist');
  };

  // ---- Workspace tab handlers ----
  const openOrFocusTab = (kind: CaseTabKind, label?: string) => {
    if (kind === 'workspace') { setActiveTabId('workspace'); return; }
    if (kind === 'checklist-generator') { setShowChecklistGenerator(true); return; }
    if (kind === 'document-compressor') { setShowDocumentCompressor(true); return; }
    if (kind === 'bundle-builder-820') { setShowBundleBuilder(true); return; }

    const id = `tab:${kind}`;
    setOpenTabs(prev => {
      if (prev.some(t => t.id === id)) return prev;
      return [...prev, { id, kind, label: label || TAB_LABELS[kind], pinned: false }];
    });
    setActiveTabId(id);
  };

  const handleChecklistPreview = async (doc: Document) => {
    const blob = await repos.documents.getFileData(doc);
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank');
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  /** CF-4: "Remove file" from the Case Files rail's hover menu. */
  const handleRemoveDocument = async (doc: Document) => {
    await repos.documents.delete(doc.id);
    handleDocumentRemovedFromState(doc.id);
  };

  /** Keeps this page's own `documents` state (used by the rail + checklist linking) in sync after a delete performed elsewhere, e.g. the Case Files tab's DocumentList. */
  const handleDocumentRemovedFromState = (id: string) => {
    setDocuments(prev => prev.filter(d => d.id !== id));
    setDocRefreshKey(k => k + 1);
  };

  /** Keeps this page's own `documents` state in sync after a Case Files row's name or Document Type is edited. */
  const handleDocumentUpdatedInState = (updated: Document) => {
    setDocuments(prev => prev.map(d => (d.id === updated.id ? updated : d)));
  };

  /** CF-2: user opted to compress an over-the-limit Case Files upload instead of re-browsing. */
  const handleRequestCompress = (files: File[]) => {
    setCompressorInitialFiles(files);
    setCompressorInitialDocIds(undefined);
    setShowDocumentCompressor(true);
  };

  /** "Compress" quick action on an oversized row already in Case Files. */
  const handleCompressDoc = (doc: Document) => {
    setCompressorInitialFiles(undefined);
    setCompressorInitialDocIds([doc.id]);
    setShowDocumentCompressor(true);
  };

  // ---- Case handlers ----
  const confirmOutcome = () => {
    if (!outcomeDraft) return;
    const updated: Case = { ...currentCase, stage: 'closed', outcome: outcomeDraft };
    setCurrentCase(updated);
    onUpdateCase(updated);
    setOutcomePickerOpen(false);
    setOutcomeDraft('');
  };

  /** Reopens a closed case at the stage its tasks are at (Preparing if it has no phase information). */
  const handleReopenCase = () => {
    const updated: Case = { ...currentCase, stage: reopenStage(phaseView, casePhases), outcome: undefined };
    setCurrentCase(updated);
    onUpdateCase(updated);
  };

  const handleToggleOnHold = () => {
    const updated: Case = { ...currentCase, onHold: !currentCase.onHold };
    setCurrentCase(updated);
    onUpdateCase(updated);
  };

  const handleSaveCase = async () => {
    if (!caseEditForm.title.trim()) return;
    const subclass = caseEditForm.visaSubclass || undefined;
    const substream = isConfirmedSubclass(subclass) && caseEditForm.visaSubstream ? caseEditForm.visaSubstream : undefined;
    const updated: Case = {
      ...currentCase,
      title: caseEditForm.title.trim(),
      description: caseEditForm.description.trim(),
      visaSubclass: subclass,
      visaSubstream: substream,
    };
    // A change to a real subclass (from blank, Not Confirmed, or another
    // subclass) asks for a Work Plan first — nothing is saved until Confirm.
    if (needsPlanPrompt(currentCase.visaSubclass ?? visaSubclass, subclass)) {
      setPendingPlanChange({ draft: updated, subclass: subclass!, substream });
      return;
    }
    // Through App's handler (not repos directly) so the case list, header and
    // the visaSubclass prop pick up the change straight away.
    await onUpdateCase(updated);
    setCurrentCase(updated);
    setIsEditingCase(false);
  };

  // ---- Subclass change → choose a Work Plan (Work Plans step 4) ----
  const [pendingPlanChange, setPendingPlanChange] = useState<{ draft: Case; subclass: string; substream?: string } | null>(null);
  const [applyingPlanChange, setApplyingPlanChange] = useState(false);

  const handleConfirmPlanChange = async (planId: string, existing: ExistingTasksChoice) => {
    const plan = templates.find(t => t.id === planId);
    if (!pendingPlanChange || !plan) return;
    setApplyingPlanChange(true);
    try {
      const change = buildPlanChange({
        caseItem: pendingPlanChange.draft,
        caseTasks,
        plan,
        subclass: pendingPlanChange.subclass,
        substream: pendingPlanChange.substream,
        existing,
        startDate: toLocalISODate(new Date()),
      });
      await onChangeCasePlan(change);
      setCurrentCase(change.updatedCase);
      setPendingPlanChange(null);
      setIsEditingCase(false);
      toast.success(
        change.newTasks.length
          ? `Visa subclass saved — ${change.newTasks.length} task${change.newTasks.length === 1 ? '' : 's'} added from "${plan.title}"`
          : 'Visa subclass saved',
      );
    } catch (err) {
      console.error('Failed to apply the work plan change:', err);
      toast.error('Couldn’t apply the work plan. Nothing else was changed — please try again.');
    } finally {
      setApplyingPlanChange(false);
    }
  };

  const handleDeleteCase = async () => {
    await onDeleteCase(currentCase.id);
    onBack();
  };

  // ---- Deadline handlers ----
  const handleAddDeadlineSubmit = () => {
    if (!deadlineForm.title.trim() || !deadlineForm.dueDate) return;
    onAddDeadline({
      id: uuidv4(),
      kind: deadlineForm.kind,
      title: deadlineForm.title.trim(),
      dueDate: deadlineForm.dueDate,
      caseId: caseItem.id,
      clientId: client.id,
      status: 'open',
      notes: deadlineForm.notes.trim() || undefined,
      createdAt: new Date().toISOString(),
    });
    setDeadlineForm({ kind: 'other', title: '', dueDate: toLocalISODate(), notes: '' });
    setShowAddDeadline(false);
  };

  const openQuickAdd = (kind: 's56_response' | 's57_response') => {
    setQuickAddKind(kind);
    setQuickAddForm({ receivedDate: toLocalISODate(), dueDate: addDaysISO(toLocalISODate(), 28) });
  };

  const handleQuickAddReceivedDateChange = (receivedDate: string) => {
    setQuickAddForm({ receivedDate, dueDate: addDaysISO(receivedDate, 28) });
  };

  const handleQuickAddSubmit = async () => {
    if (!quickAddKind || !quickAddForm.dueDate) return;
    // Once lodged, this is the same thing as "They want more information" on the Overview, so record it the same way.
    if (isWithDepartment(currentCase) && !currentCase.outcome) {
      const request = {
        id: uuidv4(), caseId: caseItem.id, kind: quickAddKind, receivedOn: quickAddForm.receivedDate, dueOn: quickAddForm.dueDate,
        deadlineId: uuidv4(), items: [], createdAt: new Date().toISOString(),
      };
      try {
        await afterLodgement.onRecordRequest(currentCase, request, deadlineForRequest(request, (applicant ?? client).id));
        setQuickAddKind(null);
      } catch (err) {
        console.error('Could not record the request:', err);
        toast.error("Couldn't save the request. Please try again.");
      }
      return;
    }
    onAddDeadline({
      id: uuidv4(),
      kind: quickAddKind,
      title: DEADLINE_KIND_LABELS[quickAddKind],
      dueDate: quickAddForm.dueDate,
      triggeredOn: quickAddForm.receivedDate,
      caseId: caseItem.id,
      clientId: client.id,
      status: 'open',
      createdAt: new Date().toISOString(),
    });
    setQuickAddKind(null);
  };

  const resolveDeadline = (deadline: Deadline, status: 'met' | 'missed' | 'dismissed') => {
    onUpdateDeadline({ ...deadline, status, resolvedAt: new Date().toISOString() });
  };

  // ---- Task handlers ----
  const handleDateChange = (taskId: string, newDate: string) => {
    setEditingDate({ taskId, date: newDate });
  };

  const handleDateBlur = (taskId: string) => {
    if (!editingDate || editingDate.taskId !== taskId) return;

    const task = tasks.find(t => t.id === taskId);
    if (!task) {
      setEditingDate(null);
      return;
    }

    if (editingDate.date === task.date) {
      setEditingDate(null);
      return;
    }

    const futureTasks = pendingTasks.filter(t => t.id !== taskId && new Date(t.date) > new Date(task.date));

    if (futureTasks.length > 0) {
      setOffsetModal({ taskId, newDate: editingDate.date });
    } else {
      onMoveTaskDate(taskId, editingDate.date, false, { dateLocked: true });
    }
    setEditingDate(null);
  };

  const handleSetToday = (taskId: string) => {
    const today = format(new Date(), 'yyyy-MM-dd');
    const task = tasks.find(t => t.id === taskId);
    if (!task || task.date === today || isTaskClosed(task)) return;

    const futureTasks = pendingTasks.filter(t => t.id !== taskId && new Date(t.date) > new Date(task.date));
    if (futureTasks.length > 0) {
      setOffsetModal({ taskId, newDate: today });
    } else {
      onMoveTaskDate(taskId, today, false, { dateLocked: true });
    }
  };

  const handleOpenTaskModal = (task?: Task) => {
    if (task) {
      setEditingTask(task);
      setTaskForm({ title: task.title, description: task.description, date: task.date, phase: phaseView.groups.find(g => g.tasks.some(t => t.id === task.id))?.ref ?? task.phase ?? phaseChoices.defaultRef });
    } else {
      setEditingTask(null);
      setTaskForm({ title: '', description: '', date: format(new Date(), 'yyyy-MM-dd'), phase: phaseChoices.defaultRef });
    }
    setIsTaskModalOpen(true);
    setActiveDropdown(null);
  };

  const handleSaveTask = () => {
    if (!taskForm.title) return;

    if (editingTask) {
      onUpdateTask({
        ...editingTask,
        title: taskForm.title,
        description: taskForm.description,
        date: taskForm.date,
        phase: phaseView.hasPhases ? taskForm.phase || editingTask.phase : editingTask.phase,
      });
    } else {
      onAddTask({
        id: Math.random().toString(36).substr(2, 9),
        caseId: caseItem.id,
        title: taskForm.title,
        description: taskForm.description,
        date: taskForm.date,
        status: 'not_started',
        isCompleted: false,
        priorityOrder: 999,
        generatedByAi: false,
        phase: taskForm.phase || phaseChoices.defaultRef,
        assignedTo: caseItem.caseOwner,
      });
    }
    setIsTaskModalOpen(false);
  };

  // ---- Generate plan from template (Step 1 · 1E) ----
  // Deterministic — one task per timed step, dated by `scheduleFromTemplate`.
  // Only offered while the case has none of that template's step tasks yet.
  const handleGeneratePlanFromTemplate = () => {
    if (!workflowTemplate?.steps?.length || generatingPlan) return;
    setGeneratingPlan(true);
    try {
      const knownAnchors = knownAnchorsFromDeadlines(caseDeadlines);
      const { drafts } = buildTemplateTaskDrafts(workflowTemplate.steps, caseItem.startDate, knownAnchors, visaSubclass);
      const newTasks: Task[] = drafts.map((d, index) => ({
        id: uuidv4(),
        caseId: caseItem.id,
        priorityOrder: index,
        assignedTo: caseItem.caseOwner,
        ...d,
      }));
      onAddTasks(newTasks);
      if (workflowTemplate.version !== undefined) {
        onUpdateCase({ ...currentCase, templateVersion: workflowTemplate.version });
      }
      toast.success(`${newTasks.length} task${newTasks.length === 1 ? '' : 's'} generated from the work plan`);
    } finally {
      setGeneratingPlan(false);
    }
  };

  // ---- Suggest extra tasks with AI (Step 1 · 1E) ----
  const handleSuggestAdditions = async () => {
    setSuggesting(true);
    setSuggestError(null);
    try {
      const scheduledSteps = caseTasks
        .filter(t => t.stepKey)
        .map(t => ({ title: t.title, date: t.date, stepKey: t.stepKey }));
      const results = await suggestAdditions(
        caseItem.description,
        caseItem.startDate,
        visaSubclass,
        workflowTemplate?.title,
        scheduledSteps,
      );
      setSuggestions(results);
      if (results.length === 0) {
        toast.info('No additional tasks suggested for this case');
      }
    } catch (err) {
      setSuggestError(aiErrorMessage(err, 'Failed to fetch task suggestions. Please try again.'));
    } finally {
      setSuggesting(false);
    }
  };

  const acceptSuggestion = (index: number) => {
    const s = suggestions[index];
    if (!s) return;
    const anchorTask = s.anchorStepKey ? caseTasks.find(t => t.stepKey === s.anchorStepKey) : undefined;
    const baseDate = anchorTask?.date ?? caseItem.startDate;
    const phase = anchorTask?.phase ?? phaseView.currentPhaseRef;
    onAddTask({
      id: uuidv4(),
      caseId: caseItem.id,
      title: s.title,
      description: s.description,
      date: addDaysISO(baseDate, s.offsetDays || 0),
      status: 'not_started',
      isCompleted: false,
      priorityOrder: 999,
      phase,
      generatedByAi: true,
      assignedTo: caseItem.caseOwner,
    });
    setSuggestions(prev => prev.filter((_, i) => i !== index));
  };

  const rejectSuggestion = (index: number) => {
    setSuggestions(prev => prev.filter((_, i) => i !== index));
  };

  const confirmOffset = (offset: boolean) => {
    if (offsetModal) {
      onMoveTaskDate(offsetModal.taskId, offsetModal.newDate, offset, { dateLocked: true });
      setOffsetModal(null);
    }
  };

  // ---- Edie's case chat (stored per case in repos.chat) ----
  const chat = useEdieChat({
    scopeKey: caseItem.id,
    caseId: caseItem.id,
    load: () => repos.chat.getByCaseId(caseItem.id),
    save: convs => { repos.chat.setForCase(caseItem.id, convs); },
    // Allowed fields only, and the applicant's first name only (never a surname, DOB, passport or
    // contact details). The server validates and caps every field again (api/_lib/edieInput.ts).
    getCaseContext: () => ({
      caseTitle: caseItem.title,
      visaType: visaSubclass ? subclassShortLabel(visaSubclass, currentCase.visaSubstream) : undefined,
      stage: caseStageName(currentCase.stage, phaseView),
      onHold: !!currentCase.onHold,
      progress: { done: completedTasks.length, total: caseTasks.length },
      nextTaskTitle: pendingTasks[0]?.title,
      documents: checklist.length > 0 ? { collected: uploadedCount, total: checklist.length } : undefined,
      applicantFirstName: firstNameOf((applicant ?? client).name),
    }),
    page: 'case-details',
  });

  /** Opens Edie and sends `msg` to the case chat straight away (`skill`: one of Edie's fixed skills). */
  const handleSkillAction = (msg: string, skill?: EdieSkillId) => {
    edie.setOpen(true);
    void chat.sendText(msg, skill);
  };
  /** Sends one of Edie's fixed skills: its exact text plus its id, so the server's topic check recognises it. */
  const sendSkill = (skill: EdieSkillId) => handleSkillAction(EDIE_SKILL_PROMPTS[skill], skill);

  // ---- Top-bar action handlers ----
  const handleEligibility = () => {
    navigate(`/visa-advisor?clientId=${client.id}`);
  };

  const handleRunCrusher = () => {
    if (SUPPORTED_SUBCLASSES.includes(visaSubclass || '')) setShowPackager(true);
  };

  // ---- Task row completion toggle ----
  const toggleTaskComplete = (task: Task) => {
    onUpdateTask(withStatus(task, isTaskClosed(task) ? 'not_started' : 'done'));
  };

  const setTaskStatus = (task: Task, status: Task['status']) => {
    if (status === 'not_applicable') {
      setNaReasonDraft({ taskId: task.id, reason: task.statusReason ?? '' });
      return;
    }
    setNaReasonDraft(null);
    onUpdateTask(withStatus(task, status));
  };

  const confirmNaReason = (task: Task) => {
    if (!naReasonDraft || naReasonDraft.taskId !== task.id || !naReasonDraft.reason.trim()) return;
    onUpdateTask(withStatus(task, 'not_applicable', naReasonDraft.reason));
    setNaReasonDraft(null);
  };

  // ---- Task row renderer (shared by pending + completed lists) ----
  const rowMenuCls = 'w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] text-ink-soft dark:text-plate-ink-soft hover:bg-paper-2 dark:hover:bg-plate transition-colors';

  const renderTaskRow = (task: Task, closed: boolean, isCurrent = false) => {
    const waiting = isWaiting(task);
    const overdue = !closed && !waiting && new Date(task.date) < new Date();
    const chip = statusChipFor(task.status);
    const editing = editingDate?.taskId === task.id;
    const editingNa = naReasonDraft?.taskId === task.id;
    return (
      <div key={task.id} className="task-card group relative flex items-center gap-3 px-[18px] py-3 border-b border-ink/10 dark:border-plate-ink/15 last:border-b-0">
        {/* Left edge — red when overdue */}
        <div className={`absolute left-0 top-0 bottom-0 w-[3px] ${overdue ? 'bg-red-500' : 'bg-transparent'}`} />

        {/* Circular checkbox — one-click "Mark done" / reopen */}
        <button
          onClick={() => toggleTaskComplete(task)}
          title={closed ? 'Reopen task' : 'Mark done'}
          className={`check-btn w-[18px] h-[18px] rounded-full flex items-center justify-center flex-shrink-0 transition-colors ${
            closed
              ? 'bg-edamame border-[1.5px] border-edamame'
              : 'border-[1.5px] border-ink/20 dark:border-plate-ink/25 hover:border-edamame'
          }`}
        >
          {closed && <Check size={11} className="text-white" strokeWidth={3} />}
        </button>

        {/* Title + description */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-1.5 flex-wrap">
            <div className={`text-[13.5px] ${isCurrent ? 'font-extrabold' : 'font-semibold'} tracking-tight leading-snug ${closed ? 'line-through text-ink-faint dark:text-plate-ink-faint' : 'text-ink dark:text-plate-ink'}`}>
              {task.title}
            </div>
            {chip && (
              task.status === 'not_applicable' && task.statusReason ? (
                <span
                  tabIndex={0}
                  className={`group/na relative text-[9.5px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-md whitespace-nowrap outline-none focus-ring ${chip.className}`}
                >
                  {chip.label}
                  <span
                    role="tooltip"
                    className="pointer-events-none absolute left-0 top-full mt-1 z-20 w-52 max-w-[70vw] p-2 rounded-lg bg-ink dark:bg-plate-card border border-plate-ink/10 text-plate-ink dark:text-plate-ink text-[11px] font-normal normal-case leading-snug opacity-0 group-hover/na:opacity-100 group-focus/na:opacity-100 transition-opacity shadow-lg"
                  >
                    {task.statusReason}
                  </span>
                </span>
              ) : (
                <span className={`text-[9.5px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-md whitespace-nowrap ${chip.className}`}>
                  {chip.label}
                </span>
              )
            )}
            {task.datePending && !closed && (
              <span
                className="text-[9.5px] font-bold uppercase tracking-wide px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-700 dark:bg-amber-500/10 dark:text-amber-400 whitespace-nowrap"
                title="Computed from a duration estimate — will firm up once the real anchor is known."
              >
                Estimated
              </span>
            )}
          </div>
          {task.description && !closed && (
            <div className="text-[11.5px] text-ink-faint dark:text-plate-ink-faint mt-0.5 truncate">{task.description}</div>
          )}
          {task.status === 'not_applicable' && task.statusReason && (
            <div className="text-[11px] text-ink-faint dark:text-plate-ink-faint mt-0.5 italic truncate">N/A: {task.statusReason}</div>
          )}
          {editingNa && (
            <div className="mt-1.5 flex items-center gap-1.5">
              <input
                type="text"
                autoFocus
                value={naReasonDraft!.reason}
                onChange={e => setNaReasonDraft({ taskId: task.id, reason: e.target.value })}
                placeholder="Why is this task not applicable?"
                className="flex-1 min-w-0 px-2 py-1 text-[11.5px] bg-paper dark:bg-plate border border-ink/15 dark:border-plate-ink/20 rounded-md outline-none focus:border-edamame text-ink dark:text-plate-ink"
              />
              <button
                onClick={() => confirmNaReason(task)}
                disabled={!naReasonDraft!.reason.trim()}
                className="px-2 py-1 text-[11px] font-bold text-white bg-edamame-500 hover:bg-edamame-600 rounded-md disabled:opacity-50 disabled:cursor-not-allowed"
              >
                Confirm
              </button>
              <button
                onClick={() => setNaReasonDraft(null)}
                className="px-1.5 py-1 text-[11px] font-semibold text-ink-soft dark:text-plate-ink-soft"
              >
                Cancel
              </button>
            </div>
          )}
        </div>

        {/* Assignee initials — always shown for clarity; full name on hover/focus. */}
        {(() => {
          const assignee = teamMembers.find(m => m.id === task.assignedTo);
          const initials = assignee
            ? assignee.name.split(/\s+/).filter(Boolean).map(p => p[0]).join('').slice(0, 2).toUpperCase()
            : null;
          return (
            <div
              tabIndex={0}
              className="w-6 h-6 rounded-full flex items-center justify-center text-[9.5px] font-bold flex-shrink-0 outline-none focus-ring"
              title={assignee ? assignee.name : 'Unassigned'}
              aria-label={assignee ? `Assigned to ${assignee.name}` : 'Unassigned'}
            >
              {initials ? (
                <span className="w-full h-full rounded-full bg-gradient-to-br from-edamame-400 to-edamame-600 text-white flex items-center justify-center">
                  {initials}
                </span>
              ) : (
                <span className="w-full h-full rounded-full border border-dashed border-ink/20 dark:border-plate-ink/25" />
              )}
            </div>
          );
        })()}

        {/* Due date — click to reschedule */}
        {editing ? (
          <input
            type="date"
            autoFocus
            value={editingDate!.date}
            onChange={(e) => handleDateChange(task.id, e.target.value)}
            onBlur={() => handleDateBlur(task.id)}
            className="text-[11.5px] font-semibold bg-transparent border border-ink/15 dark:border-plate-ink/20 rounded-md px-1.5 py-0.5 outline-none focus:border-edamame text-ink-soft dark:text-plate-ink-soft"
          />
        ) : (
          <button
            onClick={() => { if (!closed) setEditingDate({ taskId: task.id, date: task.date }); }}
            disabled={closed}
            className={`text-[11.5px] font-bold whitespace-nowrap flex-shrink-0 ${
              overdue ? 'text-red-600 dark:text-red-400' : closed ? 'text-ink-soft/40 dark:text-plate-ink-soft/40' : 'text-ink-soft dark:text-plate-ink-soft hover:text-edamame'
            }`}
          >
            {format(new Date(task.date), 'MMM d')}
          </button>
        )}

        {/* Row actions menu */}
        <div className="relative flex-shrink-0">
          <button
            onClick={(e) => {
              if (activeDropdown === task.id || assigningTaskId === task.id) {
                setActiveDropdown(null);
                setAssigningTaskId(null);
                return;
              }
              setRowMenuAnchor(e.currentTarget);
              setActiveDropdown(task.id);
            }}
            aria-label="Task actions"
            aria-haspopup="menu"
            aria-expanded={activeDropdown === task.id}
            className={`w-6 h-6 rounded-md flex items-center justify-center text-ink-soft/40 dark:text-plate-ink-soft/40 hover:text-ink-soft dark:hover:text-plate-ink-soft hover:bg-paper-2 dark:hover:bg-plate-card group-hover:opacity-100 focus-visible:opacity-100 transition-all ${
              activeDropdown === task.id || assigningTaskId === task.id ? 'opacity-100' : 'opacity-0'
            }`}
          >
            <MoreVertical size={14} />
          </button>
          <FloatingMenu
            anchor={rowMenuAnchor}
            open={activeDropdown === task.id}
            onClose={() => setActiveDropdown(null)}
            width={208}
            ariaLabel="Task actions"
            className="p-1"
          >
              <div>
                <div className="px-3 pt-1.5 pb-1 text-[9.5px] font-bold uppercase tracking-wide text-ink-soft/60 dark:text-plate-ink-soft/60">
                  Set status
                </div>
                {TASK_STATUS_ORDER.map(s => (
                  <button
                    key={s}
                    onClick={() => { setTaskStatus(task, s); if (s !== 'not_applicable') setActiveDropdown(null); }}
                    className={`${rowMenuCls} ${task.status === s ? 'text-edamame font-semibold' : ''}`}
                  >
                    {task.status === s && <Check size={12} className="text-edamame" />}
                    <span className={task.status === s ? '' : 'ml-[18px]'}>{TASK_STATUS_LABELS[s]}</span>
                  </button>
                ))}
                {!closed && (
                  <button onClick={() => { handleSetToday(task.id); setActiveDropdown(null); }} className={rowMenuCls}>
                    <Calendar size={14} className="text-edamame" />Set to today
                  </button>
                )}
                {teamMembers.length > 0 && (
                  <button onClick={() => { setAssigningTaskId(task.id); setActiveDropdown(null); }} className={rowMenuCls}>
                    <UserPlus size={14} className="text-edamame" />Assign to…
                  </button>
                )}
                <button onClick={() => { setActiveDropdown(null); handleOpenTaskModal(task); }} className={rowMenuCls}>
                  <Edit2 size={14} className="text-blue-400" />Edit
                </button>
                <button onClick={() => { onDeleteTask(task.id); setActiveDropdown(null); }} className="w-full flex items-center gap-2.5 px-3 py-2 rounded-lg text-[13px] text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors">
                  <Trash2 size={14} />Delete
                </button>
              </div>
          </FloatingMenu>

          <FloatingMenu
            anchor={rowMenuAnchor}
            open={assigningTaskId === task.id}
            onClose={() => setAssigningTaskId(null)}
            width={256}
            ariaLabel="Assign task"
            className="p-2"
          >
            <PersonPicker
              people={assigneePeople}
              cases={allCases}
              tasks={tasks}
              value={task.assignedTo}
              onChange={(personId) => { onUpdateTask({ ...task, assignedTo: personId }); setAssigningTaskId(null); }}
              currentUserId={currentUserId}
              allowUnassigned
              autoFocus
              onEscape={() => setAssigningTaskId(null)}
              aria-label="Assign task to"
            />
          </FloatingMenu>
        </div>
      </div>
    );
  };

  // ---- Overview + Workspace bar (design option D: C's overview and tabs, B's bottom bar) ----
  const onOverview = activeTabId === 'workspace';
  const focusTask = phaseView.hasPhases ? phaseView.currentTask : currentFocusTask(caseTasks);
  const timeline = useMemo(() => taskTimeline(caseTasks), [caseTasks]);
  const checklistRows = useMemo(() => checklistBreakdown(checklist, ADDITIONAL_DOCUMENTS_CATEGORY), [checklist]);
  const ownerName = currentCase.caseOwner
    ? teamMembers.find(m => m.id === currentCase.caseOwner)?.name ?? memberNameFor(currentCase.caseOwner) ?? undefined
    : undefined;

  const openEditCase = () => {
    setCaseEditForm({
      title: currentCase.title,
      description: currentCase.description,
      visaSubclass: currentCase.visaSubclass ?? visaSubclass ?? '',
      visaSubstream: currentCase.visaSubstream ?? '',
    });
    setIsEditingCase(true);
  };

  const edieSuggestions: EdieSuggestion[] = suggestQuickActions({
    currentTask: focusTask,
    caseTasks,
    checklist,
    clientName: client.name,
    canGenerateChecklist: getCategoriesForSubclass(visaSubclass || '').length > 0,
  }).map(action => ({
    id: action.id,
    label: action.label,
    detail: action.detail,
    onSelect: () => {
      if (action.kind === 'agent') handleSkillAction(action.prompt);
      else openOrFocusTab(action.target);
    },
  }));

  // Badge on the top bar's Edie button.
  const edieSuggestionCount = edieSuggestions.length;
  useEffect(() => { setSuggestionCount(edieSuggestionCount); }, [edieSuggestionCount, setSuggestionCount]);

  // Edie's fixed AI skills. Each has exactly one home: here.
  const prefillTitle = 'Asks Edie in the chat';
  const edieSkills: EdieSkill[] = [
    { id: 'summarise', label: 'Summarise case', title: prefillTitle, onSelect: () => sendSkill('summarise_case') },
    // Kept for now (Edie guardrails Decision 6, pending the owner's decision): the agent's own work
    // product, so the topic check lets them through and Edie's prompt allows drafting them.
    { id: 'cover-letter', label: 'Draft cover letter', title: prefillTitle, onSelect: () => sendSkill('cover_letter') },
    { id: 'consultation-checklist', label: 'Draft consultation checklist', title: prefillTitle, onSelect: () => sendSkill('consultation_checklist') },
    { id: 'eligibility-check', label: 'Re-check eligibility', title: 'Opens the Visa Advisor for this client', onSelect: handleEligibility },
  ];

  // ---- Render ----
  const needsOutcomePrompt = currentCase.stage === 'closed' && !currentCase.outcome;
  // Most titles already end in the client's name ("... - brad bird"); don't repeat it after the comma.
  const titleNamesClient = !!client.name.trim() && currentCase.title.toLowerCase().includes(client.name.trim().toLowerCase());

  const tabToolBtnCls = 'inline-flex items-center gap-1.5 text-[11.5px] font-bold px-2.5 py-1.5 rounded-lg border border-ink/15 dark:border-plate-ink/20 text-ink-soft dark:text-plate-ink-soft hover:border-edamame hover:text-edamame transition-colors';
  const menuItemCls = 'w-full text-left px-3 py-2 rounded-lg text-[12.5px] font-semibold text-ink-soft dark:text-plate-ink-soft hover:bg-paper-2 dark:hover:bg-plate transition-colors';

  return (
    <div className={`flex-1 px-5 py-5 lg:px-7 lg:py-6 bg-paper dark:bg-plate`}>

      {/* ══════════════════════════════════════════
          TOP BAR
      ══════════════════════════════════════════ */}
      {/* One line from lg up: the title truncates and Case actions collapses to "⋯"
          below xl, so the actions never wrap onto a second row on a laptop. */}
      <div className="flex items-center gap-3 flex-wrap lg:flex-nowrap">
        <button
          onClick={onBack}
          className="group flex-shrink-0 inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-ink-soft dark:text-plate-ink-soft hover:text-ink dark:hover:text-plate-ink transition-colors"
        >
          <ArrowLeft size={15} strokeWidth={1.8} className="group-hover:-translate-x-0.5 transition-transform" />
          Cases
        </button>
        <div className="flex-1 min-w-0 flex items-center gap-3">
          <h1
            title={titleNamesClient ? currentCase.title : `${currentCase.title}, ${client.name}`}
            className="text-[17px] font-bold text-ink dark:text-plate-ink tracking-tight min-w-0 truncate"
          >
            {currentCase.title}
            {!titleNamesClient && (
              <span className="text-ink-faint dark:text-plate-ink-faint font-semibold">
                ,{' '}
                <Link
                  to="/clients"
                  state={{ focusClientId: client.id }}
                  title={`Open ${client.name} in Clients`}
                  className="hover:text-edamame-700 dark:hover:text-edamame-400 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-edamame-700 rounded-sm"
                >
                  {client.name}
                </Link>
              </span>
            )}
          </h1>
          <span className="flex-shrink-0 font-mono text-[10.5px] text-ink-faint dark:text-plate-ink-faint">{displayCaseNumber(currentCase)}</span>
          {visaSubclass && (
            <span className="flex-shrink-0 whitespace-nowrap text-[9.5px] font-bold px-2 py-0.5 rounded-md bg-edamame/10 dark:bg-edamame/15 text-edamame-700 dark:text-edamame-400">{subclassChip(visaSubclass)}</span>
          )}
        </div>

        <div className="ml-auto flex-shrink-0 flex items-center gap-2">
          {/* Add Task is the one primary action in the header. Case actions
              holds case admin only; AI help is in Edie, navigation in the tab
              row, and document tools on the Case files / Checklist tabs. */}
          <button
            onClick={() => handleOpenTaskModal()}
            className="btn-press whitespace-nowrap inline-flex items-center gap-1.5 px-3 py-1.5 bg-edamame hover:bg-edamame-600 text-white font-bold rounded-lg text-xs transition-colors"
          >
            <Plus size={13} strokeWidth={2.2} />
            Add Task
          </button>

          {/* Case actions menu */}
          <div className="relative">
            <button
              onClick={() => setMoreOpen(o => !o)}
              title="Case actions"
              aria-label="Case actions"
              aria-haspopup="true"
              aria-expanded={moreOpen}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-ink/15 dark:border-plate-ink/20 bg-paper-2 dark:bg-plate-card text-ink-soft dark:text-plate-ink-soft hover:border-edamame hover:text-edamame transition-colors text-xs font-bold"
            >
              <MoreHorizontal size={16} />
              <span className="hidden xl:inline">Case actions</span>
            </button>
            {moreOpen && (
              <>
                <div className="fixed inset-0 z-30" onClick={() => setMoreOpen(false)} />
                <div className="absolute right-0 top-full mt-1.5 z-40 w-56 bg-paper-2 dark:bg-plate-card rounded-xl shadow-xl border border-ink/10 dark:border-plate-ink/15 p-1 modal-content max-h-[80vh] overflow-y-auto">
                  <button
                    onClick={() => { openEditCase(); setMoreOpen(false); }}
                    className={menuItemCls}
                  >
                    Edit case
                  </button>
                  {eligibilityAssessment && (
                    <button
                      onClick={() => { setShowEligibilityAssessment(true); setMoreOpen(false); }}
                      title="View the eligibility assessment this case was opened from"
                      className={menuItemCls}
                    >
                      View eligibility assessment
                    </button>
                  )}
                  {currentCase.stage === 'closed' ? (
                    <button
                      onClick={() => { handleReopenCase(); setMoreOpen(false); }}
                      title="Reopen the case at the stage its tasks are at"
                      className={menuItemCls}
                    >
                      Reopen case
                    </button>
                  ) : (
                    <button
                      onClick={() => { setOutcomeDraft(currentCase.outcome ?? ''); setOutcomePickerOpen(true); setMoreOpen(false); }}
                      title="Close the case and record its outcome"
                      className={menuItemCls}
                    >
                      Close case…
                    </button>
                  )}
                  {canDeleteCase && (
                    <>
                      <div className="h-px bg-paper dark:bg-plate my-1" />
                      <button
                        onClick={() => { setShowDeleteConfirm(true); setMoreOpen(false); }}
                        className="w-full text-left px-3 py-2 rounded-lg text-[12.5px] font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
                      >
                        Delete case
                      </button>
                    </>
                  )}
                </div>
              </>
            )}
          </div>


          {/* Edie: the case's one entry point to AI help (the top bar's button hides while a case is open). */}
          <EdieButton placement="page" />
        </div>
      </div>

      {/* ── Case summary strip: stage, at-risk, next deadline, on hold ── */}
      <CaseSummaryStrip
        stage={currentCase.stage}
        stageLabel={phaseView.hasPhases ? phaseStagePositionLabel(phaseView) : stagePositionLabel(currentCase.stage)}
        outcome={currentCase.outcome}
        onHold={!!currentCase.onHold}
        onToggleOnHold={handleToggleOnHold}
        risk={caseRisk}
        nextDeadline={nextDeadline}
        onOpenDeadlines={() => openOrFocusTab('tasks')}
        outcomePickerOpen={outcomePickerOpen}
        outcomeDraft={outcomeDraft}
        onSetOutcomeDraft={setOutcomeDraft}
        onCancelOutcomePicker={() => setOutcomePickerOpen(false)}
        onConfirmOutcome={confirmOutcome}
      />

      {/* Closed with no recorded outcome — prompt for one inline whenever the case is opened. */}
      {needsOutcomePrompt && (
        <div className="mt-3 flex items-center gap-3 px-4 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-300/60 dark:border-amber-700/40">
          <AlertTriangle size={15} className="text-amber-600 dark:text-amber-400 flex-shrink-0" strokeWidth={1.8} />
          <span className="text-[12.5px] text-amber-800 dark:text-amber-300 font-semibold flex-1">
            This case is closed with no recorded outcome.
          </span>
          <button
            onClick={() => { setOutcomeDraft(''); setOutcomePickerOpen(true); }}
            className="text-[12px] font-bold text-amber-800 dark:text-amber-300 underline hover:no-underline"
          >
            Set outcome
          </button>
        </div>
      )}

      {/* Tabs (design option D, from C): a fixed, full-width row above the content. Switching tabs only
          swaps the panel below — the frame (tabs, column widths) never moves. */}
      <div role="tablist" aria-label="Case views" className="mt-4 flex items-center gap-0.5 border-b border-ink/10 dark:border-plate-ink/15 overflow-x-auto custom-scrollbar">
        {CASE_FIXED_TABS.map(({ kind, label }) => {
          const id = kind === 'workspace' ? 'workspace' : `tab:${kind}`;
          const active = activeTabId === id;
          const count = kind === 'tasks' ? caseTasks.length : kind === 'documents' ? documents.length : kind === 'checklist' ? checklist.length : 0;
          return (
            <button
              key={kind}
              role="tab"
              aria-selected={active}
              onClick={() => openOrFocusTab(kind)}
              className={`flex items-center gap-1.5 px-4 py-2.5 text-[13px] font-semibold border-b-2 -mb-px whitespace-nowrap transition-colors ${
                active
                  ? 'border-edamame text-ink dark:text-plate-ink'
                  : 'border-transparent text-ink-faint dark:text-plate-ink-faint hover:text-ink-soft dark:hover:text-plate-ink-soft'
              }`}
            >
              {kind === 'workspace' && <LayoutGrid size={13} className={active ? 'text-edamame' : ''} />}
              {label}
              {count > 0 && (
                <span className={`text-[10px] font-bold px-1.5 py-px rounded-full ${active ? 'bg-edamame/10 text-edamame-700 dark:text-edamame-400' : 'bg-paper-2 dark:bg-plate-card text-ink-soft dark:text-plate-ink-soft'}`}>
                  {count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* ══════════════════════════════════════════
          CONTENT GRID (tab panel + optional Agent panel)
      ══════════════════════════════════════════ */}
      <div
        className="grid grid-cols-1 gap-3.5 items-start"
      >

        {/* ── CENTER COLUMN ── */}
        <div className="min-w-0">
          {/* ── OVERVIEW ── */}
          {onOverview && (
            <div className="mt-4 empty:hidden">
              <AfterLodgement
                caseItem={currentCase}
                applicant={applicant ?? client}
                tasks={caseTasks}
                deadlines={deadlines}
                visaSubclass={visaSubclass}
                usePhases={phaseView.hasPhases}
                ownerName={ownerName}
                actions={afterLodgement}
              />
            </div>
          )}
          {onOverview && (
            <CaseOverview
              stage={currentCase.stage}
              onHold={!!currentCase.onHold}
              currentTask={focusTask}
              openTaskCount={pendingTasks.length}
              totalTaskCount={caseTasks.length}
              onOpenTask={handleOpenTaskModal}
              timeline={timeline.entries}
              hiddenTaskCount={timeline.hiddenCount}
              onViewAllTasks={() => openOrFocusTab('tasks')}
              client={client}
              applicant={applicant}
              visaSubclass={visaSubclass}
              visaSubstream={currentCase.visaSubstream}
              pathStages={progressStages}
              closed={currentCase.stage === 'closed'}
              outcome={currentCase.outcome}
              onCompleteStage={(stageName, updates) => onCompleteStage(currentCase.id, stageName, updates)}
              outstandingDocsAtLodgement={outstandingDocsAtLodgement}
              templateTitle={workflowTemplate?.title}
              ownerName={ownerName}
              openedAt={currentCase.startDate || currentCase.createdAt}
              description={currentCase.description}
              onEditCase={openEditCase}
              checklistRows={checklistRows}
              onOpenChecklist={() => openOrFocusTab('checklist')}
              onGenerateChecklist={() => openOrFocusTab(getCategoriesForSubclass(visaSubclass || '').length > 0 ? 'checklist-generator' : 'checklist')}
              readyToLodge={currentCase.stage === 'ready_to_lodge'}
            />
          )}
          {onOverview && (
            <div className="mt-3.5 empty:hidden">
              <CaseAccessCard
                caseItem={currentCase}
                tasks={caseTasks}
                phase={phaseView.hasPhases ? phaseChoices.defaultRef : undefined}
                onAddTask={onAddTask}
              />
            </div>
          )}

          {/* ── TASKS ── */}
          {activeTabId === 'tab:tasks' && (
            <div className="mt-4 space-y-6">
              {/* ── Deadlines ── */}
              <section>
                <div className="flex items-center justify-between mb-2.5 gap-2 flex-wrap">
                  <span className="text-[12.5px] font-bold text-ink dark:text-plate-ink">
                    Deadlines <span className="text-ink-faint dark:text-plate-ink-faint font-semibold">· {caseDeadlines.length}</span>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      onClick={() => openQuickAdd('s56_response')}
                      className="btn-press px-2.5 py-1 rounded-lg border border-ink/15 dark:border-plate-ink/20 bg-paper-2 dark:bg-plate-card text-[11px] font-semibold text-ink-soft dark:text-plate-ink-soft hover:border-edamame hover:text-edamame transition-colors"
                    >
                      + s56
                    </button>
                    <button
                      onClick={() => openQuickAdd('s57_response')}
                      className="btn-press px-2.5 py-1 rounded-lg border border-ink/15 dark:border-plate-ink/20 bg-paper-2 dark:bg-plate-card text-[11px] font-semibold text-ink-soft dark:text-plate-ink-soft hover:border-edamame hover:text-edamame transition-colors"
                    >
                      + s57
                    </button>
                    <button
                      onClick={() => setShowAddDeadline(o => !o)}
                      className="btn-press inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-edamame hover:bg-edamame-600 text-white text-[11px] font-bold transition-colors"
                    >
                      <Plus size={12} strokeWidth={2.2} />
                      Add deadline
                    </button>
                  </div>
                </div>

                {/* s56/s57 quick-add form */}
                {quickAddKind && (
                  <div className="mb-2.5 p-3 rounded-xl border border-ink/15 dark:border-plate-ink/20 bg-paper-2 dark:bg-plate-card space-y-2">
                    <div className="text-[11.5px] font-bold text-ink dark:text-plate-ink">{DEADLINE_KIND_LABELS[quickAddKind]}</div>
                    <div className="flex items-center gap-3 flex-wrap">
                      <label className="text-[11px] text-ink-soft dark:text-plate-ink-soft flex items-center gap-1.5">
                        Received
                        <input
                          type="date"
                          value={quickAddForm.receivedDate}
                          onChange={e => handleQuickAddReceivedDateChange(e.target.value)}
                          className="px-1.5 py-1 text-[11.5px] bg-paper dark:bg-plate border border-ink/15 dark:border-plate-ink/20 rounded-md outline-none focus:border-edamame text-ink dark:text-plate-ink"
                        />
                      </label>
                      <label className="text-[11px] text-ink-soft dark:text-plate-ink-soft flex items-center gap-1.5">
                        Due
                        <input
                          type="date"
                          value={quickAddForm.dueDate}
                          onChange={e => setQuickAddForm(f => ({ ...f, dueDate: e.target.value }))}
                          className="px-1.5 py-1 text-[11.5px] bg-paper dark:bg-plate border border-ink/15 dark:border-plate-ink/20 rounded-md outline-none focus:border-edamame text-ink dark:text-plate-ink"
                        />
                      </label>
                    </div>
                    <p className="text-[10.5px] text-ink-faint dark:text-plate-ink-faint">
                      Defaults to 28 days after the received date — response periods vary by request, so confirm the actual date on the letter.
                    </p>
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={handleQuickAddSubmit}
                        className="px-2.5 py-1 text-[11px] font-bold text-white bg-edamame-500 hover:bg-edamame-600 rounded-md"
                      >
                        Confirm
                      </button>
                      <button
                        onClick={() => setQuickAddKind(null)}
                        className="px-2 py-1 text-[11px] font-semibold text-ink-soft dark:text-plate-ink-soft"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {/* Add deadline form */}
                {showAddDeadline && (
                  <div className="mb-2.5 p-3 rounded-xl border border-ink/15 dark:border-plate-ink/20 bg-paper-2 dark:bg-plate-card space-y-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <select
                        value={deadlineForm.kind}
                        onChange={e => setDeadlineForm(f => ({ ...f, kind: e.target.value as DeadlineKind }))}
                        className="px-2 py-1 text-[11.5px] bg-paper dark:bg-plate border border-ink/15 dark:border-plate-ink/20 rounded-md outline-none focus:border-edamame text-ink dark:text-plate-ink"
                      >
                        {DEADLINE_KIND_ORDER.map(k => (
                          <option key={k} value={k}>{DEADLINE_KIND_LABELS[k]}</option>
                        ))}
                      </select>
                      <input
                        type="text"
                        value={deadlineForm.title}
                        onChange={e => setDeadlineForm(f => ({ ...f, title: e.target.value }))}
                        placeholder="Title"
                        className="flex-1 min-w-[140px] px-2 py-1 text-[11.5px] bg-paper dark:bg-plate border border-ink/15 dark:border-plate-ink/20 rounded-md outline-none focus:border-edamame text-ink dark:text-plate-ink"
                      />
                      <input
                        type="date"
                        value={deadlineForm.dueDate}
                        onChange={e => setDeadlineForm(f => ({ ...f, dueDate: e.target.value }))}
                        className="px-1.5 py-1 text-[11.5px] bg-paper dark:bg-plate border border-ink/15 dark:border-plate-ink/20 rounded-md outline-none focus:border-edamame text-ink dark:text-plate-ink"
                      />
                    </div>
                    <input
                      type="text"
                      value={deadlineForm.notes}
                      onChange={e => setDeadlineForm(f => ({ ...f, notes: e.target.value }))}
                      placeholder="Notes (optional)"
                      className="w-full px-2 py-1 text-[11.5px] bg-paper dark:bg-plate border border-ink/15 dark:border-plate-ink/20 rounded-md outline-none focus:border-edamame text-ink dark:text-plate-ink"
                    />
                    <div className="flex items-center gap-1.5">
                      <button
                        onClick={handleAddDeadlineSubmit}
                        disabled={!deadlineForm.title.trim()}
                        className="px-2.5 py-1 text-[11px] font-bold text-white bg-edamame-500 hover:bg-edamame-600 rounded-md disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        Confirm
                      </button>
                      <button
                        onClick={() => setShowAddDeadline(false)}
                        className="px-2 py-1 text-[11px] font-semibold text-ink-soft dark:text-plate-ink-soft"
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}

                {caseDeadlines.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-ink/15 dark:border-plate-ink/20 p-6 text-center">
                    <p className="text-[12.5px] text-ink-faint dark:text-plate-ink-faint">No deadlines tracked for this case</p>
                  </div>
                ) : (
                  <div className="bg-paper-2 dark:bg-plate-card border border-ink/15 dark:border-plate-ink/20 rounded-xl overflow-hidden">
                    {caseDeadlines.map(d => {
                      const isVirtual = d.id.startsWith('passport:');
                      const days = daysLeft(d, new Date());
                      const u = urgency(d, new Date());
                      const urgencyMeta: Record<typeof u, { chip: string; label: string }> = {
                        none: { chip: 'bg-slate-500/[0.1] text-ink-soft dark:text-plate-ink-soft', label: days < 0 ? `overdue ${Math.abs(days)}d` : `${days}d left` },
                        soon: { chip: 'bg-amber-500/[0.13] text-amber-700 dark:text-amber-400', label: `${days}d left` },
                        urgent: { chip: 'bg-orange-500/[0.15] text-orange-700 dark:text-orange-400', label: `${days}d left` },
                        critical: { chip: 'bg-red-500/[0.15] text-red-700 dark:text-red-400', label: days < 0 ? `overdue ${Math.abs(days)}d` : `${days}d left` },
                      };
                      const meta = urgencyMeta[u];
                      const missedCandidate = !isVirtual && d.status === 'open' && days < 0;
                      return (
                        <div key={d.id} className="px-[18px] py-3 border-b border-ink/10 dark:border-plate-ink/15 last:border-b-0">
                          <div className="flex items-center gap-3">
                            <span className={`text-[10.5px] font-bold px-2 py-0.5 rounded-md whitespace-nowrap ${meta.chip}`}>
                              {meta.label}
                            </span>
                            <div className="flex-1 min-w-0">
                              <div className="text-[13px] font-semibold text-ink dark:text-plate-ink truncate">
                                {d.title}
                                <span className="ml-1.5 text-[10px] font-semibold text-ink-faint dark:text-plate-ink-faint uppercase tracking-wide">
                                  {DEADLINE_KIND_LABELS[d.kind]}
                                </span>
                              </div>
                              <div className="text-[11px] text-ink-faint dark:text-plate-ink-faint mt-0.5">
                                Due {format(new Date(`${d.dueDate}T00:00:00`), 'MMM d, yyyy')}
                                {isVirtual && ' · auto-tracked from client passport'}
                                {d.status !== 'open' && ` · ${d.status}`}
                              </div>
                            </div>
                            {!isVirtual && d.status === 'open' && (
                              <div className="flex items-center gap-1 flex-shrink-0">
                                <button
                                  onClick={() => resolveDeadline(d, 'met')}
                                  className="px-2 py-1 text-[10.5px] font-bold rounded-md bg-emerald-500/[0.13] text-emerald-700 dark:text-emerald-400 hover:bg-emerald-500/[0.22] transition-colors"
                                >
                                  Mark met
                                </button>
                                <button
                                  onClick={() => resolveDeadline(d, 'missed')}
                                  className="px-2 py-1 text-[10.5px] font-bold rounded-md bg-red-500/[0.13] text-red-700 dark:text-red-400 hover:bg-red-500/[0.22] transition-colors"
                                >
                                  Mark missed
                                </button>
                                <button
                                  onClick={() => resolveDeadline(d, 'dismissed')}
                                  className="px-2 py-1 text-[10.5px] font-semibold rounded-md text-ink-soft dark:text-plate-ink-soft hover:bg-paper dark:hover:bg-plate transition-colors"
                                >
                                  Dismiss
                                </button>
                              </div>
                            )}
                          </div>
                          {missedCandidate && (
                            <div className="mt-2 flex items-center gap-1.5 text-[11px] font-semibold text-red-600 dark:text-red-400">
                              <AlertTriangle size={12} strokeWidth={2} />
                              Missed? This deadline is overdue and still open — mark it met or missed above.
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </section>

              {templateHasTiming(workflowTemplate) && !caseTasks.some(t => t.stepKey) && (
                <section className="rounded-xl border border-dashed border-edamame-300 dark:border-edamame-700 p-4 flex items-center justify-between gap-3">
                  <div>
                    <div className="text-[12.5px] font-bold text-ink dark:text-plate-ink">No tasks yet</div>
                    <p className="text-[11.5px] text-ink-faint dark:text-plate-ink-faint mt-0.5">
                      "{workflowTemplate?.title}" has step timing — generate this case's plan from it.
                    </p>
                  </div>
                  <button
                    onClick={handleGeneratePlanFromTemplate}
                    disabled={generatingPlan}
                    className="btn-press flex-shrink-0 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-edamame hover:bg-edamame-600 text-white text-[12px] font-bold transition-colors disabled:opacity-50"
                  >
                    <Sparkles size={14} />
                    Generate tasks from work plan
                  </button>
                </section>
              )}

              {caseTasks.some(t => t.stepKey) && (
                <section>
                  <div className="flex items-center justify-between gap-3 flex-wrap">
                    <span className="text-[12.5px] font-bold text-ink dark:text-plate-ink">AI suggestions</span>
                    <button
                      onClick={handleSuggestAdditions}
                      disabled={suggesting}
                      className="btn-press inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-ink/15 dark:border-plate-ink/20 bg-paper-2 dark:bg-plate-card text-[11px] font-semibold text-ink-soft dark:text-plate-ink-soft hover:border-edamame hover:text-edamame transition-colors disabled:opacity-50"
                    >
                      <Sparkles size={12} />
                      {suggesting ? 'Thinking…' : 'Suggest extra tasks with AI'}
                    </button>
                  </div>
                  {suggestError && (
                    <p className="mt-2 text-[11.5px] text-red-600 dark:text-red-400">{suggestError}</p>
                  )}
                  {suggestions.length > 0 && (
                    <div className="mt-2.5 space-y-2">
                      {suggestions.map((s, i) => (
                        <div key={i} className="p-3 rounded-xl border border-ink/15 dark:border-plate-ink/20 bg-paper-2 dark:bg-plate-card">
                          <div className="text-[13px] font-semibold text-ink dark:text-plate-ink">{s.title}</div>
                          <p className="text-[11.5px] text-ink-soft dark:text-plate-ink-soft mt-0.5">{s.description}</p>
                          <p className="text-[11px] italic text-ink-faint dark:text-plate-ink-faint mt-1">Why: {s.reason}</p>
                          <div className="flex items-center gap-1.5 mt-2">
                            <button
                              onClick={() => acceptSuggestion(i)}
                              className="px-2.5 py-1 text-[11px] font-bold text-white bg-edamame-500 hover:bg-edamame-600 rounded-md transition-colors"
                            >
                              Accept
                            </button>
                            <button
                              onClick={() => rejectSuggestion(i)}
                              className="px-2.5 py-1 text-[11px] font-semibold text-ink-soft dark:text-plate-ink-soft hover:bg-paper dark:hover:bg-plate rounded-md transition-colors"
                            >
                              Reject
                            </button>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </section>
              )}

              {phaseView.hasPhases ? (
              <section>
                <div className="flex items-center justify-between mb-2.5">
                  <span className="text-[12.5px] font-bold text-ink dark:text-plate-ink">
                    Tasks by phase <span className="text-ink-faint dark:text-plate-ink-faint font-semibold">· {countLabel(pendingTasks.length, 'open task')}</span>
                  </span>
                  {overdueCount > 0 && (
                    <span className="text-[10.5px] font-bold px-2.5 py-1 rounded-md bg-red-500/[0.13] text-red-700 dark:text-red-400">
                      {overdueCount} overdue
                    </span>
                  )}
                </div>
                <PhaseTaskGroups
                  view={phaseView}
                  onOpenTask={handleOpenTaskModal}
                  renderRow={(task, isCurrent) => renderTaskRow(task, isTaskClosed(task), isCurrent)}
                />
              </section>
              ) : (
              <>
              <section>
                <div className="flex items-center justify-between mb-2.5">
                  <span className="text-[12.5px] font-bold text-ink dark:text-plate-ink">
                    Pending <span className="text-ink-faint dark:text-plate-ink-faint font-semibold">· {countLabel(pendingTasks.length, 'task')}</span>
                  </span>
                  {overdueCount > 0 && (
                    <span className="text-[10.5px] font-bold px-2.5 py-1 rounded-md bg-red-500/[0.13] text-red-700 dark:text-red-400">
                      {overdueCount} overdue
                    </span>
                  )}
                </div>

                {pendingTasks.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-ink/15 dark:border-plate-ink/20 p-10 text-center">
                    <CheckCircle2 size={26} className="mx-auto mb-2 text-ink-soft/30 dark:text-plate-ink-soft/30" />
                    <p className="text-sm text-ink-faint dark:text-plate-ink-faint">All tasks completed</p>
                  </div>
                ) : (
                  <div className="bg-paper-2 dark:bg-plate-card border border-ink/15 dark:border-plate-ink/20 rounded-xl overflow-hidden">
                    {pendingTasks.map(task => renderTaskRow(task, false))}
                  </div>
                )}
              </section>

              {completedTasks.length > 0 && (
                <section>
                  <div className="text-[12.5px] font-bold text-ink-soft dark:text-plate-ink-soft mb-2.5">
                    Completed <span className="text-ink-faint dark:text-plate-ink-faint font-semibold">· {countLabel(completedTasks.length, 'task')}</span>
                  </div>
                  <div className="bg-paper-2 dark:bg-plate-card border border-ink/15 dark:border-plate-ink/20 rounded-xl overflow-hidden">
                    {completedTasks.map(task => renderTaskRow(task, true))}
                  </div>
                </section>
              )}
              </>
              )}
            </div>
          )}

          {/* ── CASE FILES — full-tab view (formerly rail-only), better visibility/actions for a large document set ── */}
          {activeTabId === 'tab:documents' && (
            <div className="mt-4 space-y-4">
              {/* Document tools live on the tab whose files they work on. */}
              <div className="flex flex-wrap items-center justify-end gap-2">
                <button onClick={() => setShowDocumentCompressor(true)} className={tabToolBtnCls}>
                  <Minimize2 size={12} /> Compress documents
                </button>
                {SUPPORTED_SUBCLASSES.includes(visaSubclass || '') && (
                  <button onClick={handleRunCrusher} title="Package the case files into a lodgement-ready PDF" className={tabToolBtnCls}>
                    <Package size={12} /> Run Crusher
                  </button>
                )}
                {visaSubclass === '820' && (
                  <button onClick={() => setShowBundleBuilder(true)} className={tabToolBtnCls}>
                    <Layers size={12} /> 820 Bundle Builder
                  </button>
                )}
              </div>
              <DocumentUpload
                caseId={currentCase.id}
                visaSubclass={visaSubclass}
                onUpload={(doc) => {
                  setDocuments(prev => [...prev, doc]);
                  setDocRefreshKey(k => k + 1);
                }}
                onRequestCompress={handleRequestCompress}
              />
              <DocumentList caseId={currentCase.id} refreshKey={docRefreshKey} visaSubclass={visaSubclass} onDeleted={handleDocumentRemovedFromState} onUpdated={handleDocumentUpdatedInState} onCompressDoc={handleCompressDoc} />
            </div>
          )}

          {/* ── DOCUMENT CHECKLIST (renamed + upgraded from "Documents") ── */}
          {activeTabId === 'tab:checklist' && (() => {
            const groups = new Map<string, DocumentChecklistItem[]>();
            for (const item of checklist) {
              const cat = item.category || 'Uncategorised';
              if (!groups.has(cat)) groups.set(cat, []);
              groups.get(cat)!.push(item);
            }
            const hasDefaultChecklist = getCategoriesForSubclass(visaSubclass || '').length > 0;
            const checklistBody = checklistDraft ? (
              <div className="space-y-4">
                <p className="text-[11.5px] text-ink-soft dark:text-plate-ink-soft">
                  Rename categories and items, add or delete them, then save your changes.
                </p>
                <ChecklistDraftEditor items={checklistDraft} onChange={setChecklistDraft} caseId={currentCase.id} />
              </div>
            ) : (
              <div className="space-y-4">
                {checklist.length === 0 ? (
                  <div className="rounded-xl border border-dashed border-ink/15 dark:border-plate-ink/20 p-12 text-center">
                    <FileText size={26} className="mx-auto mb-2 text-ink-soft/30 dark:text-plate-ink-soft/30" />
                    <p className="text-sm text-ink-faint dark:text-plate-ink-faint">No checklist is generated yet</p>
                    {currentCase.stage === 'ready_to_lodge' && (
                      <p className="mt-1 text-[12px] text-amber-700 dark:text-amber-400">Ready to lodge without a checklist</p>
                    )}
                    {hasDefaultChecklist ? (
                      <button
                        onClick={() => setShowChecklistGenerator(true)}
                        className="mt-4 inline-flex items-center gap-1.5 text-[12.5px] font-bold px-4 py-2 rounded-xl bg-edamame hover:bg-edamame-600 text-white shadow-lg shadow-edamame/20 transition-colors"
                      >
                        <Sparkles size={14} /> Generate
                      </button>
                    ) : (
                      <>
                        <p className="mt-1 text-[11.5px] text-ink-faint dark:text-plate-ink-faint">No default checklist is available for this visa type yet.</p>
                        <button
                          onClick={startChecklistEdit}
                          className="mt-4 inline-flex items-center gap-1.5 text-[12.5px] font-bold px-4 py-2 rounded-xl border border-ink/15 dark:border-plate-ink/20 text-ink-soft dark:text-plate-ink-soft hover:border-edamame hover:text-edamame transition-colors"
                        >
                          <Pencil size={13} /> Create your own
                        </button>
                      </>
                    )}
                  </div>
                ) : (
                  Array.from(groups.entries()).map(([category, items]) => {
                    const collapsed = collapsedCategories.has(category);
                    return (
                      <div key={category} className="bg-paper-2 dark:bg-plate-card border border-ink/15 dark:border-plate-ink/20 rounded-xl overflow-hidden">
                        <button
                          onClick={() => toggleCategoryCollapsed(category)}
                          className="w-full flex items-center justify-between px-5 py-3 text-left"
                        >
                          <span className="text-[12.5px] font-bold text-ink dark:text-plate-ink">{category}</span>
                          <div className="flex items-center gap-2">
                            <span className="text-[11px] font-bold text-ink-faint dark:text-plate-ink-faint">
                              {items.filter(i => i.status === 'linked' || i.status === 'verified').length}/{items.length}
                            </span>
                            {collapsed ? <ChevronRight size={14} className="text-ink-faint dark:text-plate-ink-faint" /> : <ChevronDown size={14} className="text-ink-faint dark:text-plate-ink-faint" />}
                          </div>
                        </button>
                        {!collapsed && items.map(item => {
                          const chip = CHECKLIST_STATUS_META[item.status];
                          const linkedDoc = item.linkedDocumentId ? documents.find(d => d.id === item.linkedDocumentId) : undefined;
                          const isDragOver = dragOverItemId === item.id;
                          return (
                            <div
                              key={item.id}
                              onDragOver={(e) => { if (e.dataTransfer.types.includes(CASE_FILE_DRAG_MIME)) { e.preventDefault(); setDragOverItemId(item.id); } }}
                              onDragLeave={() => setDragOverItemId(id => (id === item.id ? null : id))}
                              onDrop={(e) => {
                                e.preventDefault();
                                setDragOverItemId(null);
                                const docId = e.dataTransfer.getData(CASE_FILE_DRAG_MIME);
                                if (docId) handleChecklistLinkDocument(item, docId);
                              }}
                              className={`table-row-hover flex items-center gap-3 px-5 py-2.5 border-t border-ink/10 dark:border-plate-ink/15 transition-colors ${
                                isDragOver ? 'bg-edamame/[0.06] dark:bg-edamame/[0.08]' : ''
                              }`}
                            >
                              <div className="flex-1 min-w-0">
                                <div className="flex items-center gap-1.5">
                                  <span className="text-[13px] font-semibold text-ink dark:text-plate-ink-soft tracking-tight">{item.label}</span>
                                  <DocumentTypeBadge code={item.documentTypeCode} />
                                </div>
                                {item.description && <div className="text-[11px] text-ink-faint dark:text-plate-ink-faint mt-0.5">{item.description}</div>}
                                {linkedDoc ? (
                                  <div className="flex items-center gap-1.5 mt-1 text-[11px]">
                                    <FileText size={11} className="text-blue-600 dark:text-blue-400 flex-shrink-0" />
                                    <button
                                      onClick={() => handleChecklistPreview(linkedDoc)}
                                      title="Open file"
                                      className="truncate max-w-[240px] font-semibold text-blue-700 dark:text-blue-400 hover:text-blue-800 dark:hover:text-blue-300 hover:underline text-left"
                                    >
                                      {linkedDoc.fileName}
                                    </button>
                                    <button
                                      onClick={() => handleChecklistUnlink(item)}
                                      title="Remove linked file"
                                      aria-label="Remove linked file"
                                      className="text-ink-faint dark:text-plate-ink-faint hover:text-red-500 dark:hover:text-red-400"
                                    >
                                      <X size={11} />
                                    </button>
                                  </div>
                                ) : (
                                  <div className={`mt-1 flex items-center gap-2 text-[10.5px] ${isDragOver ? 'text-edamame font-semibold' : 'text-ink-faint dark:text-plate-ink-faint'}`}>
                                    {item.autoLinkOverridden && item.documentTypeCode && (
                                      <button
                                        onClick={() => handleChecklistSearchMatch(item)}
                                        className="inline-flex items-center gap-1 font-bold not-italic text-blue-700 dark:text-blue-400 hover:underline"
                                      >
                                        <Search size={10} /> Search for a match
                                      </button>
                                    )}
                                    <span className="italic">Drag a file from Case Files to link it here</span>
                                  </div>
                                )}
                              </div>
                              {/* §4.2 — Document Type, editable at any time; changing it re-runs auto-link for this item immediately. */}
                              <DocumentTypePicker
                                value={item.documentTypeCode}
                                onChange={(code) => handleChecklistTypeChange(item.id, code)}
                                placeholder="Set type"
                                compact
                                className="w-44 flex-shrink-0 hidden md:block"
                              />
                              <div className="relative flex-shrink-0">
                                <button
                                  onClick={(e) => {
                                    if (checklistStatusMenuId === item.id) { setChecklistStatusMenuId(null); return; }
                                    setChecklistMenuAnchor(e.currentTarget);
                                    setChecklistStatusMenuId(item.id);
                                  }}
                                  aria-haspopup="menu"
                                  aria-expanded={checklistStatusMenuId === item.id}
                                  className={`inline-flex items-center gap-1 text-[10.5px] font-bold px-2.5 py-1 rounded-md whitespace-nowrap transition-colors ${chip.cls}`}
                                >
                                {chip.label}
                                  <ChevronDown size={11} />
                                </button>
                                <FloatingMenu
                                  anchor={checklistMenuAnchor}
                                  open={checklistStatusMenuId === item.id}
                                  onClose={() => setChecklistStatusMenuId(null)}
                                  width={128}
                                  ariaLabel="Set status"
                                  className="p-1"
                                >
                                  {(['pending', 'linked', 'verified', 'waived'] as ChecklistItemStatus[]).map(s => (
                                    <button
                                      key={s}
                                      onClick={() => { updateChecklistStatus(item.id, s); setChecklistStatusMenuId(null); }}
                                      className={`w-full text-left px-3 py-1.5 rounded-lg text-[11.5px] font-semibold hover:bg-paper-2 dark:hover:bg-plate transition-colors ${item.status === s ? 'text-ink dark:text-plate-ink' : 'text-ink-soft dark:text-plate-ink-soft'}`}
                                    >
                                      {CHECKLIST_STATUS_META[s].label}
                                    </button>
                                  ))}
                                </FloatingMenu>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })
                )}
              </div>
            );

            return (
              <div className="mt-4 space-y-4">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-[12.5px] font-bold text-ink dark:text-plate-ink">
                    Document Checklist
                    {checklist.length > 0 && (
                      <span className="text-ink-faint dark:text-plate-ink-faint font-semibold"> · {uploadedCount}/{checklist.length} linked</span>
                    )}
                  </span>
                  {checklistDraft ? (
                    <div className="flex items-center gap-2">
                      <button
                        onClick={cancelChecklistEdit}
                        className="inline-flex items-center gap-1.5 text-[11.5px] font-bold px-2.5 py-1.5 rounded-lg border border-ink/15 dark:border-plate-ink/20 text-ink-soft dark:text-plate-ink-soft hover:border-edamame hover:text-edamame transition-colors"
                      >
                        Cancel
                      </button>
                      <button
                        onClick={saveChecklistEdit}
                        className="inline-flex items-center gap-1.5 text-[11.5px] font-bold px-2.5 py-1.5 rounded-lg bg-edamame hover:bg-edamame-600 text-white transition-colors"
                      >
                        <Check size={12} /> Save changes
                      </button>
                    </div>
                  ) : checklist.length > 0 ? (
                    <div className="flex items-center gap-2">
                      {/* §4.4 — show Case Files beside the checklist so a file can be dragged across without switching tabs. */}
                      <button
                        onClick={() => setCaseFilesSplit(v => !v)}
                        title="Show Case Files side by side"
                        className={`inline-flex items-center gap-1.5 text-[11.5px] font-bold px-2.5 py-1.5 rounded-lg border transition-colors ${
                          caseFilesSplit
                            ? 'border-edamame text-edamame bg-edamame/[0.06]'
                            : 'border-ink/15 dark:border-plate-ink/20 text-ink-soft dark:text-plate-ink-soft hover:border-edamame hover:text-edamame'
                        }`}
                      >
                        <Columns2 size={12} /> Case Files
                      </button>
                      {/* §4.3.1 — re-run auto-link on demand, without leaving and re-entering the tab. */}
                      <button
                        onClick={handleRefreshChecklist}
                        title="Check Case Files again and link matching files, including items you unlinked earlier"
                        className="inline-flex items-center gap-1.5 text-[11.5px] font-bold px-2.5 py-1.5 rounded-lg border border-ink/15 dark:border-plate-ink/20 text-ink-soft dark:text-plate-ink-soft hover:border-edamame hover:text-edamame transition-colors"
                      >
                        <RefreshCw size={12} /> Refresh
                      </button>
                      {hasDefaultChecklist && (
                        <button
                          onClick={() => setShowChecklistGenerator(true)}
                          title="Start again from the default checklist. This replaces the current one."
                          className="inline-flex items-center gap-1.5 text-[11.5px] font-bold px-2.5 py-1.5 rounded-lg border border-ink/15 dark:border-plate-ink/20 text-ink-soft dark:text-plate-ink-soft hover:border-edamame hover:text-edamame transition-colors"
                        >
                          <Sparkles size={12} /> Re-generate
                        </button>
                      )}
                      <button
                        onClick={startChecklistEdit}
                        className="inline-flex items-center gap-1.5 text-[11.5px] font-bold px-2.5 py-1.5 rounded-lg bg-edamame hover:bg-edamame-600 text-white transition-colors"
                      >
                        <Pencil size={12} /> Edit
                      </button>
                    </div>
                  ) : null}
                </div>

                {caseFilesSplit && !checklistDraft ? (
                  <div className="grid grid-cols-1 xl:grid-cols-[1fr_360px] gap-4 items-start">
                    <div className="min-w-0">{checklistBody}</div>
                    <aside className="min-w-0 space-y-3 xl:sticky xl:top-4">
                      <div className="flex items-center justify-between">
                        <span className="text-[12px] font-bold text-ink dark:text-plate-ink">
                          Case Files <span className="text-ink-faint dark:text-plate-ink-faint font-semibold">· {documents.length}</span>
                        </span>
                        <button
                          onClick={() => openOrFocusTab('documents')}
                          className="text-[11px] font-semibold text-edamame hover:underline"
                        >
                          Open tab
                        </button>
                      </div>
                      <DocumentUpload
                        caseId={currentCase.id}
                        visaSubclass={visaSubclass}
                        compact
                        onUpload={(doc) => {
                          setDocuments(prev => [...prev, doc]);
                          setDocRefreshKey(k => k + 1);
                        }}
                        onRequestCompress={handleRequestCompress}
                      />
                      <CaseFilesDragList documents={documents} onOpenDocument={handleChecklistPreview} />
                    </aside>
                  </div>
                ) : (
                  checklistBody
                )}
              </div>
            );
          })()}

          {/* ── NOTES ── */}
          {activeTabId === 'tab:notes' && (
            <div className="mt-4">
              <CaseNotes caseId={currentCase.id} />
            </div>
          )}
        </div>

      </div>

      {/* ── EDIE: this case's suggestions, skills and chat, inside the app shell's panel ── */}
      {edie.open && edie.panelEl && createPortal(
        <EdiePanel
          onClose={() => edie.setOpen(false)}
          subtitle="Case assistant"
          helpHeading={focusTask ? `Suggested for “${focusTask.title}”` : 'Suggested next steps'}
          suggestions={edieSuggestions}
          skills={edieSkills}
          emptyText="Ask Edie anything about this case. Edie already knows the client, the tasks and the checklist."
          placeholder="Ask Edie about this case…"
          conversations={chat.conversations}
          activeConv={chat.activeConv}
          activeConvId={chat.activeConvId}
          onSelectConversation={chat.setActiveConvId}
          onNewChat={chat.createConversation}
          chatInput={chat.chatInput}
          setChatInput={chat.setChatInput}
          isSending={chat.isSending}
          onSend={chat.sendMessage}
          onStop={chat.stopReply}
          chatEndRef={chat.chatEndRef}
          inputRef={edieInputRef}
          filingIssueMessageId={chat.filingIssueMessageId}
          onConfirmIssueDraft={chat.confirmIssueDraft}
          onCancelIssueDraft={chat.cancelIssueDraft}
          unavailableNotice={chat.unavailableNotice}
          onDismissUnavailable={chat.dismissUnavailableNotice}
        />,
        edie.panelEl,
      )}

      {/* ── MODALS ── */}

      {/* Edit Case Modal */}
      {isEditingCase && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
          <div className="bg-paper-2 dark:bg-plate-card rounded-2xl shadow-2xl w-full max-w-md overflow-hidden border border-ink/10 dark:border-plate-ink/15 animate-in zoom-in-95 duration-200">
            <div className="p-6 border-b border-ink/10 dark:border-plate-ink/15 flex items-center justify-between">
              <h3 className="text-xl font-bold text-ink dark:text-plate-ink">Edit Case</h3>
              <button onClick={() => setIsEditingCase(false)} className="p-1.5 text-ink-faint dark:text-plate-ink-faint hover:text-ink-soft dark:hover:text-plate-ink-soft rounded-lg hover:bg-paper-2 dark:hover:bg-plate-card transition-colors">
                <X size={20} />
              </button>
            </div>
            <div className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold text-ink-faint dark:text-plate-ink-faint uppercase tracking-wider mb-1">Case Title</label>
                <input
                  type="text"
                  value={caseEditForm.title}
                  onChange={(e) => setCaseEditForm({ ...caseEditForm, title: e.target.value })}
                  className="w-full px-4 py-2.5 bg-paper-2 dark:bg-plate-card border border-ink/15 dark:border-plate-ink/20 rounded-xl focus:ring-2 focus:ring-edamame outline-none text-ink dark:text-plate-ink"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-ink-faint dark:text-plate-ink-faint uppercase tracking-wider mb-1">Description</label>
                <textarea
                  value={caseEditForm.description}
                  onChange={(e) => setCaseEditForm({ ...caseEditForm, description: e.target.value })}
                  className="w-full px-4 py-2.5 bg-paper-2 dark:bg-plate-card border border-ink/15 dark:border-plate-ink/20 rounded-xl focus:ring-2 focus:ring-edamame outline-none text-ink dark:text-plate-ink resize-none"
                  rows={4}
                />
              </div>
              <SubclassSubstreamFields
                value={{ subclass: caseEditForm.visaSubclass, substream: caseEditForm.visaSubstream }}
                onChange={v => setCaseEditForm({ ...caseEditForm, visaSubclass: v.subclass, visaSubstream: v.substream })}
                labelClassName="block text-xs font-bold text-ink-faint dark:text-plate-ink-faint uppercase tracking-wider mb-1"
                selectClassName="w-full px-4 py-2.5 bg-paper-2 dark:bg-plate-card border border-ink/15 dark:border-plate-ink/20 rounded-xl focus:ring-2 focus:ring-edamame outline-none text-ink dark:text-plate-ink disabled:opacity-50"
              />
            </div>
            <div className="p-6 bg-paper-2 dark:bg-plate-card/50 border-t border-ink/10 dark:border-plate-ink/15 flex justify-end gap-3">
              <button
                onClick={() => setIsEditingCase(false)}
                className="px-4 py-2 text-sm font-bold text-ink-soft dark:text-plate-ink-soft hover:text-ink-soft dark:hover:text-plate-ink transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveCase}
                className="flex items-center gap-2 px-6 py-2 bg-edamame hover:bg-edamame-600 text-white font-bold rounded-xl shadow-lg shadow-edamame/20 transition-all"
              >
                <Save size={16} />
                Save Changes
              </button>
            </div>
          </div>
        </div>
      )}

      {pendingPlanChange && (
        <ChangeVisaPlanDialog
          subclass={pendingPlanChange.subclass}
          substream={pendingPlanChange.substream}
          templates={templates}
          currentTaskCount={caseTasks.length}
          openTaskCount={pendingTasks.length}
          busy={applyingPlanChange}
          onConfirm={handleConfirmPlanChange}
          onCancel={() => setPendingPlanChange(null)}
        />
      )}

      {/* Delete Confirmation Modal */}
      {showDeleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
          <div className="bg-paper-2 dark:bg-plate-card rounded-2xl shadow-2xl w-full max-w-md overflow-hidden border border-ink/10 dark:border-plate-ink/15 animate-in zoom-in-95 duration-200">
            <div className="p-6">
              <div className="w-12 h-12 bg-red-100 dark:bg-red-900/30 rounded-full flex items-center justify-center text-red-600 mb-4">
                <AlertCircle size={24} />
              </div>
              <h3 className="text-xl font-bold text-ink dark:text-plate-ink mb-2">Delete Case?</h3>
              <p className="text-ink-soft dark:text-plate-ink-soft leading-relaxed">
                Are you sure you want to delete <strong>"{currentCase.title}"</strong>? This action cannot be undone. All tasks associated with this case will remain but will no longer be linked.
              </p>
            </div>
            <div className="p-6 bg-paper-2 dark:bg-plate-card/50 border-t border-ink/10 dark:border-plate-ink/15 flex justify-end gap-3">
              <button
                onClick={() => setShowDeleteConfirm(false)}
                className="px-4 py-2 text-sm font-bold text-ink-soft dark:text-plate-ink-soft hover:text-ink-soft dark:hover:text-plate-ink transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleDeleteCase}
                className="flex items-center gap-2 px-6 py-2 bg-red-600 hover:bg-red-700 text-white font-bold rounded-xl shadow-lg shadow-red-600/20 transition-all"
              >
                <Trash2 size={16} />
                Delete Case
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Task Modal (Add/Edit) */}
      {isTaskModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
          <div className="bg-paper-2 dark:bg-plate-card rounded-2xl shadow-2xl w-full max-w-md overflow-hidden border border-ink/10 dark:border-plate-ink/15 animate-in zoom-in-95 duration-200">
            <div className="p-6 border-b border-ink/10 dark:border-plate-ink/15">
              <h3 className="text-xl font-bold text-ink dark:text-plate-ink">
                {editingTask ? 'Edit Task' : 'Add New Task'}
              </h3>
            </div>
            <div className="p-6 space-y-4">
              <div>
                <label className="block text-xs font-bold text-ink-faint dark:text-plate-ink-faint uppercase tracking-wider mb-1">Task Title</label>
                <input
                  type="text"
                  value={taskForm.title}
                  onChange={(e) => setTaskForm({ ...taskForm, title: e.target.value })}
                  className="w-full px-4 py-2.5 bg-paper-2 dark:bg-plate-card border border-ink/15 dark:border-plate-ink/20 rounded-xl focus:ring-2 focus:ring-edamame outline-none text-ink dark:text-plate-ink"
                  placeholder="e.g., Review Documents"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-ink-faint dark:text-plate-ink-faint uppercase tracking-wider mb-1">Description</label>
                <textarea
                  value={taskForm.description}
                  onChange={(e) => setTaskForm({ ...taskForm, description: e.target.value })}
                  className="w-full px-4 py-2.5 bg-paper-2 dark:bg-plate-card border border-ink/15 dark:border-plate-ink/20 rounded-xl focus:ring-2 focus:ring-edamame outline-none text-ink dark:text-plate-ink resize-none"
                  rows={3}
                  placeholder="Add more details..."
                />
              </div>
              {(!editingTask || phaseView.hasPhases) && (
                <div>
                  <label htmlFor="task-phase" className="block text-xs font-bold text-ink-faint dark:text-plate-ink-faint uppercase tracking-wider mb-1">Stage</label>
                  <select
                    id="task-phase"
                    value={taskForm.phase}
                    disabled={phaseChoices.locked}
                    onChange={(e) => setTaskForm({ ...taskForm, phase: e.target.value })}
                    className="w-full px-4 py-2.5 bg-paper-2 dark:bg-plate-card border border-ink/15 dark:border-plate-ink/20 rounded-xl focus:ring-2 focus:ring-edamame outline-none text-ink dark:text-plate-ink disabled:opacity-60"
                  >
                    {phaseChoices.options.map(o => <option key={o.ref} value={o.ref}>{o.name}</option>)}
                    {taskForm.phase && !phaseChoices.options.some(o => o.ref === taskForm.phase) && (
                      <option value={taskForm.phase}>{phaseName(casePhases, taskForm.phase)}</option>
                    )}
                  </select>
                  {phaseChoices.locked && (
                    <p className="text-[11px] text-ink-faint dark:text-plate-ink-faint mt-1">Not Confirmed cases only use the Consultation stage.</p>
                  )}
                </div>
              )}
              {!(editingTask && isTaskClosed(editingTask)) && (
                <div>
                  <label className="block text-xs font-bold text-ink-faint dark:text-plate-ink-faint uppercase tracking-wider mb-1">Planned Date</label>
                  <div className="flex gap-2">
                    <input
                      type="date"
                      value={taskForm.date}
                      onChange={(e) => setTaskForm({ ...taskForm, date: e.target.value })}
                      className="flex-1 px-4 py-2.5 bg-paper-2 dark:bg-plate-card border border-ink/15 dark:border-plate-ink/20 rounded-xl focus:ring-2 focus:ring-edamame outline-none text-ink dark:text-plate-ink"
                    />
                    <button
                      type="button"
                      onClick={() => setTaskForm({ ...taskForm, date: format(new Date(), 'yyyy-MM-dd') })}
                      className="px-4 py-2.5 bg-paper-2 dark:bg-plate-card text-ink-soft dark:text-plate-ink-soft rounded-xl hover:bg-paper-2/70 dark:hover:bg-plate transition-colors text-xs font-bold uppercase"
                    >
                      Today
                    </button>
                  </div>
                </div>
              )}
            </div>
            <div className="p-6 bg-paper-2 dark:bg-plate-card/50 border-t border-ink/10 dark:border-plate-ink/15 flex justify-end gap-3">
              <button
                onClick={() => setIsTaskModalOpen(false)}
                className="px-4 py-2 text-sm font-bold text-ink-soft dark:text-plate-ink-soft hover:text-ink-soft dark:hover:text-plate-ink transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={handleSaveTask}
                className="px-6 py-2 bg-edamame hover:bg-edamame-600 text-white font-bold rounded-xl shadow-lg shadow-edamame/20 transition-all"
              >
                Save Task
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Offset Modal */}
      {offsetModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
          <div className="bg-paper-2 dark:bg-plate-card rounded-2xl shadow-2xl w-full max-w-md overflow-hidden border border-ink/10 dark:border-plate-ink/15 animate-in zoom-in-95 duration-200">
            <div className="p-6">
              <div className="w-12 h-12 bg-edamame/10 rounded-full flex items-center justify-center text-edamame mb-4">
                <AlertCircle size={24} />
              </div>
              <h3 className="text-xl font-bold text-ink dark:text-plate-ink mb-2">Adjust Future Tasks?</h3>
              <p className="text-ink-soft dark:text-plate-ink-soft leading-relaxed">
                You've changed the date for this task. Would you like to automatically offset all future pending tasks in this case by the same number of days?
              </p>
            </div>
            <div className="p-6 bg-paper-2 dark:bg-plate-card/50 border-t border-ink/10 dark:border-plate-ink/15 flex flex-col gap-2">
              <button
                onClick={() => confirmOffset(true)}
                className="w-full py-3 bg-edamame hover:bg-edamame-600 text-white font-bold rounded-xl shadow-lg shadow-edamame/20 transition-all"
              >
                Yes, Offset Future Tasks
              </button>
              <button
                onClick={() => confirmOffset(false)}
                className="w-full py-3 bg-paper-2 dark:bg-plate-card text-ink-soft dark:text-plate-ink-soft font-bold rounded-xl border border-ink/15 dark:border-plate-ink/20 hover:bg-paper-2 dark:hover:bg-plate-card transition-all"
              >
                No, Only This Task
              </button>
              <button
                onClick={() => setOffsetModal(null)}
                className="w-full py-2 text-sm text-ink-faint dark:text-plate-ink-faint hover:text-ink-soft dark:hover:text-plate-ink-soft transition-colors"
              >
                Cancel Change
              </button>
            </div>
          </div>
        </div>
      )}

      {/* PdfPackager modal */}
      {showPackager && (
        <PdfPackager
          caseId={caseItem.id}
          documents={documents}
          visaSubclass={visaSubclass || ''}
          onClose={() => setShowPackager(false)}
        />
      )}

      {/* 820 Submission Bundle Builder slide-over */}
      {showBundleBuilder && (
        <BundleBuilder820
          caseId={caseItem.id}
          documents={documents}
          applicant={applicant ?? client}
          onClose={() => {
            setShowBundleBuilder(false);
            setDocRefreshKey(k => k + 1);
          }}
        />
      )}

      {/* Document Checklist Generator tool (first Generate, and Re-generate when a checklist already exists) */}
      {showChecklistGenerator && (
        <DocumentChecklistGenerator
          caseId={currentCase.id}
          visaSubclass={visaSubclass}
          workflowTemplate={workflowTemplate}
          replacingExisting={checklist.length > 0}
          onClose={() => setShowChecklistGenerator(false)}
          onGenerate={handleGeneratedChecklist}
        />
      )}

      {/* Eligibility assessment read-only view */}
      {showEligibilityAssessment && eligibilityAssessment && (
        <EligibilityAssessmentModal
          assessment={eligibilityAssessment}
          onClose={() => setShowEligibilityAssessment(false)}
        />
      )}

      {/* Document Compressor slide-over */}
      {showDocumentCompressor && (
        <DocumentCompressor
          caseId={caseItem.id}
          documents={documents}
          initialLocalFiles={compressorInitialFiles}
          initialCaseDocIds={compressorInitialDocIds}
          onClose={() => { setShowDocumentCompressor(false); setCompressorInitialFiles(undefined); setCompressorInitialDocIds(undefined); }}
          onSaved={() => setDocRefreshKey(k => k + 1)}
        />
      )}

    </div>
  );
};
