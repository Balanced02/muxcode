// ComputerService's skeleton (docs/ARCHITECTURE.md §5.21): the state main will report, over the fake helper — which helper this build
// has, its phase, the permission state and fuses it reads, MuxCode's own grants, and the release-only inspector watch.
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComputerService, NOTHING_TO_REMOVE_MESSAGE, PERMISSIONS_NOT_CLEARED_MESSAGE, type ComputerServiceOptions } from '../../../src/main/computer/ComputerService';
import { HelperClient } from '../../../src/main/computer/HelperClient';
import { DEV_HELPER_MISSING_MESSAGE, type HelperSelection } from '../../../src/main/computer/helperPaths';
import { INSPECTOR_OPENED_NOTICE } from '../../../src/main/computer/inspectorWatch';
import { installMessages, type InstallerDeps } from '../../../src/main/computer/helperInstall';
import { fakeInstallerDeps } from '../../../src/main/computer/installerDeps';
import { cdhashOf, FAKE_TEAM, HELPER_APP, makeFakePayload, writeFakeBundle } from '../../fixtures/fake-helper-payload.mjs';
import { alive, ComputerHarness, FAKE_HELPER, FAST, waitFor } from './harness';

let h: ComputerHarness;
const services: ComputerService[] = [];
const children: ChildProcess[] = [];
beforeEach(() => {
  h = new ComputerHarness();
});
afterEach(async () => {
  for (const s of services.splice(0)) await s.dispose();
  for (const c of children.splice(0)) c.kill('SIGKILL');
  await h.cleanup();
});

const service = (o: Partial<ComputerServiceOptions> = {}): ComputerService => {
  const s = new ComputerService({ selection: () => h.target, appVersion: '0.1.0', childEnv: h.childEnv, timing: FAST, ...o });
  services.push(s);
  return s;
};

