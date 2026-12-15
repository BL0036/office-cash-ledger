// The list of tables Cloud Sync handles. Kept in its own tiny file so the screens that
// only need the NAMES (auto sync hooks) do not pull the whole Firebase SDK into the
// first page load. sync.ts re-exports it, so existing imports keep working.
export const SYNC_TABLES = [
  'transactions',
  'categories',
  'expenseHeads',
  'cashInTypes',
  'staff',
  'vehicles',
  'financialInstitutions',
  'budgets',
  'staffVehicles',
  'ledgerSettings', // the synced starting (opening) balance - see LedgerSetting in types.ts
  'reportSettings', // report settings (audit-schedule mapping) - see ReportSetting in types.ts
] as const;

export type SyncTableName = (typeof SYNC_TABLES)[number];
