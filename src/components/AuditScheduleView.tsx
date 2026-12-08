import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db/schema';
import { BsDatePicker } from './BsDatePicker';
import { useLanguage } from '../lib/i18n';
import { downloadBlob } from '../lib/download';
import { workbookToBlob } from '../lib/excel';
import { parseRupeeInputToPaisa } from '../lib/money';
import { todayISO } from '../lib/dates';
import {
  EXCLUDE,
  MISC_HEADING_ID,
  buildAuditWorkbook,
  buildSchedule,
  categoryKey,
  defaultAuditSettings,
  fiscalYear,
  formatAuditAmount,
  formatBsLong,
  headKey,
  listFiscalYearStarts,
  loadAuditSettings,
  periodForCustomRange,
  periodForFiscalYear,
  resolveHeading,
  sameRangeOneYearEarlier,
  saveAuditSettings,
  type AuditSettings,
  type Period,
  type Schedule,
} from '../lib/auditSchedule';
import { adIsoToBS } from '../lib/bsCalendar';

// Reports -> Audit schedule: the year-end "Administrative and other expenses"
// page for the auditor, built from the Cash Out entries already saved. It only
// READS entries. What it saves (one synced setting) is: how your categories and
// heads map onto the auditor's headings, previous-year figures you type, and the
// organisation name. The schedule itself is always in English, like the
// auditor's page; the controls around it follow the app language.

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function AssignSelect({
  value,
  headings,
  onChange,
  tr,
}: {
  value: string;
  headings: { id: string; name: string }[];
  onChange: (v: string) => void;
  tr: (ne: string, en: string) => string;
}) {
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} className="field !py-1 !text-xs w-full min-w-[11rem]">
      <option value="">{tr('स्वचालित', 'Automatic')}</option>
      {headings.map((h) => (
        <option key={h.id} value={h.id}>
          {h.name}
        </option>
      ))}
      <option value={EXCLUDE}>{tr('समावेश नगर्ने (यो तालिकामा पर्दैन)', 'Not included (not part of this schedule)')}</option>
    </select>
  );
}