describe('ComputerService', () => {
  it('reports a build without a helper, and starts nothing', async () => {
    const missing: HelperSelection = { kind: 'missing', reason: DEV_HELPER_MISSING_MESSAGE };
    const s = service({ selection: () => missing });
    expect(await s.startHelper()).toEqual({
      included: false, enabled: false, setupDone: false,
      helper: { phase: 'off', error: DEV_HELPER_MISSING_MESSAGE },
      screenRecording: 'unknown', accessibility: 'unknown', muxcodeHolds: { screen: false, accessibility: false }, fuses: 'unknown',
    });
    expect(s.helper()).toBeUndefined();
  });

  it('starts the helper and reports what it reads, with no permission asked for', async () => {
    h.setWorld({ fuses: 'open', peerRefusals: 2 });
    const s = service({ enabled: () => true, setupDone: () => false });
    const states: unknown[] = [];
    s.on('state', (st) => states.push(st));
    expect(await s.startHelper()).toEqual({
      included: true, enabled: true, setupDone: false,
      helper: { phase: 'ready', version: '0.1.0', build: 'dev', fake: true, peerRefusals: 2 },
      screenRecording: 'denied', accessibility: 'denied', postEvents: 'denied', click: 'accessibility',
      muxcodeHolds: { screen: false, accessibility: false }, fuses: 'open',
    });
    expect(states.length).toBeGreaterThan(1);
    expect(h.requests().map((l) => l.m)).toEqual(['hello', 'status']);
  });

  it('reports MuxCode’s own fuses from the binary it runs: read once, before the helper runs, and open when either reading says so', async () => {
    let reads = 0;
    const events: string[] = [];
    const s = service({ ownFuses: async () => { reads += 1; return 'closed'; } });
    s.on('state', (st: { fuses: string }) => events.push(st.fuses));
    expect(s.getState().fuses).toBe('unknown');           // nothing read until the state is asked for over IPC
    expect((await s.stateNow()).fuses).toBe('closed');     // no helper yet: main's own reading of its framework
    expect(events).toEqual(['closed']);
    h.setWorld({ fuses: 'closed' });
    expect((await s.startHelper()).fuses).toBe('closed');
    await s.helper()!.stop();
    h.setWorld({ fuses: 'open' });
    expect((await s.startHelper()).fuses).toBe('open');    // the helper read its peer's wire open: the cell says open
    await s.stateNow();
    expect(reads).toBe(1);
  });

  it('a read of its own fuses that fails is unknown, and the helper’s reading still counts', async () => {
    const s = service({ ownFuses: () => Promise.reject(new Error('no framework')) });
    expect((await s.stateNow()).fuses).toBe('unknown');
    h.setWorld({ fuses: 'closed' });
    expect((await s.startHelper()).fuses).toBe('closed');
  });

  it('shows it when MuxCode itself holds a grant (it must not)', async () => {
    const s = service({ muxcodeHolds: () => ({ screen: true, accessibility: false }) });
    expect((await s.startHelper()).muxcodeHolds).toEqual({ screen: true, accessibility: false });
  });

  it('follows the helper’s tcc events after its status', async () => {
    const s = service();
    expect((await s.startHelper()).screenRecording).toBe('denied');
    h.setWorld({ emitOn: { ping: [{ ev: 'tcc', d: { screenRecording: 'granted', accessibility: 'bogus' } }] } });
    await s.helper()!.request('ping', {});
    await waitFor(() => s.getState().screenRecording === 'granted', 'the tcc event');
    expect(s.getState().accessibility).toBe('unknown');
  });

  it('setup is done the moment the helper holds Screen Recording: recorded once, audited, and nothing switched on', async () => {
    let done = false;
    const setSetup = vi.fn((p: { computerSetupDone?: boolean; computerControl?: boolean }) => {
      if (p.computerSetupDone !== undefined) done = p.computerSetupDone;
    });
    const append = vi.fn();
    const s = service({ setupDone: () => done, setSetup, audit: { append } as never });
    // Not granted: nothing is recorded (the test screenshot was never what made setup done, and neither is a helper that merely runs).
    expect((await s.startHelper()).screenRecording).toBe('denied');
    expect(setSetup).not.toHaveBeenCalled();
    expect(s.getState().setupDone).toBe(false);
    // The owner switches the helper on in System Settings: its tcc event says so.
    h.setWorld({ emitOn: { ping: [{ ev: 'tcc', d: { screenRecording: 'granted', accessibility: 'denied' } }] } });
    await s.helper()!.request('ping', {});
    await waitFor(() => s.getState().screenRecording === 'granted', 'the tcc event');
    expect(setSetup.mock.calls).toEqual([[{ computerSetupDone: true }]]);   // setup only: the master switch stays the owner's
    expect(s.getState()).toMatchObject({ setupDone: true, enabled: false });
    expect(append).toHaveBeenCalledWith({ outcome: 'done', detail: 'set up: the helper holds Screen Recording' });
    // Read again (a status poll, another event): recorded once.
    await s.refreshStatus();
    await s.helper()!.request('ping', {});
    expect(setSetup).toHaveBeenCalledTimes(1);
  });

  it('a status that already reads Screen Recording (a helper granted before) records setup at the first start; a denied one never does', async () => {
    h.setWorld({ tcc: { screenRecording: 'granted', accessibility: 'denied' } });
    let done = false;
    const setSetup = vi.fn((p: { computerSetupDone?: boolean }) => { done = p.computerSetupDone ?? done; });
    const s = service({ setupDone: () => done, setSetup });
    expect(await s.startHelper()).toMatchObject({ setupDone: true, screenRecording: 'granted' });
    expect(setSetup.mock.calls).toEqual([[{ computerSetupDone: true }]]);
    await s.dispose();

    // Already set up: nothing to record.
    const again = vi.fn();
    await service({ setupDone: () => true, setSetup: again }).startHelper();
    expect(again).not.toHaveBeenCalled();
    // Denied: nothing either.
    h.setWorld({ tcc: { screenRecording: 'denied', accessibility: 'denied' } });
    const denied = vi.fn();
    const d = service({ setupDone: () => false, setSetup: denied });
    expect((await d.startHelper()).screenRecording).toBe('denied');
    expect(denied).not.toHaveBeenCalled();
  });

  it('reports the sentence when the helper cannot be used', async () => {
    h.setWorld({ responsibleSelf: false });
    const state = await service().startHelper();
    expect(state.helper.phase).toBe('error');
    expect(state.helper.error).toMatch(/started the wrong way/);
  });

  it('dispose() quits the helper', async () => {
    const s = service();
    await s.startHelper();
    const pid = s.helper()?.state().pid;
    await s.dispose();
    await waitFor(() => !alive(pid), 'the helper to quit');
    expect(h.requests('quit')).toHaveLength(1);
  });
});

