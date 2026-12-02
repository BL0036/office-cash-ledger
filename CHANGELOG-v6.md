# v6 - Year-end audit schedule: "Administrative and other expenses"

New: **Reports -> Audit schedule**. It builds the page you give the auditor from the Cash Out entries already saved in
the app, for any Nepali fiscal year or any dates you choose. It only READS your entries; nothing in the ledger changes.

## What it shows
- Columns exactly like the auditor's page: Particulars | Year ended Ashad 32, 2082 | Year ended Ashad 31, 2081, a Total row,
  and amounts like 71,920.00. (Ashad's last day is worked out from the Nepali calendar: 32 in 2082, 31 in 2081.)
- Headings (editable): Printing and stationery, Rent, Audit Fee, Communication, Water and electricity, Bank charges and
  commission, Travelling, Insurance, Refreshment, Fuel Expenses, Book and periodicals, Registration and renewals, Tea and
  tiffin, Miscellaneous.
- Period: a Fiscal year list (Shrawan 1 .. end of Ashad) or Custom dates (BS date pickers). The comparison column is the
  previous fiscal year, or the same dates one year earlier for custom dates.
- Click a heading to see the entries behind its number.
- "Ties back to the cash ledger": total cash out = included in the schedule + not part of it (by category). Staff salary /
  advances, Savings & Financial deposits and Goods Purchase are NOT administrative expenses, so they are left out by default
  and listed here so the auditor can see where they went. You can change any of this in Set up.
- **Download Excel**: sheet 1 is the schedule laid out like the auditor's page (numbers, not text, with thousands format);
  sheet 2 "Details" lists every entry behind the numbers (date in BS and AD, description, category, head, amount);
  sheet 3 "Reconciliation". **Print / PDF** opens a clean print page.
- **Type previous-year figures**: if last year's entries are not in the app, type the comparative figures from last year's
  audited accounts (marked with a dot). A cleared box goes back to the app's own number.

## Set up headings
- Match each of your categories and expense heads to an auditor's heading ("Automatic" = the app's suggestion, shown next to
  it), or mark it "Not included". Add, rename, move or remove headings; Miscellaneous always stays and catches the rest.
- Organisation name and schedule title for the top of the page.
- Choices are saved and synced to your other devices, and included in the JSON backup.

## Ready-made heads
- Eight built-in expense heads under **Office**: Rent, Audit Fee, Communication, Water & Electricity, Bank Charges,
  Insurance, Books & Periodicals, Registration & Renewals - so every heading has something to record against. They are
  added once, never doubled (also not if you already made a head with a similar name), and never switched back on if you
  switch one off. Stationery, Travel & Fuel / Petrol, Food / Khaja and Transport Fare already exist.

## Default matching (change it in Set up if the auditor groups things differently)
Stationery -> Printing and stationery | Travel & Fuel -> Travelling | Travel & Fuel / Petrol -> Fuel Expenses |
Transport Fare / Gadi Bhada -> Travelling | Food / Khaja -> Tea and tiffin | Food / Khana (and other Food) -> Refreshment |
the eight Office heads -> their own headings | other Office, Medical & Supplies, Vehicle Maintenance and any category you add
-> Miscellaneous | Staff, Savings & Financial, Goods Purchase -> not included.
Matching is by NAME, so duplicates left by syncing do not matter.

## Database / backup
- Dexie version 16: one new, empty, synced table `reportSettings` (purely additive, no existing record touched).
- Backups: schema version 16; restore accepts versions 14, 15 and 16; the settings come back with a restore.
- Tests updated on purpose: owner-data (15 built-in heads: original 7 + 8 Office heads), app-lock and opening-sync
  (new backup key / newer-version number).

## Tests (all pass)
New `npm run test:audit-schedule` (77 checks): fiscal-year dates incl. Ashad 31/32 and the days either side of a year,
heading matching and your overrides, totals against a brute-force count, edge dates, deleted and cash-in entries, duplicates,
manual figures, settings round trip and damage, the Excel file (cells, numbers, total, three sheets, round trip) and backup.
Everything else unchanged: ledger 327, integration 35, staff-vehicles 43, staff-profile 44, fastentry 21/22/88/42,
batch-entry 44, calendar 36, owner-data 57, ai-fallback 45, app-lock 215, drive-backup 56, backup-due 19, opening-anchor 22,
goods-transport 13, opening-sync 39, duplicates-petrol 36, links 20. Type-check and lint: 0 errors.
Real browser (Chromium): table with the sample's own figures (71,920.00 / 420,000.00 / 159,540.00 / 176,370.00), salary kept
out, reconciliation, drill-down, typed previous-year figures (kept after reopening), organisation name, remapping,
add/remove heading, Excel file read back, print page, custom dates; and the upgrade from v5 to v6 on a database with data.

## Not verified here
Real phones, printing to a real printer / PDF, and the Firebase emulator test (`npm run test:sync`).
