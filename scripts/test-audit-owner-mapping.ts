// Audit schedule defaults checked against the owner's real category / head NAMES
// (names only, copied from his backup; no people, amounts or dates are reused).
import 'fake-indexeddb/auto';
import * as XLSX from 'xlsx';
import { CashLedgerDB, __setDbForTesting, db, seedReferenceData } from '../src/db/schema';
import { addTransaction } from '../src/lib/ledger';
import {
  AUDIT_SETTINGS_ID, EXCLUDE, FREIGHT_HEADING_ID, MISC_HEADING_ID, buildAuditWorkbook, buildSchedule, computePeriod,
  defaultAuditSettings, loadAuditSettings, periodForCustomRange, resolveHeading, categoryKey, headKey, DEFAULT_HEADINGS,
} from '../src/lib/auditSchedule';

let passed = 0, failed = 0;
function eq(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { passed++; console.log(`  PASS  ${label}`); }
  else { failed++; console.log(`  FAIL  ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
}
const base = { cashInTypeId: null, staffId: null, vehicleId: null, institutionId: null, referenceNumber: null, notes: null, linkedAdvanceRecoveryPaisa: null };

async function main() {
  __setDbForTesting(new CashLedgerDB(`audit-owner-${Math.random()}`));
  // The owner's Office heads exist BEFORE the app's built-in audit heads are ensured.
  await seedReferenceData();
  const office = (await db.categories.toArray()).find((c) => c.name === 'Office')!;
  const now = Date.now();
  for (const [id, name] of [['o-rent', 'GHAR BHADA (RENT)'], ['o-elec', 'ELECTRICITY'], ['o-ride', 'PATHAO /INDRIVE'], ['o-sap', 'SAAPATI'], ['o-fohor', 'FOHOR'], ['o-other', 'OTHER (miscellaneous)']]) {
    await db.expenseHeads.put({ id, categoryId: office.id!, name, isCustom: true, active: true, updatedAt: now } as never);
  }
  const goods = (await db.categories.toArray()).find((c) => c.name === 'Goods Purchase')!;
  await db.expenseHeads.put({ id: 'o-others', categoryId: goods.id!, name: 'OTHERS', isCustom: true, active: true, updatedAt: now } as never);
  await seedReferenceData(); // runs ensureAuditExpenseHeads again

  console.log('The app creates no extra Office heads next to the owner\'s own');
  const heads = await db.expenseHeads.toArray();
  eq('no built-in "Rent" next to GHAR BHADA (RENT)', heads.filter((h) => h.id!.startsWith('builtin-head-office-')).length, 0);
  eq('Office has exactly the owner\'s own heads', heads.filter((h) => h.categoryId === office.id).map((h) => h.name).sort(), ['ELECTRICITY', 'FOHOR', 'GHAR BHADA (RENT)', 'OTHER (miscellaneous)', 'PATHAO /INDRIVE', 'SAAPATI']);
  // A head an EARLIER version created and the owner switched off stays exactly as it is.
  await db.expenseHeads.put({ id: 'builtin-head-office-audit-fee', categoryId: office.id!, name: 'Audit Fee', isCustom: false, active: false, updatedAt: now } as never);
  await seedReferenceData();
  eq('a switched-off head from an earlier version stays off and is not duplicated', (await db.expenseHeads.toArray()).filter((h) => h.name === 'Audit Fee').map((h) => h.active), [false]);

  console.log('Default mapping for the owner\'s names');
  const s = defaultAuditSettings();
  const R = (cat: string, head: string | null, fc = 'operating_expense') => resolveHeading(s, cat, head, fc);
  eq('GHAR BHADA (RENT) -> Rent', R('Office', 'GHAR BHADA (RENT)'), 'rent');
  eq('ELECTRICITY -> Water and electricity', R('Office', 'ELECTRICITY'), 'water-electricity');
  eq('PATHAO /INDRIVE -> Travelling', R('Office', 'PATHAO /INDRIVE'), 'travelling');
  eq('OTHER (miscellaneous) -> Miscellaneous', R('Office', 'OTHER (miscellaneous)'), MISC_HEADING_ID);
  eq('Transport Fare / Gadi Bhada -> Freight (NOT Travelling)', R('Transport Fare / Gadi Bhada', null), FREIGHT_HEADING_ID);
  eq('its heads too', R('Transport Fare / Gadi Bhada', 'OUTSIDE VALLEY'), FREIGHT_HEADING_ID);
  eq('Travel & Fuel stays Travelling', R('Travel & Fuel', null), 'travelling');
  eq('Petrol under Travel & Fuel -> Fuel', R('Travel & Fuel', 'Petrol'), 'fuel');
  eq('Staff / Savings / Goods Purchase not included', [R('Staff', 'Salary', 'staff_cost'), R('Savings & Financial', 'Deposit', 'savings'), R('Goods Purchase', 'OTHERS')], [EXCLUDE, EXCLUDE, EXCLUDE]);
  const names = DEFAULT_HEADINGS.map((h) => h.name);
  eq('Freight sits right after Travelling and before Miscellaneous', [names[names.indexOf('Travelling') + 1], names[names.length - 1]], ['Freight and transportation', 'Miscellaneous']);

  console.log('Owner\'s own saved list and mappings stay untouched');
  const legacy = { organisationName: 'X', scheduleTitle: 'T', headings: [{ id: 'travelling', name: 'Travelling' }, { id: 'rent', name: 'House rent' }, { id: MISC_HEADING_ID, name: 'Miscellaneous' }],
    assignments: { [categoryKey('Transport Fare / Gadi Bhada')]: 'travelling', [headKey('Office', 'FOHOR')]: 'rent' }, comparatives: { '2082/83': { rent: 500 } } };
  await db.reportSettings.put({ id: AUDIT_SETTINGS_ID, valueJson: JSON.stringify(legacy), updatedAt: 1 });
  const loaded = await loadAuditSettings();
  eq('Freight offered once, right after Travelling', loaded.headings.map((h) => h.id), ['travelling', FREIGHT_HEADING_ID, 'rent', MISC_HEADING_ID]);
  eq('his names, mappings and typed figures unchanged', [loaded.headings[2].name, loaded.assignments, loaded.comparatives], ['House rent', legacy.assignments, legacy.comparatives]);
  eq('his own Transport -> Travelling choice still wins', resolveHeading(loaded, 'Transport Fare / Gadi Bhada', null, 'operating_expense'), 'travelling');
  // He deletes the heading and saves: it is not added back.
  const removed = { ...legacy, headings: legacy.headings, builtinsSeen: [FREIGHT_HEADING_ID] };
  await db.reportSettings.put({ id: AUDIT_SETTINGS_ID, valueJson: JSON.stringify(removed), updatedAt: 2 });
  eq('a deleted Freight heading is not added back', (await loadAuditSettings()).headings.some((h) => h.id === FREIGHT_HEADING_ID), false);

  console.log('Review list + reconciliation');
  await db.reportSettings.delete(AUDIT_SETTINGS_ID);
  const cats = await db.categories.toArray();
  const heads2 = await db.expenseHeads.toArray();
  const catId = (n: string) => cats.find((c) => c.name === n)!.id!;
  const headId = (n: string) => heads2.find((h) => h.name === n)!.id!;
  const add = (date: string, amt: number, categoryName: string, headName: string | null) =>
    addTransaction({ ...base, date, direction: 'cash_out', amountPaisa: amt, description: 'x', categoryId: catId(categoryName), expenseHeadId: headName ? headId(headName) : null } as never);
  await add('2026-11-10', 100000, 'Office', 'GHAR BHADA (RENT)');
  await add('2026-11-10', 50000, 'Office', 'FOHOR');
  await add('2026-11-11', 70000, 'Transport Fare / Gadi Bhada', null);
  await add('2026-11-11', 20000, 'Travel & Fuel', 'Petrol');
  await add('2026-11-12', 900000, 'Goods Purchase', 'OTHERS');
  const settings = await loadAuditSettings();
  const period = periodForCustomRange('2026-11-01', '2026-11-30');
  const res = await computePeriod(period, settings);
  eq('included + not included = total cash out', res.includedPaisa + res.excludedPaisa, res.cashOutPaisa);
  eq('total is the sum of everything entered', res.cashOutPaisa, 1_140_000);
  eq('Rent got the rent', res.totals['rent'], 100000);
  eq('Freight got the freight, Travelling did not', [res.totals[FREIGHT_HEADING_ID], res.totals['travelling']], [70000, 0]);
  eq('Review lists FOHOR (Miscellaneous) and Goods Purchase (Not included)', res.review.map((r) => [r.categoryName, r.headName, r.landedIn, r.amountPaisa]),
    [['Goods Purchase', 'OTHERS', EXCLUDE, 900000], ['Office', 'FOHOR', MISC_HEADING_ID, 50000]]);

  console.log('Excel');
  const schedule = await buildSchedule(period, periodForCustomRange('2025-11-01', '2025-11-30'), settings);
  const wb = buildAuditWorkbook(schedule, settings);
  const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]], { header: 1 }) as unknown[][];
  const freightRow = rows.find((r) => String(r[0] ?? '').includes('Freight and transportation'));
  eq('Excel has the Freight row with a NUMBER', typeof freightRow?.[1], 'number');
  eq('Excel Freight amount is in rupees', freightRow?.[1], 700);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}
main();
