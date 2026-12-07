// Every kind of usage record Edamame keeps, from lib/privacyPolicy.ts. Shown on /privacy and in
// Settings -> Privacy.
import React from 'react';
import { RECORDED_EVENTS } from '@/lib/privacyPolicy';

export const RecordedEventsTable: React.FC<{ compact?: boolean }> = ({ compact = false }) => (
  <div className="overflow-x-auto">
    <table className={`w-full border-collapse text-left ${compact ? 'text-xs' : 'text-sm'}`}>
      <caption className="sr-only">Every kind of usage record Edamame keeps</caption>
      <thead>
        <tr className="border-b border-ink/15 text-ink-soft dark:border-plate-ink/20 dark:text-plate-ink-soft">
          <th scope="col" className="py-2 pr-4 font-semibold">What happened</th>
          <th scope="col" className="py-2 font-semibold">What else is kept</th>
        </tr>
      </thead>
      <tbody>
        {RECORDED_EVENTS.map((e) => (
          <tr key={e.type} className="border-b border-ink/10 align-top last:border-0 dark:border-plate-ink/15">
            <td className="py-2 pr-4 text-ink dark:text-plate-ink">{e.what}</td>
            <td className="py-2 text-ink-soft dark:text-plate-ink-soft">{e.kept}</td>
          </tr>
        ))}
      </tbody>
    </table>
  </div>
);
