import { useEffect, useState } from 'react';
import { DB_PROBLEM_EVENT, getLastDbProblem, type DbProblem } from '../lib/dbHealth';
import { useLanguage } from '../lib/i18n';

/** Clear message (never silent) when the browser database is blocked, closed for an upgrade, or cannot open. */
export function DbProblemBanner() {
  const { t } = useLanguage();
  const [problem, setProblem] = useState<DbProblem | null>(getLastDbProblem());

  useEffect(() => {
    const onProblem = (e: Event) => setProblem((e as CustomEvent<DbProblem>).detail);
    window.addEventListener(DB_PROBLEM_EVENT, onProblem);
    return () => window.removeEventListener(DB_PROBLEM_EVENT, onProblem);
  }, []);

  if (!problem) return null;

  const text =
    problem.kind === 'versionchange'
      ? t(
          'यो एपको नयाँ संस्करण अर्को ट्याब/विन्डोमा खुल्यो र डाटाबेस अपडेट भयो। तपाईंको डाटा सुरक्षित छ। यो पेज रिलोड गर्नुहोस्।',
          'A newer copy of this app was opened in another tab or window and updated the database. Your data is safe. Please reload this page.',
        )
      : problem.kind === 'blocked'
        ? t(
            'डाटाबेस अपडेट रोकिएको छ किनभने एपको पुरानो ट्याब/विन्डो खुला छ। अरू सबै ट्याब बन्द गरेर रिलोड गर्नुहोस्।',
            'The database update is waiting because an older tab or window of this app is still open. Close the other tabs, then reload.',
          )
        : problem.kind === 'open-failed'
          ? t(
              'डाटाबेस खोल्न सकिएन। नयाँ कारोबार नराख्नुहोस्। रिलोड गर्नुहोस्; समस्या रहिरह्यो भने ब्याकअप फाइल सुरक्षित राख्नुहोस्।',
              'The database could not be opened. Do not enter new entries. Reload; if it keeps happening, keep your backup file safe.',
            )
          : t(
              'डाटाबेस बन्द भयो। यो पेज रिलोड गर्नुहोस्।',
              'The database was closed. Please reload this page.',
            );

  return (
    <div role="alert" className="m-3 rounded-lg border border-brick-100 bg-brick-50 px-4 py-3 text-sm text-brick-700 flex flex-wrap items-center gap-3">
      <span className="flex-1 min-w-[12rem]">
        {text}
        {problem.detail ? ` (${problem.detail})` : ''}
      </span>
      <button onClick={() => window.location.reload()} className="btn btn-brick btn-sm">
        {t('रिलोड', 'Reload')}
      </button>
    </div>
  );
}
