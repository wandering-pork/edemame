import React from 'react';
import { useFirm } from '../contexts/FirmContext';
import { isLimitedMember } from '../lib/caseAccess';

/** One line on list pages, so a limited Member knows the list isn't the whole firm. */
export const LimitedAccessNote: React.FC<{ className?: string }> = ({ className = '' }) => {
  const { firm, role } = useFirm();
  if (!isLimitedMember(firm, role)) return null;
  return (
    <p className={`text-[12.5px] text-ink-soft dark:text-plate-ink-soft ${className}`}>
      Your firm limits Members to their own cases, so you're seeing the ones you own or have a task on.
    </p>
  );
};
