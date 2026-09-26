// ComputerService's skeleton (docs/ARCHITECTURE.md §5.21): the state main will report, over the fake helper — which helper this build
// has, its phase, the permission state and fuses it reads, MuxCode's own grants, and the release-only inspector watch.
import { spawn, type ChildProcess } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ComputerService, type ComputerServiceOptions } from '../../../src/main/computer/ComputerService';
import { HelperClient } from '../../../src/main/computer/HelperClient';
import { DEV_HELPER_MISSING_MESSAGE, type HelperSelection } from '../../../src/main/computer/helperPaths';
import { INSPECTOR_OPENED_NOTICE } from '../../../src/main/computer/inspectorWatch';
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
      screenRecording: 'denied', accessibility: 'denied', muxcodeHolds: { screen: false, accessibility: false }, fuses: 'open',
    });
    expect(states.length).toBeGreaterThan(1);
    expect(h.requests().map((l) => l.m)).toEqual(['hello', 'status']);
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
    kind: 'app', build: 'release', bundleId: 'app.muxcode.computer', appPath: '/Applications/MuxCode.app/Contents/Helpers/MuxCode Computer Helper.app',
    executablePath: '/Applications/MuxCode.app/Contents/Helpers/MuxCode Computer Helper.app/Contents/MacOS/MuxCodeComputerHelper',
    peercheckPath: '/nonexistent/muxcode-peercheck', socketPath: h.socketPath,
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

  it('leaves the fake and the dev helper alone, which E2E drives through the inspector', async () => {
    const s = service({ inspectorUrl: () => 'ws://127.0.0.1:9229/0f0f' });
    await s.startHelper();
    await new Promise((r) => setTimeout(r, 1_200));
    expect(s.getState().helper.phase).toBe('ready');
  });
});
