import { useCallback, useEffect, useState } from 'react';
import { useLanguage } from '../lib/i18n';
import { downloadTextFile } from '../lib/download';
import { backupFileName, exportBackup, serializeBackup } from '../lib/backup';
import {
  findDuplicateGroups,
  hideUnusedDuplicates,
  planUnusedDuplicateHiding,
  type DuplicateGroup,
  type HidePlanItem,
} from '../lib/duplicates';
import { findFuelEntriesWithoutHead, setFuelEntriesToPetrol, type FuelEntryNeedingHead } from '../lib/petrol';
import { formatPaisaAsRupees } from '../lib/money';
import { useActiveInstitutions, useAllVehicles } from '../hooks/useLedger';
import {
  findFinanceEntriesWithoutInstitution,
  linkEntryToInstitution,
  type UnlinkedFinanceEntry,
} from '../lib/institutionLinks';

// Settings -> "Data checks": two read-first tools. Nothing here runs by itself;
// every change needs a tap on a confirm button, and nothing is ever deleted.
//   1. Duplicate check: same-named categories / heads / sources (left over from
//      devices that each created their own built-ins) with how much each copy
//      is used, and a button that switches OFF only the copies nothing uses.
//   2. Petrol check: fuel entries that have a bike but no Expense Head, so they
//      are missing from the monthly petrol-per-bike report.

