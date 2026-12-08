// Year-end "Administrative and other expenses" schedule for the auditor.
//
// Built entirely from entries already saved in the ledger: Cash Out entries in a
// date range, grouped under the auditor's headings (Rent, Audit Fee, Fuel
// Expenses ...) through a mapping from the owner's categories / expense heads to
// those headings. Nothing is written to any transaction - this module only reads
// them; the only things it saves are the owner's mapping choices, manual
// previous-year figures and the organisation name (one synced `reportSettings`
// row).
//
// Nepali fiscal year: Shrawan 1 (BS year Y) to the last day of Ashad (BS year
// Y+1), e.g. 2081/82 = Shrawan 1, 2081 .. Ashad 32, 2082 (Ashad has 31 or 32 days).

import * as XLSX from 'xlsx';
import { db } from '../db/schema';
import { normalizeName } from './aliases';
import { adIsoToBS, bsToAdIso, daysInBsMonth, type BSDate } from './bsCalendar';

export const AUDIT_SETTINGS_ID = 'audit-schedule';
export const MISC_HEADING_ID = 'misc';
/** Freight the owner pays for goods he sold (Transport Fare / Gadi Bhada). Not Travelling. */
export const FREIGHT_HEADING_ID = 'freight-transport';
/** Assignment value meaning "not part of this schedule". */
export const EXCLUDE = '__exclude';

export interface AuditHeading {
  id: string;
  name: string;
}

export interface AuditSettings {
  organisationName: string;
  scheduleTitle: string;
  /** Ordered headings of the schedule. */
  headings: AuditHeading[];
  /**
   * The owner's choices. Key `c:<category>` (all heads of a category) or
   * `h:<category>|<head>` (one head); names are lower-cased/trimmed so the
   * choice survives duplicates, restores and syncing. Value: a heading id, or EXCLUDE.
   */
  assignments: Record<string, string>;
  /** Manual previous-year figures: report-year key (e.g. '2082/83') -> heading id -> paisa. */
  comparatives: Record<string, Record<string, number>>;
  /** Built-in headings already offered to this owner (so one he deleted is not added back). */
  builtinsSeen?: string[];
}

export const DEFAULT_HEADINGS: AuditHeading[] = [
  { id: 'printing-stationery', name: 'Printing and stationery' },
  { id: 'rent', name: 'Rent' },
  { id: 'audit-fee', name: 'Audit Fee' },
  { id: 'communication', name: 'Communication' },
  { id: 'water-electricity', name: 'Water and electricity' },
  { id: 'bank-charges', name: 'Bank charges and commission' },
  { id: 'travelling', name: 'Travelling' },
  { id: FREIGHT_HEADING_ID, name: 'Freight and transportation' },
  { id: 'insurance', name: 'Insurance' },
  { id: 'refreshment', name: 'Refreshment' },
  { id: 'fuel', name: 'Fuel Expenses' },
  { id: 'books-periodicals', name: 'Book and periodicals' },
  { id: 'registration-renewals', name: 'Registration and renewals' },
  { id: 'tea-tiffin', name: 'Tea and tiffin' },
  { id: MISC_HEADING_ID, name: 'Miscellaneous' },
];

export function defaultAuditSettings(): AuditSettings {
  return {
    organisationName: '',
    scheduleTitle: 'Administrative and other expenses',
    headings: DEFAULT_HEADINGS.map((h) => ({ ...h })),
    assignments: {},
    comparatives: {},
    builtinsSeen: [FREIGHT_HEADING_ID],
  };
}

// ---------------------------------------------------------------------------
// Settings (one synced row)
// ---------------------------------------------------------------------------

