import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  where,
  writeBatch,
  type Firestore,
} from 'firebase/firestore';
import { db } from '../db/schema';
import { createSafetyCopy } from './safetyCopies';
import { ensureOpeningBalanceSetting, OPENING_BALANCE_SETTING_ID, recalcCascadeFrom } from './ledger';
import { ensureSignedIn, getSyncFirestore } from './firebaseClient';
import { getSyncConfig, updateLastSyncedAt } from './syncConfig';

// Phase 10b Part B: the 8 entity tables synced via
// syncGroups/{syncCode}/{table}/{id}. `ledgerDays` is deliberately
// excluded — it's a derived cache (see db/schema.ts, lib/ledger.ts), never
// a synced source of truth. Every other table this app has is included.
// Phase 2: `staffVehicles` (the new many-to-many join table) added,
// following this exact same generic pattern — no special-cased sync
// strategy for it.
export const SYNC_TABLES = [
  'transactions',
  'categories',
  'expenseHeads',
  'cashInTypes',
  'staff',
  'vehicles',
  'financialInstitutions',
  'budgets',
  'staffVehicles',
  'ledgerSettings', // the synced starting (opening) balance - see LedgerSetting in types.ts
  'reportSettings', // report settings (audit-schedule mapping) - see ReportSetting in types.ts
] as const;

export type SyncTableName = (typeof SYNC_TABLES)[number];

// Generic shape sync only needs to know about — the real domain types
// (Transaction, Category, ...) all satisfy this. Firestore, not Dexie,
// enforces nothing else here (Part B: no server-side schema).
interface SyncableRow {
  id: string;
  updatedAt: number;
  [key: string]: unknown;
}

export interface SyncSummary {
  pushedCounts: Record<SyncTableName, number>;
  pulledCounts: Record<SyncTableName, number>;
  /** Rows pulled from Firestore that overwrote a local row (last-write-wins actually fired), vs. ones that were simply new locally. Informational only. */
  overwrittenCounts: Record<SyncTableName, number>;
  /**
   * Rows that were NOT uploaded because a single record was too large for
   * Firestore (about 1 MB each; a Base64 photo in a staff record is the usual
   * cause). Such a row used to make the whole upload fail, which also stopped
   * this device from downloading anything. Now it is skipped, listed here, and
   * everything else syncs. It stays on this device and is retried the next
   * time that record is edited.
   */
  skipped: SkippedRow[];
  /** True when this sync re-read the whole 30-day look-back window; false for a light "since last sync" pass. */
  deepLookBack?: boolean;
  syncedAt: number;
}

export interface SkippedRow {
  table: SyncTableName;
  id: string;
  approxBytes: number;
}

/**
 * How far BEFORE this device's last sync the download still looks.
 *
 * A row carries the time it was EDITED (updatedAt), not the time it reached
 * the cloud. If another device was offline when it edited a row and uploads it
 * later, that row can be older than this device's last sync - and the old
 * "only rows newer than my last sync" query skipped it FOREVER (found by the
 * two-device offline test: an opening balance changed offline on the mobile
 * never reached the PC). Looking back this far catches late uploads. Re-reading
 * a row this device already has is harmless: last-write-wins ignores it unless
 * it is strictly newer. A device that stays offline longer than this should
 * leave and rejoin the group once (that always does a full download).
 */
export const PULL_OVERLAP_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

/** The `updatedAt` lower bound of the download query, or null for "everything". */
export function pullFloor(sinceMs: number | null, deepLookBack: boolean = true): number | null {
  if (sinceMs == null) return null;
  return deepLookBack ? sinceMs - PULL_OVERLAP_MS : sinceMs;
}

/** Firestore rejects a document over 1 MiB (1,048,576 bytes); stay safely under it. */
const MAX_ROW_BYTES = 900_000;

function approxRowBytes(row: unknown): number {
  return new TextEncoder().encode(JSON.stringify(row)).length;
}

