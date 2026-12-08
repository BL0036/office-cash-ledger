// Auto-sync scheduler (lib/autoSync.ts) driven by a fake clock + the light/deep pull window.
// The Firebase emulator cannot run here, so the scheduler is tested with injected fakes and the
// two-device harness style of scripts/test-opening-sync.ts covers the pull-window rules.
import 'fake-indexeddb/auto';
import {
  CHANGE_DEBOUNCE_MS, DEEP_EVERY_MS, INTERVAL_MS, ONLINE_DELAY_MS, RETRY_AFTER_FAILURE_MS, START_DELAY_MS, VISIBLE_AFTER_MS,
  createAutoSync, type AutoSyncDeps,
} from '../src/lib/autoSync';
import { PULL_OVERLAP_MS, pullFloor } from '../src/lib/sync';

let passed = 0, failed = 0;
function eq(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) { passed++; console.log(`  PASS  ${label}`); }
  else { failed++; console.log(`  FAIL  ${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`); }
}

// --- fake clock -------------------------------------------------------------
function makeEnv(over: Partial<AutoSyncDeps> = {}) {
  let t = 1_000_000;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const calls: { at: number; deep: boolean }[] = [];
  const env = {
    enabled: true, visible: true, online: true, configured: true, unsynced: false,
    failNext: 0, running: 0, maxRunning: 0, deepAt: null as number | null, hold: null as null | (() => void),
  };
  const deps: AutoSyncDeps = {
    now: () => t,
    setTimeout: (fn, ms) => { const id = nextId++; timers.set(id, { at: t + ms, fn }); return id; },
    clearTimeout: (h) => { timers.delete(h as number); },
    runSync: async ({ deepLookBack }) => {
      env.running++; env.maxRunning = Math.max(env.maxRunning, env.running);
      calls.push({ at: t, deep: deepLookBack });
      try {
        if (env.hold) await new Promise<void>((res) => { env.hold = res; });
        if (env.failNext > 0) { env.failNext--; throw new Error('offline-ish'); }
      } finally { env.running--; }
    },
    isConfigured: async () => env.configured,
    isEnabled: () => env.enabled,
    isVisible: () => env.visible,
    isOnline: () => env.online,
    hasUnsyncedChanges: async () => env.unsynced,
    getLastDeepAt: () => env.deepAt,
    setLastDeepAt: (ms) => { env.deepAt = ms; },
    ...over,
  };
  async function advance(ms: number) {
    const end = t + ms;
    for (let i = 0; i < 20; i++) await Promise.resolve();
    await new Promise((r) => setImmediate(r)); // let pending async work settle before moving the clock
    for (;;) {
      const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      t = Math.max(t, due[1].at);
      timers.delete(due[0]);
      due[1].fn();
      for (let i = 0; i < 20; i++) await Promise.resolve();
      await new Promise((r) => setImmediate(r));
    }
    t = end;
  }
  return { deps, env, calls, advance, now: () => t };
}

