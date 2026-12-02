import { db } from '../db/schema';
import type { FlowClass, LedgerDay, Transaction } from '../types';

/**
 * Ensure a LedgerDay row exists for `date`, creating one if needed.
 * Must only be called from within an active db.transaction() — it does
 * not open its own.
 *
 * A brand-new day's initial opening/manual flag is a best-effort guess;
 * `recalcCascadeFrom` (called right after, in the same transaction) is
 * what actually makes the stored values correct by walking the whole
 * chain from this day forward.
 */
async function ensureLedgerDay(date: string): Promise<LedgerDay> {
  const existing = await db.ledgerDays.get(date);
  if (existing) return existing;

  const anyDayExists = (await db.ledgerDays.count()) > 0;

  // Review fix: a ledger from before the synced starting balance existed keeps
  // its starting balance ONLY as the first day's manual opening. Creating an
  // EARLIER day would hand "first day" to the new row (opening 0) and the
  // cascade would then overwrite and lose that amount. Publish it as the
  // synced setting first, so it survives. Only when it is non-zero and no
  // setting exists yet (same rule as ensureOpeningBalanceSetting).
  if (anyDayExists && !(await db.ledgerSettings.get(OPENING_BALANCE_SETTING_ID))) {
    const first = await db.ledgerDays.orderBy('date').first();
    if (first && date < first.date && first.isManualOpening && first.openingBalancePaisa !== 0) {
      await db.ledgerSettings.put({
        id: OPENING_BALANCE_SETTING_ID,
        openingBalancePaisa: first.openingBalancePaisa,
        updatedAt: Date.now(),
      });
    }
  }

  const day: LedgerDay = {
    date,
    openingBalancePaisa: 0,
    cashInPaisa: 0,
    cashOutPaisa: 0,
    closingBalancePaisa: 0,
    // Day 1 = the very first LedgerDay row ever created for this ledger.
    // Every subsequent day (including ones created out of chronological
    // order — see README "Known limitations") is auto-computed.
    isManualOpening: !anyDayExists,
    recalculatedAt: Date.now(),
  };
  await db.ledgerDays.put(day);
  return day;
}

/** Id of the single synced row that holds the ledger's starting balance. */
export const OPENING_BALANCE_SETTING_ID = 'opening-balance';

async function computeDayTotals(date: string): Promise<{ cashIn: number; cashOut: number }> {
  const rows = await db.transactions.where('date').equals(date).toArray();
  let cashIn = 0;
  let cashOut = 0;
  for (const t of rows) {
    if (t.deletedAt) continue;
    if (t.direction === 'cash_in') cashIn += t.amountPaisa;
    else cashOut += t.amountPaisa;
  }
  return { cashIn, cashOut };
}

/**
 * Recompute `date` and every LATER existing LedgerDay, in date order,
 * propagating openingBalancePaisa forward from each day's closing.
 * Must only be called from within an active db.transaction() covering
 * both `transactions` and `ledgerDays`.
 *
 * This single function implements both business rules 4 and 5: when
 * `date` is the latest existing day, the loop below runs exactly once
 * (no subsequent days to cascade into); when earlier days exist after
 * it, they're all walked and updated too.
 *
 * Exported as of Phase 9 so lib/backup.ts's restore path can rebuild
 * every LedgerDay from imported transactions using this exact same
 * trusted logic, rather than trusting a backup file's cached LedgerDay
 * values — see backup.ts for why.
 */
export async function recalcCascadeFrom(date: string): Promise<void> {
  await ensureLedgerDay(date);

  // The starting balance of the whole ledger is the synced 'opening-balance'
  // setting. Only when none exists yet (a ledger from before it was
  // introduced, or an old backup) does the legacy rule apply: the manually
  // flagged first day's own opening.
  const openingSetting = await db.ledgerSettings.get(OPENING_BALANCE_SETTING_ID);

  const allDays = await db.ledgerDays.orderBy('date').toArray();
  const startIndex = allDays.findIndex((d) => d.date === date);
  if (startIndex === -1) {
    // Should be unreachable — ensureLedgerDay just created/confirmed it.
    throw new Error(`LedgerDay for ${date} not found during recalculation`);
  }

  for (let i = startIndex; i < allDays.length; i++) {
    const day = allDays[i];
    const opening =
      i === 0
        ? openingSetting
          ? openingSetting.openingBalancePaisa
          : day.isManualOpening
            ? day.openingBalancePaisa
            : 0
        : allDays[i - 1].closingBalancePaisa;

    const { cashIn, cashOut } = await computeDayTotals(day.date);
    const closing = opening + cashIn - cashOut;

    const updated: LedgerDay = {
      ...day,
      openingBalancePaisa: opening,
      cashInPaisa: cashIn,
      cashOutPaisa: cashOut,
      closingBalancePaisa: closing,
      recalculatedAt: Date.now(),
    };
    await db.ledgerDays.put(updated);
    allDays[i] = updated;
  }
}

