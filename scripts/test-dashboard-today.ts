// Dashboard "today" numbers when today's ledger-day row does not exist yet (first open of the day).
import 'fake-indexeddb/auto';
import { CashLedgerDB, __setDbForTesting, db, seedReferenceData } from '../src/db/schema';
import { addTransaction, recalcCascadeFrom } from '../src/lib/ledger';
import { getDashboardData } from '../src/lib/reports';

let passed = 0, failed = 0;
function eq(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { passed++; console.log(`  PASS  ${label}`); }
  else { failed++; console.log(`  FAIL  ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
}
async function main() {
  __setDbForTesting(new CashLedgerDB(`dash-today-${Math.random()}`));
  await seedReferenceData();
  const cin = (await db.cashInTypes.toArray())[0];
  await db.ledgerDays.put({ date: '2026-12-01', openingBalancePaisa: 1_000_000, cashInPaisa: 0, cashOutPaisa: 0, closingBalancePaisa: 1_000_000, isManualOpening: true, recalculatedAt: 1 });
  await recalcCascadeFrom('2026-12-01');
  await addTransaction({ date: '2026-12-02', direction: 'cash_in', amountPaisa: 500_000, cashInTypeId: cin.id, categoryId: null, expenseHeadId: null, description: 'x', referenceNumber: null, notes: null, staffId: null, vehicleId: null, institutionId: null } as never);
  const now = new Date('2026-12-09T10:00:00'); // a later day: no ledger-day row exists for it yet
  eq('no row for today yet', await db.ledgerDays.get('2026-12-09'), undefined);
  const d = await getDashboardData(now);
  eq('opening = last closing (was 0 before the fix)', d.today.openingCashPaisa, 1_500_000);
  eq('closing = last closing', d.today.closingCashPaisa, 1_500_000);
  eq('cash in today is 0', d.today.cashInPaisa, 0);
  eq('no "missing opening" scare', [d.alerts.missingOpeningBalance, d.today.hasLedgerDay], [false, true]);
  eq('the read did not write a row', await db.ledgerDays.get('2026-12-09'), undefined);
  console.log('Row exists: unchanged behaviour');
  await db.ledgerDays.put({ date: '2026-12-09', openingBalancePaisa: 1_500_000, cashInPaisa: 100, cashOutPaisa: 0, closingBalancePaisa: 1_500_100, isManualOpening: false, recalculatedAt: 2 });
  const e = await getDashboardData(now);
  eq('uses the stored row', [e.today.openingCashPaisa, e.today.cashInPaisa, e.today.closingCashPaisa], [1_500_000, 100, 1_500_100]);
  console.log('Empty database');
  __setDbForTesting(new CashLedgerDB(`dash-empty-${Math.random()}`));
  await seedReferenceData();
  const f = await getDashboardData(now);
  eq('empty ledger: zeros and the "set opening" hint', [f.today.openingCashPaisa, f.alerts.missingOpeningBalance, f.today.hasLedgerDay], [0, true, false]);
  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}
main();
