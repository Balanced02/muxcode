// The fixture the Phase 2 socket tests share: the real service graph of tests/integration/main/handlers.test.ts — a temp HOME with
// two profiles, a temp userData, the fake CLI, a fake keychain, a temp git repository and the encryptSecret/decryptSecret test
// doubles — with `RemoteService` listening on a real socket and `tools/remote-probe.ts` dialling it over 127.0.0.1.
//
// Three things here are deliberate and worth reading before changing them:
//
//  1. **The probe is the tool, not a copy of it.** These tests import `RemoteProbe` from `apps/desktop/tools/remote-probe.ts`, so the
//     headless phone the owner will run is the one the suite exercises. A rule only the tests obey would be no rule at all.
//  2. **The port is never guessed.** A blocker socket holds an ephemeral port, the configured port is set to it, and the listener
//     takes REMOTE.md §2.2's ephemeral fallback — which is both a test of that fallback and the reason no test can collide with
//     another, or with whatever is on 7845 on the machine running it. Every listener and every socket is closed in `cleanup()`.
//  3. **The clock is injectable.** `RemoteService`'s deadlines are tens of seconds (60 s idle, 90 s pairing window, 90 s owner
//     grace). `startRemote({ clock: 'fake' })` builds the service with a clock the test advances, so a minute of silence costs a
//     millisecond. The variant that uses `services.remote` — the one `createServices` built — runs on the real clock and is what
//     pins the wiring of ARCHITECTURE §5.20.
//
// Placeholder data only (alex@example.com, Harbor/Tempo, /Users/alex).

import type { Interfaces } from '../../../src/main/remote/addresses';
import { createServer } from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { parsePairingInvite } from '@protocol/crypto';
import type { NoiseKeyPair } from '@protocol/noise/handshake';
import type { MuxEvent, MuxHandlers } from '@shared/ipc';
import type { RemoteCaps } from '@shared/models';
import type { KeychainProbe } from '../../../src/main/claude/keychain';
import { RemoteService } from '../../../src/main/remote/RemoteService';
import type { Advertiser } from '../../../src/main/remote/advertise';
import type { RemoteLogLine } from '../../../src/main/remote/log';
import type { SecretCrypto } from '../../../src/main/remote/secretFile';
import type { PortReclaim } from '../../../src/main/remote/server';
import { createServices, type CreateServicesOptions, type ElectronBindings, type Services } from '../../../src/main/services';
import { RemoteProbe, type ProbeOptions } from '../../../tools/remote-probe';
import { fakeSecretCrypto } from '../../setup/fakeSecrets';
import { fakeBrowserBindings } from '../../setup/fakeBrowserBindings';
import {
  addProfile, aliasLine, FAKE_CLAUDE_BIN, fakeClaudeEnv, makeTempDir, makeTempHome, makeUsage, writeDefaultProfile, writeRcFile,
  type ProfileInfo, type TempHome,
} from '../../fixtures/home.mjs';
import { makeGitFixture, type GitFixture } from '../../unit/main/git/gitFixture';
import { childPtyFactory, type ChildPtyFactory } from '../../unit/main/terminal/childPty';
import type { PageCapturer } from '../../../src/main/agents/PageSnapshots';

const USER = 'alex';
const APP_VERSION = '0.1.0-test';

export interface HarnessOptions {
  /** Extra environment for the fake CLI: `FAKE_CLAUDE_SLOW_MS` and friends, when a test needs a turn that really streams. */
  claudeEnv?: Record<string, string>;
  /** A page capturer (ARCHITECTURE §5.8f): the graph then builds page snapshots for web monitors. Default: none. */
  pageCapturer?: PageCapturer;
  /** The E2E override (snapshotTestOverride): loopback pages may be captured. Default false, as in every real app. */
  snapshotAllowLocal?: boolean;
  /** Computer control (ARCHITECTURE §5.21): the helper to use (the fake, in tests). Default: none included. */
  computer?: CreateServicesOptions['computer'];
  /**
   * The graph's own DNS-SD announcement (`createServices`' `remoteMdns`): a recording `spawn`, and optionally the `MUXCODE_MDNS` it
   * reads. Default: none — the setup's `MUXCODE_MDNS=off` makes the graph's advertiser a no-op, so no test ever starts `dns-sd`.
   */
  mdns?: CreateServicesOptions['remoteMdns'];
}

