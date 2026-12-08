// Automatic Cloud Sync scheduler.
//
// Runs syncNow() on its own so the owner does not have to press "Sync Now":
//   - shortly after the app starts,
//   - about 15 s after the last local change (debounced),
//   - every ~10 minutes while the app is visible,
//   - when the browser comes back online,
//   - when the tab becomes visible again after more than 5 minutes.
// Only ONE sync runs at a time; a change that happens during a sync schedules another.
//
// Firestore free plan = about 50,000 reads/day, so automatic syncs are LIGHT (only rows
// changed since the last sync). A DEEP pass (the 30-day look-back) runs on the first sync
// of a session and about every 6 hours; a manual "Sync Now" is always deep.
//
// It never restores a backup, never deletes anything and never blocks typing: it only
// calls the same syncNow() the button calls, in the background. All time and browser
// facilities are injected, so scripts/test-auto-sync.ts drives it with fake timers.

export const START_DELAY_MS = 5_000;
export const CHANGE_DEBOUNCE_MS = 15_000;
export const INTERVAL_MS = 10 * 60 * 1000;
export const VISIBLE_AFTER_MS = 5 * 60 * 1000;
export const DEEP_EVERY_MS = 6 * 60 * 60 * 1000;
export const RETRY_AFTER_FAILURE_MS = 2 * 60 * 1000;
export const ONLINE_DELAY_MS = 2_000;

export type AutoSyncState = 'off' | 'idle' | 'syncing' | 'ok' | 'failed';

export interface AutoSyncStatus {
  state: AutoSyncState;
  /** Epoch ms of the last successful sync (automatic or manual) in this session. */
  lastOkAt: number | null;
  message: string | null;
}

export interface AutoSyncDeps {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** Runs one sync. `deepLookBack` false = light pass. */
  runSync(opts: { deepLookBack: boolean }): Promise<unknown>;
  isConfigured(): Promise<boolean>;
  isEnabled(): boolean;
  isVisible(): boolean;
  isOnline(): boolean;
  /** Any local row newer than the last successful sync? Used to decide on a follow-up run. */
  hasUnsyncedChanges(): Promise<boolean>;
  getLastDeepAt(): number | null;
  setLastDeepAt(ms: number): void;
}

export interface AutoSyncController {
  start(): void;
  stop(): void;
  /** A local row was written (or the owner pressed nothing at all): schedule a debounced sync. */
  notifyLocalChange(): void;
  notifyVisibilityChange(): void;
  notifyOnline(): void;
  /** Re-read the on/off switch (Settings). Turning it on schedules a sync; off cancels timers. */
  settingsChanged(): void;
  /** Record the result of a manual Sync Now so the status line stays truthful. */
  reportManual(ok: boolean, message?: string | null): void;
  getStatus(): AutoSyncStatus;
  subscribe(listener: (s: AutoSyncStatus) => void): () => void;
}

