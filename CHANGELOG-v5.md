# v5 - institution on the Add popup, Save & add another, staff / bike / institution links

## 1. Add popup: Institution field (Savings & Financial and Financial Withdrawal)
- Cause: the Add popup had Staff and Vehicle fields but NO Institution field (it always saved "no institution"), so a
  Savings & Financial entry made there never appeared on any institution's page. (Fast Entry already had the field.)
- Now: choosing the category **Savings & Financial** (Cash Out) or the source **Financial Withdrawal** (Cash In) shows an
  **Institution** list, like Staff. It is required when at least one institution exists; if none exists yet, a note says
  to add them first on the Savings / Finance page (institutions are added one by one there, like staff on the Staff page).
- Editing an entry keeps any institution it already has; it is never cleared by accident.
- "Heads show only Deposit": Deposit is the only built-in head of Savings & Financial. Add more (Settings -> Expense heads).

## 2. Save & add another
- New button in the Add popup (new entries only) and **Ctrl+Enter** from any field. The popup stays open with a
  "Saved: ..." note; date, direction, category and expense head stay; text, amount, staff, bike, institution, reference
  and notes are cleared; the cursor returns to Description. Plain Enter on the last field still saves and closes.

## 3. Staff, bike and institution links (the three "respective pages")
- **Staff food / staff petrol never reduce salary or advance.** Verified: salary payments and outstanding advance are
  worked out from the Salary and Advance heads only. A petrol entry with a bike counts as that bike's expense.
- **Found and fixed:** the three cards at the top of the Staff page ("This Month / Last Month / Lifetime") added up EVERY
  entry that had the staff attached, so staff-linked food or petrol made it look like more salary was paid. They now read
  "Salary paid: this month / last month / lifetime" and count Salary only (matching the salary list below them).
- New on the Staff page: "Other expenses linked to this staff" - food, petrol and similar, with a total, marked as not
  deducted from salary.
- Expense Diaries rows now show who/what the entry is linked to (institution, staff, bike).
- Settings -> Data checks: a new block lists Savings & Finance entries with no institution and lets you pick one for each
  and press Link (only the institution is set; amount, date and balances never change).

## Tests (all pass)
New `npm run test:links` (20 checks). Everything else unchanged: ledger 327, integration 35, staff-vehicles 43,
staff-profile 44, fastentry 21 / 22 / 88 / 42, batch-entry 44, calendar 36, owner-data 56, ai-fallback 45, app-lock 215,
drive-backup 56, backup-due 19, opening-anchor 22, goods-transport 13, opening-sync 39, duplicates-petrol 36.
Type-check and lint: 0 errors. Real-browser run (Chromium) of the whole flow: add institution, popup field appears only for
Savings & Financial, save without institution refused, Save & add another, Ctrl+Enter, Enter-to-save-and-close, institution
page and Deposit diary show the entries and bank name, staff page cards and other-expenses list, Data checks linking.

## Not verified here
Real phones; and the Firebase emulator test (`npm run test:sync`).
