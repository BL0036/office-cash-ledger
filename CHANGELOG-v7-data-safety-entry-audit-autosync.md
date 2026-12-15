# v7 - data safety, entry flow, audit mapping, auto sync

No Dexie schema change (still v16). No new Firestore rules. Backups of schema 14-16 still restore.

## P0 Data safety
- `VITE_DB_NAME` build option (default unchanged: `office-cash-ledger`). Documented in GITHUB-SETUP.md section 10.
- Settings -> Data safety: result of `navigator.storage.persist()`, storage use, rolling safety copies.
- Safety copies in a SEPARATE IndexedDB (`<db name>-safety-copies`): before any Restore, before a sync that changes 50+ rows, about daily
  (not taken for an empty ledger or an unchanged ledger). Newest 14 kept. Preview, download or recover from the list.
- Before any Restore (file or Drive, and recovering a safety copy): table "stored now vs backup" (entries, days, newest entry).
  If the backup has fewer entries or an older newest entry, "Replace" stays off until an extra box is ticked.
  Drive restore now downloads first, compares, then restores.
- Always-visible line: "N entries stored, newest on <BS date>". Chip "Viewing <date> - Back to today" when the Daily Ledger is not on today.
- IndexedDB versionchange / blocked / open failure / close: clear red message with a Reload button.
- The update-ready bar asks before reloading when something is typed but not saved (Fast Entry or the popup).

## P1 Entry flows
- Popup: Enter on the last field = Save & add another (cursor back on Description); Ctrl/Cmd+Enter = Save & close; editing saves and closes.
- Popup layout is stable: Expense Head and Institution are always in the form (disabled when not used), fixed-height hint lines, 44 px selects on phones.
- Detailed entry carries everything typed in Fast Entry (description, amount, category, head, staff, vehicle, institution, reference, notes); the bar is cleared.
- Suggestions: nothing is pre-highlighted. Enter takes a suggestion only after arrow/hover/click highlights it; otherwise Enter just continues. Escape closes.
- Usual Staff / Vehicle / Institution learned from history (same description, same direction, most frequent, at least 2 past uses), filled
  with an "auto" marker in Fast Entry and in the popup; always editable; a field changed by hand is not touched again.

## P2 Audit schedule
- New default heading "Freight and transportation" (after Travelling, before Miscellaneous); "Transport Fare / Gadi Bhada" maps to it, not to Travelling.
  Offered once to an owner who already saved his own list; his names, mappings and typed figures are untouched; a deleted heading is not added back.
- Defaults for the owner's names: GHAR BHADA (RENT) -> Rent, PATHAO /INDRIVE -> Travelling, OTHER (miscellaneous) -> Miscellaneous.
  No duplicate built-in "Rent" head is created next to GHAR BHADA (RENT).
- "Review" list on the screen: categories / heads with entries in the period that land in Miscellaneous or Not included. Reconciliation unchanged.

## P3 Auto sync
- Settings -> Cloud Sync -> Auto sync (per device, default ON): after start, ~15 s after changes, every ~10 min while visible, when back online,
  when the tab becomes visible after > 5 min. One sync at a time (also shared with the Sync Now button). Status "Synced HH:MM" / "Sync failed - will retry".
- Reads: automatic syncs are light ("since last sync"). The 30-day look-back runs on Sync Now, on the first sync of a session and about every 6 hours.
  The opening-balance getDoc is skipped once the setting exists on the device.

## No more built-in Office heads (owner choice)
- v6 created 8 extra "Office" heads (Rent, Audit Fee, Bank Charges ...) on every start. v7 no longer creates them: only the owner's own heads exist.
  Heads an earlier version already created are left exactly as they are (switch them off in Settings, or use the cleaned backup).

## Fixed earlier in review
- Viewing an earlier day (or backdating) on an upgraded ledger no longer loses the starting balance (ledger.ts, test:legacy-opening).

## Tests changed (reason)
- scripts/test-audit-schedule.ts: 6 expectations updated because the owner asked for the new heading (14 -> 15 headings, Transport Fare no longer Travelling); section [3] now checks that NO Office heads are created and adds Rent / Audit Fee itself for the totals test.
- scripts/test-owner-data.ts and scripts/test-opening-sync.ts: expense-head count 15 -> 7 (the 8 built-in Office heads are no longer created).
## New test scripts
legacy-opening (8), data-safety (24), usual-links (12), audit-owner-mapping (25), auto-sync (29).

## v7.2 = v7.1 (no built-in Office heads) + Cloud Sync timeout fix
Includes CHANGELOG-v7.1-sync-timeout.md (parallel downloads, per-step time limits, long-polling fallback).

## v7.3 Dashboard: Today's entries
- The three "Today" cards (Operating Expenses, Staff Payments, Savings / Deposits) are replaced by "Today's entries": every Cash In and Cash Out
  entry of today with description, category > head (or cash-in type), staff / bike / institution, amount, and the total of each side.
  Read-only, updates by itself (also when a sync brings an entry). The monthly numbers below are unchanged. No database change.

## v7.4 Dashboard: older days + full Nepali
- "Today's entries" can look at any older day (Previous / Next / date picker / Back to today), also showing that day's Opening and Closing cash. Read-only.
- The whole Dashboard now follows the Nepali / English switch (it was English only before).
- Phone menu: tapping the page you are already on now closes the menu (it stayed open before).

## v7.5 Faster start + Dashboard first-open fix
- Dashboard showed no amounts on the first open (after the app was fully closed / on a new day) because today's ledger-day row is only created when the
  Daily Ledger is opened. It now continues from the last closing cash by itself (read-only, nothing written) and refreshes live. (test:dashboard-today)
- Start-up: the first page load downloads ~490 KB of script instead of 1,508 KB (the other screens, Excel and Firebase load only when needed; the other screens
  are fetched in the background a few seconds after start so they still work offline). Google Fonts no longer block the first paint. The start-up checks, the
  daily safety copy and the Firebase sign-in run after the screen is already shown.
- Measured on a 4x slower CPU + slow network in Chromium: first-ever load ~11.4 s -> ~5.7 s (unzipped test server), warm start ~1.65 s -> ~1.4 s.

## v7.6 Settings: switched-off items hidden
- Settings > Categories / Expense Heads / Cash-In Types hide switched-off items by default; one button ("Show 7 switched-off items") shows them again so one can be
  switched back on. Nothing is deleted (a real delete would come back from Cloud Sync, which has no delete for these tables).
