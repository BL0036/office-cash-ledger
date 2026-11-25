// Same-name duplicates (left over from devices that each created their own
// built-ins) and Petrol-with-a-bike.
//
//  1. Totals count EVERY same-named copy of a head (advance, petrol report).
//  2. The duplicate report is read-only and accurate; the clean-up switches OFF
//     only unused copies and never touches a copy that has entries.
//  3. Adding a same-named category / head / cash-in type is refused everywhere.
//  4. Petrol with a bike: the pre-selection rule and the opt-in fix-up.
//
// Usage: npx tsx scripts/test-duplicates-petrol.ts

import 'fake-indexeddb/auto';
import { db, seedReferenceData } from '../src/db/schema';
import { addTransaction } from '../src/lib/ledger';
import { addStaff, getAdvanceReferenceIds, getOutstandingAdvance } from '../src/lib/staff';
import { addVehicle } from '../src/lib/vehicles';
import { getPetrolTableData } from '../src/lib/reports';
import { addCashInType, addCategory, addExpenseHead } from '../src/lib/referenceData';
import { findDuplicateGroups, hideUnusedDuplicates, planUnusedDuplicateHiding } from '../src/lib/duplicates';
import { findFuelEntriesWithoutHead, setFuelEntriesToPetrol, shouldPreselectPetrol } from '../src/lib/petrol';
import { expandExpenseHeadIds, normalizeName } from '../src/lib/aliases';