/** Split rows into those safe to upload and those too large for Firestore. Pure; exported for tests. */
export function partitionOversizedRows<T extends { id: string }>(
  table: SyncTableName,
  rows: T[],
): { ok: T[]; skipped: SkippedRow[] } {
  const ok: T[] = [];
  const skipped: SkippedRow[] = [];
  for (const row of rows) {
    const bytes = approxRowBytes(row);
    if (bytes > MAX_ROW_BYTES) skipped.push({ table, id: row.id, approxBytes: bytes });
    else ok.push(row);
  }
  return { ok, skipped };
}

function emptyCounts(): Record<SyncTableName, number> {
  const counts = {} as Record<SyncTableName, number>;
  for (const t of SYNC_TABLES) counts[t] = 0;
  return counts;
}

function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

// Firestore's writeBatch caps at 500 operations; stay comfortably under.
const BATCH_SIZE = 450;

/**
 * Part C — push every row in `table` changed after `sinceMs` and at-or-
 * before `cutoff` to `syncGroups/{syncCode}/{table}/{id}`, keyed by the
 * row's own UUID via `.set()`. `.set()` on a fixed id is what makes this
 * idempotent (Part C): calling it twice with the same data writes the
 * same document twice, never duplicating anything. Network-only — touches
 * no local (Dexie) state.
 *
 * v1.0 sync hardening: bounded by `cutoff` (not just `sinceMs` with no
 * upper bound) — see syncNow()'s docstring for why an unbounded query
 * here was the actual bug. `cutoff` is captured once, at the very start
 * of syncNow(), before this function (or anything else in the network
 * phase) ever runs.
 */
async function pushTable(
  firestore: Firestore,
  syncCode: string,
  table: SyncTableName,
  sinceMs: number | null,
  cutoff: number,
  skipped: SkippedRow[],
): Promise<number> {
  const dexieTable = db.table<SyncableRow, string>(table);
  const allRows: SyncableRow[] =
    sinceMs == null
      ? await dexieTable.where('updatedAt').belowOrEqual(cutoff).toArray()
      : await dexieTable.where('updatedAt').between(sinceMs, cutoff, false, true).toArray();

  // One oversized record must not abort the whole upload (and with it the
  // download that follows) - skip it, report it, sync everything else.
  const partitioned = partitionOversizedRows(table, allRows);
  const rows = partitioned.ok;
  skipped.push(...partitioned.skipped);

  for (const rowsChunk of chunk(rows, BATCH_SIZE)) {
    const batch = writeBatch(firestore);
    for (const row of rowsChunk) {
      const ref = doc(firestore, 'syncGroups', syncCode, table, row.id);
      batch.set(ref, row);
    }
    await batch.commit();
  }
  return rows.length;
}

export interface PulledTable {
  table: SyncTableName;
  /** Remote rows to insert (no local row with that id existed) or overwrite (remote.updatedAt > local.updatedAt) — everything else is left alone. */
  toApply: SyncableRow[];
  overwrittenCount: number;
  totalFetched: number;
}

/**
 * Part D — fetch every row in `table` changed after `sinceMs` and
 * at-or-before `cutoff` from Firestore, and decide (without writing
 * anything locally yet) which ones should be applied: new locally, or a
 * newer remote value than what's stored locally (last-write-wins by
 * updatedAt). A row whose LOCAL value is newer or equal is intentionally
 * left out of `toApply` — it'll be pushed by this same sync pass's
 * pushTable() call instead (Part D). Network-only (plus local READS to
 * compare) — no local WRITE happens here; see syncNow() for why that
 * separation matters for atomicity.
 *
 * v1.0 sync hardening: bounded above by `cutoff` for the same reason as
 * pushTable() — a remote row written by another device mid-sync, after
 * this query already ran, must remain eligible for the *next* sync
 * rather than being silently skipped forever because lastSyncedAt moved
 * past it without ever having actually fetched it.
 */