export function AuditScheduleView() {
  const { t: tr } = useLanguage();
  const [settings, setSettings] = useState<AuditSettings>(defaultAuditSettings());
  const [loaded, setLoaded] = useState(false);
  const [mode, setMode] = useState<'fy' | 'custom'>('fy');
  const [fyStart, setFyStart] = useState<number | null>(null);
  const [customFrom, setCustomFrom] = useState('');
  const [customTo, setCustomTo] = useState('');
  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openHeading, setOpenHeading] = useState<string | null>(null);
  const [editPrevious, setEditPrevious] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [newHeading, setNewHeading] = useState('');

  const categories = useLiveQuery(() => db.categories.toArray(), []);
  const heads = useLiveQuery(() => db.expenseHeads.toArray(), []);
  const yearRange = useLiveQuery(async () => {
    const first = await db.transactions.orderBy('date').first();
    const last = await db.transactions.orderBy('date').last();
    return { first: first?.date ?? null, last: last?.date ?? null };
  }, []);

  const todayIso = todayISO();
  const fyStarts = useMemo(
    () => (yearRange ? listFiscalYearStarts(yearRange.first, yearRange.last, todayIso) : []),
    [yearRange, todayIso],
  );

  // First load: the saved settings, and a sensible default period (the most
  // recent COMPLETED fiscal year - the one the auditor asks about - or the
  // current one if it is the only one).
  useEffect(() => {
    let cancelled = false;
    loadAuditSettings().then((s) => {
      if (cancelled) return;
      setSettings(s);
      setLoaded(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (fyStart == null && fyStarts.length > 0) setFyStart(fyStarts.length > 1 ? fyStarts[1] : fyStarts[0]);
  }, [fyStarts, fyStart]);
  useEffect(() => {
    if (!customFrom && !customTo) {
      const fy = fiscalYear(fyStarts.length > 1 ? fyStarts[1] : fyStarts[0] ?? 2082);
      setCustomFrom(fy.from);
      setCustomTo(fy.to);
    }
  }, [fyStarts, customFrom, customTo]);

  const periods = useMemo<{ current: Period; previous: Period } | null>(() => {
    try {
      if (mode === 'fy') {
        if (fyStart == null) return null;
        return { current: periodForFiscalYear(fyStart), previous: periodForFiscalYear(fyStart - 1) };
      }
      if (!customFrom || !customTo || customFrom > customTo) return null;
      const earlier = sameRangeOneYearEarlier(customFrom, customTo);
      return {
        current: periodForCustomRange(customFrom, customTo),
        previous: periodForCustomRange(earlier.from, earlier.to),
      };
    } catch {
      return null; // a date outside the supported Nepali calendar range
    }
  }, [mode, fyStart, customFrom, customTo]);

  const refresh = useCallback(async () => {
    if (!periods || !loaded) return;
    try {
      setError(null);
      setSchedule(await buildSchedule(periods.current, periods.previous, settings));
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('गणना असफल भयो।', 'Could not calculate.'));
    }
  }, [periods, settings, loaded, tr]);
  // Recalculate when the period or settings change, and when entries change.
  const entryStamp = useLiveQuery(async () => (await db.transactions.count()) + ':' + ((await db.transactions.orderBy('updatedAt').last())?.updatedAt ?? 0), []);
  useEffect(() => {
    void refresh();
  }, [refresh, entryStamp, categories, heads]);

  async function update(mutate: (s: AuditSettings) => AuditSettings) {
    const next = mutate(structuredClone(settings));
    setSettings(next);
    await saveAuditSettings(next);
  }

  function setPrevious(headingId: string, text: string) {
    if (!periods?.current.fyKey) return;
    const key = periods.current.fyKey;
    void update((s) => {
      const forYear = { ...(s.comparatives[key] ?? {}) };
      if (text.trim() === '') delete forYear[headingId];
      else {
        const paisa = parseRupeeInputToPaisa(text);
        if (paisa == null) return s;
        forYear[headingId] = paisa;
      }
      return { ...s, comparatives: { ...s.comparatives, [key]: forYear } };
    });
  }

  function clearTyped() {
    const key = periods?.current.fyKey;
    if (!key) return;
    void update((s) => {
      const rest = { ...s.comparatives };
      delete rest[key];
      return { ...s, comparatives: rest };
    });
  }

  function fileBase(): string {
    if (!periods) return 'administrative-expenses';
    return periods.current.fyKey
      ? `administrative-expenses-${periods.current.fyKey.replace('/', '-')}`
      : `administrative-expenses-${periods.current.from}_to_${periods.current.to}`;
  }

  function downloadExcel() {
    if (!schedule) return;
    downloadBlob(workbookToBlob(buildAuditWorkbook(schedule, settings)), `${fileBase()}.xlsx`);
  }

  function printSchedule() {
    if (!schedule) return;
    const rows = schedule.rows
      .map(
        (r) =>
          `<tr><td>${escapeHtml(r.name)}</td><td class="n">${formatAuditAmount(r.currentPaisa)}</td><td class="n">${formatAuditAmount(r.previousPaisa)}</td></tr>`,
      )
      .join('');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(settings.scheduleTitle)}</title>
<style>body{font-family:Arial,Helvetica,sans-serif;margin:32px;color:#111}h1{font-size:16px;margin:0}h2{font-size:14px;margin:4px 0 18px;font-weight:600}
table{border-collapse:collapse;width:100%;font-size:13px}th,td{padding:6px 8px;border:1px solid #444}th{background:#eee;text-align:left}
td.n,th.n{text-align:right;white-space:nowrap}tr.total td{font-weight:700;background:#f5f5f5}@media print{body{margin:12mm}}</style></head><body>
<h1>${escapeHtml(settings.organisationName)}</h1><h2>${escapeHtml(settings.scheduleTitle)}</h2>
<table><thead><tr><th>Particulars</th><th class="n">${escapeHtml(schedule.current.period.heading)}</th><th class="n">${escapeHtml(schedule.previous.period.heading)}</th></tr></thead>
<tbody>${rows}<tr class="total"><td>Total</td><td class="n">${formatAuditAmount(schedule.totalCurrentPaisa)}</td><td class="n">${formatAuditAmount(schedule.totalPreviousPaisa)}</td></tr></tbody></table>
<script>window.onload=function(){window.print()}</script></body></html>`;
    const w = window.open('', '_blank');
    if (!w) {
      setError(tr('प्रिन्ट विन्डो खुलेन — ब्राउजरमा पप-अप अनुमति दिनुहोस्, वा एक्सेल डाउनलोड गर्नुहोस्।', 'The print window did not open - allow pop-ups for this page, or download the Excel file instead.'));
      return;
    }
    w.document.write(html);
    w.document.close();
  }

  // ----- set-up helpers -----
  const headingOptions = settings.headings;
  function effectiveName(categoryName: string, headName: string | null, flowClass: string): string {
    const id = resolveHeading(settings, categoryName, headName, flowClass);
    if (id === EXCLUDE) return tr('समावेश छैन', 'Not included');
    return settings.headings.find((h) => h.id === id)?.name ?? 'Miscellaneous';
  }
  function storedFor(key: string): string {
    return settings.assignments[key] ?? '';
  }
  function setAssignment(key: string, value: string) {
    void update((s) => {
      const next = { ...s.assignments };
      if (value === '') delete next[key];
      else next[key] = value;
      return { ...s, assignments: next };
    });
  }
  function moveHeading(index: number, delta: number) {
    void update((s) => {
      const list = [...s.headings];
      const target = index + delta;
      if (target < 0 || target >= list.length) return s;
      [list[index], list[target]] = [list[target], list[index]];
      return { ...s, headings: list };
    });
  }
  function renameHeading(id: string, name: string) {
    void update((s) => ({ ...s, headings: s.headings.map((h) => (h.id === id ? { ...h, name } : h)) }));
  }
  function removeHeading(id: string) {
    void update((s) => ({
      ...s,
      headings: s.headings.filter((h) => h.id !== id),
      // choices that pointed at it fall back to Automatic
      assignments: Object.fromEntries(Object.entries(s.assignments).filter(([, v]) => v !== id)),
    }));
  }
  function addHeading() {
    const name = newHeading.trim();
    if (!name) return;
    const id = `custom-${Date.now().toString(36)}`;
    void update((s) => {
      const list = [...s.headings];
      const miscAt = list.findIndex((h) => h.id === MISC_HEADING_ID);
      list.splice(miscAt >= 0 ? miscAt : list.length, 0, { id, name }); // before Miscellaneous
      return { ...s, headings: list };
    });
    setNewHeading('');
  }

  const sortedCategories = useMemo(
    () => [...(categories ?? [])].filter((c) => c.direction === 'cash_out').sort((a, b) => a.name.localeCompare(b.name)),
    [categories],
  );

  return (
    <div className="space-y-4">
      <section className="card card-pad space-y-3">
        <div>
          <h2 className="panel-title">{tr('अडिट तालिका: प्रशासनिक तथा अन्य खर्च', 'Audit schedule: Administrative and other expenses')}</h2>
          <p className="text-xs text-ink-500">
            {tr(
              'सुरक्षित गरिएका नगद खर्च प्रविष्टिबाट आर्थिक वर्षको तालिका बनाउँछ। केही परिवर्तन हुँदैन — हेर्न, एक्सेल डाउनलोड वा प्रिन्ट गर्न मात्र।',
              'Built from the Cash Out entries you saved. Nothing in your ledger is changed - this only calculates, downloads and prints.',
            )}
          </p>
        </div>

        <div role="radiogroup" className="flex flex-wrap gap-4 text-sm">
          <label className="flex items-center gap-2">
            <input type="radio" name="audit-mode" checked={mode === 'fy'} onChange={() => setMode('fy')} />
            {tr('आर्थिक वर्ष', 'Fiscal year')}
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="audit-mode" checked={mode === 'custom'} onChange={() => setMode('custom')} />
            {tr('आफ्नै मिति', 'Custom dates')}
          </label>
        </div>

        {mode === 'fy' ? (
          <div className="flex flex-wrap items-center gap-3">
            <select
              value={fyStart ?? ''}
              onChange={(e) => setFyStart(Number(e.target.value))}
              className="field w-44"
              aria-label={tr('आर्थिक वर्ष', 'Fiscal year')}
            >
              {fyStarts.map((y) => (
                <option key={y} value={y}>
                  {fiscalYear(y).label}
                </option>
              ))}
            </select>
            {periods && (
              <span className="text-xs text-ink-500">
                {formatBsLong(adIsoToBS(periods.current.from))} – {formatBsLong(adIsoToBS(periods.current.to))} ·{' '}
                {tr('तुलना: अघिल्लो आर्थिक वर्ष', 'compared with the previous fiscal year')}
              </span>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-sm">{tr('देखि', 'From')}</span>
            <BsDatePicker value={customFrom} onChange={setCustomFrom} minYear={2070} maxYear={2090} />
            <span className="text-sm">{tr('सम्म', 'To')}</span>
            <BsDatePicker value={customTo} onChange={setCustomTo} minYear={2070} maxYear={2090} />
            <span className="text-xs text-ink-500">{tr('तुलना: एक वर्ष अघिको उही मिति', 'compared with the same dates one year earlier')}</span>
          </div>
        )}
        {mode === 'custom' && customFrom > customTo && (
          <p className="text-sm text-brick-600">{tr('सुरु मिति अन्त्य मितिभन्दा पछि हुन सक्दैन।', 'The start date cannot be after the end date.')}</p>
        )}
        {error && <p className="text-sm text-brick-600">{error}</p>}
      </section>

      <section className="card card-pad space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="text-sm font-semibold text-ink-900">{settings.organisationName || tr('(संस्थाको नाम सेटअपमा राख्नुहोस्)', '(set the organisation name in Set up)')}</p>
            <p className="text-sm text-ink-700">{settings.scheduleTitle}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button onClick={downloadExcel} disabled={!schedule} className="btn btn-teal btn-sm">
              {tr('एक्सेल डाउनलोड', 'Download Excel')}
            </button>
            <button onClick={printSchedule} disabled={!schedule} className="btn btn-secondary btn-sm">
              {tr('प्रिन्ट / PDF', 'Print / PDF')}
            </button>
            {periods?.current.fyKey && (
              <button onClick={() => setEditPrevious((v) => !v)} className="btn btn-secondary btn-sm">
                {editPrevious ? tr('अघिल्लो वर्ष सम्पादन बन्द', 'Done editing previous year') : tr('अघिल्लो वर्षको रकम राख्नुहोस्', 'Type previous-year figures')}
              </button>
            )}
            <button onClick={() => setSetupOpen((v) => !v)} className="btn btn-secondary btn-sm">
              {setupOpen ? tr('सेटअप बन्द', 'Close set up') : tr('सेटअप: शीर्षक र जोडा', 'Set up headings')}
            </button>
          </div>
        </div>

        {!schedule ? (
          <div className="empty-state flex items-center justify-center gap-2">
            <span className="spinner" aria-hidden="true" />
            {tr('गणना हुँदैछ…', 'Calculating…')}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm border-collapse">
              <thead>
                <tr className="bg-surface-100 text-left">
                  <th className="px-3 py-2 border border-line-300">Particulars</th>
                  <th className="px-3 py-2 border border-line-300 text-right whitespace-nowrap">{schedule.current.period.heading}</th>
                  <th className="px-3 py-2 border border-line-300 text-right whitespace-nowrap">{schedule.previous.period.heading}</th>
                </tr>
              </thead>
              <tbody>
                {schedule.rows.map((r) => {
                  const details = schedule.current.details.filter((d) => d.headingId === r.headingId);
                  const expanded = openHeading === r.headingId;
                  return (
                    <Fragment key={r.headingId}>
                      <tr>
                        <td className="px-3 py-1.5 border border-line-300">
                          <button
                            onClick={() => setOpenHeading(expanded ? null : r.headingId)}
                            className="text-left hover:text-teal-700 underline-offset-2 hover:underline"
                            aria-expanded={expanded}
                          >
                            {r.name}
                          </button>
                        </td>
                        <td className="px-3 py-1.5 border border-line-300 text-right figures">{formatAuditAmount(r.currentPaisa)}</td>
                        <td className="px-3 py-1.5 border border-line-300 text-right figures">
                          {editPrevious && periods?.current.fyKey ? (
                            <input
                              key={`${periods.current.fyKey}-${r.headingId}-${r.previousPaisa}`}
                              type="text"
                              inputMode="decimal"
                              defaultValue={r.previousIsManual ? String(r.previousPaisa / 100) : ''}
                              placeholder={formatAuditAmount(r.previousPaisa)}
                              onBlur={(e) => {
                                if (e.target.value !== (r.previousIsManual ? String(r.previousPaisa / 100) : '')) setPrevious(r.headingId, e.target.value);
                              }}
                              className="field !py-1 text-right w-36"
                              aria-label={`${r.name} - previous year`}
                            />
                          ) : (
                            <>
                              {formatAuditAmount(r.previousPaisa)}
                              {r.previousIsManual && <span title={tr('हातले राखिएको', 'typed in by you')} className="ml-1 text-amber-600">•</span>}
                            </>
                          )}
                        </td>
                      </tr>
                      {expanded && (
                        <tr>
                          <td colSpan={3} className="px-3 py-2 border border-line-300 bg-surface-50">
                            {details.length === 0 ? (
                              <p className="text-xs text-ink-500">{tr('यो अवधिमा कुनै प्रविष्टि छैन।', 'No entries in this period.')}</p>
                            ) : (
                              <ul className="divide-y divide-line-100 text-xs">
                                {details.map((d) => (
                                  <li key={d.transactionId} className="py-1 flex justify-between gap-3">
                                    <span className="truncate">
                                      {formatBsLong(adIsoToBS(d.date))} · {d.description} · {d.categoryName}
                                      {d.headName ? ` › ${d.headName}` : ''}
                                    </span>
                                    <span className="figures shrink-0">{formatAuditAmount(d.amountPaisa)}</span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
                <tr className="font-semibold bg-surface-100">
                  <td className="px-3 py-2 border border-line-300">Total</td>
                  <td className="px-3 py-2 border border-line-300 text-right figures">{formatAuditAmount(schedule.totalCurrentPaisa)}</td>
                  <td className="px-3 py-2 border border-line-300 text-right figures">{formatAuditAmount(schedule.totalPreviousPaisa)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}

        {editPrevious && periods?.current.fyKey && (
          <div className="flex flex-wrap items-center gap-3 text-xs text-ink-500">
            <span>
              {tr(
                'खाली ठाउँमा देखिएको रकम एपले आफ्नो प्रविष्टिबाट निकालेको हो। यहाँ रकम राखे त्यही प्रयोग हुन्छ (•)। खाली छाडे फेरि एपको रकम आउँछ।',
                'The grey number is what the app calculated from its own entries. Type a figure to use yours instead (marked •); clear the box to go back to the app\'s number.',
              )}
            </span>
            <button onClick={clearTyped} className="btn btn-secondary btn-sm">
              {tr('राखिएका सबै रकम हटाउनुहोस्', 'Clear all typed figures')}
            </button>
          </div>
        )}

        {schedule && (
          <div className="rounded-lg border border-line-300 p-3 text-xs space-y-1">
            <p className="font-semibold text-ink-900">{tr('नगद खाताससँग मिलान (हालको अवधि)', 'Ties back to the cash ledger (current period)')}</p>
            <p>
              {tr('अवधिमा जम्मा नगद खर्च', 'Total cash out in the period')}: <span className="figures">{formatAuditAmount(schedule.current.cashOutPaisa)}</span> ={' '}
              {tr('यो तालिकामा', 'in this schedule')} <span className="figures">{formatAuditAmount(schedule.current.includedPaisa)}</span> +{' '}
              {tr('यो तालिकामा नपर्ने', 'not part of this schedule')} <span className="figures">{formatAuditAmount(schedule.current.excludedPaisa)}</span>
            </p>
            {schedule.current.excluded.length > 0 && (
              <p className="text-ink-500">
                {tr('नपर्ने: ', 'Not included: ')}
                {schedule.current.excluded.map((e) => `${e.categoryName} ${formatAuditAmount(e.amountPaisa)}`).join(' · ')}
              </p>
            )}
          </div>
        )}

        {schedule && schedule.current.review.length > 0 && (
          <div className="rounded-lg border border-amber-100 bg-amber-50 p-3 text-xs space-y-1.5" data-testid="audit-review">
            <p className="font-semibold text-ink-900">
              {tr('जाँच्नुहोस्: यी वर्ग/शीर्ष "विविध" वा "समावेश छैन" मा परेका छन्', 'Review: these categories / heads landed in Miscellaneous or Not included')}
            </p>
            <ul className="divide-y divide-amber-100">
              {schedule.current.review.map((r) => (
                <li key={`${r.categoryName}|${r.headName ?? ''}|${r.landedIn}`} className="py-1 flex flex-wrap justify-between gap-x-3">
                  <span>
                    {r.categoryName}
                    {r.headName ? ` › ${r.headName}` : ''} → <strong>{r.landedIn === EXCLUDE ? tr('समावेश छैन', 'Not included') : tr('विविध', 'Miscellaneous')}</strong>{' '}
                    ({r.entryCount} {tr('प्रविष्टि', r.entryCount === 1 ? 'entry' : 'entries')})
                  </span>
                  <span className="figures">{formatAuditAmount(r.amountPaisa)}</span>
                </li>
              ))}
            </ul>
            <button onClick={() => setSetupOpen(true)} className="btn btn-secondary btn-sm">
              {tr('जोडा मिलाउनुहोस्', 'Fix mappings')}
            </button>
          </div>
        )}
      </section>

      {setupOpen && (
        <section className="card card-pad space-y-5">
          <div>
            <h3 className="panel-title mb-1">{tr('सेटअप', 'Set up')}</h3>
            <p className="text-xs text-ink-500">
              {tr(
                'तपाईंका वर्ग र शीर्षकलाई अडिटरको शीर्षकसँग जोड्नुहोस्। "स्वचालित" भनेको एपको सुझाव हो। परिवर्तन तुरुन्तै सुरक्षित हुन्छ र सबै उपकरणमा सिंक हुन्छ।',
                'Match your own categories and heads to the auditor\'s headings. "Automatic" means the app\'s suggestion. Changes save at once and sync to your other devices.',
              )}
            </p>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block text-sm">
              <span className="field-label">{tr('संस्थाको नाम (तालिकाको माथि)', 'Organisation name (top of the page)')}</span>
              <input
                key={settings.organisationName}
                defaultValue={settings.organisationName}
                onBlur={(e) => {
                  if (e.target.value !== settings.organisationName) void update((s) => ({ ...s, organisationName: e.target.value.trim() }));
                }}
                className="field"
              />
            </label>
            <label className="block text-sm">
              <span className="field-label">{tr('तालिकाको शीर्षक', 'Schedule title')}</span>
              <input
                key={settings.scheduleTitle}
                defaultValue={settings.scheduleTitle}
                onBlur={(e) => {
                  const v = e.target.value.trim();
                  if (v && v !== settings.scheduleTitle) void update((s) => ({ ...s, scheduleTitle: v }));
                }}
                className="field"
              />
            </label>
          </div>

          <div className="space-y-2">
            <h4 className="text-sm font-semibold text-ink-900">{tr('अडिटरका शीर्षक', 'Auditor\'s headings')}</h4>
            <ul className="space-y-1.5">
              {settings.headings.map((h, i) => (
                <li key={h.id} className="flex items-center gap-2">
                  <input
                    key={`${h.id}-${h.name}`}
                    defaultValue={h.name}
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      if (v && v !== h.name) renameHeading(h.id, v);
                    }}
                    className="field !py-1 flex-1"
                    aria-label={tr('शीर्षकको नाम', 'Heading name')}
                  />
                  <button onClick={() => moveHeading(i, -1)} disabled={i === 0} className="btn btn-secondary btn-sm" aria-label={tr('माथि', 'Move up')}>
                    ↑
                  </button>
                  <button onClick={() => moveHeading(i, 1)} disabled={i === settings.headings.length - 1} className="btn btn-secondary btn-sm" aria-label={tr('तल', 'Move down')}>
                    ↓
                  </button>
                  {h.id !== MISC_HEADING_ID ? (
                    <button onClick={() => removeHeading(h.id)} className="btn btn-secondary btn-sm" aria-label={tr('हटाउनुहोस्', 'Remove')}>
                      ✕
                    </button>
                  ) : (
                    <span className="w-9" />
                  )}
                </li>
              ))}
            </ul>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                addHeading();
              }}
              className="flex gap-2"
            >
              <input value={newHeading} onChange={(e) => setNewHeading(e.target.value)} placeholder={tr('नयाँ शीर्षक', 'New heading')} className="field !py-1 flex-1" />
              <button type="submit" disabled={!newHeading.trim()} className="btn btn-teal btn-sm">
                {tr('थप्नुहोस्', 'Add')}
              </button>
            </form>
            <p className="text-xs text-ink-500">
              {tr('"Miscellaneous" सधैं रहन्छ — कतै नमिलेका खर्च त्यहीँ जान्छन्।', '"Miscellaneous" always stays: anything not matched anywhere else goes there.')}
            </p>
          </div>

          <div className="space-y-2">
            <h4 className="text-sm font-semibold text-ink-900">{tr('तपाईंका वर्ग र शीर्षक', 'Your categories and heads')}</h4>
            <div className="overflow-x-auto">
              <table className="w-full text-sm border-collapse">
                <thead>
                  <tr className="bg-surface-100 text-left text-xs">
                    <th className="px-3 py-1.5 border border-line-300">{tr('तपाईंको वर्ग / शीर्षक', 'Your category / head')}</th>
                    <th className="px-3 py-1.5 border border-line-300">{tr('अडिटरको शीर्षक', 'Auditor\'s heading')}</th>
                    <th className="px-3 py-1.5 border border-line-300 text-ink-500">{tr('अहिले जान्छ', 'Goes to now')}</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedCategories.map((c) => {
                    const catHeads = (heads ?? []).filter((h) => h.categoryId === c.id).sort((a, b) => a.name.localeCompare(b.name));
                    return (
                      <Fragment key={c.id}>
                        <tr className="bg-surface-50">
                          <td className="px-3 py-1.5 border border-line-300 font-medium">{c.name}</td>
                          <td className="px-3 py-1.5 border border-line-300">
                            <AssignSelect value={storedFor(categoryKey(c.name))} headings={headingOptions} onChange={(v) => setAssignment(categoryKey(c.name), v)} tr={tr} />
                          </td>
                          <td className="px-3 py-1.5 border border-line-300 text-xs text-ink-500">{effectiveName(c.name, null, c.flowClass)}</td>
                        </tr>
                        {catHeads.map((h) => (
                          <tr key={h.id}>
                            <td className="px-3 py-1 border border-line-300 pl-8 text-ink-700">› {h.name}</td>
                            <td className="px-3 py-1 border border-line-300">
                              <AssignSelect value={storedFor(headKey(c.name, h.name))} headings={headingOptions} onChange={(v) => setAssignment(headKey(c.name, h.name), v)} tr={tr} />
                            </td>
                            <td className="px-3 py-1 border border-line-300 text-xs text-ink-500">{effectiveName(c.name, h.name, c.flowClass)}</td>
                          </tr>
                        ))}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
