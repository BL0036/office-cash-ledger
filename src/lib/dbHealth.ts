// Browser-storage health: ask the browser to keep this app's data (persistent
// storage), and turn IndexedDB "versionchange" / "blocked" / open-failure events
// into a clear message instead of a silent failure.

import { db } from '../db/schema';

export type DbProblemKind = 'versionchange' | 'blocked' | 'open-failed' | 'closed';

export interface DbProblem {
  kind: DbProblemKind;
  detail?: string;
}

export const DB_PROBLEM_EVENT = 'app-db-problem';

let lastProblem: DbProblem | null = null;
export function getLastDbProblem(): DbProblem | null {
  return lastProblem;
}

function report(problem: DbProblem): void {
  lastProblem = problem;
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent(DB_PROBLEM_EVENT, { detail: problem }));
}

let watching = false;

/** Hook the database's own events once. Safe to call repeatedly. Dexie's default behaviour (closing so another tab can upgrade) is kept. */
export function watchDatabase(): void {
  if (watching) return;
  watching = true;
  // Another tab (usually a NEWER build) needs to upgrade the database: Dexie
  // closes this tab's connection so the upgrade can go ahead. Tell the owner.
  db.on('versionchange', () => {
    report({ kind: 'versionchange' });
  });
  // THIS tab is upgrading but an OLDER tab still holds the database open.
  db.on('blocked', () => {
    report({ kind: 'blocked' });
  });
  db.on('close', () => {
    // Only matters if it was not caused by versionchange (which already reported).
    if (lastProblem == null) report({ kind: 'closed' });
  });
  db.open().catch((err: unknown) => {
    report({ kind: 'open-failed', detail: err instanceof Error ? err.message : String(err) });
  });
}

export type PersistStatus = 'granted' | 'not-granted' | 'unsupported';

/** Ask the browser not to evict this site's data. Returns what the browser answered. */
export async function requestPersistentStorage(): Promise<PersistStatus> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) return 'unsupported';
    if (navigator.storage.persisted && (await navigator.storage.persisted())) return 'granted';
    return (await navigator.storage.persist()) ? 'granted' : 'not-granted';
  } catch {
    return 'unsupported';
  }
}

export async function getStorageEstimate(): Promise<{ usage: number; quota: number } | null> {
  try {
    if (typeof navigator === 'undefined' || !navigator.storage?.estimate) return null;
    const e = await navigator.storage.estimate();
    return { usage: e.usage ?? 0, quota: e.quota ?? 0 };
  } catch {
    return null;
  }
}
