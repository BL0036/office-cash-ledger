// Same-name matching for built-in categories, expense heads and cash-in types.
//
// Why this exists: before built-ins had fixed ids, every device created its own
// "Advance", "Salary", "Petrol" ... with a random id, and Cloud Sync merged them
// into TWO rows with the same name. Code that finds "the Advance head" by name
// then picked just one of them, so entries filed under the other copy were left
// out of staff advance totals, salary history, the petrol-per-bike report and
// institution totals. These helpers let those lookups treat every same-named
// copy (a copy of a head must also sit under a same-named category) as the same
// head - read-only, nothing in the database is changed, merged or deleted.

import { db } from '../db/schema';

/** Case-, spacing- and edge-space-insensitive form of a name, for comparing. */
export function normalizeName(name: string): string {
  return name.trim().replace(/\s+/g, ' ').toLowerCase();
}

/**
 * Every expense-head id that is the same head as any of `headIds`: same
 * normalized name, under a category with the same normalized name. The input
 * ids are always included. Unknown ids are returned unchanged.
 */
export async function expandExpenseHeadIds(headIds: string[]): Promise<string[]> {
  if (headIds.length === 0) return [];
  const [heads, categories] = await Promise.all([db.expenseHeads.toArray(), db.categories.toArray()]);
  const categoryName = new Map(categories.map((c) => [c.id!, normalizeName(c.name)]));
  const keyOf = (h: { categoryId: string; name: string }) =>
    `${categoryName.get(h.categoryId) ?? h.categoryId}|${normalizeName(h.name)}`;
  const wanted = new Set<string>();
  const byId = new Map(heads.map((h) => [h.id!, h]));
  for (const id of headIds) {
    const h = byId.get(id);
    if (h) wanted.add(keyOf(h));
  }
  const out = new Set<string>(headIds);
  for (const h of heads) if (wanted.has(keyOf(h))) out.add(h.id!);
  return Array.from(out);
}

/** Every category id with the same normalized name as any of `categoryIds` (inputs included). */
export async function expandCategoryIds(categoryIds: string[]): Promise<string[]> {
  if (categoryIds.length === 0) return [];
  const categories = await db.categories.toArray();
  const byId = new Map(categories.map((c) => [c.id!, c]));
  const names = new Set<string>();
  for (const id of categoryIds) {
    const c = byId.get(id);
    if (c) names.add(normalizeName(c.name));
  }
  const out = new Set<string>(categoryIds);
  for (const c of categories) if (names.has(normalizeName(c.name))) out.add(c.id!);
  return Array.from(out);
}
