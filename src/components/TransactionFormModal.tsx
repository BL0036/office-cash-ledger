import { useEffect, useRef, useState } from 'react';
import { AutoBadge } from './AutoBadge';
import { useUsualLinks } from '../hooks/useUsualLinks';
import { setUnsaved } from '../lib/unsavedWork';
import type { FastEntryFieldValues } from '../lib/fastEntry';
import { findPetrolHead, shouldPreselectPetrol } from '../lib/petrol';
import { X } from 'lucide-react';
import { type Direction, type Transaction } from '../types';
import { addTransaction, editTransaction, type NewTransactionInput } from '../lib/ledger';
import { parseRupeeInputToPaisa } from '../lib/money';
import { resolveAssignedVehicleId } from '../lib/staff';
import {
  useActiveInstitutions,
  useActiveStaff,
  useActiveVehicles,
  useCashInTypes,
  useCashOutCategories,
  useExpenseHeadsForCategory,
} from '../hooks/useLedger';
import { normalizeName } from '../lib/aliases';
import { useLanguage } from '../lib/i18n';
import { useEscapeToClose } from '../hooks/useEscapeToClose';

interface Props {
  date: string;
  direction: Direction;
  /** When set, the form edits this existing transaction instead of creating a new one. */
  editing?: Transaction | null;
  /** Values already typed in Fast Entry, carried over when the owner opens the detailed popup (add mode only). */
  initial?: Partial<FastEntryFieldValues> | null;
  onClose: () => void;
}