export interface StartRemoteOptions {
  /**
   * `service` uses the `RemoteService` that `createServices` built (`Services.remote`), which is what proves the graph wiring and
   * the `remote.state` event; `fake` builds an equivalent one with an advanceable clock and spies.
   */
  clock?: 'real' | 'fake';
  /**
   * The DNS-SD announcement of a `fake` service (REMOTE.md §5.1): a recording one, to see what the Mac would announce and when. Default:
   * none, as in the graph under test (the setup sets `MUXCODE_MDNS=off`), so no test ever starts `dns-sd`.
   */
  advertiser?: Advertiser;
  /** This Mac's network interfaces, for a `fake` service: how a test gives it a Tailscale address (REMOTE.md §5.6). */
  interfaces?: () => Interfaces;
  /**
   * The secret crypto of a `fake` service (`encryptSecret` / `decryptSecret`, REMOTE.md §4.4). Default: the test double the graph was
   * built with. A locked one (`lockableSecretCrypto`) plays a Mac whose keychain is locked on this launch and not on the next.
   */
  crypto?: SecretCrypto;
  /**
   * How long a `fake` service's listener holds out for the configured port. Default: not at all, because the harness holds that port
   * for the whole test to force the ephemeral fallback, and two seconds of retrying would be added to every test that wants it.
   */
  portReclaim?: PortReclaim;
  /**
   * Whether `startRemote` switches remote access on after `start()`. Default true. False leaves the service as a launch with the
   * master switch off leaves it: started, not listening.
   */
  enabled?: boolean;
}

export interface PairedProbe {
  probe: RemoteProbe;
  /** The six digits the probe showed and the harness typed. */
  sas: string;
  deviceId: string;
  staticKeyPair: NoiseKeyPair;
  /** The Mac's static public key, as the probe pinned it. */
  macStatic: Uint8Array;
}

export interface RemoteHarness {
  home: TempHome;
  userData: string;
  repo: string;
  work: ProfileInfo;
  services: Services;
  /** `handlersFor('window-1')`: the renderer's path, for comparing a value the phone got against the one a window gets. */
  api: MuxHandlers;
  events: MuxEvent[];
  notices: { level: string; message: string }[];
  /** Owners `RemoteService` released, for the 90-second grace of §2.5. Only recorded for the `fake` clock service. */
  released: string[];
  log: RemoteLogLine[];
  gitFx: GitFixture;
  pty: ChildPtyFactory;

  remote: RemoteService;
  port: number;
  /**
   * The socket that holds the configured port (`remotePort`) until it is released or the harness is cleaned up. Releasing it is how a
   * test plays "the old instance lets go of the port"; the listener has already fallen back to an ephemeral one before that.
   */
  blocker: { port: number; close(): Promise<void> };
  /** Advances the injected clock (the `fake` service only). */
  advance(ms: number): void;
  startRemote(o?: StartRemoteOptions): Promise<RemoteService>;
  /** Opens a socket to 127.0.0.1 and returns the probe, before any handshake. */
  open(o?: Partial<ProbeOptions>): Promise<RemoteProbe>;
  /** The whole pairing dance: begin the window, run XXpsk0, type the six digits at the Mac, and wait for `welcome`. */
  pair(o?: { device?: ProbeOptions['device']; staticKeyPair?: NoiseKeyPair; probe?: Partial<ProbeOptions> }): Promise<PairedProbe>;
  /** One IK reconnection for an already-paired device. */
  reconnect(paired: Pick<PairedProbe, 'staticKeyPair' | 'macStatic'>, o?: Partial<ProbeOptions>): Promise<RemoteProbe>;
  /** Arms capabilities at the Mac, which is the only place they can be armed (§3.4). */
  arm(deviceId: string, caps: Partial<RemoteCaps>): Promise<void>;
  /** The `terminalOwned` guard reads the owner's `HandlerScope`; the graph does not expose it, so the test plays that part. */
  ownTerminal(terminalId: string): void;
  /** Tracks a probe so `cleanup()` closes it even when a test fails half way through. */
  track(probe: RemoteProbe): RemoteProbe;
  cleanup(): Promise<void>;
}

const keychain: KeychainProbe = { itemExists: async () => false, listServices: async () => [] };

/** A port nothing can take from us: the blocker holds it for the test's lifetime, so the listener falls back to an ephemeral one. */
async function blockPort(): Promise<{ port: number; close(): Promise<void> }> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    // `::` so the listener's own dual-stack bind really does collide with it.
    server.listen({ port: 0, host: '::' }, () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections?.();
        server.close(() => resolve());
      }),
  };
}

