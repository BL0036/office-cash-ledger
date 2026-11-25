// Duplicate built-ins: report them, and switch off the UNUSED extra copies.
//
// Duplicates came from every device creating its own built-in rows with random
// ids before they had fixed ids; Cloud Sync then merged them into two rows with
// the same name. This module never deletes, merges or re-points anything:
//   - findDuplicateGroups(): read-only report with how much each copy is used.
//   - planUnusedDuplicateHiding() / hideUnusedDuplicates(): switches OFF (active
//     = false, which is reversible in Settings) only copies that nothing refers
//     to. A copy that has entries (or an active expense head under it) is never
//     touched, so every historical entry keeps showing its category name.

import { db } from '../db/schema';
import { normalizeName } from './aliases';
import { setCashInTypeActive, setCategoryActive, setExpenseHeadActive } from './referenceData';

export type DuplicateKind = 'category' | 'expenseHead' | 'cashInType';

export interface DuplicateCopy {
  id: string;
  name: string;
  active: boolean;
  /** Entries (not deleted) that use this copy; for a category also counts its active expense heads. */
  usage: number;
}

export interface DuplicateGroup {
  kind: DuplicateKind;
  /** Display name, e.g. "Food" or "Food › Khaja". */
  label: string;
  copies: DuplicateCopy[];
}

export interface HidePlanItem {
  kind: DuplicateKind;
  id: string;
  label: string;
}

interface Analysis {
  groups: DuplicateGroup[];
  hide: HidePlanItem[];
}

async function analyse(): Promise<Analysis> {
  const [categories, heads, cashInTypes, transactions] = await Promise.all([
    db.categories.toArray(),
    db.expenseHeads.toArray(),
    db.cashInTypes.toArray(),
    db.transactions.toArray(),
  ]);
  const live = transactions.filter((t) => !t.deletedAt);
  const countBy = (pick: (t: (typeof live)[number]) => string | null) => {
    const m = new Map<string, number>();
    for (const t of live) {
      const k = pick(t);
      if (k != null) m.set(k, (m.get(k) ?? 0) + 1);
    }
    return m;
  };
  const byCategory = countBy((t) => t.categoryId);
  const byHead = countBy((t) => t.expenseHeadId);
  const byType = countBy((t) => t.cashInTypeId);
  const categoryName = new Map(categories.map((c) => [c.id!, c.name]));

  const groups: DuplicateGroup[] = [];
  const hide: HidePlanItem[] = [];
  const hiddenHeadIds = new Set<string>();

  const keeperOf = (copies: DuplicateCopy[]): DuplicateCopy =>
    [...copies].sort((a, b) => b.usage - a.usage || Number(b.active) - Number(a.active) || (a.id < b.id ? -1 : 1))[0];

  // Expense heads first (a category's usage depends on which of its heads survive).
  const headBuckets = new Map<string, typeof heads>();
  for (const h of heads) {
    const key = `${normalizeName(categoryName.get(h.categoryId) ?? h.categoryId)}|${normalizeName(h.name)}`;
    headBuckets.set(key, [...(headBuckets.get(key) ?? []), h]);
  }
  for (const bucket of headBuckets.values()) {
    if (bucket.length < 2) continue;
    const copies: DuplicateCopy[] = bucket.map((h) => ({ id: h.id!, name: h.name, active: h.active, usage: byHead.get(h.id!) ?? 0 }));
    const keeper = keeperOf(copies);
    groups.push({ kind: 'expenseHead', label: `${categoryName.get(bucket[0].categoryId) ?? '?'} › ${bucket[0].name}`, copies });
    for (const c of copies) {
      if (c.id !== keeper.id && c.usage === 0 && c.active) {
        hide.push({ kind: 'expenseHead', id: c.id, label: `${categoryName.get(bucket.find((b) => b.id === c.id)!.categoryId) ?? '?'} › ${c.name}` });
        hiddenHeadIds.add(c.id);
      }
    }
  }

  const catBuckets = new Map<string, typeof categories>();
  for (const c of categories) {
    const key = normalizeName(c.name);
    catBuckets.set(key, [...(catBuckets.get(key) ?? []), c]);
  }
  for (const bucket of catBuckets.values()) {
    if (bucket.length < 2) continue;
    const copies: DuplicateCopy[] = bucket.map((c) => ({
      id: c.id!,
      name: c.name,
      active: c.active,
      // entries using it + expense heads under it that will still be active
      usage:
        (byCategory.get(c.id!) ?? 0) +
        heads.filter((h) => h.categoryId === c.id && h.active && !hiddenHeadIds.has(h.id!)).length,
    }));
    const keeper = keeperOf(copies);
    groups.push({ kind: 'category', label: bucket[0].name, copies });
    for (const c of copies) {
      if (c.id !== keeper.id && c.usage === 0 && c.active) hide.push({ kind: 'category', id: c.id, label: c.name });
    }
  }

  const typeBuckets = new Map<string, typeof cashInTypes>();
  for (const t of cashInTypes) {
    const key = normalizeName(t.name);
    typeBuckets.set(key, [...(typeBuckets.get(key) ?? []), t]);
  }
  for (const bucket of typeBuckets.values()) {
    if (bucket.length < 2) continue;
    const copies: DuplicateCopy[] = bucket.map((t) => ({ id: t.id!, name: t.name, active: t.active, usage: byType.get(t.id!) ?? 0 }));
    const keeper = keeperOf(copies);
    groups.push({ kind: 'cashInType', label: bucket[0].name, copies });
    for (const c of copies) {
      if (c.id !== keeper.id && c.usage === 0 && c.active) hide.push({ kind: 'cashInType', id: c.id, label: c.name });
    }
  }

  return { groups, hide };
}

/** Read-only: every set of same-named copies, with how many entries each has. */
export async function findDuplicateGroups(): Promise<DuplicateGroup[]> {
  return (await analyse()).groups;
}

/** Read-only: exactly what hideUnusedDuplicates() would switch off. */
export async function planUnusedDuplicateHiding(): Promise<HidePlanItem[]> {
  return (await analyse()).hide;
}

/** Switch OFF the unused extra copies (reversible in Settings). Returns how many were switched off. */
export async function hideUnusedDuplicates(): Promise<number> {
  const plan = await planUnusedDuplicateHiding();
  // Heads first, then categories, then cash-in types (same order the plan was made in).
  for (const item of plan) {
    if (item.kind === 'expenseHead') await setExpenseHeadActive(item.id, false);
    else if (item.kind === 'category') await setCategoryActive(item.id, false);
    else await setCashInTypeActive(item.id, false);
  }
  return plan.length;
}