/**
 * Resolve the flowClass a transaction should carry, from whichever
 * reference row it points to: the Category for cash_out, the CashInType
 * for cash_in. Falls back to 'other_movement' only if the referenced row
 * is somehow missing (shouldn't happen with a valid categoryId/
 * cashInTypeId, since Settings never deletes rows — only deactivates
 * them).
 */
async function resolveFlowClass(
  direction: Transaction['direction'],
  categoryId: string | null,
  cashInTypeId: string | null,
): Promise<FlowClass> {
  if (direction === 'cash_out' && categoryId != null) {
    const category = await db.categories.get(categoryId);
    if (category) return category.flowClass;
  }
  if (direction === 'cash_in' && cashInTypeId != null) {
    const cashInType = await db.cashInTypes.get(cashInTypeId);
    if (cashInType) return cashInType.flowClass;
  }
  return 'other_movement';
}

export type NewTransactionInput = Omit<
  Transaction,
  'id' | 'createdAt' | 'updatedAt' | 'deletedAt' | 'flowClass'
>;

export async function addTransaction(input: NewTransactionInput): Promise<string> {
  return db.transaction(
    'rw',
    db.transactions,
    db.ledgerDays,
    db.ledgerSettings,
    db.categories,
    db.cashInTypes,
    async () => {
      const now = Date.now();
      const flowClass = await resolveFlowClass(input.direction, input.categoryId, input.cashInTypeId);
      const id = crypto.randomUUID();
      await db.transactions.add({
        ...input,
        id,
        flowClass,
        createdAt: now,
        updatedAt: now,
        deletedAt: null,
      });
      await recalcCascadeFrom(input.date);
      return id;
    },
  );
}

export type EditableTransactionFields = Partial<
  Pick<
    Transaction,
    | 'amountPaisa'
    | 'categoryId'
    | 'expenseHeadId'
    | 'cashInTypeId'
    | 'description'
    | 'referenceNumber'
    | 'notes'
    | 'date'
    | 'staffId'
    | 'vehicleId'
    | 'institutionId'
  >
>;

export async function editTransaction(
  id: string,
  changes: EditableTransactionFields,
): Promise<void> {
  await db.transaction(
    'rw',
    db.transactions,
    db.ledgerDays,
    db.ledgerSettings,
    db.categories,
    db.cashInTypes,
    async () => {
      const existing = await db.transactions.get(id);
      if (!existing) throw new Error(`Transaction ${id} not found`);

      const originalDate = existing.date;

      // If the category/cash-in-type is changing, the flowClass copied
      // onto the transaction at creation time (Part A) needs to move with
      // it — additive to the existing edit flow, doesn't touch the
      // recalculation cascade below.
      let flowClassUpdate: { flowClass: FlowClass } | Record<string, never> = {};
      if ('categoryId' in changes || 'cashInTypeId' in changes) {
        const newCategoryId = 'categoryId' in changes ? changes.categoryId! : existing.categoryId;
        const newCashInTypeId =
          'cashInTypeId' in changes ? changes.cashInTypeId! : existing.cashInTypeId;
        const flowClass = await resolveFlowClass(existing.direction, newCategoryId, newCashInTypeId);
        flowClassUpdate = { flowClass };
      }

      await db.transactions.update(id, { ...changes, ...flowClassUpdate, updatedAt: Date.now() });

      const newDate = changes.date ?? originalDate;
      // Recalculate from whichever date is earlier, so both the old day's
      // totals (amount moved away) and the new day's totals (amount moved
      // in) — and everything after both — end up correct.
      const earliest = originalDate < newDate ? originalDate : newDate;
      await recalcCascadeFrom(earliest);
      if (newDate !== earliest) {
        await recalcCascadeFrom(newDate);
      }
    },
  );
}

