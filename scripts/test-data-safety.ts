// P0 data-safety tests: stats, restore comparison rule, rolling safety copies (separate DB),
// automatic copy before Restore, default database name, unsaved-work registry.
import 'fake-indexeddb/auto';
import { CashLedgerDB, DEFAULT_DB_NAME, __setDbForTesting, db, seedReferenceData } from '../src/db/schema';
import { addTransaction } from '../src/lib/ledger';
import { exportBackup, restoreFromBackup, serializeBackup } from '../src/lib/backup';
import { getCurrentStats, restoreNeedsExtraConfirmation, statsFromRows } from '../src/lib/dataStats';
import {
  MAX_SAFETY_COPIES, __setSafetyDbForTesting, createSafetyCopy, getSafetyCopyText, listSafetyCopies, maybeTakeDailySafetyCopy,
} from '../src/lib/safetyCopies';
import { clearUnsavedForTesting, hasUnsavedWork, setUnsaved } from '../src/lib/unsavedWork';

let passed = 0, failed = 0;
function eq(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { passed++; console.log(`  PASS  ${label}`); }
  else { failed++; console.log(`  FAIL  ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function add(date: string, amount: number, direction: 'cash_in' | 'cash_out' = 'cash_out') {
  const cat = (await db.categories.toArray())[0];
  const cin = (await db.cashInTypes.toArray())[0];
  await addTransaction({
    date, direction, amountPaisa: amount,
    categoryId: direction === 'cash_out' ? cat.id : null, expenseHeadId: null,
    cashInTypeId: direction === 'cash_in' ? cin.id : null,
    description: 'x', referenceNumber: null, notes: null, staffId: null, vehicleId: null, institutionId: null,
  } as never);
}

async function main() {
  __setDbForTesting(new CashLedgerDB(`safety-test-${Math.random()}`));
  __setSafetyDbForTesting(`safety-copies-test-${Math.random()}`);
  await seedReferenceData();

  console.log('Database name');
  eq('default name unchanged for the live app', DEFAULT_DB_NAME, 'office-cash-ledger');

  console.log('Stats');
  eq('empty', statsFromRows([]), { entryCount: 0, dayCount: 0, newestDate: null });
  eq('deleted rows ignored', statsFromRows([{ date: '2026-11-01' }, { date: '2026-11-03', deletedAt: 5 }, { date: '2026-11-01' }]), { entryCount: 2, dayCount: 1, newestDate: '2026-11-01' });

  console.log('Restore comparison rule');
  const cur = { entryCount: 100, dayCount: 10, newestDate: '2026-11-20' };
  eq('same data: no extra confirmation', restoreNeedsExtraConfirmation(cur, cur), false);
  eq('more entries, newer: no extra confirmation', restoreNeedsExtraConfirmation(cur, { entryCount: 120, dayCount: 12, newestDate: '2026-11-25' }), false);
  eq('fewer entries: extra confirmation', restoreNeedsExtraConfirmation(cur, { entryCount: 99, dayCount: 10, newestDate: '2026-11-20' }), true);
  eq('older newest date: extra confirmation', restoreNeedsExtraConfirmation(cur, { entryCount: 100, dayCount: 10, newestDate: '2026-11-19' }), true);
  eq('empty backup over data: extra confirmation', restoreNeedsExtraConfirmation(cur, { entryCount: 0, dayCount: 0, newestDate: null }), true);
  eq('empty current, any backup: none', restoreNeedsExtraConfirmation({ entryCount: 0, dayCount: 0, newestDate: null }, cur), false);

  console.log('Safety copies');
  eq('empty ledger: daily copy not taken', await maybeTakeDailySafetyCopy(), false);
  await add('2026-11-10', 10000, 'cash_in');
  await add('2026-11-11', 2500);
  eq('current stats', await getCurrentStats(), { entryCount: 2, dayCount: 2, newestDate: '2026-11-11' });
  eq('daily copy taken when there is data', await maybeTakeDailySafetyCopy(), true);
  eq('not again within 20 hours', await maybeTakeDailySafetyCopy(), false);
  eq('daily again after a day (but unchanged data -> skipped)', await maybeTakeDailySafetyCopy(Date.now() + 25 * 3600_000), false);
  await sleep(5);
  await add('2026-11-12', 700);
  eq('daily again after a day with changed data', await maybeTakeDailySafetyCopy(Date.now() + 25 * 3600_000), true);

  console.log('Rolling: keep only the newest 14');
  for (let i = 0; i < 20; i++) { await sleep(2); await createSafetyCopy('manual'); }
  const list = await listSafetyCopies();
  eq('exactly 14 kept', list.length, MAX_SAFETY_COPIES);
  eq('newest first', list.every((c, i) => i === 0 || list[i - 1].createdAt >= c.createdAt), true);

  console.log('Automatic copy before Restore');
  const before = (await listSafetyCopies()).length;
  const small = await exportBackup();
  small.transactions = small.transactions.slice(0, 1); // a smaller, older-looking backup
  await sleep(3);
  await restoreFromBackup(serializeBackup(small));
  const after = await listSafetyCopies();
  eq('a copy was added (list stays capped at 14)', after.length, Math.min(before + 1, MAX_SAFETY_COPIES));
  const newest = after[0];
  eq('newest copy is the before-restore one with the 3 entries', [newest.reason, newest.entryCount], ['before-restore', 3]);
  eq('ledger now has 1 entry', (await getCurrentStats()).entryCount, 1);

  console.log('Recover from a safety copy');
  const text = await getSafetyCopyText(newest.id!);
  await restoreFromBackup(text!);
  eq('entries are back', (await getCurrentStats()).entryCount, 3);

  console.log('Unsaved-work registry');
  eq('none at start', hasUnsavedWork(), false);
  setUnsaved('fast-entry', true);
  eq('dirty after typing', hasUnsavedWork(), true);
  setUnsaved('fast-entry', false);
  eq('clean after save', hasUnsavedWork(), false);
  clearUnsavedForTesting();

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}
main();
