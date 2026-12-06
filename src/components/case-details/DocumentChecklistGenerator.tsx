import React, { useMemo, useState } from 'react';
import { X, ChevronRight, ChevronLeft, Sparkles, CheckSquare, Square, Lightbulb } from 'lucide-react';
import type { DocumentChecklistItem, WorkflowTemplate } from '../../types';
import { getCategoriesForSubclass, generateChecklistForCategories, mergeWithWorkflowTemplateSteps } from '../../lib/checklistTemplates';
import { useDocumentTypes } from '@/contexts/DocumentTypeContext';
import { suggestDocumentTypeCode } from '../../lib/documentTypes';
import { ChecklistDraftEditor } from './ChecklistDraftEditor';

/** The category generated items with no home end up in (issue #4 §5.3). */
export const ADDITIONAL_DOCUMENTS_CATEGORY = 'Additional Documents';

interface DocumentChecklistGeneratorProps {
  caseId: string;
  visaSubclass?: string;
  /** The case's workflow template, if any — its steps are merged in as firm-level customisation. */
  workflowTemplate?: WorkflowTemplate;
  /** True when the case already has a checklist: finishing replaces all of it, after an inline confirm. */
  replacingExisting?: boolean;
  onClose: () => void;
  /** Called with the final checklist when the user finishes. The caller replaces the whole checklist with it. */
  onGenerate: (items: DocumentChecklistItem[]) => void;
}

/**
 * Document Checklist Generator — built-in Workspace Tool.
 *
 * Step 1: pick one or more document categories (per-visa-subclass subsections
 * from the system default checklist).
 * Step 2: review and edit the checklist (system default + workflow template
 * steps merged in). Every item carries a Document Type defaulted from the
 * firm's configured list; categories and items can be renamed, added and
 * deleted. Used for both the first Generate and Re-generate.
 */
