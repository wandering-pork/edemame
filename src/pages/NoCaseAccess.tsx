import React from 'react';
import { Link } from 'react-router-dom';
import { Lock } from 'lucide-react';

/** Shown to a Member limited to their own cases when they open a case they can't see. */
export const NoCaseAccess: React.FC = () => (
  <div className="flex-1 flex items-start justify-center p-6 pt-24 bg-paper dark:bg-plate">
    <div className="max-w-md">
      <Lock size={22} strokeWidth={1.8} className="text-ink-faint dark:text-plate-ink-faint" />
      <h1 className="mt-3 text-[22px] font-extrabold tracking-[-0.03em] text-ink dark:text-plate-ink">You don't have access to this case</h1>
      <p className="mt-2 text-[13.5px] leading-relaxed text-ink-soft dark:text-plate-ink-soft">
        Your firm limits Members to their own cases. If you need this one, ask an Owner or Admin to give you a task on it. The case may also have been deleted.
      </p>
      <Link to="/cases" className="btn-press focus-ring mt-5 inline-flex px-4 py-2.5 rounded-xl font-bold text-[13px] bg-edamame hover:bg-edamame-700 text-white transition-colors">
        Back to my cases
      </Link>
    </div>
  </div>
);