export function createAutoSync(deps: AutoSyncDeps): AutoSyncController {
  let status: AutoSyncStatus = { state: 'idle', lastOkAt: null, message: null };
  const listeners = new Set<(s: AutoSyncStatus) => void>();
  let running = false;
  let dirtyDuringRun = false;
  let startedSession = false; // the first sync of this session is deep
  let started = false;
  let lastAttemptAt = 0;
  let hiddenAt: number | null = null;
  let changeTimer: unknown = null;
  let intervalTimer: unknown = null;
  let retryTimer: unknown = null;
  let startTimer: unknown = null;

  function setStatus(next: Partial<AutoSyncStatus>) {
    status = { ...status, ...next };
    for (const l of listeners) l(status);
  }
  function clear(h: unknown) {
    if (h != null) deps.clearTimeout(h);
  }
  function clearAll() {
    clear(changeTimer);
    clear(intervalTimer);
    clear(retryTimer);
    clear(startTimer);
    changeTimer = intervalTimer = retryTimer = startTimer = null;
  }

  async function attempt(reason: 'start' | 'change' | 'interval' | 'online' | 'visible' | 'retry' | 'followup') {
    void reason;
    if (!started || !deps.isEnabled()) return;
    if (running) {
      dirtyDuringRun = true; // run again once this one finishes
      return;
    }
    if (!deps.isOnline()) return; // 'online' event will trigger us
    if (!(await deps.isConfigured())) return;
    running = true;
    dirtyDuringRun = false;
    lastAttemptAt = deps.now();
    setStatus({ state: 'syncing', message: null });
    const lastDeep = deps.getLastDeepAt();
    const deep = !startedSession || lastDeep == null || deps.now() - lastDeep >= DEEP_EVERY_MS;
    try {
      await deps.runSync({ deepLookBack: deep });
      startedSession = true;
      if (deep) deps.setLastDeepAt(deps.now());
      setStatus({ state: 'ok', lastOkAt: deps.now(), message: null });
      clear(retryTimer);
      retryTimer = null;
    } catch (err) {
      setStatus({ state: 'failed', message: err instanceof Error ? err.message : String(err) });
      clear(retryTimer);
      retryTimer = deps.setTimeout(() => {
        retryTimer = null;
        void attempt('retry');
      }, RETRY_AFTER_FAILURE_MS);
    } finally {
      running = false;
    }
    // Something changed while syncing: only sync again if there really is something new.
    if (dirtyDuringRun && started && deps.isEnabled()) {
      dirtyDuringRun = false;
      try {
        if (await deps.hasUnsyncedChanges()) scheduleChange();
      } catch {
        /* ignore */
      }
    }
  }

  function scheduleChange() {
    if (!started || !deps.isEnabled()) return;
    clear(changeTimer);
    changeTimer = deps.setTimeout(() => {
      changeTimer = null;
      void attempt('change');
    }, CHANGE_DEBOUNCE_MS);
  }

  function armInterval() {
    clear(intervalTimer);
    intervalTimer = deps.setTimeout(() => {
      intervalTimer = null;
      if (deps.isVisible()) void attempt('interval');
      armInterval();
    }, INTERVAL_MS);
  }

  return {
    start() {
      if (started) return;
      started = true;
      if (!deps.isEnabled()) {
        setStatus({ state: 'off' });
        return;
      }
      startTimer = deps.setTimeout(() => {
        startTimer = null;
        void attempt('start');
      }, START_DELAY_MS);
      armInterval();
    },
    stop() {
      started = false;
      clearAll();
    },
    notifyLocalChange() {
      if (running) {
        dirtyDuringRun = true;
        return;
      }
      scheduleChange();
    },
    notifyVisibilityChange() {
      if (!started || !deps.isEnabled()) return;
      if (!deps.isVisible()) {
        hiddenAt = deps.now();
        return;
      }
      const since = hiddenAt ?? lastAttemptAt;
      hiddenAt = null;
      if (deps.now() - since > VISIBLE_AFTER_MS && deps.now() - lastAttemptAt > VISIBLE_AFTER_MS) void attempt('visible');
    },
    notifyOnline() {
      if (!started || !deps.isEnabled()) return;
      clear(retryTimer);
      retryTimer = deps.setTimeout(() => {
        retryTimer = null;
        void attempt('online');
      }, ONLINE_DELAY_MS);
    },
    settingsChanged() {
      if (!started) return;
      if (deps.isEnabled()) {
        setStatus({ state: status.lastOkAt ? 'ok' : 'idle' });
        clear(startTimer);
        startTimer = deps.setTimeout(() => {
          startTimer = null;
          void attempt('start');
        }, START_DELAY_MS);
        armInterval();
      } else {
        clearAll();
        setStatus({ state: 'off' });
      }
    },
    reportManual(ok, message = null) {
      if (ok) setStatus({ state: deps.isEnabled() ? 'ok' : 'off', lastOkAt: deps.now(), message: null });
      else setStatus({ state: 'failed', message });
    },
    getStatus: () => status,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