describe('the inspector watch', () => {
  const releaseTarget = (): HelperSelection => ({
    kind: 'app', build: 'release', bundleId: 'app.muxcode.computer', appPath: '/Users/alex/Applications/MuxCode Computer Helper.app',
    executablePath: '/Users/alex/Applications/MuxCode Computer Helper.app/Contents/MacOS/MuxCodeComputerHelper',
    peercheckPath: '/Applications/MuxCode.app/Contents/Helpers/muxcode-peercheck', socketPath: h.socketPath,
  });
  // A "release" helper for the test: the fake, launched and verified through the seams.
  const releaseClient = (o: ConstructorParameters<typeof HelperClient>[0]) => {
    let child: ChildProcess | undefined;
    return new HelperClient({
      ...o,
      launch: async (_t, env) => {
        if (!child || child.exitCode !== null || child.signalCode !== null) {
          child = spawn(FAKE_HELPER, [], { env: { ...env, ...h.target.fakeEnv, MUXCODE_COMPUTER_SOCKET: h.socketPath }, stdio: 'ignore' });
          children.push(child);
        }
        return {};
      },
      verify: async () => ({ ok: true, pid: child!.pid! }),
    });
  };

  it('turns computer control off for the run when a debugger is opened in a release MuxCode', async () => {
    h.setWorld({ build: 'release' });
    let url: string | undefined;
    const notice = vi.fn();
    const s = service({ selection: releaseTarget, client: releaseClient, inspectorUrl: () => url, notice });
    expect((await s.startHelper()).helper.phase).toBe('ready');
    url = 'ws://127.0.0.1:9229/0f0f';
    await waitFor(() => s.getState().helper.phase === 'error', 'computer control to switch off', 3_000);
    expect(s.getState().helper.error).toBe(INSPECTOR_OPENED_NOTICE);
    expect(notice).toHaveBeenCalledWith(INSPECTOR_OPENED_NOTICE);
    await waitFor(() => h.requests('quit').length === 1, 'the helper to be told to quit');
    // Off until MuxCode restarts: starting again does nothing.
    expect((await s.startHelper()).helper.phase).toBe('error');
    expect(h.requests('hello')).toHaveLength(1);
  });

  it('a grant landing while the inspector turns computer control off relaunches nothing: the helper being stopped stays stopped', async () => {
    const world = { build: 'release' as const, grantsAtLaunch: true, delay: { quit: 800 } };
    h.setWorld({ ...world, tcc: { screenRecording: 'granted', accessibility: 'denied' } });
    let url: string | undefined;
    const lines: string[] = [];
    const s = service({ selection: releaseTarget, client: releaseClient, inspectorUrl: () => url, notice: vi.fn(), log: (l) => lines.push(l) });
    expect((await s.startHelper()).helper.phase).toBe('ready');
    url = 'ws://127.0.0.1:9229/0f0f';
    await waitFor(() => s.getState().helper.phase === 'error' && h.requests('quit').length === 1, 'computer control off, the helper told to quit', 3_000);
    // The helper, answering its `quit` late, hears the grant: its tcc event says relaunch.
    h.setWorld({ ...world, tcc: { screenRecording: 'granted', accessibility: 'granted' } });
    await new Promise((r) => setTimeout(r, 1_200));
    expect(lines.filter((l) => /relaunching it/.test(l))).toEqual([]);
    expect(h.requests('hello')).toHaveLength(1);
    expect(s.getState().helper).toMatchObject({ phase: 'error', error: INSPECTOR_OPENED_NOTICE });
  });

  it('leaves the fake and the dev helper alone, which E2E drives through the inspector', async () => {
    const s = service({ inspectorUrl: () => 'ws://127.0.0.1:9229/0f0f' });
    await s.startHelper();
    await new Promise((r) => setTimeout(r, 1_200));
    expect(s.getState().helper.phase).toBe('ready');
  });
});