let passed = 0, failed = 0;
function assertEqual(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { passed++; console.log(`  PASS  ${label} (${JSON.stringify(actual)})`); }
  else { failed++; console.log(`  FAIL  ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
}
async function throwsMessage(fn: () => Promise<unknown>): Promise<string> {
  try { await fn(); return ''; } catch (e) { return (e as Error).message; }
}

const today = (() => { const n = new Date(); return `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`; })();
const baseTx = { direction: 'cash_out' as const, cashInTypeId: null, staffId: null, vehicleId: null, institutionId: null, referenceNumber: null, notes: null, linkedAdvanceRecoveryPaisa: null, description: 't' };

async function main() {
  await seedReferenceData();
  const staffCat = (await db.categories.toArray()).find((c) => c.name === 'Staff')!;
  const advHead = (await db.expenseHeads.toArray()).find((h) => h.name === 'Advance' && h.categoryId === staffCat.id)!;
  const travel = (await db.categories.toArray()).find((c) => c.name === 'Travel & Fuel')!;
  const petrol = (await db.expenseHeads.toArray()).find((h) => h.name === 'Petrol')!;

  // What a second device's own built-ins look like after Cloud Sync: same names, other ids.
  const staffCopy = { ...staffCat, id: 'copy-staff', updatedAt: Date.now() }; await db.categories.add(staffCopy);
  const advCopy = { ...advHead, id: 'copy-advance', categoryId: 'copy-staff', updatedAt: Date.now() }; await db.expenseHeads.add(advCopy);
  const petrolCopy = { ...petrol, id: 'copy-petrol', updatedAt: Date.now() }; await db.expenseHeads.add(petrolCopy);

  console.log('\n[1] Totals count every same-named copy');
  assertEqual('the two Advance heads are recognised as the same head',
    (await expandExpenseHeadIds([advHead.id!])).sort(), [advHead.id!, 'copy-advance'].sort());
  assertEqual('...in either direction',
    (await expandExpenseHeadIds(['copy-advance'])).sort(), [advHead.id!, 'copy-advance'].sort());
  assertEqual('a head with a different name is NOT swept in',
    (await expandExpenseHeadIds([petrol.id!])).includes(advHead.id!), false);
  const staffId = await addStaff({ name: 'Test Staff', monthlySalaryPaisa: 20000_00 } as never);
  const refs = await getAdvanceReferenceIds();
  const advance = (headId: string, categoryId: string, p: number) =>
    addTransaction({ ...baseTx, date: today, amountPaisa: p, categoryId, expenseHeadId: headId, staffId, description: 'advance' });
  await advance(refs!.advanceExpenseHead.id!, refs!.staffCategory.id!, 1000_00); // given on one device
  await advance('copy-advance', 'copy-staff', 500_00);                            // given on the other device
  assertEqual('outstanding advance counts BOTH (was 500 before the fix)', (await getOutstandingAdvance(staffId)).advancesGivenPaisa, 1500_00);

  console.log('\n[2] Petrol per bike: S1/S2/S3 from the audit');
  const bike = await addVehicle({ name: 'BA 1 PA 1234', vehicleType: 'Motorbike', registrationNumber: null });
  const fuel = (headId: string | null, p: number) =>
    addTransaction({ ...baseTx, date: today, amountPaisa: p, categoryId: travel.id!, expenseHeadId: headId, vehicleId: bike, description: 'Petrol' });
  await fuel(petrol.id!, 500_00);
  await fuel(null, 300_00);               // head left on "None" (the form's default)
  await fuel('copy-petrol', 200_00);      // the other device's Petrol head
  const monthTotal = async () => {
    const t = await getPetrolTableData(new Date());
    const r = t.rows.find((x) => x.vehicleId === bike)!;
    return r.monthTotals[r.monthTotals.length - 1];
  };
  assertEqual('petrol table now counts both Petrol heads (500 + 200), not the no-head entry', await monthTotal(), 700_00);

  console.log('\n[3] Fixing entries saved without a head (opt-in)');
  const missing = await findFuelEntriesWithoutHead();
  assertEqual('exactly the one fuel entry with a bike and no head is found', missing.map((m) => m.amountPaisa), [300_00]);
  const before = await db.ledgerDays.get(today);
  assertEqual('it sets only that entry to Petrol', await setFuelEntriesToPetrol(missing.map((m) => m.id)), 1);
  assertEqual('petrol table now shows all 1,000', await monthTotal(), 1000_00);
  const after = await db.ledgerDays.get(today);
  assertEqual('balances are unchanged by the fix', [after!.closingBalancePaisa, after!.cashOutPaisa], [before!.closingBalancePaisa, before!.cashOutPaisa]);
  assertEqual('nothing is left to fix, and running it again changes nothing', [(await findFuelEntriesWithoutHead()).length, await setFuelEntriesToPetrol(missing.map((m) => m.id))], [0, 0]);

  console.log('\n[4] Pre-selecting Petrol in the forms (pure rule)');
  const base = { direction: 'cash_out' as const, vehicleId: 'bike', expenseHeadId: null, headTouchedByUser: false, categoryName: 'Travel & Fuel', petrolHeadId: 'p' };
  assertEqual('bike + Travel & Fuel + no head -> pre-select', shouldPreselectPetrol(base), true);
  assertEqual('category name is compared loosely', shouldPreselectPetrol({ ...base, categoryName: ' travel  &  FUEL ' }), true);
  assertEqual('no bike -> no', shouldPreselectPetrol({ ...base, vehicleId: null }), false);
  assertEqual('another category -> no', shouldPreselectPetrol({ ...base, categoryName: 'Food' }), false);
  assertEqual('a head already chosen -> no', shouldPreselectPetrol({ ...base, expenseHeadId: 'x' }), false);
  assertEqual('owner chose "None" on purpose -> no', shouldPreselectPetrol({ ...base, headTouchedByUser: true }), false);
  assertEqual('cash in -> no', shouldPreselectPetrol({ ...base, direction: 'cash_in' }), false);
  assertEqual('no Petrol head available -> no', shouldPreselectPetrol({ ...base, petrolHeadId: null }), false);

  console.log('\n[5] Duplicate report and the unused-copy clean-up');
  const food = (await db.categories.toArray()).find((c) => c.name === 'Food')!;
  await db.categories.add({ ...food, id: 'copy-food', updatedAt: Date.now() });
  const khaja = (await db.expenseHeads.toArray()).find((h) => h.name === 'Khaja')!;
  await db.expenseHeads.add({ ...khaja, id: 'copy-khaja', categoryId: 'copy-food', updatedAt: Date.now() });
  await addTransaction({ ...baseTx, date: today, amountPaisa: 80_00, categoryId: food.id!, expenseHeadId: khaja.id!, description: 'khaja' });
  const before2 = JSON.stringify({ tx: await db.transactions.toArray(), cats: (await db.categories.toArray()).length, heads: (await db.expenseHeads.toArray()).length });
  const groups = await findDuplicateGroups();
  const names = groups.map((g) => `${g.kind}:${g.label}`).sort();
  assertEqual('report lists the duplicated Staff, Food, Advance, Khaja and Petrol', names,
    ['category:Food', 'category:Staff', 'expenseHead:Food › Khaja', 'expenseHead:Petrol'.replace('Petrol', 'Staff › Advance'), 'expenseHead:Travel & Fuel › Petrol'].sort());
  const staffGroup = groups.find((g) => g.kind === 'category' && g.label === 'Staff')!;
  assertEqual('Staff: both copies are in use (they have entries / heads in use)', staffGroup.copies.map((c) => c.usage > 0), [true, true]);
  assertEqual('report changes nothing', JSON.stringify({ tx: await db.transactions.toArray(), cats: (await db.categories.toArray()).length, heads: (await db.expenseHeads.toArray()).length }) === before2, true);
  const plan = (await planUnusedDuplicateHiding()).map((p) => p.id).sort();
  assertEqual('plan: only the unused Food and Khaja copies (nothing that has entries)', plan, ['copy-food', 'copy-khaja']);
  assertEqual('clean-up switches off 2', await hideUnusedDuplicates(), 2);
  assertEqual('unused copies are switched off, not deleted', [(await db.categories.get('copy-food'))?.active, (await db.expenseHeads.get('copy-khaja'))?.active], [false, false]);
  assertEqual('copies with entries are untouched',
    [(await db.categories.get('copy-staff'))?.active, (await db.expenseHeads.get('copy-advance'))?.active, (await db.expenseHeads.get('copy-petrol'))?.active], [true, true, true]);
  assertEqual('every transaction is unchanged', JSON.stringify((await db.transactions.toArray())) === JSON.stringify(JSON.parse(before2).tx), true);
  assertEqual('running it again finds nothing more to switch off', await hideUnusedDuplicates(), 0);
  assertEqual('old entries still show their category name', (await db.categories.get(food.id!))?.name, 'Food');

  console.log('\n[6] Adding a same-named item is refused (Settings and everywhere else)');
  assertEqual('category, different capitalisation', (await throwsMessage(() => addCategory('FOOD'))).includes('already exists'), true);
  assertEqual('category, extra spaces', (await throwsMessage(() => addCategory('  Food  '))).includes('already exists'), true);
  assertEqual('a switched-off copy still blocks a re-add and tells the owner to switch it back on',
    (await throwsMessage(() => addExpenseHead('copy-food', 'Khaja'))).includes('switch it back on'), true);
  assertEqual('expense head in the same category', (await throwsMessage(() => addExpenseHead(food.id!, ' khaja '))).includes('already has an expense head'), true);
  assertEqual('same head name in ANOTHER category is allowed', (await throwsMessage(() => addExpenseHead(travel.id!, 'Khaja'))), '');
  assertEqual('cash-in type', (await throwsMessage(() => addCashInType('goods sold'))).includes('already exists'), true);
  assertEqual('a genuinely new name still works', (await throwsMessage(() => addCategory('Tea & Snacks'))), '');
  assertEqual('normalizeName', [normalizeName('  Goods   SOLD '), normalizeName('x')], ['goods sold', 'x']);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