export async function startHarness(o: HarnessOptions = {}): Promise<RemoteHarness> {
  const home = makeTempHome({ prefix: 'muxcode-remote-socket-' });
  const outside = makeTempDir('muxcode-remote-socket-out-');
  const userData = path.join(outside, 'userData');
  fs.mkdirSync(userData, { recursive: true });
  const savedMuxHome = process.env.MUXCODE_HOME;
  process.env.MUXCODE_HOME = home.home;

  const now = Date.now();
  writeDefaultProfile(home.home, { account: { email: 'alex@example.com', orgType: 'claude_max' }, usage: makeUsage({ fiveHour: 12, sevenDay: 40, now }) });
  const work = addProfile(home.home, 'work', {
    account: { email: 'alex@acme.example', orgType: 'claude_team', orgName: 'Acme Ltd' },
    usage: makeUsage({ fiveHour: 30, sevenDay: 55, subscriptionType: 'team', now }),
  });
  writeRcFile(home.home, '.zshrc', ['# test rc', aliasLine('claude-work', '~/.claude-work')]);

  const gitFx = makeGitFixture('muxcode-remote-socket-git-');
  const repo = gitFx.initRepo('harbor', { 'README.md': '# Harbor\n', 'src/app.ts': 'export const app = 1;\n' });
  const pty = childPtyFactory();

  const events: MuxEvent[] = [];
  const notices: { level: string; message: string }[] = [];
  const released: string[] = [];
  const log: RemoteLogLine[] = [];
  const terminals = new Set<string>();
  const probes: RemoteProbe[] = [];
  let offset = 0;

  const electron = (): ElectronBindings => ({
    appVersion: APP_VERSION,
    platform: 'darwin',
    openExternal: async () => undefined,
    pickDirectory: async () => repo,
    revealPath: () => undefined,
    copyText: () => undefined,
    trashItem: async (p) => fs.rmSync(p, { recursive: true, force: true }),
    ...fakeSecretCrypto(),
    ...fakeBrowserBindings(),
  });

  const services = await createServices({
    home: home.home, userData, user: USER, electron: electron(), keychain,
    baseEnv: {
      ...fakeClaudeEnv(home.home, { extra: o.claudeEnv ?? {} }), SHELL: '/bin/sh',
      GIT_CONFIG_GLOBAL: gitFx.gitconfig, GIT_CONFIG_NOSYSTEM: '1',
    },
    resolveBinary: async () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.273', source: 'env' }),
    gitBinaryDeps: { developerToolsInstalled: async () => true },
    probeDir: path.join(userData, 'probe'), loginDir: path.join(userData, 'login'),
    gitWatch: () => () => {}, ptySpawn: pty.spawn, storeDebounceMs: 5,
    ...(o.pageCapturer ? { pageCapturer: o.pageCapturer } : {}),
    ...(o.snapshotAllowLocal ? { snapshotAllowLocal: true } : {}),
    ...(o.computer ? { computer: o.computer } : {}),
    // The harness holds the configured port on purpose; holding out for it would add two seconds to nearly every test here.
    remotePortReclaim: { retries: 0 },
    ...(o.mdns ? { remoteMdns: o.mdns } : {}),
  });
  fs.mkdirSync(path.join(userData, 'probe'), { recursive: true });
  services.onEvent((e) => events.push(e));
  const api = services.handlersFor('window-1');

  const blocker = await blockPort();
  // The configured port is one that is already taken, so binding takes REMOTE.md §2.2's ephemeral fallback and reports it.
  await services.updateSettings({ remotePort: blocker.port });

  const h: RemoteHarness = {
    home, userData, repo, work, services, api, events, notices, released, log, gitFx, pty,
    remote: services.remote,
    port: 0,
    blocker,
    advance(ms) {
      offset += ms;
    },
    async startRemote(so: StartRemoteOptions = {}) {
      const remote =
        so.clock === 'fake'
          ? new RemoteService({
              userData, appVersion: APP_VERSION,
              settings: () => services.settings(),
              updateSettings: (patch) => services.updateSettings(patch),
              crypto: so.crypto ?? fakeSecretCrypto(),
              handlers: (owner) => services.handlersFor(owner),
              releaseOwner: async (owner) => {
                released.push(owner);
                await services.releaseOwner(owner);
              },
              // The real `HandlerScope` is inside `createServices` and is not exposed; `ownTerminal` is the test playing its part,
              // exactly as tests/integration/main/remote.test.ts does for the loopback.
              scopeFor: () => ({ terminals }),
              onEvent: (cb) => services.onEvent(cb),
              emit: (e) => events.push(e),
              notice: (level, message) => notices.push({ level, message }),
              // The graph's own feed, so a hand-built service writes where `services.remote` writes (ARCHITECTURE §5.15).
              activity: services.activity,
              toolImageFile: async () => undefined,
              now: () => Date.now() + offset,
              log: (line) => log.push(line),
              portReclaim: so.portReclaim ?? { retries: 0 },
              ...(so.advertiser ? { advertiser: so.advertiser } : {}),
              ...(so.interfaces ? { interfaces: so.interfaces } : {}),
            })
          : services.remote;
      h.remote = remote;
      await remote.start();
      if (so.enabled === false) return remote;
      await remote.setEnabled(true);
      const state = remote.state();
      if (state.phase !== 'listening') throw new Error(`the listener did not bind: ${state.phase} ${state.lastError ?? ''}`);
      h.port = state.port;
      return remote;
    },
    async open(po = {}) {
      // 127.0.0.1 rather than the address in the invite: the QR carries the LAN address a phone would use, and a test has no
      // business dialling one (§2.2 allows loopback for exactly this and for the probe).
      return h.track(await RemoteProbe.open({ host: '127.0.0.1', port: h.port, print: () => undefined, write: () => undefined, ...po }));
    },
    async pair(po = {}) {
      const invite = h.remote.beginPairing();
      const parsed = parsePairingInvite(invite.url);
      if (!parsed.ok) throw new Error(`the Mac produced an invite this build cannot parse: ${parsed.problem}`);
      const probe = await h.open({ ...po.probe, ...(po.device ? { device: po.device } : {}), ...(po.staticKeyPair ? { staticKeyPair: po.staticKeyPair } : {}) });
      const { sas, macStatic } = await probe.pair(parsed.invite);
      // `hello` is sent at once and answered only after the owner types the digits: the Mac parks the socket until then (§4.1).
      const welcome = probe.hello();
      // The phone finishes XXpsk0 one message before the Mac does, so the claim appears at the Mac a moment after the digits appear
      // on the phone. The dialog waits for it; so does this.
      await waitFor(() => h.remote.state().pairing?.claim, 'the Mac to register the claim');
      await h.remote.confirmPairing(invite.attemptId, sas);
      await welcome;
      const device = h.remote.state().devices.at(-1);
      if (!device) throw new Error('pairing confirmed but no device was enrolled');
      return { probe, sas, deviceId: device.id, staticKeyPair: probe.staticKeyPair, macStatic };
    },
    async reconnect(paired, po = {}) {
      const probe = await h.open({ staticKeyPair: paired.staticKeyPair, ...po });
      await probe.reconnect({ macStatic: paired.macStatic });
      await probe.hello({ timeoutMs: 10_000 });
      return probe;
    },
    async arm(deviceId, caps) {
      await h.remote.setCapabilities(deviceId, caps);
    },
    ownTerminal(terminalId) {
      terminals.add(terminalId);
    },
    track(probe) {
      probes.push(probe);
      return probe;
    },
    async cleanup() {
      for (const probe of probes.splice(0)) probe.close();
      // `services.dispose()` disposes `services.remote`; a hand-built one is this fixture's to close.
      if (h.remote !== services.remote) await h.remote.dispose().catch(() => undefined);
      await services.dispose().catch(() => undefined);
      await pty.killAll();
      await blocker.close();
      gitFx.cleanup();
      home.cleanup();
      fs.rmSync(outside, { recursive: true, force: true });
      if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
      else process.env.MUXCODE_HOME = savedMuxHome;
    },
  };
  return h;
}

