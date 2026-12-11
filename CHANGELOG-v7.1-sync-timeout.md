# v7.1 - "Couldn't reach Cloud Sync (timed out)" on the phone

Reported: Sync Now on the mobile shows "Couldn't reach Cloud Sync (timed out)" although it used to work.

## Likely cause (found by reading the code; the real phone network could not be tested here)
- The whole network part of a sync - sign-in, every upload, and one download query per table (11 tables, one
  after another) - shared ONE fixed 20-second limit. On a normal phone connection 11 sequential round trips plus
  sign-in can pass 20 s, and the app now has more tables and a 30-day look-back on a manual Sync Now than before.
- Some phone networks / data-saver modes block Firestore's default streaming connection, so requests just hang.

## Changes (only src/lib/sync.ts and src/lib/firebaseClient.ts)
1. The 11 download queries now run AT THE SAME TIME instead of one after another (they only read; nothing is written
   locally until all have arrived, so the all-or-nothing behaviour is unchanged).
2. Sign-in (25 s), upload (60 s) and download (60 s) each get their own time limit instead of sharing 20 s, and the
   error message now says which step was slow: "(timed out while signing in / uploading / downloading)".
3. Firestore now starts with automatic fallback to long polling (experimentalAutoDetectLongPolling): if the normal
   connection does not work on that network, it switches by itself.
No data, schema, backup or sync-rule changes.

## Tests
All 26 suites unchanged and passing; tsc, lint (0 errors) and builds pass; in a real browser with Firebase configured but
unreachable the app behaves as before (2 attempts in 34 s, "Sync failed - will retry", entries still saved).
NOT tested: a real Firebase project over a real phone connection.
