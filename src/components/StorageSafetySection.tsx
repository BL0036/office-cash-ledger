import { useEffect, useState } from 'react';
import { formatAdIsoAsBS } from '../lib/bsCalendar';
import { downloadTextFile } from '../lib/download';
import { getStorageEstimate, requestPersistentStorage, type PersistStatus } from '../lib/dbHealth';
import { restoreFromBackup, backupFileName, serializeBackup } from '../lib/backup';
import { createSafetyCopy, getSafetyCopy, getSafetyCopyText, listSafetyCopies, type SafetyCopySummary } from '../lib/safetyCopies';
import { RestoreComparePanel } from './RestoreComparePanel';
import { useLanguage } from '../lib/i18n';

const REASON_LABEL: Record<string, { ne: string; en: string }> = {
  'before-restore': { ne: 'पुनर्स्थापना अघि', en: 'Before a restore' },
  'before-sync': { ne: 'ठूलो सिङ्क अघि', en: 'Before a big sync' },
  daily: { ne: 'दैनिक', en: 'Daily' },
  manual: { ne: 'हातले बनाएको', en: 'Made by hand' },
};

function when(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

/** Settings: is the browser keeping our data, and the rolling safety copies (list, preview, download, recover). */
export function StorageSafetySection() {
  const { t } = useLanguage();
  const [persist, setPersist] = useState<PersistStatus | null>(null);
  const [usage, setUsage] = useState<{ usage: number; quota: number } | null>(null);
  const [copies, setCopies] = useState<SafetyCopySummary[]>([]);
  const [previewId, setPreviewId] = useState<number | null>(null);
  const [previewText, setPreviewText] = useState<string | null>(null);
  const [allowed, setAllowed] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    setCopies(await listSafetyCopies());
  }

  useEffect(() => {
    void requestPersistentStorage().then(setPersist);
    void getStorageEstimate().then(setUsage);
    void refresh();
  }, []);

  async function openPreview(id: number) {
    setMessage(null);
    const text = await getSafetyCopyText(id);
    if (!text) return;
    setAllowed(false);
    setPreviewId(id);
    setPreviewText(text);
  }

  async function download(id: number) {
    const row = await getSafetyCopy(id);
    if (!row) return;
    downloadTextFile(serializeBackup(row.payload), `safety-copy-${backupFileName(row.payload)}`, 'application/json');
  }

  async function recover() {
    if (!previewText) return;
    setBusy(true);
    setMessage(null);
    try {
      // Same restore every other path uses; it takes its own safety copy of the current data first.
      await restoreFromBackup(previewText);
      setMessage(t('पुनर्प्राप्त भयो। एप रिलोड गर्नुहोस्।', 'Recovered. Please reload the app.'));
      setPreviewId(null);
      setPreviewText(null);
      await refresh();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : t('असफल भयो।', 'Failed.'));
    } finally {
      setBusy(false);
    }
  }

  async function makeNow() {
    await createSafetyCopy('manual');
    await refresh();
  }

  const mb = (n: number) => `${(n / (1024 * 1024)).toFixed(1)} MB`;

  return (
    <section className="card card-pad space-y-3" data-testid="storage-safety">
      <div>
        <h2 className="panel-title mb-1">{t('डाटा सुरक्षा', 'Data safety')}</h2>
        <p className="text-xs text-ink-400">
          {t(
            'यो एपको डाटा यही ब्राउजरमा बस्छ। अर्को उपकरण वा अर्को ब्राउजरमा छुट्टै डाटा हुन्छ (Cloud Sync नगरेसम्म)।',
            'This app keeps its data inside THIS browser. Another device or another browser has its own separate data unless you use Cloud Sync.',
          )}
        </p>
      </div>

      <p className="text-sm" data-testid="persist-status">
        {t('ब्राउजरले डाटा राखिदिन्छ?', 'Browser keeps the data safe from clean-up?')}{' '}
        <strong>
          {persist === null
            ? '…'
            : persist === 'granted'
              ? t('हो (स्थायी भण्डारण दिइयो)', 'Yes (persistent storage granted)')
              : persist === 'not-granted'
                ? t('अझै पाइएको छैन — नियमित ब्याकअप निर्यात गर्नुहोस्', 'Not granted - export a backup regularly')
                : t('यो ब्राउजरले जनाउँदैन', 'This browser does not say')}
        </strong>
        {usage && usage.quota > 0 && (
          <span className="text-xs text-ink-400"> · {mb(usage.usage)} / {mb(usage.quota)}</span>
        )}
      </p>

      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink-900">{t('सुरक्षा प्रतिलिपिहरू (अन्तिम १४)', 'Safety copies (last 14)')}</h3>
        <button onClick={makeNow} className="btn btn-teal btn-sm">
          {t('अहिले बनाउनुहोस्', 'Make one now')}
        </button>
      </div>

      {copies.length === 0 ? (
        <p className="text-xs text-ink-400">{t('अहिलेसम्म कुनै छैन।', 'None yet.')}</p>
      ) : (
        <ul className="divide-y divide-line-200 text-sm">
          {copies.map((c) => (
            <li key={c.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
              <span className="figures w-36 shrink-0">{when(c.createdAt)}</span>
              <span className="flex-1 min-w-[10rem] text-ink-700">
                {t(REASON_LABEL[c.reason]?.ne ?? c.reason, REASON_LABEL[c.reason]?.en ?? c.reason)} ·{' '}
                {c.entryCount} {t('कारोबार', 'entries')}
                {c.newestDate ? ` · ${t('पछिल्लो', 'newest')} ${(() => { try { return formatAdIsoAsBS(c.newestDate); } catch { return c.newestDate; } })()}` : ''}
              </span>
              <button onClick={() => openPreview(c.id!)} className="text-xs font-medium text-teal-700 underline">
                {t('हेर्नुहोस् / पुनर्प्राप्त', 'Preview / recover')}
              </button>
              <button onClick={() => download(c.id!)} className="text-xs font-medium text-ink-500 underline">
                {t('डाउनलोड', 'Download')}
              </button>
            </li>
          ))}
        </ul>
      )}

      {previewId != null && previewText && (
        <div className="rounded-lg border border-brick-100 bg-brick-50 p-3 space-y-2">
          <p className="text-sm font-semibold text-brick-700">
            {t('यो प्रतिलिपिले हालको डाटा बदल्ने हो?', 'Replace the current data with this copy?')}
          </p>
          <RestoreComparePanel backupText={previewText} onAllowedChange={setAllowed} />
          <div className="flex gap-2">
            <button
              onClick={() => {
                setPreviewId(null);
                setPreviewText(null);
              }}
              className="text-sm font-medium text-ink-700 border border-line-300 hover:bg-line-100 rounded-lg px-3 py-1.5"
            >
              {t('रद्द गर्नुहोस्', 'Cancel')}
            </button>
            <button onClick={recover} disabled={!allowed || busy} className="btn btn-brick btn-sm">
              {t('हो, यो प्रतिलिपिबाट पुनर्प्राप्त गर्नुहोस्', 'Yes, recover from this copy')}
            </button>
          </div>
        </div>
      )}
      {message && <p className="text-sm text-ink-700">{message}</p>}
    </section>
  );
}
