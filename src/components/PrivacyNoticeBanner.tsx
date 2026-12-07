import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { ShieldCheck } from 'lucide-react';
import { useProfile } from '@/contexts/ProfileContext';
import { PRIVACY_NOTICE_VERSION } from '@/lib/privacyPolicy';

/**
 * One-time notice that usage counts are recorded (docs/plans/privacy-notice.md, P.4). Shown in
 * the app shell until the user dismisses it; dismissal is saved on their profile
 * (privacy_notice_seen_version), so it doesn't come back on another device. It comes back once
 * if PRIVACY_NOTICE_VERSION goes up. Hidden when usage tracking is switched off for the build.
 */
export const PrivacyNoticeBanner: React.FC = () => {
  const { profile, updateProfile } = useProfile();
  const [hidden, setHidden] = useState(false);

  if (import.meta.env.VITE_USAGE_TRACKING_ENABLED !== 'true') return null;
  if (!profile || hidden || profile.privacyNoticeSeenVersion >= PRIVACY_NOTICE_VERSION) return null;

  const dismiss = () => {
    setHidden(true);
    updateProfile({ privacyNoticeSeenVersion: PRIVACY_NOTICE_VERSION }).catch((err) => {
      // Not worth bothering the user about: it just shows again next time.
      console.error('Failed to save privacy notice dismissal:', err);
    });
  };

  return (
    <div
      role="region"
      aria-label="Privacy notice"
      className="mx-4 mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-ink/15 bg-paper-2 px-4 py-3 text-sm text-ink-soft dark:border-plate-ink/20 dark:bg-plate-card dark:text-plate-ink-soft"
    >
      <ShieldCheck size={16} className="flex-shrink-0 text-edamame-700 dark:text-edamame-400" aria-hidden="true" />
      <p className="min-w-0 flex-1">
        We record usage counts, like &ldquo;opened a case&rdquo; or &ldquo;used Edie&rdquo;, to plan pricing and keep AI costs in check. Never client details.{' '}
        <Link to="/privacy#usage-records" className="font-semibold text-ink underline underline-offset-2 dark:text-plate-ink">See what&rsquo;s recorded</Link>
        {' '}or turn it off in{' '}
        <Link to="/settings#privacy" className="font-semibold text-ink underline underline-offset-2 dark:text-plate-ink">Settings</Link>.
      </p>
      <button
        type="button"
        onClick={dismiss}
        className="flex-shrink-0 rounded-lg bg-ink px-3 py-1.5 text-xs font-semibold text-paper hover:bg-ink/85 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-edamame-700 dark:bg-plate-ink dark:text-plate"
      >
        Got it
      </button>
    </div>
  );
};
