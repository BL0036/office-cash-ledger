// Small read-only helpers that describe a set of stored entries: how many live
// (not deleted) entries, how many days have entries, and the newest entry date.
// Used by the always-visible status line and by the Restore safety check.

import { db } from '../db/schema';
import type { BackupPayload } from './backup';

export interface DataStats {
  entryCount: number;
  dayCount: number;
  /** ISO date (YYYY-MM-DD) of the newest live entry, or null if none. */
  newestDate: string | null;
}

export function statsFromRows(rows: { date: string; deletedAt?: number | null }[]): DataStats {
  const days = new Set<string>();
  let newest: string | null = null;
  let count = 0;
  for (const t of rows) {
    if (t.deletedAt) continue;
    count++;
    days.add(t.date);
    if (newest == null || t.date > newest) newest = t.date;
  }
  return { entryCount: count, dayCount: days.size, newestDate: newest };
}

export function statsFromPayload(payload: Pick<BackupPayload, 'transactions'>): DataStats {
  return statsFromRows(payload.transactions ?? []);
}

export async function getCurrentStats(): Promise<DataStats> {
  const rows: { date: string; deletedAt?: number | null }[] = [];
  await db.transactions.each((t) => {
    rows.push({ date: t.date, deletedAt: t.deletedAt });
  });
  return statsFromRows(rows);
}

/**
 * Restoring REPLACES everything. Ask for an extra, explicit confirmation when
 * the backup looks older or smaller than what is stored now (fewer entries, or
 * its newest entry is older), because that is the usual sign of picking the
 * wrong file. Pure; exported for tests.
 */
export function restoreNeedsExtraConfirmation(current: DataStats, backup: DataStats): boolean {
  if (backup.entryCount < current.entryCount) return true;
  if (current.newestDate != null && (backup.newestDate == null || backup.newestDate < current.newestDate)) return true;
  return false;
}
