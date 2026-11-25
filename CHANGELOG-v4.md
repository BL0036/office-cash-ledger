# v4 - safe upgrade: synced opening balance, sync fixes, duplicate-proof built-ins, Fast Entry Enter style, petrol per bike

Nothing was rebuilt or replaced. No record is deleted, merged or re-keyed. Existing backups still restore.

## 1. Opening balance now syncs between PC and mobile
- Cause: the starting balance lived only in `ledgerDays` (a device-local table that sync deliberately skips).
- Fix: a new small synced table `ledgerSettings` (Dexie version 15, purely additive - one new empty table) holds one row,
  `opening-balance`. Closing balances are still always calculated locally from transactions and are never synced.
- A device that already has a starting balance only in its day rows publishes it once at its first Sync Now - but only if
  the cloud has none yet (first publisher wins; a later device adopts it). A zero balance is never published, so a
  fresh phone can never overwrite the PC's real value with 0.
- Two devices changing it at the same time: last change wins (by time), like every other synced table.
- Restoring a backup keeps the opening balance (and publishes it to the other devices).

## 2. Sync bugs found while testing (existed before this version)
- **Late uploads were skipped forever.** A change made offline on one device and uploaded after another device had
  synced was older than that device's last sync and was never downloaded. The download now looks back 30 days
  (`PULL_OVERLAP_MS`); re-reading rows is harmless (last-write-wins ignores them). A device offline for more than
  30 days should leave and re-join the group once (that does a full download).
- **One oversized record blocked everything.** A staff photo too big for Firestore made the upload fail, and the download
  never ran after it. Oversized records (over ~900 KB) are now skipped, listed in Settings -> Cloud Sync, and
  everything else syncs. (You chose not to use staff photos, so photo storage was not changed.)
- Sync logic was split into small exported functions (`partitionOversizedRows`, `decideRowsToApply`,
  `applyPulledTables`) with identical behaviour, so it can be tested without Firebase.

## 3. Duplicate categories, heads and sources
- Cause: every device created its own built-in rows with random ids; sync merged them into two rows per name.
- Real accounting effect (proven by test): advance given on the PC (1,000) and the phone (500) showed as 500. The same
  weakness hit Salary, Petrol, Deposit and the petrol-per-bike report.
- Fix 1 (prevention): built-ins now have fixed ids, so devices that seed a fresh database create the SAME rows.
- Fix 2 (totals): lookups by head name now count every same-named copy (`lib/aliases.ts`). Read-only; nothing changes
  in the database.
- Fix 3 (add): adding a same-named category / head / cash-in type is refused everywhere (Settings included), ignoring
  capitalisation and spaces.
- Fix 4 (existing duplicates): Settings -> Data checks lists every duplicate with how much each copy is used, and can
  switch OFF (not delete) only copies that nothing uses, after confirmation. Copies with entries are never touched.

## 4. Settings and Expense Diaries
- Settings is the one place to manage categories, heads, cash-in types and budgets.
- Expense Diaries only browses (heads, history, totals) and has a "Manage in Settings" button. The add boxes added in v3
  were removed.

## 5. Fast Entry: Enter key style (Settings -> Fast Entry: Enter key, per device)
- **Step by step (default)**: Enter = Tab through every visible field; the last stop is a Save button; Enter never saves
  from a field. An open suggestion list still takes priority: Enter on a highlighted suggestion applies it and moves on.
- **Quick**: the original behaviour, unchanged (Enter on Amount saves; Enter on Description may fill in and save).
- Unchanged in both: suggestions, arrows, Tab-select, Escape, Alt+I / Alt+O / Alt+M, validation, double-save guard.
- The hint line above the bar changes with the style. The Cash In / Cash Out popup keeps Enter = Tab (v3).

## 6. Petrol with a bike shows in the monthly petrol-per-bike table
- Cause: that table counts only entries whose Expense Head is Petrol, and the head defaulted to "None".
- Both forms now pre-select Petrol when a bike is attached to a Travel & Fuel cash-out (visible, changeable; choosing
  None on purpose sticks). Settings -> Data checks can set already-saved fuel entries (bike, no head) to Petrol after
  confirmation: only the head changes, never amount, date or balances.

## 7. Other
- Offline helper: always checks for a new version when the app opens; a "New version ready - Reload now" bar appears when
  an update has been downloaded (it never reloads by itself, so a half-typed entry is safe).
- The Save button in Fast Entry is a full-size tap target on phones.
- Backup restore accepts schema versions 14 and 15 (it used to require an exact match, which would have made every
  existing backup unrestorable after any database upgrade). Older formats are still rejected, as before.
- Seeding is safe if a built-in id already exists. The Drive-backup rate-limit test was made deterministic (it depended on
  the backup taking under 1 ms).

## Tests (all pass)
ledger 327, integration 35, staff-vehicles 43, staff-profile 44, fastentry 21, fastentry-suggestions 22,
fastentry-smart-entry 88, fastentry-enter 42, batch-entry 44, calendar 36, owner-data 56, ai-fallback 45, app-lock 215,
drive-backup 56, backup-due 19, opening-anchor 22, goods-transport 13, **opening-sync 39** (two devices: PC to mobile and
back, entries on both, editing an earlier entry, moving an entry before the first day, repeated syncs, offline changes with
a simultaneous opening change, backup/restore including an old v14 file, upgrade bridge, oversized record),
**duplicates-petrol 36**. Type-check and lint: 0 errors (22 warnings; 2 are new, same kind as the existing ones).
Two existing tests were changed on purpose: owner-data (category/source counts after the v3 additions) and app-lock
(the backup now has the extra `ledgerSettings` key).

## Not verified here
- `npm run test:sync` (needs the Firebase emulator, which cannot run in this environment). The two-device tests run the
  real decision/apply/guard code with an in-memory stand-in for Firestore; the Firestore calls themselves are untouched
  except the starting-balance pre-check (one document read per sync) and the wider download window.
- Real phones, and a real Cloud Sync between your own PC and phone.