describe('where the helper runs: installed in ~/Applications, never inside MuxCode.app (TF 5.17)', () => {
  // The fake helper with an install plan, as E2E drives it: the payload is a real zip; signatures are the test double's; the home is a
  // temp dir — never the real ~/Applications — and tccutil is recorded, never run.
  const WHERE = '~/Applications/MuxCode Computer Helper.app';
  let home: string;
  let payloadDir: string;
  let installDir: string;
  let dest: string;
  let trashed: string[];
  let tcc: string[];
  let setup: Record<string, unknown>[];
  beforeEach(() => {
    home = path.join(h.dir, 'home');
    mkdirSync(home);
    payloadDir = path.join(h.dir, 'payload');
    installDir = path.join(home, 'Applications');
    dest = path.join(installDir, HELPER_APP);
    trashed = [];
    tcc = [];
    setup = [];
  });
  const withInstall = (): HelperSelection => ({ ...h.target, install: { payloadDir, installDir, signing: 'fake' } });
  const installDeps = (): InstallerDeps => ({
    ...fakeInstallerDeps({
      team: FAKE_TEAM, env: h.childEnv,
      trash: async (p) => {
        trashed.push(p);
        rmSync(p, { recursive: true, force: true });
      },
    }),
    resetPermissions: async (id) => {
      tcc.push(id);
    },
  });
  const svc = (o: Partial<ComputerServiceOptions> = {}) => service({
    selection: withInstall, home, installDeps, setSetup: (p) => void setup.push(p), enabled: () => true, setupDone: () => true, ...o,
  });
  const code = () => JSON.parse(readFileSync(path.join(dest, 'Contents', 'fake-code.json'), 'utf8')) as Record<string, unknown>;

  it('says where the helper lives and that it isn’t installed; starting it launches nothing', async () => {
    makeFakePayload(payloadDir);
    const s = svc();
    expect((await s.stateNow()).helper).toMatchObject({ phase: 'off', fake: true, location: WHERE, install: 'missing', bytes: 4_213_000 });
    const started = await s.startHelper();
    expect(started.helper).toMatchObject({ phase: 'error', error: installMessages.notInstalled(WHERE), install: 'missing' });
    expect(existsSync(installDir)).toBe(false);
    expect(h.requests()).toEqual([]);
  });

  it('setup installs it, verified, then starts it', async () => {
    makeFakePayload(payloadDir);
    const s = svc();
    const state = await s.installHelper();
    expect(state.helper).toMatchObject({ phase: 'ready', location: WHERE, install: 'current' });
    expect(code()).toMatchObject({ identifier: 'app.muxcode.computer', team: FAKE_TEAM });
    expect(h.requests().map((r) => r.m)).toEqual(['hello', 'status']);
    // Installing again keeps the copy that is there.
    expect((await s.installHelper()).helper.install).toBe('current');
  });

  it('replaces a stale copy of its own when it next starts the helper, after a MuxCode update', async () => {
    makeFakePayload(payloadDir);
    mkdirSync(installDir);
    writeFakeBundle(dest, { version: '0.0.9', cdhash: cdhashOf('helper 0.0.9') });
    const s = svc();
    expect((await s.stateNow()).helper.install).toBe('stale');
    const state = await s.startHelper();
    expect(state.helper).toMatchObject({ phase: 'ready', install: 'current' });
    expect(code()).toMatchObject({ version: '0.1.0' });
  });

  it('never touches a different app at its path: it says so, launches nothing, and Remove refuses too', async () => {
    makeFakePayload(payloadDir);
    mkdirSync(installDir);
    writeFakeBundle(dest, { team: 'ZZZZZ99999', version: '9.9.9' });
    const s = svc();
    for (const state of [await s.startHelper(), await s.installHelper()]) {
      expect(state.helper).toMatchObject({ phase: 'error', error: installMessages.foreign(WHERE), install: 'foreign' });
    }
    await expect(s.removeHelper()).rejects.toThrow(installMessages.foreign(WHERE));
    expect(code()).toMatchObject({ team: 'ZZZZZ99999', version: '9.9.9' });
    // Nothing was stopped or asked of any helper either: the refusal comes first.
    expect([trashed, tcc, setup, h.requests()]).toEqual([[], [], [], []]);
  });

  it('checks the installed copy again before a relaunch: one changed under a running helper is never launched', async () => {
    makeFakePayload(payloadDir);
    const s = svc();
    expect((await s.installHelper()).helper.phase).toBe('ready');
    writeFileSync(path.join(dest, 'Contents', 'fake-code.json'), JSON.stringify({ ...code(), valid: false }));
    const pid = s.helper()!.state().pid!;
    process.kill(pid, 'SIGKILL');   // a crash: HelperClient relaunches, which verifies first
    await waitFor(() => s.getState().helper.phase === 'error', 'the relaunch to be refused');
    expect(s.getState().helper.error).toBe(installMessages.foreign(WHERE));
    expect(h.requests('hello')).toHaveLength(1);
  });

  it('Remove: stops the helper, moves it to the Trash, clears the helper’s own entry, and un-does setup', async () => {
    makeFakePayload(payloadDir);
    const s = svc();
    await s.installHelper();
    const state = await s.removeHelper();
    expect(state.helper).toMatchObject({ phase: 'off', install: 'missing', location: WHERE });
    expect(trashed).toEqual([dest]);
    expect(existsSync(dest)).toBe(false);
    expect(tcc).toEqual(['app.muxcode.computer']);
    expect(setup).toEqual([{ computerControl: false, computerSetupDone: false }]);
    expect(h.requests('quit')).toHaveLength(1);
    // Removed means removed: nothing installs it again but setup.
    expect((await s.startHelper()).helper).toMatchObject({ phase: 'error', error: installMessages.notInstalled(WHERE) });
    expect(existsSync(dest)).toBe(false);
  });

  it('Remove with a tccutil that fails: the helper still goes, and a notice says how to take its permissions off by hand', async () => {
    makeFakePayload(payloadDir);
    const notice = vi.fn();
    const audit: { detail?: string }[] = [];
    const failing = (): InstallerDeps => ({ ...installDeps(), resetPermissions: async () => { throw new Error('No such bundle identifier (-10814)'); } });
    const s = svc({ installDeps: failing, notice, audit: { append: (e: { detail?: string }) => void audit.push(e) } as unknown as ComputerServiceOptions['audit'] });
    await s.installHelper();
    const state = await s.removeHelper();
    expect(state.helper.install).toBe('missing');
    expect(existsSync(dest)).toBe(false);
    expect(notice).toHaveBeenCalledWith(PERMISSIONS_NOT_CLEARED_MESSAGE);
    expect(audit.at(-1)?.detail).toBe('the helper was moved to the Trash; its permissions could not be cleared');
    // With a tccutil that works, no notice.
    const quiet = vi.fn();
    const s2 = svc({ notice: quiet });
    await s2.installHelper();
    await s2.removeHelper();
    expect(existsSync(dest)).toBe(false);
    expect(tcc).toEqual(['app.muxcode.computer']);
    expect(quiet).not.toHaveBeenCalled();
  });

  it('Remove during an install waits for it, so the install cannot put the helper back afterwards', async () => {
    makeFakePayload(payloadDir);
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let extracting = false;
    const slow = (): InstallerDeps => {
      const d = installDeps();
      return { ...d, extract: async (zip, into) => { extracting = true; await gate; await d.extract(zip, into); } };
    };
    const s = svc({ installDeps: slow });
    const installing = s.installHelper();
    await waitFor(() => extracting, 'the install to be extracting');
    const removing = s.removeHelper();
    await new Promise((r) => setTimeout(r, 50));
    release();
    await removing;
    await installing;
    expect(existsSync(dest)).toBe(false);
    expect((await s.stateNow()).helper.install).toBe('missing');
  });

  it('a helper that runs in place (dev, the plain test helper) has nothing to remove', async () => {
    const s = service();
    await expect(s.removeHelper()).rejects.toThrow(NOTHING_TO_REMOVE_MESSAGE);
    expect((await s.stateNow()).helper.location).toBeUndefined();
    expect(s.getState().helper.install).toBeUndefined();
  });
});