/**
 * Prints one of Phase 2's numbers. Straight to stderr rather than `console.log`, because vitest swallows the console of a test that
 * passes — and the whole point of these lines is that they are read when the suite is green (docs/REMOTE.md §9, Phase 2).
 */
export function measured(line: string): void {
  process.stderr.write(`[measured] ${line}\n`);
}

/** Polls until `fn` returns something truthy. The socket tests are full of "eventually", and every one of them has a deadline. */
export async function waitFor<T>(fn: () => T | undefined | null | false, what: string, timeoutMs = 15_000): Promise<T> {
  const started = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** Scan, import both profiles, add the repo and create one conversation: the least a streaming test needs. */
export async function seedProject(h: RemoteHarness): Promise<{ projectId: string; conversationId: string; accountId: string; projectPath: string }> {
  const scan = await h.api.setup.scan();
  const def = scan.candidates.find((c) => c.configDir === null)!;
  const team = scan.candidates.find((c) => c.configDir === h.work.configDir)!;
  const imported = await h.api.setup.importCandidates([{ key: def.key, alias: def.proposedAlias }, { key: team.key, alias: team.proposedAlias }]);
  await h.api.setup.completeOnboarding();
  const accountId = imported.find((a) => a.configDir === null)!.id;
  const project = await h.api.projects.add(h.repo);
  const conversation = await h.api.conversations.create(project.id, { accountId });
  return { projectId: project.id, conversationId: conversation.id, accountId, projectPath: project.path };
}