async function main() {
  console.log('Start');
  {
    const { deps, calls, advance } = makeEnv();
    const c = createAutoSync(deps); c.start();
    await advance(START_DELAY_MS - 1); eq('nothing before the start delay', calls.length, 0);
    await advance(2); eq('one sync shortly after start, and it is deep (first of the session)', calls.map((x) => x.deep), [true]);
    eq('status shows a successful sync', [c.getStatus().state, c.getStatus().lastOkAt != null], ['ok', true]);
    c.stop();
  }

  console.log('Debounce after local changes');
  {
    const { deps, calls, advance } = makeEnv();
    const c = createAutoSync(deps); c.start();
    await advance(START_DELAY_MS + 10); calls.length = 0;
    c.notifyLocalChange(); await advance(10_000); c.notifyLocalChange(); await advance(10_000);
    eq('still waiting: each change restarts the 15 s wait', calls.length, 0);
    await advance(CHANGE_DEBOUNCE_MS - 10_000 + 5);
    eq('ONE sync about 15 s after the LAST change, and it is light', calls.map((x) => x.deep), [false]);
    c.stop();
  }

  console.log('Every 10 minutes while visible');
  {
    const { deps, env, calls, advance } = makeEnv();
    const c = createAutoSync(deps); c.start();
    await advance(START_DELAY_MS + 10); calls.length = 0;
    await advance(INTERVAL_MS); eq('one sync per 10 minutes', calls.length, 1);
    env.visible = false; await advance(INTERVAL_MS * 2); eq('none while the tab is hidden', calls.length, 1);
    c.stop();
  }

  console.log('Deep look-back only first / about every 6 hours');
  {
    const { deps, calls, advance } = makeEnv();
    const c = createAutoSync(deps); c.start();
    await advance(START_DELAY_MS + 10);
    await advance(INTERVAL_MS * 3);
    eq('first deep, then light ones', calls.map((x) => x.deep), [true, false, false, false]);
    await advance(DEEP_EVERY_MS);
    eq('a deep one again after ~6 hours', calls.filter((x) => x.deep).length >= 2, true);
    eq('and the deep ones are rare (fewer than 1 in 10)', calls.filter((x) => x.deep).length * 10 < calls.length, true);
    c.stop();
  }

  console.log('Only one sync at a time');
  {
    const { deps, env, calls, advance } = makeEnv();
    env.hold = () => undefined;
    const c = createAutoSync(deps); c.start();
    await advance(START_DELAY_MS + 10);
    eq('sync started', [calls.length, c.getStatus().state], [1, 'syncing']);
    env.unsynced = true;
    c.notifyLocalChange(); c.notifyLocalChange(); c.notifyOnline();
    await advance(INTERVAL_MS);
    eq('never two at once, even with changes + timers during a sync', [env.maxRunning, calls.length], [1, 1]);
    env.hold = null; env.unsynced = true;
    // release the held sync
    (env as unknown as { hold: null | (() => void) }).hold = null;
    c.stop();
  }
  {
    const { deps, env, calls, advance } = makeEnv();
    let release: () => void = () => undefined;
    deps.runSync = async ({ deepLookBack }) => { env.running++; env.maxRunning = Math.max(env.maxRunning, env.running); calls.push({ at: 0, deep: deepLookBack }); await new Promise<void>((r) => { release = r; }); env.running--; };
    const c = createAutoSync(deps); c.start();
    await advance(START_DELAY_MS + 10);
    c.notifyLocalChange(); // a change while syncing
    env.unsynced = true;
    release(); await advance(1);
    eq('after it finishes, a change made during the sync schedules another', calls.length, 1);
    await advance(CHANGE_DEBOUNCE_MS + 10); release();
    await advance(1);
    eq('the follow-up sync ran (light)', calls.map((x) => x.deep), [true, false]);
    c.stop();
  }
  {
    const { deps, env, calls, advance } = makeEnv();
    let release: () => void = () => undefined;
    deps.runSync = async ({ deepLookBack }) => { calls.push({ at: 0, deep: deepLookBack }); await new Promise<void>((r) => { release = r; }); };
    const c = createAutoSync(deps); c.start();
    await advance(START_DELAY_MS + 10);
    c.notifyLocalChange(); env.unsynced = false; // the "change" was only a pulled row
    release(); await advance(CHANGE_DEBOUNCE_MS * 3);
    eq('no endless loop: changes that are only pulled rows do not trigger another sync', calls.length, 1);
    c.stop();
  }

  console.log('Failure and retry');
  {
    const { deps, env, calls, advance } = makeEnv();
    env.failNext = 1;
    const c = createAutoSync(deps); c.start();
    await advance(START_DELAY_MS + 10);
    eq('status says failed, with the message', [c.getStatus().state, c.getStatus().message], ['failed', 'offline-ish']);
    await advance(RETRY_AFTER_FAILURE_MS + 10);
    eq('retried by itself and recovered', [calls.length, c.getStatus().state], [2, 'ok']);
    c.stop();
  }

  console.log('Online / visible / switch / not configured');
  {
    const { deps, env, calls, advance } = makeEnv();
    const c = createAutoSync(deps); c.start();
    await advance(START_DELAY_MS + 10); calls.length = 0;
    env.online = false; await advance(INTERVAL_MS); eq('offline: no attempt (no error spam)', calls.length, 0);
    env.online = true; c.notifyOnline(); await advance(ONLINE_DELAY_MS + 10); eq('back online: sync', calls.length, 1);
    calls.length = 0;
    env.visible = false; c.notifyVisibilityChange(); await advance(60_000);
    env.visible = true; c.notifyVisibilityChange(); await advance(5); eq('visible again after only 1 minute: no sync', calls.length, 0);
    env.visible = false; c.notifyVisibilityChange(); await advance(VISIBLE_AFTER_MS + 60_000);
    env.visible = true; c.notifyVisibilityChange(); await advance(5); eq('visible again after more than 5 minutes: sync', calls.length >= 1, true);
    c.stop();
  }
  {
    const { deps, env, calls, advance } = makeEnv();
    env.enabled = false;
    const c = createAutoSync(deps); c.start();
    c.notifyLocalChange(); await advance(START_DELAY_MS + INTERVAL_MS * 2);
    eq('switch off: no automatic sync at all, status off', [calls.length, c.getStatus().state], [0, 'off']);
    env.enabled = true; c.settingsChanged(); await advance(START_DELAY_MS + 10);
    eq('switching on starts syncing', calls.length, 1);
    env.enabled = false; c.settingsChanged(); calls.length = 0; await advance(INTERVAL_MS * 2);
    eq('switching off stops it again', calls.length, 0);
    c.stop();
  }
  {
    const { deps, env, calls, advance } = makeEnv();
    env.configured = false;
    const c = createAutoSync(deps); c.start(); await advance(START_DELAY_MS + INTERVAL_MS);
    eq('Cloud Sync not set up: never calls sync', calls.length, 0);
    c.stop();
  }

  console.log('Pull window (reads per sync)');
  const since = 1_000_000_000_000;
  eq('light pass reads only rows newer than the last sync', pullFloor(since, false), since);
  eq('deep pass also re-reads the 30-day look-back', pullFloor(since, true), since - PULL_OVERLAP_MS);
  eq('manual / default call is deep', pullFloor(since), since - PULL_OVERLAP_MS);
  eq('first sync reads everything either way', [pullFloor(null, true), pullFloor(null, false)], [null, null]);

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed) process.exit(1);
}
main();
