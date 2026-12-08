import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/schema';
import { statsFromRows } from '../lib/dataStats';
import { formatAdIsoAsBS } from '../lib/bsCalendar';
import { useLanguage } from '../lib/i18n';

/**
 * Always-visible, one-line fact about what is stored in THIS browser:
 * "154 entries stored, newest on 12 Mangsir 2083". If the owner ever opens the
 * app and the number is not what he expects, he sees it at once - before
 * typing anything new - instead of discovering it days later.
 */
export function DataStatusLine({ className = '' }: { className?: string }) {
  const { t } = useLanguage();
  const stats = useLiveQuery(async () => {
    const rows: { date: string; deletedAt?: number | null }[] = [];
    await db.transactions.each((x) => {
      rows.push({ date: x.date, deletedAt: x.deletedAt });
    });
    return statsFromRows(rows);
  }, []);

  if (!stats) return <p className={className}>&nbsp;</p>;

  let newest = '';
  if (stats.newestDate) {
    try {
      newest = formatAdIsoAsBS(stats.newestDate);
    } catch {
      newest = stats.newestDate;
    }
  }
  return (
    <p className={className} data-testid="data-status-line" aria-live="polite">
      {stats.entryCount === 0
        ? t('यो ब्राउजरमा कुनै कारोबार छैन', 'No entries stored in this browser')
        : t(
            `${stats.entryCount} कारोबार जम्मा छन्, पछिल्लो ${newest} मा`,
            `${stats.entryCount} entries stored, newest on ${newest}`,
          )}
    </p>
  );
}
