// Public privacy policy at /privacy (docs/plans/privacy-notice.md, P.2). Readable signed in or
// out: registered in App.tsx next to /reset-password, outside ProtectedRoute. The text lives in
// lib/privacyPolicy.ts so the page, Settings -> Privacy and the in-app notice can't drift apart.
import React, { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { LogoBrand } from '@/components/LogoBrand';
import { RecordedEventsTable } from '@/components/RecordedEventsTable';
import { POLICY_SECTIONS, PRIVACY_LAST_UPDATED, PRIVACY_POLICY_IS_DRAFT } from '@/lib/privacyPolicy';

const Privacy: React.FC = () => {
  useEffect(() => {
    const previous = document.title;
    document.title = 'Privacy policy · Edamame Legal Flow';
    return () => { document.title = previous; };
  }, []);

  return (
    <div className="min-h-[100dvh] bg-paper text-ink">
      <header className="mx-auto flex max-w-3xl items-center justify-between px-6 pt-8">
        <Link to="/" aria-label="Edamame Legal Flow home" className="rounded focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-edamame-700">
          <LogoBrand size={132} />
        </Link>
        <Link to="/dashboard" className="text-sm font-medium text-ink-soft underline-offset-4 hover:text-ink hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-edamame-700">
          Back to the app
        </Link>
      </header>

      <main className="mx-auto max-w-3xl px-6 pb-24 pt-14">
        <h1 className="font-serif text-4xl font-semibold tracking-tight text-ink [text-wrap:balance]">Privacy policy</h1>
        <p className="mt-3 text-sm text-ink-soft">Last updated {PRIVACY_LAST_UPDATED}</p>
        {PRIVACY_POLICY_IS_DRAFT && (
          <p className="mt-4 max-w-[62ch] rounded-lg bg-paper-2 px-4 py-3 text-sm text-ink-soft">
            This is a draft while Edamame is in early testing. It hasn't been reviewed by a lawyer yet and may change before launch.
          </p>
        )}

        <nav aria-label="On this page" className="mt-10 border-l-2 border-edamame-500/60 pl-4">
          <ul className="space-y-1.5 text-sm">
            {POLICY_SECTIONS.map((s) => (
              <li key={s.id}>
                <a href={`#${s.id}`} className="text-ink-soft underline-offset-4 hover:text-ink hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-edamame-700">
                  {s.heading}
                </a>
              </li>
            ))}
          </ul>
        </nav>

        <div className="mt-12 space-y-12">
          {POLICY_SECTIONS.map((s) => (
            <section key={s.id} id={s.id} aria-labelledby={`${s.id}-h`} className="scroll-mt-8">
              <h2 id={`${s.id}-h`} className="font-serif text-2xl font-semibold tracking-tight text-ink">{s.heading}</h2>
              <div className="mt-3 max-w-[66ch] space-y-3 text-[15px] leading-relaxed text-ink-soft [text-wrap:pretty]">
                {s.paragraphs.map((p) => <p key={p}>{p}</p>)}
                {s.bullets && (
                  <ul className="list-disc space-y-2 pl-5 marker:text-edamame-600">
                    {s.bullets.map((b) => <li key={b}>{b}</li>)}
                  </ul>
                )}
              </div>
              {s.id === 'usage-records' && (
                <div className="mt-6 max-w-[66ch]">
                  <RecordedEventsTable />
                </div>
              )}
            </section>
          ))}
        </div>
      </main>
    </div>
  );
};

export default Privacy;