async function pullTable(
  firestore: Firestore,
  syncCode: string,
  table: SyncTableName,
  sinceMs: number | null,
  cutoff: number,
  deepLookBack: boolean = true,
): Promise<PulledTable> {
  const colRef = collection(firestore, 'syncGroups', syncCode, table);
  // A light pass reads only rows changed since the last sync; the deep pass also
  // re-reads the 30-day look-back (to catch late uploads from an offline device).
  const floor = pullFloor(sinceMs, deepLookBack);
  const q =
    floor == null
      ? query(colRef, where('updatedAt', '<=', cutoff))
      : query(colRef, where('updatedAt', '>', floor), where('updatedAt', '<=', cutoff));
  const snapshot = await getDocs(q);

  const remoteRows = snapshot.docs.map((d) => d.data() as SyncableRow);
  const decided = await decideRowsToApply(table, remoteRows);
  // Report the same number as before for ordinary syncs: rows from the normal
  // window, plus any older ones that really changed this device (late uploads).
  // Older rows that were only re-read and ignored are not counted.
  const applied = new Set(decided.toApply.map((r) => r.id));
  const totalFetched = remoteRows.filter(
    (r) => sinceMs == null || r.updatedAt > sinceMs || applied.has(r.id),
  ).length;
  return { table, toApply: decided.toApply, overwrittenCount: decided.overwrittenCount, totalFetched };
}

/**
 * The last-write-wins decision, split out of pullTable so it can be tested
 * without Firestore: a remote row is applied if no local row has that id, or
 * if it is strictly newer (updatedAt) than the local one. A local row that is
 * newer or equal is left alone - the push half of the same sync sends it.
 */
export async function decideRowsToApply(
  table: SyncTableName,
  remoteRows: SyncableRow[],
): Promise<{ toApply: SyncableRow[]; overwrittenCount: number }> {
  const dexieTable = db.table<SyncableRow, string>(table);
  const toApply: SyncableRow[] = [];
  let overwrittenCount = 0;
  for (const remote of remoteRows) {
    const local = await dexieTable.get(remote.id);
    if (!local) {
      toApply.push(remote);
    } else if (remote.updatedAt > local.updatedAt) {
      toApply.push(remote);
      overwrittenCount++;
    }
  }
  return { toApply, overwrittenCount };
}

/**
 * Part D: after all pulled rows are applied, rebuild every affected
 * LedgerDay by re-running recalcCascadeFrom from the EARLIEST date among
 * any transaction inserted or changed this sync pass — never trust a
 * remote device's cached balance, same principle as Phase 9's restore
 * logic (see lib/backup.ts). Both a transaction's new date and (on an
 * edit-in-place from another device) its old local date are included,
 * since both days' totals may have changed.
 */
function collectAffectedDates(
  transactionsToApply: SyncableRow[],
  localTransactionsBeforeApply: Map<string, SyncableRow>,
): string[] {
  const dates = new Set<string>();
  for (const row of transactionsToApply) {
    if (typeof row.date === 'string') dates.add(row.date);
    const priorLocal = localTransactionsBeforeApply.get(row.id);
    if (priorLocal && typeof priorLocal.date === 'string') dates.add(priorLocal.date);
  }
  return Array.from(dates).sort();
}