export async function loadAuditSettings(): Promise<AuditSettings> {
  const base = defaultAuditSettings();
  const row = await db.reportSettings.get(AUDIT_SETTINGS_ID);
  if (!row) return base;
  try {
    const saved = JSON.parse(row.valueJson) as Partial<AuditSettings>;
    const headings =
      Array.isArray(saved.headings) && saved.headings.length > 0
        ? saved.headings.filter((h) => h && typeof h.id === 'string' && typeof h.name === 'string')
        : base.headings;
    // Miscellaneous must always exist, because it catches everything not assigned elsewhere.
    if (!headings.some((h) => h.id === MISC_HEADING_ID)) headings.push({ id: MISC_HEADING_ID, name: 'Miscellaneous' });
    // A heading added in a newer version (Freight and transportation) is offered ONCE to an
    // owner who already saved his own list: placed after Travelling (else before Miscellaneous).
    // Nothing else in his list, names or mappings changes.
    const seen = Array.isArray(saved.builtinsSeen) ? saved.builtinsSeen.filter((x) => typeof x === 'string') : [];
    if (!seen.includes(FREIGHT_HEADING_ID)) {
      if (!headings.some((h) => h.id === FREIGHT_HEADING_ID)) {
        const at = headings.findIndex((h) => h.id === 'travelling');
        const pos = at >= 0 ? at + 1 : headings.findIndex((h) => h.id === MISC_HEADING_ID);
        headings.splice(pos < 0 ? headings.length : pos, 0, { id: FREIGHT_HEADING_ID, name: 'Freight and transportation' });
      }
      seen.push(FREIGHT_HEADING_ID);
    }
    return {
      organisationName: typeof saved.organisationName === 'string' ? saved.organisationName : base.organisationName,
      scheduleTitle: typeof saved.scheduleTitle === 'string' && saved.scheduleTitle.trim() ? saved.scheduleTitle : base.scheduleTitle,
      headings,
      assignments: saved.assignments && typeof saved.assignments === 'object' ? saved.assignments : {},
      comparatives: saved.comparatives && typeof saved.comparatives === 'object' ? saved.comparatives : {},
      builtinsSeen: seen,
    };
  } catch {
    return base; // unreadable row: fall back to defaults, never crash the report
  }
}

export async function saveAuditSettings(settings: AuditSettings): Promise<void> {
  await db.reportSettings.put({
    id: AUDIT_SETTINGS_ID,
    valueJson: JSON.stringify(settings),
    updatedAt: Date.now(),
  });
}

// ---------------------------------------------------------------------------
// Fiscal years (Nepal: Shrawan 1 .. end of Ashad)
// ---------------------------------------------------------------------------

const SHRAWAN = 4;
const ASHAD = 3;

/** Month names as written on audited statements ("Ashad", not the app's "Asar"). */
const AUDIT_MONTHS_EN = ['Baisakh', 'Jestha', 'Ashad', 'Shrawan', 'Bhadra', 'Ashwin', 'Kartik', 'Mangsir', 'Poush', 'Magh', 'Falgun', 'Chaitra'];
const AUDIT_MONTHS_NE = ['बैशाख', 'जेठ', 'असार', 'साउन', 'भदौ', 'असोज', 'कात्तिक', 'मंसिर', 'पुष', 'माघ', 'फागुन', 'चैत'];
const NE_DIGITS = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'];

export interface FiscalYear {
  /** BS year in which it starts (2081 for 2081/82). */
  startYear: number;
  /** "2081/82" */
  label: string;
  /** Inclusive ISO (Gregorian) range. */
  from: string;
  to: string;
  /** Last day, as a BS date (Ashad 31 or 32). */
  endBs: BSDate;
}

export function fiscalYear(startYear: number): FiscalYear {
  const endYear = startYear + 1;
  const endBs: BSDate = { year: endYear, month: ASHAD, day: daysInBsMonth(endYear, ASHAD) };
  return {
    startYear,
    label: `${startYear}/${String(endYear % 100).padStart(2, '0')}`,
    from: bsToAdIso({ year: startYear, month: SHRAWAN, day: 1 }),
    to: bsToAdIso(endBs),
    endBs,
  };
}

/** The fiscal year (by its start year) that an ISO date falls in. */
export function fiscalYearStartOf(iso: string): number {
  const bs = adIsoToBS(iso);
  return bs.month >= SHRAWAN ? bs.year : bs.year - 1;
}