export async function softDeleteTransaction(id: string): Promise<void> {
  await db.transaction('rw', db.transactions, db.ledgerDays, db.ledgerSettings, async () => {
    const existing = await db.transactions.get(id);
    if (!existing) throw new Error(`Transaction ${id} not found`);
    await db.transactions.update(id, { deletedAt: Date.now(), updatedAt: Date.now() });
    await recalcCascadeFrom(existing.date);
  });
}

/** The date of the earliest LedgerDay row (the start of the whole chain), or null if there are none. */
export async function getEarliestLedgerDate(): Promise<string | null> {
  const first = await db.ledgerDays.orderBy('date').first();
  return first ? first.date : null;
}

/**
 * Set the one-time starting (opening) balance of the ledger.
 *
 * Only the EARLIEST day in the ledger can have its opening set by hand -
 * every later day's opening is the previous day's closing. recalcCascadeFrom
 * only honours a manual opening on the earliest row, so a manual opening
 * typed on any later day would be silently thrown away; we therefore refuse
 * that case with a clear message instead of "saving" something that does not
 * stick.
 *
 * If the earliest row is not currently flagged as the manual anchor (this
 * happens when someone browses to an earlier date after Day 1 already
 * existed, which creates an earlier row), editing it here is an explicit
 * request to re-anchor the ledger there: the flag moves to the earliest day
 * and the typed amount becomes its opening. The old anchor's own opening was
 * already being ignored by the cascade, so no effective balance is lost.
 */
export async function setManualOpeningBalance(date: string, openingPaisa: number): Promise<void> {
  await db.transaction('rw', db.transactions, db.ledgerDays, db.ledgerSettings, async () => {
    const day = await db.ledgerDays.get(date);
    if (!day) throw new Error(`LedgerDay for ${date} not found`);
    const earliest = await db.ledgerDays.orderBy('date').first();
    if (!earliest || earliest.date !== date) {
      throw new Error(
        `Only the first day of the ledger (${earliest ? earliest.date : date}) can have its opening balance set. Later days continue from the previous day's closing.`,
      );
    }
    if (!day.isManualOpening) {
      const oldAnchors = await db.ledgerDays.filter((d) => d.isManualOpening).toArray();
      for (const old of oldAnchors) {
        await db.ledgerDays.put({ ...old, isManualOpening: false });
      }
      await db.ledgerDays.put({ ...day, isManualOpening: true, openingBalancePaisa: openingPaisa });
    } else {
      await db.ledgerDays.put({ ...day, openingBalancePaisa: openingPaisa });
    }
    // The synced source of truth for the starting balance (last write wins by
    // updatedAt across devices, like every other synced table).
    await db.ledgerSettings.put({
      id: OPENING_BALANCE_SETTING_ID,
      openingBalancePaisa: openingPaisa,
      updatedAt: Date.now(),
    });
    await recalcCascadeFrom(date);
  });
}

/** Load (creating if necessary) the LedgerDay for `date`. */
export async function getOrCreateLedgerDay(date: string): Promise<LedgerDay> {
  return db.transaction('rw', db.transactions, db.ledgerDays, db.ledgerSettings, async () => {
    const existing = await db.ledgerDays.get(date);
    if (existing) return existing;
    await recalcCascadeFrom(date);
    const created = await db.ledgerDays.get(date);
    if (!created) throw new Error(`Failed to create LedgerDay for ${date}`);
    return created;
  });
}

/**
 * One-time bridge for ledgers created before the starting balance was synced.
 * If there is no synced 'opening-balance' row yet and the first day currently
 * starts from a NON-ZERO balance (so someone really did set it on this device),
 * publish that value as the synced row. A zero (or absent) starting balance
 * creates nothing, so a fresh device can never overwrite another device's real
 * value with 0. Safe to call on every start and before every sync.
 */
export async function ensureOpeningBalanceSetting(updatedAt: number = Date.now()): Promise<void> {
  await db.transaction('rw', db.ledgerDays, db.ledgerSettings, async () => {
    if (await db.ledgerSettings.get(OPENING_BALANCE_SETTING_ID)) return;
    const first = await db.ledgerDays.orderBy('date').first();
    if (!first || first.openingBalancePaisa === 0) return;
    // `updatedAt` is passed in by syncNow as its own cutoff time so the row is
    // inside the window of the very sync that publishes it (a row stamped a
    // moment AFTER the cutoff would wait for the next sync).
    await db.ledgerSettings.put({
      id: OPENING_BALANCE_SETTING_ID,
      openingBalancePaisa: first.openingBalancePaisa,
      updatedAt,
    });
  });
}