/**
 * Part C + D — "Sync Now": push every locally-changed row, pull every
 * remotely-changed row, resolve conflicts last-write-wins by updatedAt,
 * and rebuild LedgerDays from the transactions that actually changed.
 *
 * ATOMICITY (Part D, Test Case 9): all network work (push AND the pull
 * fetch/compare) happens FIRST, before any local Dexie write. Only once
 * every push batch has committed and every pull query has resolved does
 * this function touch local data at all — and it does so in a single
 * Dexie transaction (pulled rows + the LedgerDay recalculation +
 * lastSyncedAt), which Dexie atomically commits or rolls back as one
 * unit. So: if push OR pull fails for any reason (network error,
 * Firestore unavailable), execution never reaches the local transaction
 * at all — local data and lastSyncedAt are left byte-for-byte unchanged,
 * and the thrown error is the one piece of new information the caller
 * gets. Because push is idempotent (`.set()` by stable UUID) and
 * lastSyncedAt is only advanced on full success, simply calling syncNow()
 * again after a failure is always safe and correct — it re-pushes
 * whatever already-succeeded-remotely rows again (a harmless no-op
 * overwrite) and retries whatever didn't.
 *
 * CONCURRENCY CUTOFF (v1.0 sync hardening): `cutoff` is captured once,
 * synchronously, as this function's very first statement — before
 * ensureSignedIn(), before any push, before any pull. Every push/pull
 * query this sync pass runs is bounded to rows with `sinceMs < updatedAt
 * <= cutoff`, and lastSyncedAt is set to `cutoff` itself, never to
 * Date.now() read again later. This matters because a sync pass takes
 * real time (multiple sequential network round trips across 8 tables,
 * twice each) — during that window the person using the app can keep
 * entering transactions with Fast Entry exactly as normal; nothing about
 * Sync Now blocks or pauses that.
 *
 * Previously, lastSyncedAt was set from Date.now() read AFTER all network
 * work finished, and push/pull queries were unbounded above (just
 * `updatedAt > sinceMs`, whatever that matched at the instant the query
 * ran). A row created mid-sync — after its table's query had already run,
 * but before the sync finished — was silently excluded from that sync's
 * push, and then the *next* sync's sinceMs (the stale end-of-sync
 * Date.now()) was already past that row's updatedAt, so it was excluded
 * from every future sync too: silent, permanent data loss from Cloud
 * Sync specifically (the row was never at risk locally). Capturing the
 * cutoff up front and never advancing lastSyncedAt past it fixes this: a
 * row created mid-sync always has `updatedAt > cutoff`, so this pass
 * correctly leaves it alone, and the next sync's sinceMs (this cutoff)
 * is still before it, so it's picked up next time without fail.
 */
// Phase 11 Part E bug fix: the Firestore Web SDK does not reliably reject
// its promises when the device is offline — by default it just keeps
// retrying its underlying stream with backoff, which means an unguarded
// getDocs()/batch.commit() call can hang indefinitely instead of failing.
// That's exactly the "hangs instead of showing a clear offline state"
// failure Part E's manual QA checklist calls out. Two guards below fix
// it: an upfront navigator.onLine check (fails instantly for the common
// case), and a hard timeout wrapped around the whole network phase
// (catches the remaining cases — flaky connections, captive portals, DNS
// that hangs rather than errors — where navigator.onLine can't be
// trusted).
const NETWORK_PHASE_TIMEOUT_MS = 20_000;
// Sign-in, upload and download each get their OWN budget (they used to share a single
// 20 s for sign-in + every upload + one download query per table, one after another,
// which a normal phone connection could exceed - "Couldn't reach Cloud Sync (timed out)").
const SIGN_IN_TIMEOUT_MS = 25_000;
const UPLOAD_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 60_000;

/** A sync that is about to change this many rows or more first takes a safety copy. */
export const LARGE_SYNC_APPLY_ROWS = 50;

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

const OFFLINE_ERROR_MESSAGE =
  "No internet connection — Cloud Sync is unavailable right now. Your data is safe locally; press Sync Now again once you're back online.";
const TIMEOUT_ERROR_MESSAGE =
  "Couldn't reach Cloud Sync (timed out) — check your connection. Your data is safe locally; press Sync Now again once you're back online.";
/** Same message, saying WHICH step was too slow (helps tell a blocked connection from a slow one). */
const timeoutMessageFor = (step: 'signing in' | 'uploading' | 'downloading') =>
  TIMEOUT_ERROR_MESSAGE.replace('(timed out)', `(timed out while ${step})`);

export interface SyncNowOptions {
  /**
   * true  = re-read the whole 30-day look-back (the default: manual "Sync Now").
   * false = light pass, only rows changed since the last sync (used by most automatic
   *         syncs, to keep Firestore reads low; the scheduler runs a deep one about every 6 hours).
   */
  deepLookBack?: boolean;
}

