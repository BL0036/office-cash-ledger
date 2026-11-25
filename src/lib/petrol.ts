// Petrol with a bike attached: make sure it lands in the monthly petrol-per-bike
// report. That report (and the per-bike petrol totals) counts an entry only when
// its Expense Head is "Petrol". The Cash Out form leaves Expense Head on "None"
// unless chosen, so a Travel & Fuel entry with a bike but no head was silently
// left out. Two small helpers fix that without changing any accounting rule:
//   1. shouldPreselectPetrol - the forms pre-fill Petrol (visible, changeable).
//   2. findFuelEntriesWithoutHead / setFuelEntriesToPetrol - an opt-in clean-up
//      for entries that were already saved that way.

import { db } from '../db/schema';
import { normalizeName } from './aliases';
import { editTransaction } from './ledger';
import type { Direction } from '../types';

const FUEL_CATEGORY_NAME = 'travel & fuel';
const PETROL_HEAD_NAME = 'petrol';

/** Pick the active "Petrol" head out of a list of heads (case/spacing tolerant). */
export function findPetrolHead<T extends { name: string; active?: boolean }>(heads: T[]): T | undefined {
  return heads.find((h) => normalizeName(h.name) === PETROL_HEAD_NAME && h.active !== false);
}

/**
 * Pure rule: pre-fill Expense Head = Petrol when this is a Cash Out in
 * Travel & Fuel, a bike is attached, no head is chosen yet and the owner has not
 * touched the head field themselves (so choosing "None" on purpose sticks).
 */
export function shouldPreselectPetrol(args: {
  direction: Direction;
  vehicleId: string | null;
  expenseHeadId: string | null;
  headTouchedByUser: boolean;
  categoryName: string | undefined;
  petrolHeadId: string | null | undefined;
}): boolean {
  return (
    args.direction === 'cash_out' &&
    !!args.vehicleId &&
    !args.expenseHeadId &&
    !args.headTouchedByUser &&
    !!args.petrolHeadId &&
    normalizeName(args.categoryName ?? '') === FUEL_CATEGORY_NAME
  );
}

export interface FuelEntryNeedingHead {
  id: string;
  date: string;
  amountPaisa: number;
  vehicleId: string;
  description: string;
}

/** Saved Cash Out entries in Travel & Fuel that have a bike but no expense head (never deleted ones). */
export async function findFuelEntriesWithoutHead(): Promise<FuelEntryNeedingHead[]> {
  const fuelCategoryIds = new Set(
    (await db.categories.toArray()).filter((c) => normalizeName(c.name) === FUEL_CATEGORY_NAME).map((c) => c.id!),
  );
  if (fuelCategoryIds.size === 0) return [];
  const rows = await db.transactions
    .filter(
      (t) =>
        !t.deletedAt &&
        t.direction === 'cash_out' &&
        t.vehicleId != null &&
        t.expenseHeadId == null &&
        t.categoryId != null &&
        fuelCategoryIds.has(t.categoryId),
    )
    .toArray();
  return rows
    .map((t) => ({ id: t.id!, date: t.date, amountPaisa: t.amountPaisa, vehicleId: t.vehicleId!, description: t.description }))
    .sort((a, b) => (a.date < b.date ? 1 : -1));
}

/**
 * Give the listed entries the Petrol head. Goes through editTransaction, the
 * app's normal edit path, so the change syncs and nothing else about the entry
 * (amount, date, bike, category) changes - balances are not affected.
 * Returns how many entries were changed (0 if there is no Petrol head).
 */
export async function setFuelEntriesToPetrol(ids: string[]): Promise<number> {
  const fuelCategoryIds = new Set(
    (await db.categories.toArray()).filter((c) => normalizeName(c.name) === FUEL_CATEGORY_NAME).map((c) => c.id!),
  );
  const heads = (await db.expenseHeads.toArray()).filter((h) => fuelCategoryIds.has(h.categoryId));
  const petrol = findPetrolHead(heads);
  if (!petrol?.id) return 0;
  let changed = 0;
  for (const id of ids) {
    const t = await db.transactions.get(id);
    // Re-check at the moment of change: still live, still no head.
    if (!t || t.deletedAt || t.expenseHeadId != null) continue;
    await editTransaction(id, { expenseHeadId: petrol.id });
    changed++;
  }
  return changed;
}
