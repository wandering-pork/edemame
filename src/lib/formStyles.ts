/** Class strings shared by the after-lodgement, visa, rule update and case access screens. */
export const cardCls = 'bg-paper-2 dark:bg-plate-card border border-ink/15 dark:border-plate-ink/20 rounded-xl shadow-sm p-[18px]';
export const inputCls = 'focus-ring w-full px-3 py-2 rounded-lg border border-ink/15 dark:border-plate-ink/20 bg-paper dark:bg-plate text-[13px] text-ink dark:text-plate-ink outline-none disabled:opacity-60';
export const labelCls = 'block text-[11.5px] font-semibold text-ink-soft dark:text-plate-ink-soft mb-1';
export const primaryBtn = 'btn-press focus-ring px-4 py-2 rounded-lg text-[12.5px] font-bold bg-edamame hover:bg-edamame-700 text-white transition-colors disabled:opacity-50 disabled:cursor-not-allowed';
export const secondaryBtn = 'btn-press focus-ring px-4 py-2 rounded-lg text-[12.5px] font-semibold border border-ink/15 dark:border-plate-ink/20 bg-paper dark:bg-plate text-ink dark:text-plate-ink hover:border-edamame transition-colors disabled:opacity-50 disabled:cursor-not-allowed';
export const textBtn = 'focus-ring rounded text-[12px] font-semibold text-edamame-700 dark:text-edamame-400 hover:underline disabled:opacity-50';
export const softText = 'text-[12.5px] text-ink-soft dark:text-plate-ink-soft';
export const faintText = 'text-[11.5px] text-ink-faint dark:text-plate-ink-faint';
export const errorText = 'text-[12.5px] font-semibold text-red-600 dark:text-red-400';
export const chip = 'inline-flex items-center px-2 py-0.5 rounded-md text-[11px] font-bold whitespace-nowrap';
export const chipTone = {
  good: 'bg-emerald-500/[0.13] text-emerald-700 dark:text-emerald-400',
  warn: 'bg-amber-500/[0.13] text-amber-700 dark:text-amber-400',
  bad: 'bg-red-500/[0.13] text-red-700 dark:text-red-400',
  quiet: 'bg-ink/[0.06] dark:bg-plate-ink/10 text-ink-soft dark:text-plate-ink-soft',
} as const;
