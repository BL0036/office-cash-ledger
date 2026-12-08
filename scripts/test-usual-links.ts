// Learning the usual Staff / Vehicle / Institution for a description (lib/usualLinks.ts).
import 'fake-indexeddb/auto';
import { CashLedgerDB, __setDbForTesting, db, seedReferenceData } from '../src/db/schema';
import { MIN_USES, computeUsualLinks, learnUsualLinks, type HistoryRow } from '../src/lib/usualLinks';

let passed = 0, failed = 0;
function eq(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { passed++; console.log(`  PASS  ${label}`); }
  else { failed++; console.log(`  FAIL  ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
}
const row = (o: Partial<HistoryRow>): HistoryRow => ({ direction: 'cash_out', description: 'Petrol', date: '2026-11-01', createdAt: 1, ...o });

async function main() {
  eq('minimum uses is 2', MIN_USES, 2);

  console.log('Pure rule');
  eq('one past use is not enough', computeUsualLinks([row({ staffId: 'a' })], 'petrol', 'cash_out'), {});
  eq('two past uses are enough', computeUsualLinks([row({ staffId: 'a' }), row({ staffId: 'a', date: '2026-11-02' })], 'PETROL ', 'cash_out'), { staffId: 'a' });
  eq('most frequent wins', computeUsualLinks([row({ staffId: 'a' }), row({ staffId: 'b' }), row({ staffId: 'b' }), row({ staffId: 'b' }), row({ staffId: 'a' })], 'petrol', 'cash_out'), { staffId: 'b' });
  eq('tie goes to the most recent', computeUsualLinks([
    row({ staffId: 'a', date: '2026-11-01' }), row({ staffId: 'a', date: '2026-11-02' }),
    row({ staffId: 'b', date: '2026-11-03' }), row({ staffId: 'b', date: '2026-11-04' }),
  ], 'petrol', 'cash_out'), { staffId: 'b' });
  eq('each field is learned on its own', computeUsualLinks([
    row({ staffId: 'a', vehicleId: 'v1' }), row({ staffId: 'a', vehicleId: 'v1', institutionId: 'i1' }), row({ institutionId: 'i2' }),
  ], 'petrol', 'cash_out'), { staffId: 'a', vehicleId: 'v1' });
  eq('different description is ignored', computeUsualLinks([row({ description: 'Khaja', staffId: 'a' }), row({ description: 'Khaja', staffId: 'a' })], 'petrol', 'cash_out'), {});
  eq('other direction is ignored', computeUsualLinks([row({ direction: 'cash_in', staffId: 'a' }), row({ direction: 'cash_in', staffId: 'a' })], 'petrol', 'cash_out'), {});
  eq('deleted entries are ignored', computeUsualLinks([row({ staffId: 'a', deletedAt: 5 }), row({ staffId: 'a', deletedAt: 5 }), row({ staffId: 'a' })], 'petrol', 'cash_out'), {});
  eq('too-short text suggests nothing', computeUsualLinks([row({ description: 'p', staffId: 'a' }), row({ description: 'p', staffId: 'a' })], 'p', 'cash_out'), {});

  console.log('From the database');
  __setDbForTesting(new CashLedgerDB(`usual-links-${Math.random()}`));
  await seedReferenceData();
  const base = { direction: 'cash_out' as const, amountPaisa: 100, categoryId: null, expenseHeadId: null, cashInTypeId: null, flowClass: 'expense', referenceNumber: null, notes: null, institutionId: null, createdAt: 1, updatedAt: 1, deletedAt: null };
  await db.transactions.bulkAdd([
    { ...base, id: '1', date: '2026-11-01', description: 'Bike Petrol', staffId: 's1', vehicleId: 'v1' },
    { ...base, id: '2', date: '2026-11-02', description: 'bike petrol', staffId: 's1', vehicleId: 'v1' },
    { ...base, id: '3', date: '2026-11-03', description: 'Bike  Petrol', staffId: 's1', vehicleId: 'v2' },
  ] as never);
  eq('learned from stored entries', await learnUsualLinks('BIKE PETROL', 'cash_out'), { staffId: 's1', vehicleId: 'v1' });
  eq('unknown description: nothing', await learnUsualLinks('something new', 'cash_out'), {});

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}
main();