/**
 * Fiscal years to offer: from the first one that has entries to the later of
 * (the last one that has entries, the current one), newest first.
 */
export function listFiscalYearStarts(firstIso: string | null, lastIso: string | null, todayIso: string): number[] {
  const safe = (iso: string | null): number | null => {
    if (!iso) return null;
    try {
      return fiscalYearStartOf(iso);
    } catch {
      return null;
    }
  };
  const current = safe(todayIso) ?? 2082;
  const first = safe(firstIso) ?? current;
  const last = Math.max(safe(lastIso) ?? current, current);
  const out: number[] = [];
  for (let y = last; y >= Math.min(first, last); y--) out.push(y);
  return out;
}

export function formatBsLong(bs: BSDate, lang: 'en' | 'ne' = 'en'): string {
  if (lang === 'ne') {
    const digits = (n: number) => String(n).split('').map((d) => NE_DIGITS[Number(d)]).join('');
    return `${AUDIT_MONTHS_NE[bs.month - 1]} ${digits(bs.day)}, ${digits(bs.year)}`;
  }
  return `${AUDIT_MONTHS_EN[bs.month - 1]} ${bs.day}, ${bs.year}`;
}

export interface Period {
  from: string;
  to: string;
  /** Short text for the column heading, e.g. "Year ended Ashad 32, 2082". */
  heading: string;
  /** Key for manually entered figures, only for whole fiscal years. */
  fyKey: string | null;
}

export function periodForFiscalYear(startYear: number, lang: 'en' | 'ne' = 'en'): Period {
  const fy = fiscalYear(startYear);
  return {
    from: fy.from,
    to: fy.to,
    heading: lang === 'ne' ? `${formatBsLong(fy.endBs, 'ne')} मा समाप्त वर्ष` : `Year ended ${formatBsLong(fy.endBs)}`,
    fyKey: fy.label,
  };
}

/** The same BS dates one BS year earlier (a day that does not exist there, e.g. Ashad 32, is clamped). */
export function sameRangeOneYearEarlier(from: string, to: string): { from: string; to: string } {
  const shift = (iso: string): string => {
    const bs = adIsoToBS(iso);
    const year = bs.year - 1;
    return bsToAdIso({ year, month: bs.month, day: Math.min(bs.day, daysInBsMonth(year, bs.month)) });
  };
  return { from: shift(from), to: shift(to) };
}

export function periodForCustomRange(from: string, to: string, lang: 'en' | 'ne' = 'en'): Period {
  const f = formatBsLong(adIsoToBS(from), lang);
  const t = formatBsLong(adIsoToBS(to), lang);
  return { from, to, heading: lang === 'ne' ? `${f} देखि ${t} सम्म` : `${f} to ${t}`, fyKey: null };
}

// ---------------------------------------------------------------------------
// Mapping: owner's categories / heads  ->  auditor's headings
// ---------------------------------------------------------------------------

/** Head names that map to a heading wherever the head lives (so a head you create yourself works too). */
const HEAD_NAME_DEFAULTS: Record<string, string> = {
  rent: 'rent',
  'ghar bhada (rent)': 'rent',
  'ghar bhada': 'rent',
  'house rent': 'rent',
  'office rent': 'rent',
  'audit fee': 'audit-fee',
  'audit fees': 'audit-fee',
  communication: 'communication',
  telephone: 'communication',
  internet: 'communication',
  'water & electricity': 'water-electricity',
  'water and electricity': 'water-electricity',
  electricity: 'water-electricity',
  'bank charges': 'bank-charges',
  'bank charges & commission': 'bank-charges',
  'bank charges and commission': 'bank-charges',
  insurance: 'insurance',
  'books & periodicals': 'books-periodicals',
  'books and periodicals': 'books-periodicals',
  'book and periodicals': 'books-periodicals',
  'registration & renewals': 'registration-renewals',
  'registration and renewals': 'registration-renewals',
  khaja: 'tea-tiffin',
  tea: 'tea-tiffin',
  tiffin: 'tea-tiffin',
  khana: 'refreshment',
  petrol: 'fuel',
  'other (miscellaneous)': MISC_HEADING_ID,
  miscellaneous: MISC_HEADING_ID,
};

