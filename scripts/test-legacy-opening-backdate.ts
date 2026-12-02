// Regression test (independent review): a ledger from the older app has its
// starting balance only as the first day's manual opening (no ledgerSettings row).
// Opening an EARLIER day (e.g. "Previous day") or backdating an entry must NOT lose it.
import 'fake-indexeddb/auto';
import { CashLedgerDB, __setDbForTesting, db, seedReferenceData } from '../src/db/schema';
import { addTransaction, getOrCreateLedgerDay, recalcCascadeFrom } from '../src/lib/ledger';

let passed = 0, failed = 0;
function eq(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { passed++; console.log(`  PASS  ${label}`); }
  else { failed++; console.log(`  FAIL  ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
}
let n = 0;
async function fresh(openingPaisa: number) {
  __setDbForTesting(new CashLedgerDB(`legacy-opening-${++n}-${Math.random()}`));
  await seedReferenceData();
  await db.ledgerDays.put({ date: '2026-11-10', openingBalancePaisa: openingPaisa, cashInPaisa: 0, cashOutPaisa: 0, closingBalancePaisa: openingPaisa, isManualOpening: true, recalculatedAt: 1 });
  await recalcCascadeFrom('2026-11-10');
}

async function main() {
  console.log('Case 1: browse to previous day (legacy ledger, 50,000.00)');
  await fresh(5_000_000);
  eq('no settings row yet', await db.ledgerSettings.count(), 0);
  await getOrCreateLedgerDay('2026-11-09');
  eq('earlier day opening kept', (await db.ledgerDays.get('2026-11-09'))!.openingBalancePaisa, 5_000_000);
  eq('old first day opening kept', (await db.ledgerDays.get('2026-11-10'))!.openingBalancePaisa, 5_000_000);
  eq('setting published', (await db.ledgerSettings.get('opening-balance'))!.openingBalancePaisa, 5_000_000);

  console.log('Case 2: backdated cash-out entry');
  await fresh(5_000_000);
  const cat = (await db.categories.toArray()).find((c) => c.name && c.flowClass === 'expense') ?? (await db.categories.toArray())[0];
  await addTransaction({ date: '2026-11-05', direction: 'cash_out', amountPaisa: 100_000, categoryId: cat.id, expenseHeadId: null, cashInTypeId: null, description: 'x', referenceNumber: null, notes: null, staffId: null, vehicleId: null, institutionId: null } as never);
  eq('11-05 closing = 50,000 - 1,000', (await db.ledgerDays.get('2026-11-05'))!.closingBalancePaisa, 4_900_000);
  eq('11-10 opening follows', (await db.ledgerDays.get('2026-11-10'))!.openingBalancePaisa, 4_900_000);

  console.log('Case 3: zero opening creates no setting; existing setting is not overwritten');
  await fresh(0);
  await getOrCreateLedgerDay('2026-11-09');
  eq('no setting for zero', await db.ledgerSettings.count(), 0);
  await fresh(5_000_000);
  await db.ledgerSettings.put({ id: 'opening-balance', openingBalancePaisa: 7_000_000, updatedAt: 5 });
  await getOrCreateLedgerDay('2026-11-09');
  eq('existing setting untouched', (await db.ledgerSettings.get('opening-balance'))!.openingBalancePaisa, 7_000_000);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}
main();