export function TransactionFormModal({ date, direction, editing, initial, onClose }: Props) {
  const { t: tr } = useLanguage();
  const isCashIn = direction === 'cash_in';
  useEscapeToClose(onClose);

  const categories = useCashOutCategories();
  const cashInTypes = useCashInTypes();
  const activeStaff = useActiveStaff();
  const activeVehicles = useActiveVehicles();
  const institutions = useActiveInstitutions();

  const carried = editing ? null : (initial ?? null);
  const [description, setDescription] = useState(editing?.description ?? carried?.description ?? '');
  const [amountInput, setAmountInput] = useState(
    editing ? String(editing.amountPaisa / 100) : (carried?.amountInput ?? ''),
  );
  const [categoryId, setCategoryId] = useState<string | null>(editing?.categoryId ?? carried?.categoryId ?? null);
  const [expenseHeadId, setExpenseHeadId] = useState<string | null>(
    editing?.expenseHeadId ?? carried?.expenseHeadId ?? null,
  );
  const [cashInTypeId, setCashInTypeId] = useState<string | null>(editing?.cashInTypeId ?? carried?.cashInTypeId ?? null);
  const [staffId, setStaffId] = useState<string | null>(editing?.staffId ?? carried?.staffId ?? null);
  const [vehicleId, setVehicleId] = useState<string | null>(editing?.vehicleId ?? carried?.vehicleId ?? null);
  const [institutionId, setInstitutionId] = useState<string | null>(editing?.institutionId ?? carried?.institutionId ?? null);
  const [referenceNumber, setReferenceNumber] = useState(editing?.referenceNumber ?? carried?.referenceNumber ?? '');
  const [notes, setNotes] = useState(editing?.notes ?? carried?.notes ?? '');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // True once the owner has chosen an Expense Head themselves (even "None"),
  // so the automatic Petrol pre-selection below never overrides them.
  const [headTouched, setHeadTouched] = useState(!!carried?.expenseHeadId);
  // A ref (not just the `saving` state) so two Enter presses in the same instant
  // can never both get past the guard and save the entry twice.
  const savingLockRef = useRef(false);
  // 'close' = normal Save; 'another' = Save & add another (popup stays open).
  const submitModeRef = useRef<'close' | 'another'>('close');
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const institutionRef = useRef<HTMLSelectElement>(null);
  const descriptionRef = useRef<HTMLInputElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);

  const expenseHeads = useExpenseHeadsForCategory(categoryId);

  // Usual Staff/Vehicle/Institution for this description (learned from past entries,
  // add mode only). Shown with an "auto" marker; any field the owner changes by hand
  // is never touched again. Same rule as Fast Entry (lib/usualLinks.ts).
  type LinkField = 'staffId' | 'vehicleId' | 'institutionId';
  const [autoFields, setAutoFields] = useState<Partial<Record<LinkField, boolean>>>({});
  // Values carried from Fast Entry were already offered (and possibly cleared) there:
  // the popup never re-suggests or overwrites them.
  const touchedRef = useRef<Set<LinkField>>(
    new Set<LinkField>(carried ? ['staffId', 'vehicleId', 'institutionId'] : []),
  );
  const usual = useUsualLinks(description, direction, !editing);
  function markTouched(field: LinkField) {
    touchedRef.current.add(field);
    setAutoFields((a) => (a[field] ? { ...a, [field]: false } : a));
  }
  useEffect(() => {
    if (!usual || editing) return;
    const allowed: LinkField[] = isCashIn ? ['institutionId'] : ['staffId', 'vehicleId', 'institutionId'];
    const valid: Record<LinkField, Set<string>> = {
      staffId: new Set((activeStaff ?? []).map((x) => x.id!)),
      vehicleId: new Set((activeVehicles ?? []).map((x) => x.id!)),
      institutionId: new Set((institutions ?? []).map((x) => x.id!)),
    };
    const setters: Record<LinkField, (v: string | null) => void> = {
      staffId: setStaffId,
      vehicleId: setVehicleId,
      institutionId: setInstitutionId,
    };
    const current: Record<LinkField, string | null> = { staffId, vehicleId, institutionId };
    const flags: Partial<Record<LinkField, boolean>> = {};
    for (const f of allowed) {
      if (touchedRef.current.has(f)) continue;
      const wanted = usual.links[f];
      if (wanted && valid[f].has(wanted)) {
        if (current[f] == null || autoFields[f]) {
          if (current[f] !== wanted) setters[f](wanted);
          flags[f] = true;
        }
      } else if (autoFields[f]) {
        setters[f](null);
        flags[f] = false;
      }
    }
    if (Object.keys(flags).length > 0) setAutoFields((a) => ({ ...a, ...flags }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [usual]);

  // Typed-but-unsaved text (add mode): the update bar asks before reloading.
  useEffect(() => {
    setUnsaved('detail-form', !editing && (description.trim() !== '' || amountInput.trim() !== '' || notes.trim() !== ''));
  }, [editing, description, amountInput, notes]);
  useEffect(() => () => setUnsaved('detail-form', false), []);

  // Savings & Financial deposits (cash out) and Financial Withdrawal receipts
  // (cash in) belong to a bank / cooperative / fund: show an Institution field,
  // like Staff, so the entry appears on that institution's page.
  const selectedCategoryName = categories?.find((c) => c.id === categoryId)?.name;
  const selectedSourceName = cashInTypes?.find((t) => t.id === cashInTypeId)?.name;
  const needsInstitution = isCashIn
    ? normalizeName(selectedSourceName ?? '') === 'financial withdrawal'
    : normalizeName(selectedCategoryName ?? '') === 'savings & financial';
  const hasInstitutions = (institutions ?? []).length > 0;

  // When a staff member with an assigned vehicle is picked, pre-fill the
  // Vehicle field with it (Phase 5 Part C, via the shared
  // resolveAssignedVehicleId() helper — Phase 12c's Fast Entry Staff
  // select calls the identical function) — a default suggestion only:
  // this fires once, on the staff dropdown's own onChange, and never
  // fights back against the user's subsequent edits to Vehicle.
  //
  // Phase 2: resolveAssignedVehicleId now reads the StaffVehicle join
  // table (async) and only ever suggests when the staff member has
  // EXACTLY one assigned vehicle — with zero or 2+, it resolves to null
  // and this leaves Vehicle as-is, same as before.
  async function handleStaffChange(value: string) {
    markTouched('staffId');
    const newStaffId = value === '' ? null : value;
    setStaffId(newStaffId);
    if (newStaffId != null) {
      const assignedVehicleId = await resolveAssignedVehicleId(newStaffId);
      if (assignedVehicleId != null) {
        setVehicleId(assignedVehicleId);
      }
    }
  }

  // Default the dropdown selections once reference data loads (add mode only).
  useEffect(() => {
    if (editing) return;
    if (!isCashIn && categoryId == null && categories && categories.length > 0) {
      setCategoryId(categories[0].id!);
    }
    if (isCashIn && cashInTypeId == null && cashInTypes && cashInTypes.length > 0) {
      setCashInTypeId(cashInTypes[0].id!);
    }
  }, [editing, isCashIn, categories, cashInTypes, categoryId, cashInTypeId]);

  // Petrol with a bike: the monthly petrol-per-bike report only counts entries
  // whose Expense Head is Petrol, and this field defaults to "None". So when a
  // bike is attached to a Travel & Fuel cash-out and no head was chosen,
  // pre-select Petrol (visible, and the owner can change it).
  const petrolHeadId = expenseHeads ? findPetrolHead(expenseHeads)?.id ?? null : null;
  useEffect(() => {
    if (editing) return;
    const categoryName = categories?.find((c) => c.id === categoryId)?.name;
    if (
      shouldPreselectPetrol({
        direction: isCashIn ? 'cash_in' : 'cash_out',
        vehicleId,
        expenseHeadId,
        headTouchedByUser: headTouched,
        categoryName,
        petrolHeadId,
      })
    ) {
      setExpenseHeadId(petrolHeadId);
    }
  }, [editing, isCashIn, vehicleId, expenseHeadId, headTouched, categories, categoryId, petrolHeadId]);

  // Reset expense head when category changes away from what it belonged to.
  useEffect(() => {
    if (!expenseHeads) return;
    if (expenseHeadId != null && !expenseHeads.some((h) => h.id === expenseHeadId)) {
      setExpenseHeadId(null);
    }
  }, [expenseHeads, expenseHeadId]);

  // Enter works like Tab: it moves to the next field, and on the LAST field it
  // saves. (Without this, Enter inside Description or Amount saved the form
  // straight away, half filled.) Buttons keep their normal Enter behaviour, and
  // Shift+Enter still starts a new line inside Notes.
  function handleFormKeyDown(e: React.KeyboardEvent<HTMLFormElement>) {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    // Ctrl+Enter (or Cmd+Enter): Save & close, from any field.
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      if (!savingLockRef.current) {
        submitModeRef.current = 'close';
        e.currentTarget.requestSubmit();
      }
      return;
    }
    const target = e.target as HTMLElement;
    const tag = target.tagName;
    if (tag !== 'INPUT' && tag !== 'SELECT' && tag !== 'TEXTAREA') return;
    if (tag === 'TEXTAREA' && e.shiftKey) return;
    e.preventDefault();
    const fields = Array.from(
      e.currentTarget.querySelectorAll<HTMLElement>('input, select, textarea'),
    ).filter((el) => !el.hasAttribute('disabled') && el.tabIndex !== -1 && el.offsetParent !== null);
    const index = fields.indexOf(target);
    if (index >= 0 && index < fields.length - 1) {
      const next = fields[index + 1];
      next.focus();
      if (next instanceof HTMLInputElement && next.type === 'text') next.select();
    } else if (!savingLockRef.current) {
      // Plain Enter on the LAST field: Save & add another (popup stays open, cursor
      // goes back to Description). Editing an existing entry saves and closes.
      submitModeRef.current = editing ? 'close' : 'another';
      e.currentTarget.requestSubmit();
    }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (savingLockRef.current) return; // a quick double Enter / double click must not save twice
    setError(null);

    const amountPaisa = parseRupeeInputToPaisa(amountInput);
    if (amountPaisa == null || amountPaisa <= 0) {
      setError(tr('शून्यभन्दा बढी मान्य रकम राख्नुहोस्।', 'Enter a valid amount greater than zero.'));
      amountRef.current?.focus();
      return;
    }
    if (!description.trim()) {
      setError(tr('विवरण आवश्यक छ।', 'Description is required.'));
      descriptionRef.current?.focus();
      return;
    }
    if (!isCashIn && categoryId == null) {
      setError(tr('वर्ग छान्नुहोस्।', 'Select a category.'));
      return;
    }
    if (isCashIn && cashInTypeId == null) {
      setError(tr('स्रोत छान्नुहोस्।', 'Select a source.'));
      return;
    }
    if (needsInstitution && hasInstitutions && institutionId == null) {
      setError(
        tr(
          'संस्था छान्नुहोस् ताकि यो प्रविष्टि उक्त संस्थाको पृष्ठमा देखियोस्।',
          'Choose the institution, so this entry shows on that institution\'s page.',
        ),
      );
      institutionRef.current?.focus();
      return;
    }
    // An institution is only kept when this entry type uses one; when editing,
    // an institution already on the entry is never cleared by accident.
    const institutionToSave = needsInstitution ? institutionId : (editing?.institutionId ?? null);

    savingLockRef.current = true;
    setSaving(true);
    try {
      if (editing) {
        await editTransaction(editing.id, {
          amountPaisa,
          description: description.trim(),
          categoryId: isCashIn ? null : categoryId,
          expenseHeadId: isCashIn ? null : expenseHeadId,
          cashInTypeId: isCashIn ? cashInTypeId : null,
          staffId: isCashIn ? null : staffId,
          vehicleId: isCashIn ? null : vehicleId,
          institutionId: institutionToSave,
          referenceNumber: referenceNumber.trim() || null,
          notes: notes.trim() || null,
        });
      } else {
        const input: NewTransactionInput = {
          date,
          direction,
          amountPaisa,
          description: description.trim(),
          categoryId: isCashIn ? null : categoryId,
          expenseHeadId: isCashIn ? null : expenseHeadId,
          cashInTypeId: isCashIn ? cashInTypeId : null,
          staffId: isCashIn ? null : staffId,
          vehicleId: isCashIn ? null : vehicleId,
          institutionId: institutionToSave,
          referenceNumber: referenceNumber.trim() || null,
          notes: notes.trim() || null,
          linkedAdvanceRecoveryPaisa: null,
        };
        await addTransaction(input);
      }
      if (submitModeRef.current === 'another' && !editing) {
        // Save & add another: keep the popup open for the next entry. The date,
        // direction, category and expense head stay (entries often come in
        // runs); who/what it was for, the text and the amount are cleared.
        setSavedMessage(
          tr(
            `सुरक्षित भयो: ${description.trim()} — ${amountInput}। अर्को प्रविष्टि राख्नुहोस्।`,
            `Saved: ${description.trim()} — ${amountInput}. Add the next entry.`,
          ),
        );
        setDescription('');
        setAmountInput('');
        setStaffId(null);
        setVehicleId(null);
        setInstitutionId(null);
        setAutoFields({});
        touchedRef.current = new Set();
        setReferenceNumber('');
        setNotes('');
        setHeadTouched(false);
        savingLockRef.current = false;
        submitModeRef.current = 'close';
        requestAnimationFrame(() => descriptionRef.current?.focus());
        return;
      }
      onClose();
    } catch (err) {
      // Only a FAILED save unlocks the form again. After a successful save the
      // popup is closing, and it must stay locked until it is gone so that extra
      // quick Enter presses cannot save the same entry a second time.
      savingLockRef.current = false;
      setError(err instanceof Error ? err.message : tr('केही गडबड भयो।', 'Something went wrong.'));
    } finally {
      setSaving(false);
    }
  }

  // The Institution field is ALWAYS in the form (disabled when this category/source does
  // not use one), so choosing Travel & Fuel, Transport, Savings ... never makes the form
  // jump up and down.
  const institutionField = (
    <div>
      <label className="field-label">
        {tr('संस्था', 'Institution')}{' '}
        <span className="text-ink-400 font-normal">
          ({needsInstitution ? (hasInstitutions ? tr('आवश्यक', 'required') : tr('वैकल्पिक', 'optional')) : tr('यहाँ चाहिँदैन', 'not used here')})
        </span>
        {autoFields.institutionId && <AutoBadge inline />}
      </label>
      <select
        ref={institutionRef}
        value={needsInstitution ? (institutionId ?? '') : ''}
        disabled={!needsInstitution}
        onChange={(e) => {
          markTouched('institutionId');
          setInstitutionId(e.target.value === '' ? null : e.target.value);
        }}
        className="field min-h-[44px] sm:min-h-0 disabled:bg-surface-muted disabled:text-ink-400"
      >
        <option value="">{needsInstitution ? tr('— संस्था छान्नुहोस् —', '— Choose institution —') : tr('— चाहिँदैन —', '— not needed —')}</option>
        {(institutions ?? []).map((i) => (
          <option key={i.id} value={i.id}>
            {i.name}
          </option>
        ))}
      </select>
      <p className="mt-1 text-xs text-ink-500 min-h-[2.25rem]">
        {needsInstitution && !hasInstitutions
          ? tr(
              'अहिलेसम्म कुनै संस्था छैन। पहिले "बचत / वित्त" पृष्ठमा संस्था थप्नुहोस्, त्यसपछि यहाँ छान्न मिल्छ।',
              'No institutions yet. Add them first on the "Savings / Finance" page (like Staff on the Staff page), then you can choose one here.',
            )
          : ''}
      </p>
    </div>
  );

  return (
    <div className="modal-overlay" role="dialog" aria-modal="true">
      <div className="modal-panel">
        <div className="modal-header">
          <h2 className="text-base font-semibold text-ink-900">
            {isCashIn ? tr('नगद आम्दानी', 'Cash In') : tr('नगद खर्च', 'Cash Out')} {editing ? tr('सम्पादन', 'Edit') : tr('थप्नुहोस्', 'Add')}
          </h2>
          <button
            onClick={onClose}
            className="text-ink-400 hover:text-ink-700 p-1 -mr-1 rounded-md hover:bg-surface-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-300"
            aria-label={tr('बन्द गर्नुहोस्', 'Close')}
          >
            <X size={18} />
          </button>
        </div>

        <form onSubmit={handleSubmit} onKeyDown={handleFormKeyDown} className="modal-body">
          <div>
            <label className="field-label">{tr('विवरण', 'Description')}</label>
            <input
              type="text"
              value={description}
              onChange={(e) => {
                setDescription(e.target.value);
                if (savedMessage) setSavedMessage(null);
              }}
              className="field"
              placeholder={tr('जस्तै: कर्मचारीको लागि खाजा', 'e.g. Lunch for staff')}
              autoFocus
              ref={descriptionRef}
            />
          </div>

          <div>
            <label className="field-label">{tr('रकम (रु)', 'Amount (Rs.)')}</label>
            <input
              type="text"
              inputMode="decimal"
              value={amountInput}
              onChange={(e) => setAmountInput(e.target.value)}
              className="field figures"
              placeholder="0.00"
              ref={amountRef}
            />
          </div>

          {isCashIn ? (
            <>
              <div>
                <label className="field-label">{tr('स्रोत', 'Source')}</label>
                <select
                  value={cashInTypeId ?? ''}
                  onChange={(e) => setCashInTypeId(e.target.value)}
                  className="field min-h-[44px] sm:min-h-0"
                >
                  {(cashInTypes ?? []).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </select>
              </div>
              {institutionField}
            </>
          ) : (
            <>
              <div>
                <label className="field-label">{tr('वर्ग', 'Category')}</label>
                <select
                  value={categoryId ?? ''}
                  onChange={(e) => {
                    setCategoryId(e.target.value);
                    setHeadTouched(false);
                  }}
                  className="field min-h-[44px] sm:min-h-0"
                >
                  {(categories ?? []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="field-label">
                  {tr('खर्च शीर्षक', 'Expense Head')}{' '}
                  <span className="text-ink-400 font-normal">
                    ({expenseHeads && expenseHeads.length > 0 ? tr('वैकल्पिक', 'optional') : tr('यो वर्गमा छैन', 'none for this category')})
                  </span>
                </label>
                <select
                  value={expenseHeadId ?? ''}
                  disabled={!expenseHeads || expenseHeads.length === 0}
                  onChange={(e) => {
                    setHeadTouched(true);
                    setExpenseHeadId(e.target.value === '' ? null : e.target.value);
                  }}
                  className="field min-h-[44px] sm:min-h-0 disabled:bg-surface-muted disabled:text-ink-400"
                >
                  <option value="">{tr('कुनै पनि होइन', 'None')}</option>
                  {(expenseHeads ?? []).map((h) => (
                    <option key={h.id} value={h.id}>
                      {h.name}
                    </option>
                  ))}
                </select>
                <p className="mt-1 text-xs text-ink-500 min-h-[2.25rem]">
                  {!editing && !headTouched && vehicleId && petrolHeadId && expenseHeadId === petrolHeadId
                    ? tr(
                        'बाइक जोडिएकाले "Petrol" छानिएको छ ताकि मासिक पेट्रोल तालिकामा देखियोस्। पेट्रोल होइन भने बदल्नुहोस्।',
                        'Petrol was selected because a bike is attached, so it shows in the monthly petrol table. Change it if this is not petrol.',
                      )
                    : ''}
                </p>
              </div>

              {institutionField}

              <div>
                <label className="field-label">
                  {tr('कर्मचारी', 'Staff')} <span className="text-ink-400 font-normal">({tr('वैकल्पिक', 'optional')})</span>
                  {autoFields.staffId && <AutoBadge inline />}
                </label>
                <select
                  value={staffId ?? ''}
                  onChange={(e) => handleStaffChange(e.target.value)}
                  className="field min-h-[44px] sm:min-h-0"
                >
                  <option value="">{tr('कुनै पनि होइन', 'None')}</option>
                  {(activeStaff ?? []).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="field-label">
                  {tr('सवारी साधन', 'Vehicle')} <span className="text-ink-400 font-normal">({tr('वैकल्पिक', 'optional')})</span>
                  {autoFields.vehicleId && <AutoBadge inline />}
                </label>
                <select
                  value={vehicleId ?? ''}
                  onChange={(e) => {
                    markTouched('vehicleId');
                    setVehicleId(e.target.value === '' ? null : e.target.value);
                  }}
                  className="field min-h-[44px] sm:min-h-0"
                >
                  <option value="">{tr('कुनै पनि होइन', 'None')}</option>
                  {(activeVehicles ?? []).map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="field-label">
                  {tr('सन्दर्भ नम्बर', 'Reference Number')} <span className="text-ink-400 font-normal">({tr('वैकल्पिक', 'optional')})</span>
                </label>
                <input
                  type="text"
                  value={referenceNumber}
                  onChange={(e) => setReferenceNumber(e.target.value)}
                  className="field"
                />
              </div>
            </>
          )}

          <div>
            <label className="field-label">
              {tr('टिप्पणी', 'Notes')} <span className="text-ink-400 font-normal">({tr('वैकल्पिक', 'optional')})</span>
            </label>
            <textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              className="field resize-none"
            />
          </div>

          {error && <p className="text-sm text-brick-600">{error}</p>}
          {savedMessage && !error && (
            <p role="status" className="text-sm text-teal-700">
              ✓ {savedMessage}
            </p>
          )}

          <div className="flex flex-wrap gap-3 pt-2">
            <button type="button" onClick={onClose} className="btn btn-secondary flex-1">
              {savedMessage && !editing ? tr('बन्द गर्नुहोस्', 'Done') : tr('रद्द गर्नुहोस्', 'Cancel')}
            </button>
            {!editing && (
              <button
                type="submit"
                disabled={saving}
                onClick={() => {
                  submitModeRef.current = 'another';
                }}
                className="btn btn-secondary flex-1"
                title={tr('Enter (अन्तिम फिल्डमा)', 'Enter on the last field')}
              >
                {tr('सेभ गरी अर्को थप्नुहोस्', 'Save & add another')}
              </button>
            )}
            <button
              type="submit"
              disabled={saving}
              onClick={() => {
                submitModeRef.current = 'close';
              }}
              className={`btn flex-1 ${isCashIn ? 'btn-teal' : 'btn-brick'}`}
              title={tr('Ctrl+Enter', 'Ctrl+Enter')}
            >
              {saving ? tr('सुरक्षित हुँदैछ…', 'Saving…') : editing ? tr('परिवर्तन सुरक्षित गर्नुहोस्', 'Save Changes') : tr('सेभ गरी बन्द गर्नुहोस्', 'Save & close')}
            </button>
          </div>
          <p className="text-xs text-ink-400">
            {editing
              ? tr(
                  'Enter = अर्को ठाउँ, अन्तिममा सेभ गरी बन्द · Ctrl+Enter = सेभ गरी बन्द',
                  'Enter = next field, saves & closes on the last one · Ctrl+Enter = Save & close',
                )
              : tr(
                  'Enter = अर्को ठाउँ, अन्तिममा सेभ गरी अर्को थप्नुहोस् · Ctrl+Enter = सेभ गरी बन्द',
                  'Enter = next field, on the last one Save & add another · Ctrl+Enter = Save & close',
                )}
          </p>
        </form>
      </div>
    </div>
  );
}