// Taxi / ride-hailing apps are local travel (never freight).
const TRAVEL_WORDS = ['pathao', 'indrive', 'in drive'];

const CATEGORY_DEFAULTS: Record<string, string> = {
  stationery: 'printing-stationery',
  'travel & fuel': 'travelling',
  'transport fare / gadi bhada': FREIGHT_HEADING_ID,
  food: 'refreshment',
  // Not part of "Administrative and other expenses":
  staff: EXCLUDE, // salaries and advances belong to the staff-cost schedule
  'savings & financial': EXCLUDE, // deposits are not an expense
  'goods purchase': EXCLUDE, // cost of goods, not an administrative expense
};

export function categoryKey(categoryName: string): string {
  return `c:${normalizeName(categoryName)}`;
}
export function headKey(categoryName: string, headName: string): string {
  return `h:${normalizeName(categoryName)}|${normalizeName(headName)}`;
}

function headDefault(headName: string | null, categoryName: string): string | null {
  if (!headName) return null;
  const h = normalizeName(headName);
  // 'Petrol' is fuel only under Travel & Fuel; everywhere else the name table decides.
  if (h === 'petrol') return normalizeName(categoryName) === 'travel & fuel' ? 'fuel' : null;
  if (TRAVEL_WORDS.some((w) => h.includes(w))) return 'travelling';
  return HEAD_NAME_DEFAULTS[h] ?? null;
}

function categoryDefault(categoryName: string, flowClass: string): string {
  const d = CATEGORY_DEFAULTS[normalizeName(categoryName)];
  if (d) return d;
  return flowClass === 'operating_expense' ? MISC_HEADING_ID : EXCLUDE;
}

/**
 * Which heading an entry belongs to: the owner's choice for the head, then the
 * owner's choice for the category, then the built-in default for the head, then
 * the built-in default for the category. Returns a heading id or EXCLUDE.
 */
export function resolveHeading(
  settings: AuditSettings,
  categoryName: string,
  headName: string | null,
  flowClass: string,
): string {
  if (headName) {
    const storedHead = settings.assignments[headKey(categoryName, headName)];
    if (storedHead) return storedHead;
  }
  const storedCategory = settings.assignments[categoryKey(categoryName)];
  if (storedCategory) return storedCategory;
  return headDefault(headName, categoryName) ?? categoryDefault(categoryName, flowClass);
}

// ---------------------------------------------------------------------------
// The schedule
// ---------------------------------------------------------------------------

export interface ScheduleDetail {
  transactionId: string;
  date: string;
  description: string;
  categoryName: string;
  headName: string | null;
  amountPaisa: number;
  headingId: string;
}

export interface PeriodResult {
  period: Period;
  /** headingId -> paisa */
  totals: Record<string, number>;
  details: ScheduleDetail[];
  /** Cash Out entries that are NOT part of the schedule, by category name. */
  excluded: { categoryName: string; amountPaisa: number }[];
  includedPaisa: number;
  excludedPaisa: number;
  /** Every Cash Out entry in the period (= included + excluded). */
  cashOutPaisa: number;
  /**
   * "Review" list: categories / heads that have entries in this period but landed in
   * Miscellaneous or Not included, so the owner can check the mapping quickly.
   */
  review: ReviewItem[];
}

export interface ReviewItem {
  categoryName: string;
  headName: string | null;
  /** MISC_HEADING_ID or EXCLUDE */
  landedIn: string;
  entryCount: number;
  amountPaisa: number;
}

