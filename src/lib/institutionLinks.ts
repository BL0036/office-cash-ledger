// Savings & Finance entries that are not linked to an institution.
//
// A deposit (cash out, category Savings & Financial) or a withdrawal received
// (cash in, source Financial Withdrawal) only appears on an institution's page
// when it has that institution attached. Entries saved before the Add popup had
// an Institution field - or saved without choosing one - are therefore invisible
// there. These two helpers find them and let the owner link each one, one at a
// time, through the app's normal edit path (only the institution is set; amount,
// date, category and balances never change).

import { db } from '../db/schema';
import { normalizeName } from './aliases';
import { editTransaction } from './ledger';
import type { Direction } from '../types';

export interface UnlinkedFinanceEntry {
  id: string;
  date: string;
  direction: Direction;
  amountPaisa: number;
  description: string;
}

export async function findFinanceEntriesWithoutInstitution(): Promise<UnlinkedFinanceEntry[]> {
  const [categories, cashInTypes] = await Promise.all([db.categories.toArray(), db.cashInTypes.toArray()]);
  const savingsCategoryIds = new Set(
    categories.filter((c) => normalizeName(c.name) === 'savings & financial').map((c) => c.id!),
  );
  const withdrawalTypeIds = new Set(
    cashInTypes.filter((t) => normalizeName(t.name) === 'financial withdrawal').map((t) => t.id!),
  );
  const rows = await db.transactions
    .filter(
      (t) =>
        !t.deletedAt &&
        t.institutionId == null &&
        ((t.direction === 'cash_out' && t.categoryId != null && savingsCategoryIds.has(t.categoryId)) ||
          (t.direction === 'cash_in' && t.cashInTypeId != null && withdrawalTypeIds.has(t.cashInTypeId))),
    )
    .toArray();
  return rows
    .map((t) => ({ id: t.id!, date: t.date, direction: t.direction, amountPaisa: t.amountPaisa, description: t.description }))
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
}

/** Attach an institution to one entry that has none. Returns false if nothing was changed. */
export async function linkEntryToInstitution(transactionId: string, institutionId: string): Promise<boolean> {
  const [tx, institution] = await Promise.all([db.transactions.get(transactionId), db.financialInstitutions.get(institutionId)]);
  if (!tx || tx.deletedAt || tx.institutionId != null || !institution) return false;
  await editTransaction(transactionId, { institutionId });
  return true;
}
