// Links between an entry and a person / bike / institution:
//  1. Staff food or petrol attached to a staff member never reduce salary or advance,
//     are listed separately on the Staff page, and the bike gets its petrol.
//  2. Savings & Finance entries linked to an institution show in its totals; entries
//     saved without one can be found and linked afterwards (nothing else changes).
//
// Usage: npx tsx scripts/test-links.ts

import 'fake-indexeddb/auto';
import { db, seedReferenceData } from '../src/db/schema';
import { addTransaction, editTransaction, softDeleteTransaction } from '../src/lib/ledger';
import { addStaff, getAdvanceReferenceIds, getOutstandingAdvance, getSalaryReferenceIds, getStaffOtherEntries } from '../src/lib/staff';
import { addVehicle, getPetrolExpenseHead } from '../src/lib/vehicles';
import { addInstitution } from '../src/lib/institutions';
import { getInstitutionTotals, getStaffSalaryTotals, getStaffTotals, getVehicleTotals } from '../src/lib/aggregation';
import { findFinanceEntriesWithoutInstitution, linkEntryToInstitution } from '../src/lib/institutionLinks';

let passed = 0, failed = 0;
function assertEqual(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { passed++; console.log(`  PASS  ${label} (${JSON.stringify(actual)})`); }
  else { failed++; console.log(`  FAIL  ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
}

const n = new Date();
const today = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
const base = { date: today, cashInTypeId: null, referenceNumber: null, notes: null, linkedAdvanceRecoveryPaisa: null };

async function main() {
  await seedReferenceData();
  const cats = await db.categories.toArray();
  const heads = await db.expenseHeads.toArray();
  const food = cats.find((c) => c.name === 'Food')!;
  const travel = cats.find((c) => c.name === 'Travel & Fuel')!;
  const savings = cats.find((c) => c.name === 'Savings & Financial')!;
  const petrol = heads.find((h) => h.name === 'Petrol')!;
  const deposit = heads.find((h) => h.name === 'Deposit')!;
  const withdrawalType = (await db.cashInTypes.toArray()).find((t) => t.name === 'Financial Withdrawal')!;

  console.log('\n[1] Staff food / petrol never reduce salary or advance');
  const staffId = await addStaff({ name: 'Ram', monthlySalaryPaisa: 20000_00 } as never);
  const sal = (await getSalaryReferenceIds())!, adv = (await getAdvanceReferenceIds())!;
  const bike = await addVehicle({ name: 'BA 1 PA 1234', vehicleType: 'Motorbike', registrationNumber: null });
  const out = { ...base, direction: 'cash_out' as const, institutionId: null };
  await addTransaction({ ...out, amountPaisa: 20000_00, categoryId: sal.staffCategory.id!, expenseHeadId: sal.salaryExpenseHead.id!, staffId, vehicleId: null, description: 'salary' });
  await addTransaction({ ...out, amountPaisa: 5000_00, categoryId: adv.staffCategory.id!, expenseHeadId: adv.advanceExpenseHead.id!, staffId, vehicleId: null, description: 'advance' });
  const salaryBefore = (await getStaffSalaryTotals(staffId, sal.salaryExpenseHead.id!)).currentMonthPaisa;
  const outstandingBefore = (await getOutstandingAdvance(staffId)).outstandingPaisa;
  await addTransaction({ ...out, amountPaisa: 150_00, categoryId: food.id!, expenseHeadId: null, staffId, vehicleId: null, description: 'staff food' });
  await addTransaction({ ...out, amountPaisa: 150_00, categoryId: travel.id!, expenseHeadId: petrol.id!, staffId, vehicleId: bike, description: 'petrol used by staff' });
  assertEqual('salary paid this month is still exactly the salary (20,000)', [salaryBefore, (await getStaffSalaryTotals(staffId, sal.salaryExpenseHead.id!)).currentMonthPaisa], [20000_00, 20000_00]);
  assertEqual('outstanding advance is unchanged (5,000)', [outstandingBefore, (await getOutstandingAdvance(staffId)).outstandingPaisa], [5000_00, 5000_00]);
  const petrolHead = await getPetrolExpenseHead();
  const vt = await getVehicleTotals(bike, petrolHead!.id!);
  assertEqual('the bike gets the 150 (overall and petrol)', [vt.overall.currentMonthPaisa, vt.petrol.currentMonthPaisa], [150_00, 150_00]);
  const other = await getStaffOtherEntries(staffId);
  assertEqual('"other expenses linked to this staff" lists only food and petrol', other.entries.map((t) => t.description).sort(), ['petrol used by staff', 'staff food']);
  assertEqual('...totalling 300, with salary and advance left out', other.totalPaisa, 300_00);
  assertEqual('the old all-entries total still counts everything (unchanged function)', (await getStaffTotals(staffId)).currentMonthPaisa, 25300_00);
  // a same-named copy of the Salary head (left over from syncing) is still treated as salary
  await db.expenseHeads.add({ ...sal.salaryExpenseHead, id: 'copy-salary', updatedAt: Date.now() });
  await addTransaction({ ...out, amountPaisa: 100_00, categoryId: sal.staffCategory.id!, expenseHeadId: 'copy-salary', staffId, vehicleId: null, description: 'salary via copy' });
  assertEqual('a salary entry on a duplicate Salary head is not listed as an "other expense"', (await getStaffOtherEntries(staffId)).entries.some((t) => t.description === 'salary via copy'), false);
  assertEqual('...and counts as salary paid', (await getStaffSalaryTotals(staffId, sal.salaryExpenseHead.id!)).currentMonthPaisa, 20100_00);

  console.log('\n[2] Savings & Finance entries linked to an institution');
  const bankA = await addInstitution({ name: 'Nabil Bank', aliases: [] } as never);
  const bankB = await addInstitution({ name: 'Sana Kisan Coop', aliases: [] } as never);
  await addTransaction({ ...out, amountPaisa: 5000_00, categoryId: savings.id!, expenseHeadId: deposit.id!, staffId: null, vehicleId: null, institutionId: bankA, description: 'deposit Nabil' });
  await addTransaction({ ...base, direction: 'cash_in', amountPaisa: 1000_00, categoryId: null, expenseHeadId: null, cashInTypeId: withdrawalType.id!, staffId: null, vehicleId: null, institutionId: bankA, description: 'withdrawal Nabil' });
  const tA = await getInstitutionTotals(bankA);
  assertEqual('Nabil: deposits 5,000, withdrawals 1,000, net 4,000', [tA.deposits.currentMonthPaisa, tA.withdrawals.currentMonthPaisa, tA.net.currentMonthPaisa], [5000_00, 1000_00, 4000_00]);
  assertEqual('the other institution is untouched', (await getInstitutionTotals(bankB)).deposits.lifetimePaisa, 0);

  console.log('\n[3] Entries saved without an institution can be found and linked');
  const lostOut = await addTransaction({ ...out, amountPaisa: 700_00, categoryId: savings.id!, expenseHeadId: null, staffId: null, vehicleId: null, institutionId: null, description: 'old deposit, no bank' });
  const lostIn = await addTransaction({ ...base, direction: 'cash_in', amountPaisa: 200_00, categoryId: null, expenseHeadId: null, cashInTypeId: withdrawalType.id!, staffId: null, vehicleId: null, institutionId: null, description: 'old withdrawal, no bank' });
  const deleted = await addTransaction({ ...out, amountPaisa: 50_00, categoryId: savings.id!, expenseHeadId: null, staffId: null, vehicleId: null, institutionId: null, description: 'deleted one' });
  await softDeleteTransaction(deleted);
  await addTransaction({ ...out, amountPaisa: 60_00, categoryId: food.id!, expenseHeadId: null, staffId: null, vehicleId: null, institutionId: null, description: 'lunch (not finance)' });
  const found = await findFinanceEntriesWithoutInstitution();
  assertEqual('finds exactly the two unlinked finance entries (not deleted, not other categories)', found.map((f) => f.description).sort(), ['old deposit, no bank', 'old withdrawal, no bank']);
  const dayBefore = await db.ledgerDays.get(today);
  assertEqual('linking the deposit works', await linkEntryToInstitution(lostOut, bankB), true);
  assertEqual('linking the withdrawal works', await linkEntryToInstitution(lostIn, bankB), true);
  const t2 = await getInstitutionTotals(bankB);
  assertEqual('Sana Kisan now shows deposit 700 and withdrawal 200', [t2.deposits.currentMonthPaisa, t2.withdrawals.currentMonthPaisa], [700_00, 200_00]);
  const dayAfter = await db.ledgerDays.get(today);
  assertEqual('balances are unchanged by linking', [dayAfter!.closingBalancePaisa, dayAfter!.cashOutPaisa, dayAfter!.cashInPaisa], [dayBefore!.closingBalancePaisa, dayBefore!.cashOutPaisa, dayBefore!.cashInPaisa]);
  assertEqual('an already-linked entry is never re-linked or moved', await linkEntryToInstitution(lostOut, bankA), false);
  assertEqual('...it stays with the first institution chosen', (await db.transactions.get(lostOut))!.institutionId, bankB);
  assertEqual('nothing is left to link', (await findFinanceEntriesWithoutInstitution()).length, 0);
  assertEqual('an unknown institution id changes nothing', await linkEntryToInstitution(deleted, 'nope'), false);
  await editTransaction(lostOut, { institutionId: bankA });
  assertEqual('the normal edit path can also change the institution', (await db.transactions.get(lostOut))!.institutionId, bankA);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