export async function computePeriod(period: Period, settings: AuditSettings): Promise<PeriodResult> {
  const [categories, heads, transactions] = await Promise.all([
    db.categories.toArray(),
    db.expenseHeads.toArray(),
    db.transactions.where('date').between(period.from, period.to, true, true).toArray(),
  ]);
  const categoryById = new Map(categories.map((c) => [c.id!, c]));
  const headById = new Map(heads.map((h) => [h.id!, h]));
  const knownHeadings = new Set(settings.headings.map((h) => h.id));

  const totals: Record<string, number> = {};
  for (const h of settings.headings) totals[h.id] = 0;
  const details: ScheduleDetail[] = [];
  const excludedByCategory = new Map<string, number>();
  let included = 0;
  let excluded = 0;
  const reviewMap = new Map<string, ReviewItem>();
  const noteReview = (categoryName: string, headName: string | null, landedIn: string, amount: number) => {
    const key = `${categoryName}|${headName ?? ''}|${landedIn}`;
    const cur = reviewMap.get(key);
    if (cur) {
      cur.entryCount++;
      cur.amountPaisa += amount;
    } else reviewMap.set(key, { categoryName, headName, landedIn, entryCount: 1, amountPaisa: amount });
  };

  for (const t of transactions) {
    if (t.deletedAt || t.direction !== 'cash_out') continue;
    const category = t.categoryId ? categoryById.get(t.categoryId) : undefined;
    const categoryName = category?.name ?? '(no category)';
    const head = t.expenseHeadId ? headById.get(t.expenseHeadId) : undefined;
    let headingId = category
      ? resolveHeading(settings, categoryName, head?.name ?? null, category.flowClass)
      : MISC_HEADING_ID;
    if (headingId !== EXCLUDE && !knownHeadings.has(headingId)) headingId = MISC_HEADING_ID; // heading was removed
    if (headingId === EXCLUDE || headingId === MISC_HEADING_ID) noteReview(categoryName, head?.name ?? null, headingId, t.amountPaisa);
    if (headingId === EXCLUDE) {
      excludedByCategory.set(categoryName, (excludedByCategory.get(categoryName) ?? 0) + t.amountPaisa);
      excluded += t.amountPaisa;
      continue;
    }
    totals[headingId] = (totals[headingId] ?? 0) + t.amountPaisa;
    included += t.amountPaisa;
    details.push({
      transactionId: t.id!,
      date: t.date,
      description: t.description,
      categoryName,
      headName: head?.name ?? null,
      amountPaisa: t.amountPaisa,
      headingId,
    });
  }
  details.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return {
    period,
    totals,
    details,
    excluded: Array.from(excludedByCategory.entries())
      .map(([categoryName, amountPaisa]) => ({ categoryName, amountPaisa }))
      .sort((a, b) => b.amountPaisa - a.amountPaisa),
    includedPaisa: included,
    excludedPaisa: excluded,
    cashOutPaisa: included + excluded,
    review: Array.from(reviewMap.values()).sort((a, b) => b.amountPaisa - a.amountPaisa),
  };
}

export interface ScheduleRow {
  headingId: string;
  name: string;
  currentPaisa: number;
  previousPaisa: number;
  /** True when the previous-year figure was typed in by the owner rather than calculated. */
  previousIsManual: boolean;
}

export interface Schedule {
  current: PeriodResult;
  previous: PeriodResult;
  rows: ScheduleRow[];
  totalCurrentPaisa: number;
  totalPreviousPaisa: number;
}

export async function buildSchedule(current: Period, previous: Period, settings: AuditSettings): Promise<Schedule> {
  const [cur, prev] = await Promise.all([computePeriod(current, settings), computePeriod(previous, settings)]);
  // Manual previous-year figures only apply to a whole fiscal year.
  const manual = current.fyKey ? settings.comparatives[current.fyKey] ?? {} : {};
  const rows: ScheduleRow[] = settings.headings.map((h) => {
    const isManual = Object.prototype.hasOwnProperty.call(manual, h.id);
    return {
      headingId: h.id,
      name: h.name,
      currentPaisa: cur.totals[h.id] ?? 0,
      previousPaisa: isManual ? manual[h.id] : prev.totals[h.id] ?? 0,
      previousIsManual: isManual,
    };
  });
  return {
    current: cur,
    previous: prev,
    rows,
    totalCurrentPaisa: rows.reduce((a, r) => a + r.currentPaisa, 0),
    totalPreviousPaisa: rows.reduce((a, r) => a + r.previousPaisa, 0),
  };
}

