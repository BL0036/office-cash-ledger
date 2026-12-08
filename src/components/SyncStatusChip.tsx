import { useEffect, useState } from 'react';
import { getSyncConfig } from '../lib/syncConfig';
import { useAutoSyncStatus } from '../hooks/useAutoSyncStatus';
import { useLanguage } from '../lib/i18n';

/** Small always-visible sync status ("Synced 14:05" / "Sync failed - will retry"). Shown only when Cloud Sync is set up. */
export function SyncStatusChip({ className = '' }: { className?: string }) {
  const { t } = useLanguage();
  const status = useAutoSyncStatus();
  const [configured, setConfigured] = useState(false);
  useEffect(() => {
    let alive = true;
    const check = () => void getSyncConfig().then((c) => alive && setConfigured(c != null));
    check();
    const id = setInterval(check, 30_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [status.state]);
  if (!configured) return null;
  const d = status.lastOkAt ? new Date(status.lastOkAt) : null;
  const hhmm = d ? `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` : '';
  const text =
    status.state === 'syncing'
      ? t('सिंक हुँदैछ…', 'Syncing…')
      : status.state === 'failed'
        ? t('सिंक असफल — फेरि प्रयास गरिनेछ', 'Sync failed - will retry')
        : status.state === 'off'
          ? t('स्वचालित सिंक बन्द', 'Auto sync off')
          : d
            ? t(`सिंक भयो ${hhmm}`, `Synced ${hhmm}`)
            : t('सिंक बाँकी', 'Not synced yet');
  return (
    <p className={className} data-testid="sync-status" aria-live="polite">
      {text}
    </p>
  );
}
