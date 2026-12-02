// Two-device (PC + mobile) tests for the synced opening balance, backup/restore
// compatibility, the oversized-row guard and built-in id stability.
//
// Each "device" is its own CashLedgerDB (separate fake IndexedDB). The cloud is an
// in-memory map standing in for Firestore. Everything between the devices and
// the cloud is the REAL code: SYNC_TABLES, partitionOversizedRows,
// decideRowsToApply and applyPulledTables from lib/sync.ts (the Firestore
// network calls themselves are the only part replaced - the Firebase emulator
// cannot run in this environment).
//
// Usage: npx tsx scripts/test-opening-sync.ts

import 'fake-indexeddb/auto';
import { CashLedgerDB, __setDbForTesting, db, seedReferenceData } from '../src/db/schema';
import {
  SYNC_TABLES, applyPulledTables, decideRowsToApply, partitionOversizedRows, pullFloor,
  type PulledTable,
} from '../src/lib/sync';
import {
  addTransaction, editTransaction, ensureOpeningBalanceSetting, getOrCreateLedgerDay,
  recalcCascadeFrom, setManualOpeningBalance,
} from '../src/lib/ledger';
import { exportBackup, restoreFromBackup, serializeBackup, validateBackupPayload } from '../src/lib/backup';

let passed = 0, failed = 0;
function assertEqual(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { passed++; console.log(`  PASS  ${label} (${JSON.stringify(actual)})`); }
  else { failed++; console.log(`  FAIL  ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
}

type Row = { id: string; updatedAt: number; [k: string]: unknown };
const cloud: Record<string, Map<string, Row>> = {};
for (const t of SYNC_TABLES) cloud[t] = new Map();
const lastSynced = new Map<string, number>();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tick = () => sleep(4); // keep updatedAt strictly increasing between steps

async function syncDevice(name: string) {
  await tick();
  const cutoff = Date.now(); // captured first, exactly like syncNow
  const since = lastSynced.get(name) ?? null;
  await tick();
  if (!cloud['ledgerSettings'].has('opening-balance')) await ensureOpeningBalanceSetting(cutoff); // first publisher wins (as in syncNow)
  const inPushWindow = (r: Row) => (since == null || r.updatedAt > since) && r.updatedAt <= cutoff;
  const floor = pullFloor(since); // the real download window (looks back past the last sync)
  const inPullWindow = (r: Row) => (floor == null || r.updatedAt > floor) && r.updatedAt <= cutoff;
  for (const t of SYNC_TABLES) {
    const local = (await db.table<Row, string>(t).toArray()).filter(inPushWindow);
    for (const r of partitionOversizedRows(t, local).ok) cloud[t].set(r.id, r);
  }
  const pulled: PulledTable[] = [];
  for (const t of SYNC_TABLES) {
    const remote = [...cloud[t].values()].filter(inPullWindow);
    const decided = await decideRowsToApply(t, remote);
    pulled.push({ table: t, toApply: decided.toApply, overwrittenCount: decided.overwrittenCount, totalFetched: remote.length });
  }
  await applyPulledTables(pulled, cutoff);
  lastSynced.set(name, cutoff);
}

const PC = new CashLedgerDB('pc'), MOBILE = new CashLedgerDB('mobile');
const switchTo = (d: CashLedgerDB) => __setDbForTesting(d);
const D16 = '2026-11-16', D17 = '2026-11-17', D18 = '2026-11-18', D19 = '2026-11-19';

async function inType() { return (await db.cashInTypes.toArray())[0].id!; }
async function outCat() { return (await db.categories.toArray()).find((c) => c.name === 'Food')!.id!; }
const cashIn = async (date: string, p: number) => { await tick(); return addTransaction({ date, direction: 'cash_in', amountPaisa: p, categoryId: null, expenseHeadId: null, cashInTypeId: await inType(), description: 'in', staffId: null, vehicleId: null, institutionId: null, referenceNumber: null, notes: null, linkedAdvanceRecoveryPaisa: null }); };
const cashOut = async (date: string, p: number) => { await tick(); return addTransaction({ date, direction: 'cash_out', amountPaisa: p, categoryId: await outCat(), expenseHeadId: null, cashInTypeId: null, description: 'out', staffId: null, vehicleId: null, institutionId: null, referenceNumber: null, notes: null, linkedAdvanceRecoveryPaisa: null }); };
const setOpening = async (date: string, p: number) => { await tick(); await setManualOpeningBalance(date, p); };
/** [opening, closing] in rupees for each date, on the current device. */
async function days(...dates: string[]) {
  const out: Record<string, number[]> = {};
  for (const d of dates) { await getOrCreateLedgerDay(d); const r = await db.ledgerDays.get(d); out[d] = r ? [r.openingBalancePaisa / 100, r.closingBalancePaisa / 100] : []; }
  return out;
}
const both = async (...dates: string[]) => { switchTo(PC); const a = await days(...dates); switchTo(MOBILE); const b = await days(...dates); return { a, b }; };

async function main() {
  console.log('\n[1] Opening balance set on the PC reaches the mobile');
  switchTo(PC); await seedReferenceData();
  await getOrCreateLedgerDay(D17);
  await setOpening(D17, 50000_00);
  await cashIn(D17, 1000_00);
  await cashOut(D18, 300_00);
  switchTo(MOBILE); await seedReferenceData();
  await getOrCreateLedgerDay(D18);                       // the mobile has its own, different first day row
  switchTo(PC); await syncDevice('pc');
  switchTo(MOBILE); await syncDevice('mobile');
  let r = await both(D17, D18);
  assertEqual('PC   11-17 and 11-18 [opening, closing]', r.a, { [D17]: [50000, 51000], [D18]: [51000, 50700] });
  assertEqual('MOBILE shows exactly the same balances', r.b, r.a);

  console.log('\n[2] Opening balance set on the mobile reaches the PC');
  switchTo(MOBILE); await setOpening(D17, 60000_00);
  await syncDevice('mobile'); switchTo(PC); await syncDevice('pc');
  r = await both(D17, D18);
  assertEqual('PC now starts from 60,000', r.a, { [D17]: [60000, 61000], [D18]: [61000, 60700] });
  assertEqual('MOBILE unchanged and identical', r.b, r.a);

  console.log('\n[3] Transactions added on the PC show correctly on the mobile');
  switchTo(PC); await cashIn(D18, 200_00); await cashOut(D19, 50_00);
  await syncDevice('pc'); switchTo(MOBILE); await syncDevice('mobile');
  r = await both(D17, D18, D19);
  assertEqual('11-18 and 11-19 balances', r.a, { [D17]: [60000, 61000], [D18]: [61000, 60900], [D19]: [60900, 60850] });
  assertEqual('mobile identical', r.b, r.a);

  console.log('\n[4] Transactions added on the mobile show correctly on the PC');
  switchTo(MOBILE); await cashOut(D17, 400_00); await cashIn(D19, 25_00);
  await syncDevice('mobile'); switchTo(PC); await syncDevice('pc');
  r = await both(D17, D18, D19);
  assertEqual('PC balances after mobile entries', r.a, { [D17]: [60000, 60600], [D18]: [60600, 60500], [D19]: [60500, 60475] });
  assertEqual('mobile identical', r.b, r.a);

  console.log('\n[5] Editing an earlier transaction fixes every later closing balance on both devices');
  switchTo(PC);
  const early = (await db.transactions.toArray()).find((t) => t.date === D17 && t.direction === 'cash_in')!;
  await tick(); await editTransaction(early.id, { amountPaisa: 1500_00 });
  await syncDevice('pc'); switchTo(MOBILE); await syncDevice('mobile');
  r = await both(D17, D18, D19);
  assertEqual('+500 flows through every later day', r.a, { [D17]: [60000, 61100], [D18]: [61100, 61000], [D19]: [61000, 60975] });
  assertEqual('mobile identical', r.b, r.a);
  // move it to a date BEFORE every existing day: the start of the chain moves, the opening must stay 60,000
  switchTo(PC); await tick(); await editTransaction(early.id, { date: D16 });
  await syncDevice('pc'); switchTo(MOBILE); await syncDevice('mobile');
  r = await both(D16, D17, D18, D19);
  assertEqual('moved before the first day: opening still 60,000 on the new first day', r.a, { [D16]: [60000, 61500], [D17]: [61500, 61100], [D18]: [61100, 61000], [D19]: [61000, 60975] });
  assertEqual('mobile identical', r.b, r.a);

  console.log('\n[6] Changing the opening balance recalculates all history on both devices');
  switchTo(PC); await setOpening(D16, 40000_00);
  await syncDevice('pc'); switchTo(MOBILE); await syncDevice('mobile');
  r = await both(D16, D17, D18, D19);
  assertEqual('everything shifted by -20,000', r.a, { [D16]: [40000, 41500], [D17]: [41500, 41100], [D18]: [41100, 41000], [D19]: [41000, 40975] });
  assertEqual('mobile identical', r.b, r.a);

  console.log('\n[7] Repeated syncs create no duplicates');
  const countRows = async () => ({ tx: await db.transactions.count(), settings: await db.ledgerSettings.count(), categories: await db.categories.count(), heads: await db.expenseHeads.count(), types: await db.cashInTypes.count() });
  switchTo(PC); const beforePc = await countRows(); switchTo(MOBILE); const beforeMobile = await countRows();
  for (let i = 0; i < 3; i++) { switchTo(PC); await syncDevice('pc'); switchTo(MOBILE); await syncDevice('mobile'); }
  switchTo(PC); const afterPc = await countRows(); switchTo(MOBILE); const afterMobile = await countRows();
  assertEqual('PC counts unchanged by 3 more syncs', afterPc, beforePc);
  assertEqual('mobile counts unchanged by 3 more syncs', afterMobile, beforeMobile);
  assertEqual('both devices hold the same rows', afterPc, afterMobile);
  assertEqual('exactly ONE starting-balance row exists', afterPc.settings, 1);
  assertEqual('built-in categories were not doubled by two fresh devices syncing', afterPc.categories, 10);
  assertEqual('built-in expense heads not doubled (7 original + 8 audit-schedule Office heads)', afterPc.heads, 15);
  assertEqual('built-in cash-in types not doubled', afterPc.types, 7);

  console.log('\n[8] Offline changes on both devices, then sync (including a simultaneous opening change)');
  switchTo(PC); await setOpening(D16, 41000_00); await cashIn(D19, 100_00);           // PC offline: earlier opening change
  switchTo(MOBILE); await setOpening(D16, 42000_00); await cashOut(D19, 10_00);       // mobile offline: LATER opening change
  switchTo(PC); await syncDevice('pc'); switchTo(MOBILE); await syncDevice('mobile'); switchTo(PC); await syncDevice('pc');
  r = await both(D16, D17, D18, D19);
  assertEqual('both converge on the later opening (42,000) with both devices\' entries', r.a, { [D16]: [42000, 43500], [D17]: [43500, 43100], [D18]: [43100, 43000], [D19]: [43000, 43065] });
  assertEqual('mobile identical', r.b, r.a);

  console.log('\n[9] Backup and restore keep the opening balance');
  switchTo(PC);
  const backupJson = serializeBackup(await exportBackup());
  assertEqual('the backup carries the starting balance', JSON.parse(backupJson).ledgerSettings.map((s: { openingBalancePaisa: number }) => s.openingBalancePaisa), [42000_00]);
  const FRESH = new CashLedgerDB('restore-target'); switchTo(FRESH); await seedReferenceData();
  await restoreFromBackup(backupJson);
  assertEqual('restored balances match', await days(D16, D17, D18, D19), r.a);
  assertEqual('restore still leaves exactly one starting-balance row', await db.ledgerSettings.count(), 1);
  // an OLD backup: version 14, no ledgerSettings key at all
  const legacy = JSON.parse(backupJson); delete legacy.ledgerSettings; legacy.schemaVersion = 14;
  assertEqual('a version-14 backup is still accepted', validateBackupPayload(legacy).valid, true);
  const OLD = new CashLedgerDB('restore-old'); switchTo(OLD); await seedReferenceData();
  await restoreFromBackup(JSON.stringify(legacy));
  assertEqual('old-format restore keeps the opening via the flagged first day', await days(D16, D17, D18, D19), r.a);
  assertEqual('...and publishes it as the synced starting balance', (await db.ledgerSettings.get('opening-balance'))?.openingBalancePaisa, 42000_00);
  assertEqual('version 13 backup rejected', validateBackupPayload({ ...legacy, schemaVersion: 13 }).valid, false);
  assertEqual('version 10 backup rejected', validateBackupPayload({ ...legacy, schemaVersion: 10 }).valid, false);
  assertEqual('a NEWER backup (version 17) rejected', validateBackupPayload({ ...legacy, schemaVersion: 17 }).valid, false);

  console.log('\n[10] Upgrading a device that already has a starting balance only in its day rows');
  const UPG = new CashLedgerDB('upgrading'); switchTo(UPG); await seedReferenceData();
  await getOrCreateLedgerDay(D17);
  await db.ledgerDays.update(D17, { isManualOpening: true, openingBalancePaisa: 7000_00 }); // as saved by the old app
  await ensureOpeningBalanceSetting();
  assertEqual('its starting balance is published as the synced value', (await db.ledgerSettings.get('opening-balance'))?.openingBalancePaisa, 7000_00);
  const ZERO = new CashLedgerDB('fresh-zero'); switchTo(ZERO); await seedReferenceData(); await getOrCreateLedgerDay(D18);
  await ensureOpeningBalanceSetting();
  assertEqual('a fresh device with a zero start creates NOTHING (cannot overwrite a real value)', await db.ledgerSettings.count(), 0);

  console.log('\n[10b] Two upgraded devices that BOTH still hold a different legacy starting balance');
  for (const tbl of SYNC_TABLES) cloud[tbl].clear(); // a brand-new sync group for this scenario
  for (const k of [...lastSynced.keys()]) lastSynced.delete(k);
  const LEG_PC = new CashLedgerDB('legacy-pc'), LEG_MOB = new CashLedgerDB('legacy-mobile');
  for (const [dev, amount] of [[LEG_PC, 50000_00], [LEG_MOB, 7000_00]] as const) {
    switchTo(dev); await seedReferenceData(); await getOrCreateLedgerDay(D17);
    await db.ledgerDays.update(D17, { isManualOpening: true, openingBalancePaisa: amount });
    await recalcCascadeFrom(D17); // as the old app would have left it: opening and closing consistent
  }
  switchTo(LEG_PC); await syncDevice('leg-pc');              // the PC syncs first and publishes 50,000
  switchTo(LEG_MOB); await syncDevice('leg-mob');            // the phone must adopt it, not overwrite it
  assertEqual('the first publisher (PC, 50,000) wins in the cloud', cloud['ledgerSettings'].get('opening-balance')?.openingBalancePaisa, 50000_00);
  assertEqual('the phone now starts from 50,000', (await days(D17))[D17], [50000, 50000]);
  switchTo(LEG_PC); await syncDevice('leg-pc');
  assertEqual('the PC is unchanged', (await days(D17))[D17], [50000, 50000]);

  console.log('\n[11] One oversized record is skipped, not allowed to block the sync');
  const huge = { id: 'big', photoDataUrl: 'data:image/jpeg;base64,' + 'A'.repeat(1_200_000) };
  const fine = { id: 'ok', name: 'normal' };
  const split = partitionOversizedRows('staff', [huge, fine]);
  assertEqual('the normal row is still uploaded', split.ok.map((x) => x.id), ['ok']);
  assertEqual('the oversized row is reported', split.skipped.map((x) => [x.table, x.id, x.approxBytes > 1_000_000]), [['staff', 'big', true]]);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}
main().catch((e) => { console.error(e); process.exit(1); });