// ---------------------------------------------------------------------------
// Formatting + Excel
// ---------------------------------------------------------------------------

/** 71,920.00 - plain digits with thousands commas, as printed on audited statements. */
export function formatAuditAmount(paisa: number): string {
  return (paisa / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function buildAuditWorkbook(schedule: Schedule, settings: AuditSettings): XLSX.WorkBook {
  const wb = XLSX.utils.book_new();
  const money = '#,##0.00';

  // Sheet 1: the schedule itself, laid out like the auditor's page.
  const top: (string | number)[][] = [
    [settings.organisationName || ''],
    [settings.scheduleTitle],
    [],
    ['Particulars', schedule.current.period.heading, schedule.previous.period.heading],
  ];
  const body = schedule.rows.map((r) => [r.name, r.currentPaisa / 100, r.previousPaisa / 100]);
  const total: (string | number)[] = ['Total', schedule.totalCurrentPaisa / 100, schedule.totalPreviousPaisa / 100];
  const ws = XLSX.utils.aoa_to_sheet([...top, ...body, total]);
  ws['!cols'] = [{ wch: 36 }, { wch: 26 }, { wch: 26 }];
  const firstDataRow = top.length;
  for (let r = firstDataRow; r < firstDataRow + body.length + 1; r++) {
    for (const col of ['B', 'C']) {
      const cell = ws[`${col}${r + 1}`];
      if (cell && typeof cell.v === 'number') cell.z = money;
    }
  }
  XLSX.utils.book_append_sheet(wb, ws, 'Schedule');

  // Sheet 2: every entry behind the current-period column, for the auditor's queries.
  const headingName = new Map(schedule.rows.map((r) => [r.headingId, r.name]));
  const detailRows = schedule.current.details.map((d) => ({
    Heading: headingName.get(d.headingId) ?? 'Miscellaneous',
    'Date (BS)': safeBs(d.date),
    'Date (AD)': d.date,
    Description: d.description,
    Category: d.categoryName,
    'Expense head': d.headName ?? '',
    Amount: d.amountPaisa / 100,
  }));
  const wsD = XLSX.utils.json_to_sheet(detailRows.length > 0 ? detailRows : [{ Heading: '', 'Date (BS)': '', 'Date (AD)': '', Description: '', Category: '', 'Expense head': '', Amount: '' }]);
  wsD['!cols'] = [{ wch: 28 }, { wch: 16 }, { wch: 12 }, { wch: 36 }, { wch: 22 }, { wch: 22 }, { wch: 14 }];
  for (let r = 1; r <= detailRows.length; r++) {
    const cell = wsD[`G${r + 1}`];
    if (cell && typeof cell.v === 'number') cell.z = money;
  }
  XLSX.utils.book_append_sheet(wb, wsD, 'Details');

  // Sheet 3: how the schedule ties back to the cash book.
  const recon: (string | number)[][] = [
    ['Reconciliation to the cash ledger', schedule.current.period.heading],
    ['Total cash out in the period', schedule.current.cashOutPaisa / 100],
    ['Included in this schedule', schedule.current.includedPaisa / 100],
    ['Not part of this schedule', schedule.current.excludedPaisa / 100],
    [],
    ['Not included - by category', 'Amount'],
    ...schedule.current.excluded.map((e) => [e.categoryName, e.amountPaisa / 100]),
  ];
  const wsR = XLSX.utils.aoa_to_sheet(recon);
  wsR['!cols'] = [{ wch: 40 }, { wch: 26 }];
  for (let r = 1; r < recon.length; r++) {
    const cell = wsR[`B${r + 1}`];
    if (cell && typeof cell.v === 'number') cell.z = money;
  }
  XLSX.utils.book_append_sheet(wb, wsR, 'Reconciliation');
  return wb;
}

function safeBs(iso: string): string {
  try {
    return formatBsLong(adIsoToBS(iso));
  } catch {
    return '';
  }
}
