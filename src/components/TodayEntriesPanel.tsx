import { useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { DateNav } from './DateNav';
import { useLanguage } from '../lib/i18n';
import { db } from '../db/schema';
import { todayISO } from '../lib/dates';
import { formatPaisaAsRupees } from '../lib/money';
import type { Transaction } from '../types';

interface Row {
  id: string;
  description: string;
  detail: string;
  amountPaisa: number;
}

function EntryColumn({
  title,
  tone,
  rows,
  total,
  emptyText,
}: {
  title: string;
  tone: 'teal' | 'brick';
  rows: Row[];
  total: number;
  emptyText: string;
}) {
  const toneText = tone === 'teal' ? 'text-teal-700' : 'text-brick-700';
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-2 border-b border-line-200 pb-1.5">
        <p className={`text-sm font-semibold ${toneText}`}>
          {title} <span className="text-xs font-normal text-ink-400">({rows.length})</span>
        </p>
        <p className={`text-sm font-semibold figures ${toneText}`}>{formatPaisaAsRupees(total)}</p>
      </div>
      {rows.length === 0 ? (
        <p className="py-3 text-[13px] text-ink-400">{emptyText}</p>
      ) : (
        <ul className="divide-y divide-line-100">
          {rows.map((r) => (
            <li key={r.id} className="flex items-start justify-between gap-3 py-2">
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-ink-900 break-words">{r.description || '—'}</p>
                {r.detail && <p className="text-[11px] text-ink-400 break-words">{r.detail}</p>}
              </div>
              <p className={`shrink-0 text-[13px] font-semibold figures ${toneText}`}>{formatPaisaAsRupees(r.amountPaisa)}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * Dashboard: every entry of ONE day (today by default), Cash In and Cash Out side by side
 * (stacked on a phone), so the owner can watch the day without opening the entry page or the
 * Daily Ledger. Previous / Next / date picker look at older days. Read-only and live: it
 * updates by itself when an entry is saved or a sync brings one in.
 */
export function TodayEntriesPanel() {
  const { t } = useLanguage();
  const [date, setDate] = useState(todayISO());
  const isToday = date === todayISO();
  const data = useLiveQuery(async () => {
    const [txs, cats, heads, inTypes, staff, vehicles, insts, day] = await Promise.all([
      db.transactions.where('date').equals(date).toArray(),
      db.categories.toArray(),
      db.expenseHeads.toArray(),
      db.cashInTypes.toArray(),
      db.staff.toArray(),
      db.vehicles.toArray(),
      db.financialInstitutions.toArray(),
      db.ledgerDays.get(date),
    ]);
    const nameOf = (list: { id?: string; name: string }[]) => new Map(list.map((x) => [x.id, x.name]));
    const cat = nameOf(cats), head = nameOf(heads), inType = nameOf(inTypes), stf = nameOf(staff), veh = nameOf(vehicles), ins = nameOf(insts);
    const live = txs.filter((t: Transaction) => !t.deletedAt).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
    const toRow = (t: Transaction): Row => {
      const parts: string[] = [];
      if (t.direction === 'cash_in') {
        if (t.cashInTypeId && inType.get(t.cashInTypeId)) parts.push(inType.get(t.cashInTypeId)!);
      } else {
        const c = t.categoryId ? cat.get(t.categoryId) : null;
        const h = t.expenseHeadId ? head.get(t.expenseHeadId) : null;
        if (c) parts.push(h ? `${c} › ${h}` : c);
      }
      if (t.staffId && stf.get(t.staffId)) parts.push(stf.get(t.staffId)!);
      if (t.vehicleId && veh.get(t.vehicleId)) parts.push(veh.get(t.vehicleId)!);
      if (t.institutionId && ins.get(t.institutionId)) parts.push(ins.get(t.institutionId)!);
      return { id: t.id!, description: t.description, detail: parts.join(' · '), amountPaisa: t.amountPaisa };
    };
    const ins_ = live.filter((t) => t.direction === 'cash_in').map(toRow);
    const outs = live.filter((t) => t.direction === 'cash_out').map(toRow);
    return {
      ins: ins_,
      outs,
      inTotal: ins_.reduce((s, r) => s + r.amountPaisa, 0),
      outTotal: outs.reduce((s, r) => s + r.amountPaisa, 0),
      opening: day ? day.openingBalancePaisa : null,
      closing: day ? day.closingBalancePaisa : null,
    };
  }, [date]);

  return (
    <div className="card card-pad space-y-3" data-testid="today-entries">
      <div>
        <p className="panel-title mb-2">
          {isToday ? t('आजका कारोबार', "Today's entries") : t('कारोबार', 'Entries')}
        </p>
        <DateNav date={date} onChange={setDate} />
        {!isToday && (
          <p className="mt-2 text-xs text-ink-500" data-testid="dash-old-day">
            {t('तपाईं पुरानो दिन हेर्दै हुनुहुन्छ।', 'You are looking at an older day.')}{' '}
            <button onClick={() => setDate(todayISO())} className="font-semibold text-teal-700 underline underline-offset-2">
              {t('आजमा फर्कनुहोस्', 'Back to today')}
            </button>
          </p>
        )}
      </div>
      {!data ? (
        <p className="text-[13px] text-ink-400">{t('लोड हुँदैछ…', 'Loading…')}</p>
      ) : (
        <>
          {data.opening != null && data.closing != null && (
            <div className="flex flex-wrap gap-x-6 gap-y-1 text-xs text-ink-500">
              <span>
                {t('सुरुको नगद', 'Opening')}: <strong className="figures text-ink-900">{formatPaisaAsRupees(data.opening)}</strong>
              </span>
              <span>
                {t('अन्तिम नगद', 'Closing')}: <strong className="figures text-ink-900">{formatPaisaAsRupees(data.closing)}</strong>
              </span>
            </div>
          )}
          <div className="grid grid-cols-1 gap-5 md:grid-cols-2">
            <EntryColumn
              title={t('नगद आम्दानी', 'Cash In')}
              tone="teal"
              rows={data.ins}
              total={data.inTotal}
              emptyText={isToday ? t('आज कुनै नगद आम्दानी छैन।', 'No cash in today.') : t('यो दिन कुनै नगद आम्दानी छैन।', 'No cash in on this day.')}
            />
            <EntryColumn
              title={t('नगद खर्च', 'Cash Out')}
              tone="brick"
              rows={data.outs}
              total={data.outTotal}
              emptyText={isToday ? t('आज कुनै नगद खर्च छैन।', 'No cash out today.') : t('यो दिन कुनै नगद खर्च छैन।', 'No cash out on this day.')}
            />
          </div>
        </>
      )}
    </div>
  );
}
