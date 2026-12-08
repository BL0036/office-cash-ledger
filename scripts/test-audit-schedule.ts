// Year-end audit schedule ("Administrative and other expenses").
//
// Usage: npx tsx scripts/test-audit-schedule.ts

import 'fake-indexeddb/auto';
import * as XLSX from 'xlsx';
import { db, seedReferenceData } from '../src/db/schema';
import { addTransaction, softDeleteTransaction } from '../src/lib/ledger';
import { addCategory, addExpenseHead } from '../src/lib/referenceData';
import { bsToAdIso, daysInBsMonth } from '../src/lib/bsCalendar';
import { exportBackup, restoreFromBackup, serializeBackup, validateBackupPayload } from '../src/lib/backup';
import {
  AUDIT_SETTINGS_ID, EXCLUDE, MISC_HEADING_ID, buildAuditWorkbook, buildSchedule, computePeriod,
  defaultAuditSettings, fiscalYear, fiscalYearStartOf, formatAuditAmount, formatBsLong, listFiscalYearStarts,
  loadAuditSettings, periodForCustomRange, periodForFiscalYear, resolveHeading, sameRangeOneYearEarlier,
  saveAuditSettings, categoryKey, headKey,
} from '../src/lib/auditSchedule';

let passed = 0, failed = 0;
function assertEqual(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { passed++; console.log(`  PASS  ${label} (${JSON.stringify(actual)})`); }
  else { failed++; console.log(`  FAIL  ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
}

const FY = 2081; // 2081/82
const fy = fiscalYear(FY);
const prevFy = fiscalYear(FY - 1);
const bs = (year: number, month: number, day: number) => bsToAdIso({ year, month, day });
const base = { cashInTypeId: null, staffId: null, vehicleId: null, institutionId: null, referenceNumber: null, notes: null, linkedAdvanceRecoveryPaisa: null };

async function main() {
  console.log('\n[1] Fiscal year dates (Shrawan 1 .. end of Ashad)');
  assertEqual('2081/82 label and last day text', [fy.label, formatBsLong(fy.endBs)], ['2081/82', `Ashad ${daysInBsMonth(2082, 3)}, 2082`]);
  assertEqual('Ashad 2082 has 32 days and Ashad 2081 has 31 (as in the auditor\'s sample)', [daysInBsMonth(2082, 3), daysInBsMonth(2081, 3)], [32, 31]);
  assertEqual('the column heading reads like the sample', periodForFiscalYear(FY).heading, 'Year ended Ashad 32, 2082');
  assertEqual('the previous year reads Ashad 31, 2081', periodForFiscalYear(FY - 1).heading, 'Year ended Ashad 31, 2081');
  assertEqual('range starts on Shrawan 1 and ends on the last day of Ashad', [fy.from, fy.to], [bs(2081, 4, 1), bs(2082, 3, 32)]);
  assertEqual('the last day before Shrawan 1 belongs to the PREVIOUS year', fiscalYearStartOf(bs(2081, 3, 31)), 2080);
  assertEqual('Shrawan 1 starts the new year', fiscalYearStartOf(bs(2081, 4, 1)), 2081);
  assertEqual('Chaitra 2081 is the end of 2081/82, Chaitra 2082 the end of 2082/83', [fiscalYearStartOf(bs(2081, 12, 30)), fiscalYearStartOf(bs(2082, 12, 30))], [2081, 2082]);
  assertEqual('the last day of Ashad is still in the year', fiscalYearStartOf(bs(2082, 3, 32)), 2081);
  assertEqual('the day after is the next year', fiscalYearStartOf(bs(2082, 4, 1)), 2082);
  assertEqual('the two consecutive years join with no gap or overlap', [new Date(prevFy.to).getTime() + 86400000 === new Date(fy.from).getTime()], [true]);
  assertEqual('years offered: first entry year .. later of last entry and today, newest first', listFiscalYearStarts(bs(2080, 5, 1), bs(2081, 6, 1), bs(2082, 1, 1)), [2081, 2080]);
  assertEqual('same BS dates one year earlier; a day that does not exist is clamped', sameRangeOneYearEarlier(bs(2082, 3, 1), bs(2082, 3, 32)), { from: bs(2081, 3, 1), to: bs(2081, 3, 31) });
  assertEqual('amounts print like the sample', [formatAuditAmount(7192000), formatAuditAmount(42000000), formatAuditAmount(12345)], ['71,920.00', '420,000.00', '123.45']);

  console.log('\n[2] Which heading an entry goes to');
  const s = defaultAuditSettings();
  const resolve = (cat: string, head: string | null, flow = 'operating_expense') => resolveHeading(s, cat, head, flow);
  assertEqual('Stationery -> Printing and stationery', resolve('Stationery', null), 'printing-stationery');
  assertEqual('Travel & Fuel / Petrol -> Fuel Expenses', resolve('Travel & Fuel', 'Petrol'), 'fuel');
  assertEqual('Travel & Fuel (no head) -> Travelling', resolve('Travel & Fuel', null), 'travelling');
  assertEqual('Transport Fare / Gadi Bhada -> Freight and transportation (freight paid for goods sold is NOT Travelling)', resolve('Transport Fare / Gadi Bhada', null), 'freight-transport');
  assertEqual('Food / Khaja -> Tea and tiffin, Food / Khana -> Refreshment', [resolve('Food', 'Khaja'), resolve('Food', 'Khana')], ['tea-tiffin', 'refreshment']);
  assertEqual('Office / Rent, Audit Fee, Bank Charges ...', ['Rent', 'Audit Fee', 'Bank Charges', 'Insurance', 'Communication', 'Water & Electricity', 'Books & Periodicals', 'Registration & Renewals'].map((h) => resolve('Office', h)),
    ['rent', 'audit-fee', 'bank-charges', 'insurance', 'communication', 'water-electricity', 'books-periodicals', 'registration-renewals']);
  assertEqual('a head you create yourself with a known name works under any category', resolve('Vehicle Maintenance', 'Rent'), 'rent');
  assertEqual('names ignore capitals and spaces', resolve('  office ', '  RENT '), 'rent');
  assertEqual('an unknown operating-expense category -> Miscellaneous', resolve('Gifts', null), MISC_HEADING_ID);
  assertEqual('Staff, Savings & Financial, Goods Purchase are not part of the schedule', [resolve('Staff', 'Salary', 'staff_payment'), resolve('Savings & Financial', 'Deposit', 'savings_financial'), resolve('Goods Purchase', null)], [EXCLUDE, EXCLUDE, EXCLUDE]);
  assertEqual('an unknown non-expense category is not included', resolve('Whatever', null, 'other_movement'), EXCLUDE);
  const custom = { ...s, assignments: { [categoryKey('Food')]: 'tea-tiffin', [headKey('Food', 'Khana')]: 'refreshment' } };
  assertEqual('your choice for a category beats the built-in head default', resolveHeading(custom, 'Food', 'Khaja', 'operating_expense'), 'tea-tiffin');
  assertEqual('your choice for one head beats your choice for its category', resolveHeading(custom, 'Food', 'Khana', 'operating_expense'), 'refreshment');
  assertEqual('...and a head with no choice follows its category', resolveHeading({ ...custom, assignments: { [categoryKey('Food')]: 'tea-tiffin' } }, 'Food', 'Khana', 'operating_expense'), 'tea-tiffin');

  console.log('\n[3] The app does NOT add extra Office heads (v7): only the owner\'s own heads exist');
  await seedReferenceData();
  const officeHeads = async () => {
    const office = (await db.categories.toArray()).find((c) => c.name === 'Office')!;
    return (await db.expenseHeads.toArray()).filter((h) => h.categoryId === office.id).map((h) => h.name).sort();
  };
  assertEqual('a fresh Office category has no built-in audit heads', await officeHeads(), []);
  await seedReferenceData(); await seedReferenceData();
  assertEqual('starting the app again adds nothing', (await officeHeads()).length, 0);
  // The owner adds the heads he wants himself (here: Rent and Audit Fee) - used by the totals below.
  const officeCat = (await db.categories.toArray()).find((c) => c.name === 'Office')!;
  for (const name of ['Rent', 'Audit Fee']) {
    await db.expenseHeads.put({ id: `own-${name}`, categoryId: officeCat.id!, name, isCustom: true, active: true, updatedAt: Date.now() } as never);
  }
  assertEqual('heads the owner adds himself are kept after a restart', await (async () => { await seedReferenceData(); return officeHeads(); })(), ['Audit Fee', 'Rent']);

  console.log('\n[4] Totals for a year, against a brute-force count');
  const cats = await db.categories.toArray();
  const heads = await db.expenseHeads.toArray();
  const cat = (n: string) => cats.find((c) => c.name === n)!;
  const head = (c: string, h: string) => heads.find((x) => x.name === h && x.categoryId === cat(c).id)!;
  const out = (date: string, amountPaisa: number, category: string, headName: string | null, description = 't') =>
    addTransaction({ ...base, date, direction: 'cash_out', amountPaisa, categoryId: cat(category).id!, expenseHeadId: headName ? head(category, headName).id! : null, description });
  const mid = bs(2081, 9, 10);
  await out(mid, 420000_00, 'Office', 'Rent', 'rent');
  await out(mid, 40000_00, 'Office', 'Audit Fee', 'audit');
  await out(mid, 600_00, 'Stationery', null, 'pens');
  await out(mid, 1500_00, 'Travel & Fuel', 'Petrol', 'petrol');
  await out(mid, 700_00, 'Travel & Fuel', null, 'bus');
  await out(mid, 900_00, 'Transport Fare / Gadi Bhada', null, 'gadi bhada');
  await out(mid, 250_00, 'Food', 'Khaja', 'khaja');
  await out(mid, 800_00, 'Food', 'Khana', 'khana');
  await out(mid, 111_00, 'Medical & Supplies', null, 'first aid');
  await out(mid, 20000_00, 'Staff', 'Salary', 'salary');
  await out(mid, 5000_00, 'Savings & Financial', 'Deposit', 'deposit');
  await out(mid, 3000_00, 'Goods Purchase', null, 'goods');
  // edges: first and last day are IN; the days around them are OUT
  await out(fy.from, 10_00, 'Stationery', null, 'first day');
  await out(fy.to, 20_00, 'Stationery', null, 'last day');
  await out(bs(2081, 3, 31), 999_00, 'Stationery', null, 'day before the year');
  await out(bs(2082, 4, 1), 888_00, 'Stationery', null, 'day after the year');
  const gone = await out(mid, 777_00, 'Office', 'Rent', 'deleted rent');
  await softDeleteTransaction(gone);
  await addTransaction({ ...base, date: mid, direction: 'cash_in', amountPaisa: 55555_00, categoryId: null, expenseHeadId: null, cashInTypeId: (await db.cashInTypes.toArray())[0].id!, description: 'money in' });

  const settings = await loadAuditSettings();
  const cur = periodForFiscalYear(FY);
  const prev = periodForFiscalYear(FY - 1);
  const res = await computePeriod(cur, settings);
  const t = res.totals;
  assertEqual('Rent 420,000 (the deleted 777 is not counted)', t['rent'], 420000_00);
  assertEqual('Audit Fee 40,000', t['audit-fee'], 40000_00);
  assertEqual('Printing and stationery = 600 + first day 10 + last day 20 (edges in, outside days out)', t['printing-stationery'], 630_00);
  assertEqual('Fuel Expenses = Petrol 1,500', t['fuel'], 1500_00);
  assertEqual('Travelling = Travel & Fuel 700 only; Freight and transportation = Transport Fare 900', [t['travelling'], t['freight-transport']], [700_00, 900_00]);
  assertEqual('Tea and tiffin = Khaja 250; Refreshment = Khana 800', [t['tea-tiffin'], t['refreshment']], [250_00, 800_00]);
  assertEqual('Miscellaneous = Medical & Supplies 111', t[MISC_HEADING_ID], 111_00);
  const includedExpected = 420000_00 + 40000_00 + 630_00 + 1500_00 + 1600_00 + 250_00 + 800_00 + 111_00;
  assertEqual('included total matches the by-hand sum', res.includedPaisa, includedExpected);
  assertEqual('Staff, Savings and Goods Purchase are listed as not included', res.excluded.map((e) => [e.categoryName, e.amountPaisa / 100]).sort(), [['Goods Purchase', 3000], ['Savings & Financial', 5000], ['Staff', 20000]]);
  assertEqual('RECONCILIATION: cash out = included + not included', res.cashOutPaisa, res.includedPaisa + res.excludedPaisa);
  let brute = 0;
  for (const tx of await db.transactions.toArray()) if (!tx.deletedAt && tx.direction === 'cash_out' && tx.date >= fy.from && tx.date <= fy.to) brute += tx.amountPaisa;
  assertEqual('...and equals every cash-out in the year counted straight from the entries', res.cashOutPaisa, brute);
  assertEqual('every included entry is listed in the details', res.details.reduce((a, d) => a + d.amountPaisa, 0), res.includedPaisa);
  assertEqual('cash in never appears', res.details.some((d) => d.description === 'money in'), false);

  console.log('\n[5] Two columns, manual previous-year figures, other date ranges');
  const sched = await buildSchedule(cur, prev, settings);
  assertEqual('previous year holds only the one boundary entry made the day before (999 stationery)', [sched.totalPreviousPaisa, sched.rows.find((r) => r.headingId === 'printing-stationery')!.previousPaisa], [999_00, 999_00]);
  assertEqual('total = sum of the rows', sched.totalCurrentPaisa, includedExpected);
  const withManual = { ...settings, comparatives: { [cur.fyKey!]: { rent: 420000_00, 'audit-fee': 30000_00 } } };
  const sched2 = await buildSchedule(cur, prev, withManual);
  assertEqual('typed previous-year figures are used and marked as manual', sched2.rows.filter((r) => r.previousIsManual).map((r) => [r.name, r.previousPaisa / 100]), [['Rent', 420000], ['Audit Fee', 30000]]);
  assertEqual('previous total = typed figures + the headings that still come from the app (999)', sched2.totalPreviousPaisa, 450000_00 + 999_00);
  assertEqual('this year\'s column is not affected', sched2.totalCurrentPaisa, includedExpected);
  const custom2 = periodForCustomRange(bs(2081, 9, 1), bs(2081, 9, 30));
  assertEqual('a custom range works and ignores manual figures', (await buildSchedule(custom2, periodForCustomRange(bs(2080, 9, 1), bs(2080, 9, 30)), withManual)).rows.some((r) => r.previousIsManual), false);
  assertEqual('a one-day range counts only that day', (await computePeriod(periodForCustomRange(fy.from, fy.from), settings)).includedPaisa, 10_00);
  // previous year with real entries
  await out(prevFy.from, 5_00, 'Stationery', null, 'old year');
  assertEqual('the previous-year column reads from the app when it has entries (999 + 5)', (await buildSchedule(cur, prev, settings)).rows.find((r) => r.headingId === 'printing-stationery')!.previousPaisa, 1004_00);

  console.log('\n[6] Your changes to the mapping');
  const moved = { ...settings, assignments: { [categoryKey('Stationery')]: 'communication' } };
  assertEqual('assign Stationery to Communication: the amount moves', [(await computePeriod(cur, moved)).totals['communication'], (await computePeriod(cur, moved)).totals['printing-stationery']], [630_00, 0]);
  const exclMedical = { ...settings, assignments: { [categoryKey('Medical & Supplies')]: EXCLUDE } };
  const rEx = await computePeriod(cur, exclMedical);
  assertEqual('exclude a category: it leaves the schedule and appears under "not included"', [rEx.totals[MISC_HEADING_ID], rEx.excluded.some((e) => e.categoryName === 'Medical & Supplies')], [0, true]);
  assertEqual('...the cash-out total is unchanged', rEx.cashOutPaisa, res.cashOutPaisa);
  const noRent = { ...settings, headings: settings.headings.filter((h) => h.id !== 'rent') };
  assertEqual('a heading you delete: its entries fall into Miscellaneous, nothing is lost', (await computePeriod(cur, noRent)).includedPaisa, res.includedPaisa);
  await addCategory('Gifts');
  const gifts = (await db.categories.toArray()).find((c) => c.name === 'Gifts')!;
  await addTransaction({ ...base, date: mid, direction: 'cash_out', amountPaisa: 70_00, categoryId: gifts.id!, expenseHeadId: null, description: 'gift' });
  assertEqual('a category you add yourself lands in Miscellaneous by default', (await computePeriod(cur, settings)).totals[MISC_HEADING_ID], 181_00);
  // duplicates left by syncing do not matter: mapping is by NAME
  await db.categories.add({ ...cat('Office'), id: 'copy-office', updatedAt: Date.now() });
  await db.expenseHeads.add({ ...head('Office', 'Rent'), id: 'copy-rent', categoryId: 'copy-office', updatedAt: Date.now() });
  await addTransaction({ ...base, date: mid, direction: 'cash_out', amountPaisa: 1000_00, categoryId: 'copy-office', expenseHeadId: 'copy-rent', description: 'rent via duplicate' });
  assertEqual('rent recorded under a duplicate Office/Rent still counts as Rent', (await computePeriod(cur, settings)).totals['rent'], 421000_00);
  void addExpenseHead;

  console.log('\n[7] Settings are saved, reloaded and survive damage');
  const toSave = { ...settings, organisationName: 'Test Traders', assignments: { [categoryKey('Gifts')]: 'refreshment' }, comparatives: { '2081/82': { rent: 1 } } };
  await saveAuditSettings(toSave);
  const loaded = await loadAuditSettings();
  assertEqual('round trip', [loaded.organisationName, loaded.assignments, loaded.comparatives], ['Test Traders', toSave.assignments, toSave.comparatives]);
  await db.reportSettings.put({ id: AUDIT_SETTINGS_ID, valueJson: '{not json', updatedAt: Date.now() });
  assertEqual('an unreadable setting falls back to the defaults, no crash', (await loadAuditSettings()).headings.length, 15);
  await db.reportSettings.put({ id: AUDIT_SETTINGS_ID, valueJson: JSON.stringify({ headings: [{ id: 'rent', name: 'Rent' }] }), updatedAt: Date.now() });
  assertEqual('Miscellaneous is always put back if missing', (await loadAuditSettings()).headings.map((h) => h.id), ['rent', 'freight-transport', MISC_HEADING_ID]);
  await saveAuditSettings(toSave);

  console.log('\n[8] The Excel file');
  const wb = buildAuditWorkbook(sched2, toSave);
  assertEqual('three sheets', wb.SheetNames, ['Schedule', 'Details', 'Reconciliation']);
  const ws = wb.Sheets['Schedule'];
  const aoa = XLSX.utils.sheet_to_json<(string | number)[]>(ws, { header: 1 });
  assertEqual('header lines like the auditor\'s page', [aoa[0][0], aoa[1][0], aoa[3]], ['Test Traders', 'Administrative and other expenses', ['Particulars', 'Year ended Ashad 32, 2082', 'Year ended Ashad 31, 2081']]);
  assertEqual('first row is Printing and stationery with a number, not text', [aoa[4][0], typeof aoa[4][1]], ['Printing and stationery', 'number']);
  const totalRow = aoa[aoa.length - 1];
  assertEqual('last row is the Total and equals the on-screen total', [totalRow[0], totalRow[1], totalRow[2]], ['Total', sched2.totalCurrentPaisa / 100, sched2.totalPreviousPaisa / 100]);
  assertEqual('every heading is a row (15 + 4 header lines + total)', aoa.length, 4 + 15 + 1);
  assertEqual('amounts carry a thousands format', ws['B5'].z, '#,##0.00');
  const det = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets['Details']);
  assertEqual('details sheet has every included entry and sums to the total', [det.length, Math.round(det.reduce((a, r) => a + (r['Amount'] as number), 0) * 100)], [sched2.current.details.length, sched2.current.includedPaisa]);
  assertEqual('details show the date in BS and AD', [typeof det[0]['Date (BS)'], typeof det[0]['Date (AD)']], ['string', 'string']);
  const rec = XLSX.utils.sheet_to_json<(string | number)[]>(wb.Sheets['Reconciliation'], { header: 1 });
  assertEqual('reconciliation sheet: cash out = included + not included', [rec[1][1], (rec[2][1] as number) + (rec[3][1] as number)], [rec[1][1], rec[1][1]]);
  const roundTrip = XLSX.read(XLSX.write(wb, { type: 'array', bookType: 'xlsx' }), { type: 'array' });
  assertEqual('the file survives being written and read back', roundTrip.SheetNames, ['Schedule', 'Details', 'Reconciliation']);

  console.log('\n[9] Backup and restore keep the settings');
  const json = serializeBackup(await exportBackup());
  assertEqual('the backup carries the settings row', JSON.parse(json).reportSettings.map((r: { id: string }) => r.id), [AUDIT_SETTINGS_ID]);
  assertEqual('this app writes schema version 16', JSON.parse(json).schemaVersion, 16);
  await db.reportSettings.clear();
  await restoreFromBackup(json);
  assertEqual('after restore the mapping, name and manual figures are back', (({ organisationName, assignments, comparatives }) => ({ organisationName, assignments, comparatives }))(await loadAuditSettings()), { organisationName: 'Test Traders', assignments: toSave.assignments, comparatives: toSave.comparatives });
  const old15 = JSON.parse(json); delete old15.reportSettings; old15.schemaVersion = 15;
  assertEqual('a version-15 backup (no settings key) is still accepted', validateBackupPayload(old15).valid, true);
  const old14 = JSON.parse(json); delete old14.reportSettings; delete old14.ledgerSettings; old14.schemaVersion = 14;
  assertEqual('a version-14 backup is still accepted', validateBackupPayload(old14).valid, true);
  assertEqual('a NEWER backup (17) is rejected', validateBackupPayload({ ...old14, schemaVersion: 17 }).valid, false);
  await restoreFromBackup(JSON.stringify(old15));
  assertEqual('restoring an old backup leaves no stale settings and the app still works', (await loadAuditSettings()).headings.length, 15);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
