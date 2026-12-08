// "Usual Staff / Vehicle / Institution" for a description, learned from the
// owner's own history. Pure helper + a thin database reader.
//
// Rule: look at past (not deleted) entries of the same direction whose
// description is the same (ignoring capital letters and extra spaces). For each
// of Staff, Vehicle and Institution, the most frequently used one is suggested -
// but only if it was used at least MIN_USES times. Ties go to the most recently
// used. Nothing is ever saved by this: it only proposes values that stay
// visible and editable.

import { db } from '../db/schema';
import { normalizeName } from './aliases';
import type { Direction } from '../types';

export const MIN_USES = 2;

export interface UsualLinks {
  staffId?: string;
  vehicleId?: string;
  institutionId?: string;
}

export interface HistoryRow {
  direction: Direction;
  description: string;
  date: string;
  createdAt?: number;
  deletedAt?: number | null;
  staffId?: string | null;
  vehicleId?: string | null;
  institutionId?: string | null;
}

type LinkKey = keyof UsualLinks;
const KEYS: LinkKey[] = ['staffId', 'vehicleId', 'institutionId'];

export function computeUsualLinks(rows: HistoryRow[], description: string, direction: Direction): UsualLinks {
  const wanted = normalizeName(description);
  const out: UsualLinks = {};
  if (wanted.length < 2) return out;
  const tallies: Record<LinkKey, Map<string, { n: number; last: string }>> = {
    staffId: new Map(),
    vehicleId: new Map(),
    institutionId: new Map(),
  };
  for (const r of rows) {
    if (r.deletedAt || r.direction !== direction) continue;
    if (normalizeName(r.description) !== wanted) continue;
    const stamp = `${r.date}|${String(r.createdAt ?? 0).padStart(15, '0')}`;
    for (const k of KEYS) {
      const id = r[k];
      if (!id) continue;
      const cur = tallies[k].get(id);
      if (cur) {
        cur.n++;
        if (stamp > cur.last) cur.last = stamp;
      } else {
        tallies[k].set(id, { n: 1, last: stamp });
      }
    }
  }
  for (const k of KEYS) {
    let best: { id: string; n: number; last: string } | null = null;
    for (const [id, v] of tallies[k]) {
      if (!best || v.n > best.n || (v.n === best.n && v.last > best.last)) best = { id, ...v };
    }
    if (best && best.n >= MIN_USES) out[k] = best.id;
  }
  return out;
}

/** Reads the history from the database (one pass over the entries; call it debounced, not on every keystroke). */
export async function learnUsualLinks(description: string, direction: Direction): Promise<UsualLinks> {
  const wanted = normalizeName(description);
  if (wanted.length < 2) return {};
  const rows: HistoryRow[] = [];
  await db.transactions
    .where('direction')
    .equals(direction)
    .each((t) => {
      if (t.deletedAt) return;
      if (normalizeName(t.description) === wanted) rows.push(t);
    });
  return computeUsualLinks(rows, description, direction);
}