// One sync at a time, whoever asks (the Sync Now button or the automatic scheduler):
// a second call waits for the first to finish instead of running beside it.
let syncChain: Promise<unknown> = Promise.resolve();
export function syncNow(options: SyncNowOptions = {}): Promise<SyncSummary> {
  const run = syncChain.then(() => runSyncOnce(options));
  syncChain = run.catch(() => undefined);
  return run;
}

async function runSyncOnce(options: SyncNowOptions): Promise<SyncSummary> {
  const deepLookBack = options.deepLookBack !== false;
  // Captured first, before anything else — see the CONCURRENCY CUTOFF
  // note above.
  const cutoff = Date.now();

  const config = await getSyncConfig();
  if (!config) {
    throw new Error('No sync code configured. Set one up in Cloud Sync settings first.');
  }

  // Fails instantly for the common case instead of ever touching the
  // network. `navigator` doesn't exist under scripts/test-sync.ts's plain
  // Node/tsx environment, so this is guarded the same way — it simply
  // doesn't apply there, same as it wouldn't in any non-browser context.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    throw new Error(OFFLINE_ERROR_MESSAGE);
  }

  const firestore = getSyncFirestore();
  const sinceMs = config.lastSyncedAt;

  const pushedCounts = emptyCounts();
  const pulledCounts = emptyCounts();
  const overwrittenCounts = emptyCounts();
  const skipped: SkippedRow[] = [];

  // A device that still holds a starting balance only in its local day rows
  // (set before this version) publishes it now, once, so it can reach the
  // other devices - but ONLY if the cloud has no starting balance yet. If one
  // device already published its value, a later device adopts that value
  // during the pull below instead of overwriting it with its own (the first
  // publisher wins). A zero starting balance is never published at all.
  // The check is only needed while THIS device has no starting-balance setting yet
  // (ensureOpeningBalanceSetting does nothing otherwise), so it is skipped - saving a
  // network read on every sync - once the setting exists locally.
  if (!(await db.ledgerSettings.get(OPENING_BALANCE_SETTING_ID))) {
    const cloudHasOpeningBalance = await withTimeout(
      (async () => {
        await ensureSignedIn();
        const snap = await getDoc(doc(firestore, 'syncGroups', config.syncCode, 'ledgerSettings', OPENING_BALANCE_SETTING_ID));
        return snap.exists();
      })(),
      NETWORK_PHASE_TIMEOUT_MS,
      TIMEOUT_ERROR_MESSAGE,
    );
    if (!cloudHasOpeningBalance) await ensureOpeningBalanceSetting(cutoff);
  }

  // --- Network phase: sign in, push, then pull-and-decide. No local
  // writes happen anywhere in here — see the ATOMICITY note on this
  // function's docstring below. Wrapped in a single timeout so a hung
  // connection surfaces as a clear, prompt error instead of an
  // indefinitely "syncing…" UI.
  await withTimeout(ensureSignedIn(), SIGN_IN_TIMEOUT_MS, timeoutMessageFor('signing in'));
  await withTimeout(
    (async () => {
      for (const table of SYNC_TABLES) {
        pushedCounts[table] = await pushTable(firestore, config.syncCode, table, sinceMs, cutoff, skipped);
      }
    })(),
    UPLOAD_TIMEOUT_MS,
    timeoutMessageFor('uploading'),
  );
  // Download: one query per table. They only READ, so they run AT THE SAME TIME (before:
  // one after another, each waiting for the previous round trip). Results keep the
  // SYNC_TABLES order, and nothing is written locally until all of them have arrived.
  const pulledByTable: PulledTable[] = await withTimeout(
    Promise.all(
      SYNC_TABLES.map(async (table) => {
        const result = await pullTable(firestore, config.syncCode, table, sinceMs, cutoff, deepLookBack);
        pulledCounts[table] = result.totalFetched;
        overwrittenCounts[table] = result.overwrittenCount;
        return result;
      }),
    ),
    DOWNLOAD_TIMEOUT_MS,
    timeoutMessageFor('downloading'),
  );

  // --- Local phase: apply everything in one atomic Dexie transaction. ---
  const syncedAt = cutoff;
  // A big download changes a lot at once: keep a copy of what this device has
  // right now first (separate database; never blocks or fails the sync).
  const rowsToApply = pulledByTable.reduce((n, p) => n + p.toApply.length, 0);
  if (rowsToApply >= LARGE_SYNC_APPLY_ROWS) await createSafetyCopy('before-sync');
  await applyPulledTables(pulledByTable, syncedAt);

  return { pushedCounts, pulledCounts, overwrittenCounts, skipped, syncedAt, deepLookBack };
}