export const DocumentChecklistGenerator: React.FC<DocumentChecklistGeneratorProps> = ({
  caseId,
  visaSubclass,
  workflowTemplate,
  replacingExisting = false,
  onClose,
  onGenerate,
}) => {
  const { documentTypes } = useDocumentTypes();
  const categories = useMemo(() => (visaSubclass ? getCategoriesForSubclass(visaSubclass) : []), [visaSubclass]);
  const [step, setStep] = useState<1 | 2>(1);
  const [selected, setSelected] = useState<Set<string>>(new Set(categories));
  const [preview, setPreview] = useState<DocumentChecklistItem[]>([]);
  const [confirmingReplace, setConfirmingReplace] = useState(false);

  const toggleCategory = (cat: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(cat)) next.delete(cat); else next.add(cat);
      return next;
    });
  };

  const goToPreview = () => {
    if (!visaSubclass) return;
    const chosen: string[] = Array.from(selected.values());
    const systemItems = generateChecklistForCategories(caseId, visaSubclass, chosen);
    const merged = workflowTemplate?.steps?.length
      ? mergeWithWorkflowTemplateSteps(systemItems, caseId, workflowTemplate.steps)
      : systemItems;
    // §5.1 — default each generated item's Document Type from the firm's list.
    setPreview(
      merged.map(item => ({
        ...item,
        documentTypeCode: suggestDocumentTypeCode(item.label, documentTypes, item.description),
      })),
    );
    setConfirmingReplace(false);
    setStep(2);
  };

  const finish = () => {
    if (preview.length === 0) return;
    if (replacingExisting && !confirmingReplace) { setConfirmingReplace(true); return; }
    onGenerate(preview);
  };

  const title = replacingExisting ? 'Re-generate checklist' : 'Generate checklist';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4">
      <div className="bg-paper-2 dark:bg-plate-card rounded-2xl shadow-2xl w-full max-w-3xl max-h-[85vh] flex flex-col overflow-hidden border border-ink/10 dark:border-plate-ink/15 animate-in zoom-in-95 duration-200">
        {/* Header */}
        <div className="p-5 border-b border-ink/10 dark:border-plate-ink/15 flex items-center justify-between flex-shrink-0">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-lg bg-edamame/10 dark:bg-edamame/15 flex items-center justify-center">
              <Sparkles size={15} className="text-edamame" />
            </div>
            <div>
              <h3 className="text-[15px] font-bold text-ink dark:text-plate-ink leading-tight">{title}</h3>
              <p className="text-[11px] text-ink-faint dark:text-plate-ink-faint">
                Step {step} of 2 — {step === 1 ? 'Select categories' : 'Review & edit'}
              </p>
            </div>
          </div>
          <button onClick={onClose} aria-label="Close" className="p-1.5 text-ink-faint dark:text-plate-ink-faint hover:text-ink-soft dark:hover:text-plate-ink-soft rounded-lg hover:bg-paper-2 dark:hover:bg-plate-card transition-colors">
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto custom-scrollbar p-5">
          {!visaSubclass || categories.length === 0 ? (
            <div className="text-center py-10 text-sm text-ink-faint dark:text-plate-ink-faint">
              No default checklist is available for this visa type yet.
            </div>
          ) : step === 1 ? (
            <div className="space-y-2">
              <p className="text-[12px] text-ink-soft dark:text-plate-ink-soft mb-3">
                Select the document categories this case needs. You can edit everything on the next step.
              </p>
              {categories.map(cat => {
                const isSelected = selected.has(cat);
                return (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => toggleCategory(cat)}
                    className={`w-full flex items-center gap-2.5 px-3.5 py-2.5 rounded-xl border text-left transition-colors ${
                      isSelected
                        ? 'border-edamame bg-edamame/[0.06] dark:bg-edamame/[0.08]'
                        : 'border-ink/15 dark:border-plate-ink/20 hover:border-edamame/50'
                    }`}
                  >
                    {isSelected ? <CheckSquare size={16} className="text-edamame flex-shrink-0" /> : <Square size={16} className="text-ink-soft/40 dark:text-plate-ink-soft/40 flex-shrink-0" />}
                    <span className="text-[13px] font-semibold text-ink dark:text-plate-ink-soft">{cat}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-start gap-2 rounded-xl bg-edamame/[0.06] dark:bg-edamame/[0.08] px-3.5 py-2.5 text-[11.5px] text-ink-soft dark:text-plate-ink-soft">
                <Lightbulb size={14} className="text-edamame mt-0.5 flex-shrink-0" />
                <span>
                  One document type missing? Did you know you can mention the exact document type in your work plan,
                  and Edamame will consider it when generating the checklist?
                </span>
              </div>
              <p className="text-[11.5px] text-ink-soft dark:text-plate-ink-soft">
                Rename, add or delete categories and items, and change any Document Type that was guessed wrong.
              </p>
              <ChecklistDraftEditor
                items={preview}
                onChange={setPreview}
                caseId={caseId}
                initialEmptyCategories={[ADDITIONAL_DOCUMENTS_CATEGORY]}
              />
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="p-5 bg-paper-2 dark:bg-plate-card/50 border-t border-ink/10 dark:border-plate-ink/15 flex items-center justify-between gap-3 flex-shrink-0">
          {step === 2 ? (
            <button
              onClick={() => { setConfirmingReplace(false); setStep(1); }}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-bold text-ink-soft dark:text-plate-ink-soft hover:text-ink dark:hover:text-plate-ink transition-colors"
            >
              <ChevronLeft size={15} /> Back
            </button>
          ) : <span />}

          {step === 1 ? (
            <button
              onClick={goToPreview}
              disabled={selected.size === 0 || !visaSubclass}
              className="inline-flex items-center gap-1.5 px-5 py-2 bg-edamame hover:bg-edamame-600 disabled:opacity-40 text-white font-bold rounded-xl shadow-lg shadow-edamame/20 transition-all"
            >
              Next <ChevronRight size={15} />
            </button>
          ) : confirmingReplace ? (
            <div className="flex items-center gap-3 min-w-0">
              <span className="text-[12px] text-red-600 dark:text-red-400 font-semibold text-right">
                This replaces the whole checklist, including linked files and statuses.
              </span>
              <button
                onClick={() => setConfirmingReplace(false)}
                className="px-3 py-2 text-sm font-bold text-ink-soft dark:text-plate-ink-soft hover:text-ink dark:hover:text-plate-ink flex-shrink-0"
              >
                Keep current
              </button>
              <button
                onClick={() => onGenerate(preview)}
                className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white font-bold rounded-xl shadow-lg shadow-red-600/20 transition-all flex-shrink-0"
              >
                Replace checklist
              </button>
            </div>
          ) : (
            <button
              onClick={finish}
              disabled={preview.length === 0}
              className="inline-flex items-center gap-1.5 px-5 py-2 bg-edamame hover:bg-edamame-600 disabled:opacity-40 text-white font-bold rounded-xl shadow-lg shadow-edamame/20 transition-all"
            >
              <Sparkles size={15} /> {replacingExisting ? 'Re-generate checklist' : 'Generate checklist'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default DocumentChecklistGenerator;