export function DataChecksSection() {
  const { t: tr } = useLanguage();
  const vehicles = useAllVehicles();
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(null);
  const [plan, setPlan] = useState<HidePlanItem[]>([]);
  const [fuel, setFuel] = useState<FuelEntryNeedingHead[] | null>(null);
  const [unlinked, setUnlinked] = useState<UnlinkedFinanceEntry[] | null>(null);
  const [pick, setPick] = useState<Record<string, string>>({});
  const institutions = useActiveInstitutions();
  const [busy, setBusy] = useState<'idle' | 'backup' | 'hide' | 'fuel'>('idle');
  const [confirm, setConfirm] = useState<'none' | 'hide' | 'fuel'>('none');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setGroups(await findDuplicateGroups());
    setPlan(await planUnusedDuplicateHiding());
    setFuel(await findFuelEntriesWithoutHead());
    setUnlinked(await findFinanceEntriesWithoutInstitution());
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const vehicleName = (id: string) => vehicles?.find((v) => v.id === id)?.name ?? '?';

  async function downloadBackupFirst() {
    setBusy('backup');
    setError(null);
    try {
      const payload = await exportBackup();
      downloadTextFile(serializeBackup(payload), backupFileName(payload), 'application/json');
      setMessage(tr('ब्याकअप डाउनलोड भयो।', 'Backup downloaded.'));
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('निर्यात असफल भयो।', 'Export failed.'));
    } finally {
      setBusy('idle');
    }
  }

  async function runHide() {
    setBusy('hide');
    setError(null);
    try {
      const n = await hideUnusedDuplicates();
      setMessage(tr(`${n} प्रयोग नभएका प्रतिलिपि बन्द गरियो।`, `Switched off ${n} unused cop${n === 1 ? 'y' : 'ies'}.`));
      setConfirm('none');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('केही गडबड भयो।', 'Something went wrong.'));
    } finally {
      setBusy('idle');
    }
  }

  async function runFuel() {
    if (!fuel) return;
    setBusy('fuel');
    setError(null);
    try {
      const n = await setFuelEntriesToPetrol(fuel.map((f) => f.id));
      setMessage(tr(`${n} प्रविष्टिमा पेट्रोल शीर्षक राखियो।`, `Set ${n} entr${n === 1 ? 'y' : 'ies'} to Petrol.`));
      setConfirm('none');
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('केही गडबड भयो।', 'Something went wrong.'));
    } finally {
      setBusy('idle');
    }
  }

  async function runLink(entryId: string) {
    const institutionId = pick[entryId];
    if (!institutionId) return;
    setError(null);
    try {
      await linkEntryToInstitution(entryId, institutionId);
      setMessage(tr('संस्थासँग जोडियो।', 'Linked to the institution.'));
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('केही गडबड भयो।', 'Something went wrong.'));
    }
  }

  const fuelTotal = (fuel ?? []).reduce((a, f) => a + f.amountPaisa, 0);

  return (
    <section className="card card-pad space-y-5">
      <div>
        <h2 className="panel-title mb-1">{tr('डाटा जाँच', 'Data checks')}</h2>
        <p className="text-xs text-ink-500">
          {tr(
            'यहाँको कुनै पनि कुराले केही मेटाउँदैन। परिवर्तन गर्नुअघि पुष्टि गर्नुपर्छ।',
            'Nothing here deletes anything. Every change asks for confirmation first.',
          )}
        </p>
      </div>

      {/* ---- Duplicate check ---- */}
      <div className="space-y-2">
        <h3 className="text-sm font-semibold text-ink-900">{tr('दोहोरिएका वर्ग/शीर्षक', 'Duplicate categories, heads and sources')}</h3>
        {groups == null ? (
          <p className="text-sm text-ink-500">{tr('जाँच हुँदैछ…', 'Checking…')}</p>
        ) : groups.length === 0 ? (
          <p className="text-sm text-teal-700">{tr('कुनै दोहोरिएको भेटिएन।', 'No duplicates found.')}</p>
        ) : (
          <>
            <p className="text-xs text-ink-500">
              {tr(
                'एउटै नामका एकभन्दा बढी प्रतिलिपि छन्। पुराना प्रविष्टिहरूले आ-आफ्नै प्रतिलिपि प्रयोग गर्छन्, त्यसैले ती कहिल्यै बन्द गरिँदैन।',
                'These names exist more than once. Entries keep using the copy they were saved with, so a copy that is used is never touched.',
              )}
            </p>
            <ul className="divide-y divide-line-100 rounded-lg border border-line-300">
              {groups.map((g) => (
                <li key={`${g.kind}-${g.label}`} className="px-3 py-2 text-sm">
                  <p className="font-medium text-ink-900">
                    {g.label} <span className="text-xs text-ink-500">({g.kind === 'category' ? tr('वर्ग', 'category') : g.kind === 'expenseHead' ? tr('खर्च शीर्षक', 'expense head') : tr('आम्दानी प्रकार', 'cash-in type')})</span>
                  </p>
                  <p className="text-xs text-ink-500">
                    {g.copies
                      .map((c, i) =>
                        tr(
                          `प्रतिलिपि ${i + 1}: ${c.usage} प्रयोग${c.active ? '' : ' (बन्द)'}`,
                          `copy ${i + 1}: ${c.usage} in use${c.active ? '' : ' (off)'}`,
                        ),
                      )
                      .join('  ·  ')}
                  </p>
                </li>
              ))}
            </ul>
            {plan.length === 0 ? (
              <p className="text-xs text-ink-500">
                {tr('सबै प्रतिलिपि प्रयोगमा छन् — बन्द गर्न मिल्ने कुनै छैन।', 'Every copy is in use - nothing can be switched off safely.')}
              </p>
            ) : confirm === 'hide' ? (
              <div className="rounded-lg border border-amber-100 bg-amber-50 p-3 space-y-2">
                <p className="text-sm text-ink-900">
                  {tr(
                    `${plan.length} प्रयोग नभएका प्रतिलिपि बन्द गरिनेछ (सेटिङमा फेरि खोल्न सकिन्छ)। पहिले ब्याकअप लिन सिफारिस गरिन्छ।`,
                    `This switches off ${plan.length} unused cop${plan.length === 1 ? 'y' : 'ies'} (you can switch them back on in Settings). Taking a backup first is recommended.`,
                  )}
                </p>
                <ul className="text-xs text-ink-500 list-disc pl-5">
                  {plan.slice(0, 12).map((p) => (
                    <li key={p.id}>{p.label}</li>
                  ))}
                  {plan.length > 12 && <li>… +{plan.length - 12}</li>}
                </ul>
                <div className="flex flex-wrap gap-2">
                  <button onClick={downloadBackupFirst} disabled={busy !== 'idle'} className="btn btn-secondary btn-sm">
                    {busy === 'backup' ? tr('डाउनलोड हुँदैछ…', 'Downloading…') : tr('पहिले ब्याकअप डाउनलोड', 'Download backup first')}
                  </button>
                  <button onClick={runHide} disabled={busy !== 'idle'} className="btn btn-primary btn-sm">
                    {busy === 'hide' ? tr('बन्द हुँदैछ…', 'Switching off…') : tr('हो, बन्द गर्नुहोस्', 'Yes, switch off')}
                  </button>
                  <button onClick={() => setConfirm('none')} disabled={busy !== 'idle'} className="btn btn-secondary btn-sm">
                    {tr('रद्द', 'Cancel')}
                  </button>
                </div>
              </div>
            ) : (
              <button onClick={() => setConfirm('hide')} className="btn btn-teal btn-sm">
                {tr(`${plan.length} प्रयोग नभएका प्रतिलिपि बन्द गर्नुहोस्…`, `Switch off ${plan.length} unused cop${plan.length === 1 ? 'y' : 'ies'}…`)}
              </button>
            )}
          </>
        )}
      </div>

      {/* ---- Petrol check ---- */}
      <div className="space-y-2 border-t border-line-100 pt-4">
        <h3 className="text-sm font-semibold text-ink-900">{tr('बाइकसँग जोडिएको तर पेट्रोल शीर्षक नभएको', 'Fuel entries with a bike but no Petrol head')}</h3>
        {fuel == null ? (
          <p className="text-sm text-ink-500">{tr('जाँच हुँदैछ…', 'Checking…')}</p>
        ) : fuel.length === 0 ? (
          <p className="text-sm text-teal-700">{tr('सबै ठीक छ — कुनै छुटेको छैन।', 'All good - none are missing.')}</p>
        ) : (
          <>
            <p className="text-xs text-ink-500">
              {tr(
                `यी ${fuel.length} प्रविष्टि (जम्मा ${formatPaisaAsRupees(fuelTotal)}) मासिक पेट्रोल तालिकामा देखिँदैनन् किनभने खर्च शीर्षक छनोट गरिएको छैन। रकम, मिति र ब्यालेन्स परिवर्तन हुँदैन।`,
                `These ${fuel.length} entr${fuel.length === 1 ? 'y' : 'ies'} (total ${formatPaisaAsRupees(fuelTotal)}) are missing from the monthly petrol-per-bike table because no Expense Head was chosen. Amount, date and balances do not change.`,
              )}
            </p>
            <ul className="divide-y divide-line-100 rounded-lg border border-line-300 max-h-48 overflow-y-auto">
              {fuel.slice(0, 20).map((f) => (
                <li key={f.id} className="px-3 py-1.5 text-xs text-ink-900 flex justify-between gap-2">
                  <span className="truncate">
                    {f.date} · {vehicleName(f.vehicleId)} · {f.description}
                  </span>
                  <span className="figures shrink-0">{formatPaisaAsRupees(f.amountPaisa)}</span>
                </li>
              ))}
              {fuel.length > 20 && <li className="px-3 py-1.5 text-xs text-ink-500">… +{fuel.length - 20}</li>}
            </ul>
            {confirm === 'fuel' ? (
              <div className="flex flex-wrap gap-2 items-center">
                <button onClick={runFuel} disabled={busy !== 'idle'} className="btn btn-primary btn-sm">
                  {busy === 'fuel' ? tr('सेट हुँदैछ…', 'Setting…') : tr(`हो, ${fuel.length} लाई पेट्रोल बनाउनुहोस्`, `Yes, set ${fuel.length} to Petrol`)}
                </button>
                <button onClick={downloadBackupFirst} disabled={busy !== 'idle'} className="btn btn-secondary btn-sm">
                  {tr('पहिले ब्याकअप डाउनलोड', 'Download backup first')}
                </button>
                <button onClick={() => setConfirm('none')} disabled={busy !== 'idle'} className="btn btn-secondary btn-sm">
                  {tr('रद्द', 'Cancel')}
                </button>
              </div>
            ) : (
              <button onClick={() => setConfirm('fuel')} className="btn btn-teal btn-sm">
                {tr('यीलाई पेट्रोल शीर्षक दिनुहोस्…', 'Set these to Petrol…')}
              </button>
            )}
          </>
        )}
      </div>

      {/* ---- Savings & Finance entries without an institution ---- */}
      <div className="space-y-2 border-t border-line-100 pt-4">
        <h3 className="text-sm font-semibold text-ink-900">
          {tr('संस्था नजोडिएका बचत / वित्त प्रविष्टि', 'Savings & Finance entries not linked to an institution')}
        </h3>
        {unlinked == null ? (
          <p className="text-sm text-ink-500">{tr('जाँच हुँदैछ…', 'Checking…')}</p>
        ) : unlinked.length === 0 ? (
          <p className="text-sm text-teal-700">{tr('सबै जोडिएका छन्।', 'All linked.')}</p>
        ) : (
          <>
            <p className="text-xs text-ink-500">
              {tr(
                'यी प्रविष्टि कुनै संस्थाको पृष्ठमा देखिँदैनन् किनभने संस्था छानिएको छैन। प्रत्येकमा संस्था छानेर "जोड्नुहोस्" थिच्नुहोस्। रकम, मिति र ब्यालेन्स परिवर्तन हुँदैन।',
                'These do not show on any institution page because no institution was chosen. Pick one for each and press Link. Amount, date and balances do not change.',
              )}
            </p>
            {(institutions ?? []).length === 0 && (
              <p className="text-xs text-brick-600">
                {tr(
                  'पहिले "बचत / वित्त" पृष्ठमा संस्था थप्नुहोस्।',
                  'Add your institutions first on the "Savings / Finance" page.',
                )}
              </p>
            )}
            <ul className="divide-y divide-line-100 rounded-lg border border-line-300 max-h-64 overflow-y-auto">
              {unlinked.slice(0, 20).map((u) => (
                <li key={u.id} className="px-3 py-2 flex flex-wrap items-center gap-2 text-xs">
                  <span className="flex-1 min-w-[10rem] truncate text-ink-900">
                    {u.date} · {u.direction === 'cash_in' ? tr('आम्दानी', 'In') : tr('खर्च', 'Out')} · {u.description} ·{' '}
                    <span className="figures">{formatPaisaAsRupees(u.amountPaisa)}</span>
                  </span>
                  <select
                    value={pick[u.id] ?? ''}
                    onChange={(e) => setPick((p) => ({ ...p, [u.id]: e.target.value }))}
                    className="field !py-1 !text-xs w-40"
                    aria-label={tr('संस्था', 'Institution')}
                  >
                    <option value="">{tr('— संस्था —', '— Institution —')}</option>
                    {(institutions ?? []).map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.name}
                      </option>
                    ))}
                  </select>
                  <button onClick={() => runLink(u.id)} disabled={!pick[u.id]} className="btn btn-teal btn-sm">
                    {tr('जोड्नुहोस्', 'Link')}
                  </button>
                </li>
              ))}
              {unlinked.length > 20 && <li className="px-3 py-1.5 text-xs text-ink-500">… +{unlinked.length - 20}</li>}
            </ul>
          </>
        )}
      </div>

      {message && <p className="text-sm text-teal-700">{message}</p>}
      {error && <p className="text-sm text-brick-600">{error}</p>}
    </section>
  );
}
