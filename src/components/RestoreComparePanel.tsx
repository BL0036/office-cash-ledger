import { useEffect, useState } from 'react';
import { formatAdIsoAsBS } from '../lib/bsCalendar';
import { getCurrentStats, restoreNeedsExtraConfirmation, statsFromPayload, type DataStats } from '../lib/dataStats';
import { useLanguage } from '../lib/i18n';
import type { BackupPayload } from '../lib/backup';

function bs(iso: string | null): string {
  if (!iso) return '—';
  try {
    return formatAdIsoAsBS(iso);
  } catch {
    return iso;
  }
}

/**
 * Shown BEFORE any Restore (file or Google Drive): what is stored now versus what
 * the backup holds. When the backup has fewer entries or an older newest entry,
 * the "Replace" button stays off until the owner ticks an extra box.
 * `onAllowedChange(true)` = the Replace button may be pressed.
 */
export function RestoreComparePanel({
  backupText,
  onAllowedChange,
}: {
  backupText: string;
  onAllowedChange: (allowed: boolean) => void;
}) {
  const { t } = useLanguage();
  const [current, setCurrent] = useState<DataStats | null>(null);
  const [backup, setBackup] = useState<DataStats | null>(null);
  const [risky, setRisky] = useState(false);
  const [ticked, setTicked] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const payload = JSON.parse(backupText) as BackupPayload;
        const b = statsFromPayload(payload);
        const c = await getCurrentStats();
        if (cancelled) return;
        setCurrent(c);
        setBackup(b);
        const r = restoreNeedsExtraConfirmation(c, b);
        setRisky(r);
        onAllowedChange(!r);
      } catch {
        if (!cancelled) onAllowedChange(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backupText]);

  if (!current || !backup) return <p className="text-xs text-ink-500">{t('तुलना गर्दै…', 'Comparing…')}</p>;

  return (
    <div className="space-y-2" data-testid="restore-compare">
      <table className="w-full text-xs figures">
        <thead>
          <tr className="text-left text-ink-500">
            <th className="py-1 pr-2 font-medium" />
            <th className="py-1 pr-2 font-medium">{t('अहिले यहाँ', 'Stored now')}</th>
            <th className="py-1 font-medium">{t('ब्याकअप फाइल', 'Backup file')}</th>
          </tr>
        </thead>
        <tbody className="text-ink-900">
          <tr>
            <td className="py-0.5 pr-2">{t('कारोबार', 'Entries')}</td>
            <td className="pr-2">{current.entryCount}</td>
            <td>{backup.entryCount}</td>
          </tr>
          <tr>
            <td className="py-0.5 pr-2">{t('मिति भएका दिन', 'Days with entries')}</td>
            <td className="pr-2">{current.dayCount}</td>
            <td>{backup.dayCount}</td>
          </tr>
          <tr>
            <td className="py-0.5 pr-2">{t('पछिल्लो कारोबार', 'Newest entry')}</td>
            <td className="pr-2">{bs(current.newestDate)}</td>
            <td>{bs(backup.newestDate)}</td>
          </tr>
        </tbody>
      </table>
      {risky && (
        <label className="flex items-start gap-2 rounded-md border border-brick-100 bg-white p-2 text-xs font-medium text-brick-700">
          <input
            type="checkbox"
            checked={ticked}
            onChange={(e) => {
              setTicked(e.target.checked);
              onAllowedChange(e.target.checked);
            }}
            className="mt-0.5"
          />
          <span>
            {t(
              'सावधान: यो ब्याकअपमा हालको भन्दा कम कारोबार छन् वा पछिल्लो मिति पुरानो छ। हालको नयाँ कारोबार हराउन सक्छ। म बुझ्छु र तैपनि बदल्न चाहन्छु।',
              'Warning: this backup has FEWER entries or an OLDER newest entry than what is stored now. Newer entries would be replaced. I understand and still want to replace.',
            )}
          </span>
        </label>
      )}
    </div>
  );
}