/**
 * The local half of a sync: write every pulled row and rebuild the affected
 * ledger days, all in ONE atomic Dexie transaction (all-or-nothing), then
 * record lastSyncedAt. Split out of syncNow unchanged so it can be tested
 * without Firestore.
 */
export async function applyPulledTables(pulledByTable: PulledTable[], syncedAt: number): Promise<void> {
  await db.transaction(
    'rw',
    [
      db.transactions,
      db.ledgerDays,
      db.categories,
      db.expenseHeads,
      db.cashInTypes,
      db.staff,
      db.vehicles,
      db.financialInstitutions,
      db.budgets,
      db.staffVehicles,
      db.ledgerSettings,
      db.reportSettings,
      db.syncConfig,
    ],
    async () => {
      // Snapshot local transactions BEFORE applying pulled changes, so
      // collectAffectedDates can see an edited transaction's OLD date
      // too (Part D: both the day it moved from and the day it moved to
      // need their totals rebuilt).
      const priorLocalTransactions = new Map<string, SyncableRow>();
      const pulledTransactions = pulledByTable.find((p) => p.table === 'transactions');
      if (pulledTransactions && pulledTransactions.toApply.length > 0) {
        for (const row of pulledTransactions.toApply) {
          const existing = await db.transactions.get(row.id);
          if (existing) priorLocalTransactions.set(row.id, existing as unknown as SyncableRow);
        }
      }

      for (const pulled of pulledByTable) {
        if (pulled.toApply.length === 0) continue;
        const dexieTable = db.table<SyncableRow, string>(pulled.table);
        await dexieTable.bulkPut(pulled.toApply);
      }

      // A new starting balance arrived from another device: every day's
      // opening/closing depends on it, so rebuild the whole chain from the
      // first day. (Only the settings row is applied above; closing balances
      // are never synced, always recalculated here from transactions.)
      const pulledSettings = pulledByTable.find((p) => p.table === 'ledgerSettings');
      if (pulledSettings && pulledSettings.toApply.length > 0) {
        const firstDay = await db.ledgerDays.orderBy('date').first();
        if (firstDay) await recalcCascadeFrom(firstDay.date);
      }

      const affectedDates = pulledTransactions
        ? collectAffectedDates(pulledTransactions.toApply, priorLocalTransactions)
        : [];
      if (affectedDates.length > 0) {
        const earliest = affectedDates[0];
        await recalcCascadeFrom(earliest);
      }

      // Only reached on full success — see ATOMICITY note above.
      const currentConfig = await getSyncConfigInTx();
      if (currentConfig) {
        await db.syncConfig.put({ ...currentConfig, lastSyncedAt: syncedAt });
      }
    },
  );
}

// Reads syncConfig from WITHIN the active db.transaction() above — going
// through getSyncConfig() (syncConfig.ts) would also work since Dexie
// table calls made during an active transaction automatically join it,
// but this local helper keeps that fact explicit at the call site rather
// than relying on syncConfig.ts's caller-agnostic implementation.
async function getSyncConfigInTx() {
  return db.syncConfig.get('singleton');
}

export { updateLastSyncedAt };
