// Fast Entry "Enter key style" - a per-device preference (plain localStorage,
// like the App Lock and AI settings; never synced, never in a backup).
//
//   'step'  - Enter = Tab: Enter moves to the next field and the last stop is a
//             visible Save button. Default.
//   'quick' - the original "type and go" flow, kept exactly: Enter on Amount (or
//             Category / Expense Head) saves, and Enter on Description may
//             resolve and save in one stroke. No Save button.

export type FastEntryEnterStyle = 'step' | 'quick';

const KEY = 'officeCashLedger.fastEntryEnterStyle.v1';
const EVENT = 'fast-entry-style-changed';

export function getFastEntryEnterStyle(): FastEntryEnterStyle {
  try {
    return localStorage.getItem(KEY) === 'quick' ? 'quick' : 'step';
  } catch {
    return 'step';
  }
}

export function setFastEntryEnterStyle(style: FastEntryEnterStyle): void {
  try {
    localStorage.setItem(KEY, style);
  } catch {
    /* storage unavailable - the default applies */
  }
  window.dispatchEvent(new Event(EVENT));
}

/** Subscribe to changes made in Settings (same tab) or in another tab. */
export function subscribeFastEntryEnterStyle(listener: () => void): () => void {
  const onStorage = (e: StorageEvent) => {
    if (e.key === KEY) listener();
  };
  window.addEventListener(EVENT, listener);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(EVENT, listener);
    window.removeEventListener('storage', onStorage);
  };
}
