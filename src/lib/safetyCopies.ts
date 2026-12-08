// Rolling safety copies, kept in a SEPARATE browser database from the ledger
// (so anything that goes wrong with the ledger database - a failed upgrade, a
// Restore of the wrong file, a clear - cannot also take the copies with it).
//
// Copies are taken: right before a Restore, right before a large Cloud Sync
// download is applied, and about once a day while the app is open. Only the
// newest MAX_SAFETY_COPIES are kept. Nothing here ever writes to the ledger
// database; recovering one goes through the normal restoreFromBackup().

import Dexie, { type Table } from 'dexie';
import { DEFAULT_DB_NAME } from '../db/schema';
import { exportBackup, serializeBackup, type BackupPayload } from './backup';
import { statsFromPayload } from './dataStats';

export const MAX_SAFETY_COPIES = 14;
export const DAILY_COPY_MIN_AGE_MS = 20 * 60 * 60 * 1000;

export type SafetyCopyReason = 'before-restore' | 'before-sync' | 'daily' | 'manual';

export interface SafetyCopy {
  id?: number;
  createdAt: number;
  reason: SafetyCopyReason;
  entryCount: number;
  dayCount: number;
  newestDate: string | null;
  /** Entry count + newest edit time: two copies with the same value hold the same entries. */
  fingerprint?: string;
  payload: BackupPayload;
}

export type SafetyCopySummary = Omit<SafetyCopy, 'payload'>;

class SafetyDB extends Dexie {
  copies!: Table<SafetyCopy, number>;
  constructor(name: string) {
    super(name);
    this.version(1).stores({ copies: '++id, createdAt, reason' });
  }
}

let safetyDb = new SafetyDB(`${DEFAULT_DB_NAME}-safety-copies`);

/** TEST-ONLY: use an isolated safety database. */
export function __setSafetyDbForTesting(name: string): void {
  safetyDb = new SafetyDB(name);
}

/** Store a copy of `payload` (or of the live data when omitted), then trim to the newest 14. Never throws. */
export async function createSafetyCopy(reason: SafetyCopyReason, payload?: BackupPayload): Promise<number | null> {
  try {
    const data = payload ?? (await exportBackup());
    const stats = statsFromPayload(data);
    let newestEdit = 0;
    for (const t of data.transactions ?? []) if (t.updatedAt > newestEdit) newestEdit = t.updatedAt;
    const fingerprint = `${stats.entryCount}|${stats.dayCount}|${newestEdit}`;
    // Nothing to protect in an empty ledger: an automatic copy of nothing would
    // only push a useful older copy out of the newest 14.
    if (stats.entryCount === 0 && reason !== 'manual') return null;
    if (reason === 'daily') {
      // An unchanged ledger would only push an older, different copy out.
      const newest = await safetyDb.copies.orderBy('createdAt').last();
      if (newest && newest.fingerprint === fingerprint) return null;
    }
    const id = await safetyDb.copies.add({
      createdAt: Date.now(),
      reason,
      entryCount: stats.entryCount,
      dayCount: stats.dayCount,
      newestDate: stats.newestDate,
      fingerprint,
      payload: data,
    });
    const total = await safetyDb.copies.count();
    if (total > MAX_SAFETY_COPIES) {
      const oldest = await safetyDb.copies.orderBy('createdAt').limit(total - MAX_SAFETY_COPIES).primaryKeys();
      await safetyDb.copies.bulkDelete(oldest);
    }
    return id as number;
  } catch (err) {
    console.warn('Safety copy could not be saved:', err);
    return null;
  }
}

/** Newest first, without the (large) data. */
export async function listSafetyCopies(): Promise<SafetyCopySummary[]> {
  const rows = await safetyDb.copies.orderBy('createdAt').reverse().toArray();
  return rows.map((r) => ({
    id: r.id,
    createdAt: r.createdAt,
    reason: r.reason,
    entryCount: r.entryCount,
    dayCount: r.dayCount,
    newestDate: r.newestDate,
  }));
}

export async function getSafetyCopy(id: number): Promise<SafetyCopy | undefined> {
  return safetyDb.copies.get(id);
}

/** The copy as the same JSON text a normal backup file holds (for download or for restoreFromBackup). */
export async function getSafetyCopyText(id: number): Promise<string | null> {
  const row = await safetyDb.copies.get(id);
  return row ? serializeBackup(row.payload) : null;
}

/** Take a 'daily' copy unless one (of any reason) was taken in the last ~20 hours. Returns true if one was taken. */
export async function maybeTakeDailySafetyCopy(now: number = Date.now()): Promise<boolean> {
  try {
    const newest = await safetyDb.copies.orderBy('createdAt').last();
    if (newest && now - newest.createdAt < DAILY_COPY_MIN_AGE_MS) return false;
    return (await createSafetyCopy('daily')) != null;
  } catch {
    return false;
  }
}
