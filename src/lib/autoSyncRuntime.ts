// Wires the auto-sync scheduler (lib/autoSync.ts) to the real app: the real syncNow(),
// the browser's timers/visibility/online events, a per-device on/off switch kept in
// localStorage (no database change) and Dexie hooks that notice local writes.

import { db, DEFAULT_DB_NAME } from '../db/schema';
import { getSyncConfig } from './syncConfig';
import { SYNC_TABLES } from './syncTables';
import { createAutoSync, type AutoSyncController } from './autoSync';

const KEY_ENABLED = `${DEFAULT_DB_NAME}.autoSync.enabled`;
const KEY_LAST_DEEP = `${DEFAULT_DB_NAME}.autoSync.lastDeepAt`;

function readLS(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function writeLS(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* private mode etc.: the switch just stays at its default */
  }
}

/** Per-device switch. Default ON (it only does anything when Cloud Sync is configured). */
export function getAutoSyncEnabled(): boolean {
  return readLS(KEY_ENABLED) !== 'off';
}
export function setAutoSyncEnabled(on: boolean): void {
  writeLS(KEY_ENABLED, on ? 'on' : 'off');
  controller?.settingsChanged();
}

let controller: AutoSyncController | null = null;

export function getAutoSyncController(): AutoSyncController {
  if (controller) return controller;
  controller = createAutoSync({
    now: () => Date.now(),
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
    // The Firebase SDK is big: it is loaded only when a sync actually runs, not at app start.
    runSync: async (opts) => (await import('./sync')).syncNow({ deepLookBack: opts.deepLookBack }),
    isConfigured: async () => (await getSyncConfig()) != null,
    isEnabled: getAutoSyncEnabled,
    isVisible: () => typeof document === 'undefined' || document.visibilityState === 'visible',
    isOnline: () => typeof navigator === 'undefined' || navigator.onLine !== false,
    hasUnsyncedChanges: async () => {
      const cfg = await getSyncConfig();
      const since = cfg?.lastSyncedAt ?? 0;
      for (const table of SYNC_TABLES) {
        const t = (db as unknown as Record<string, { where(i: string): { above(v: number): { count(): Promise<number> } } }>)[table];
        if ((await t.where('updatedAt').above(since).count()) > 0) return true;
      }
      return false;
    },
    getLastDeepAt: () => {
      const v = Number(readLS(KEY_LAST_DEEP));
      return Number.isFinite(v) && v > 0 ? v : null;
    },
    setLastDeepAt: (ms) => writeLS(KEY_LAST_DEEP, String(ms)),
  });
  return controller;
}

let stopWiring: (() => void) | null = null;

/** Start auto sync for the running app. Returns a function that stops it. Safe to call twice. */
export function startAutoSync(): () => void {
  if (stopWiring) return stopWiring;
  const c = getAutoSyncController();
  const onChange = () => c.notifyLocalChange();
  const hooked: { hook(name: string, fn: () => void): void; unsub: () => void }[] = [];
  for (const table of SYNC_TABLES) {
    const t = (db as unknown as Record<string, { hook: (n: string, fn?: () => void) => { unsubscribe: (fn: () => void) => void } | void }>)[table];
    if (!t?.hook) continue;
    for (const name of ['creating', 'updating', 'deleting']) {
      t.hook(name, onChange);
    }
    hooked.push({ hook: () => undefined, unsub: () => {
      for (const name of ['creating', 'updating', 'deleting']) {
        (t.hook(name) as { unsubscribe: (fn: () => void) => void }).unsubscribe(onChange);
      }
    } });
  }
  const onVis = () => c.notifyVisibilityChange();
  const onOnline = () => c.notifyOnline();
  document.addEventListener('visibilitychange', onVis);
  window.addEventListener('online', onOnline);
  c.start();
  stopWiring = () => {
    c.stop();
    document.removeEventListener('visibilitychange', onVis);
    window.removeEventListener('online', onOnline);
    for (const h of hooked) h.unsub();
    stopWiring = null;
  };
  return stopWiring;
}
