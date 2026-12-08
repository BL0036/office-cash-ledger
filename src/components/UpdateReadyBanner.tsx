import { useEffect, useState } from 'react';
import { useLanguage } from '../lib/i18n';
import { hasUnsavedWork } from '../lib/unsavedWork';

// Shown when a NEW version of the app has been downloaded in the background
// (main.tsx fires 'app-update-ready' when the offline helper is replaced). The
// app never reloads by itself - a reload could throw away an entry the owner is
// in the middle of typing - so this just offers a button. "Later" hides it for
// this visit; the new version also arrives on the next normal open.

export const APP_UPDATE_READY_EVENT = 'app-update-ready';

export function UpdateReadyBanner() {
  const { t } = useLanguage();
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const onReady = () => setReady(true);
    window.addEventListener(APP_UPDATE_READY_EVENT, onReady);
    return () => window.removeEventListener(APP_UPDATE_READY_EVENT, onReady);
  }, []);

  if (!ready) return null;

  return (
    <div
      role="status"
      className="fixed bottom-4 left-1/2 z-40 flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line-300 bg-white px-4 py-3 text-sm shadow-lg"
    >
      <span className="flex-1 min-w-[10rem] text-ink-900">
        {t('एपको नयाँ संस्करण तयार छ।', 'A new version of the app is ready.')}
      </span>
      <button
        onClick={() => {
          // Never throw away something half-typed: ask first if any entry form has unsaved text.
          if (
            hasUnsavedWork() &&
            !window.confirm(
              t(
                'तपाईंले लेखेको कारोबार अझै सेभ भएको छैन। रिलोड गर्दा त्यो हराउँछ। पहिले सेभ गर्नुहोस्। तैपनि रिलोड गर्ने?',
                'You have an entry that is typed but not saved. Reloading will lose it. Save it first. Reload anyway?',
              ),
            )
          ) {
            return;
          }
          window.location.reload();
        }}
        className="btn btn-primary btn-sm"
      >
        {t('अहिले रिलोड गर्नुहोस्', 'Reload now')}
      </button>
      <button
        onClick={() => setReady(false)}
        className="text-xs font-medium text-ink-500 hover:text-ink-900 rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-300"
      >
        {t('पछि', 'Later')}
      </button>
    </div>
  );
}
