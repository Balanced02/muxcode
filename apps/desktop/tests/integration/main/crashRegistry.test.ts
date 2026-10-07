// The crash registry in the service graph (ARCHITECTURE §5.4, §5.10, TF 5.4 Exit): createServices stops the session CLIs an earlier run
// left running before it builds SessionManager, the CLIs this run starts are recorded while they run, and the quit leaves the registry
// empty. A node stand-in plays the leftover CLI; the session runs on the fake CLI in a temp HOME and userData.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { MuxHandlers } from '@shared/ipc';
import { CLI_REGISTRY_FILE, CliRegistry, type CliRegistryFile } from '../../../src/main/claude/cliRegistry';
import type { KeychainProbe } from '../../../src/main/claude/keychain';
import { createServices, type ElectronBindings, type Services } from '../../../src/main/services';
import { fakeSecretCrypto } from '../../setup/fakeSecrets';
import { fakeBrowserBindings } from '../../setup/fakeBrowserBindings';
import { FAKE_CLAUDE_BIN, fakeClaudeEnv, makeTempDir, makeTempHome, makeUsage, writeDefaultProfile, type TempHome } from '../../fixtures/home.mjs';
import { makeGitFixture, type GitFixture } from '../../unit/main/git/gitFixture';

const keychain: KeychainProbe = { itemExists: async () => false, listServices: async () => [] };
const savedMuxHome = process.env.MUXCODE_HOME;
/** A leftover CLI: notes the SIGTERM it gets in <marker> and exits 143. */
const LEFTOVER = String.raw`
process.on('SIGTERM', () => { require('node:fs').writeFileSync(process.argv[1], String(Date.now())); process.exit(143); });
setInterval(() => {}, 1000);
process.stdout.write('ready\n');
`;

let h: TempHome;
let outside: string;
let userData: string;
let gitFx: GitFixture;
let repo: string;
let s: Services | undefined;
const children: ChildProcess[] = [];

function electron(): ElectronBindings {
  return {
    appVersion: '0.1.0-test', platform: 'darwin',
    openExternal: async () => {}, pickDirectory: async () => repo, revealPath: () => {}, copyText: () => {},
    trashItem: async (p) => fs.rmSync(p, { recursive: true, force: true }),
    ...fakeSecretCrypto(),
    ...fakeBrowserBindings(),
  };
}

beforeEach(() => {
  h = makeTempHome({ prefix: 'muxcode-crashreg-' });
  outside = makeTempDir('muxcode-crashreg-out-');
  userData = path.join(outside, 'userData');
  fs.mkdirSync(path.join(userData, 'probe'), { recursive: true });
  process.env.MUXCODE_HOME = h.home;
  writeDefaultProfile(h.home, { account: { email: 'alex@example.com', orgType: 'claude_max' }, usage: makeUsage({ fiveHour: 12, sevenDay: 40 }) });
  gitFx = makeGitFixture('muxcode-crashreg-git-');
  repo = gitFx.initRepo('harbor', { 'README.md': '# Harbor\n' });
});

afterEach(async () => {
  await s?.dispose();
  s = undefined;
  for (const c of children.splice(0)) if (c.exitCode === null && c.signalCode === null) c.kill('SIGKILL');
  gitFx?.cleanup();
  h?.cleanup();
  fs.rmSync(outside, { recursive: true, force: true });
  if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedMuxHome;
});

function startServices(): Promise<Services> {
  return createServices({
    home: h.home, userData, user: 'alex', electron: electron(), keychain,
    baseEnv: { ...fakeClaudeEnv(h.home), SHELL: '/bin/sh', GIT_CONFIG_GLOBAL: gitFx.gitconfig, GIT_CONFIG_NOSYSTEM: '1' },
    resolveBinary: async () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.273', source: 'env' }),
    gitBinaryDeps: { developerToolsInstalled: async () => true },
    probeDir: path.join(userData, 'probe'), loginDir: path.join(userData, 'login'),
    gitWatch: () => () => {}, storeDebounceMs: 5,
  });
}

async function leftover(marker: string): Promise<number> {
  const child = spawn(process.execPath, ['-e', LEFTOVER, marker], { stdio: ['ignore', 'pipe', 'ignore'] });
  children.push(child);
  return new Promise((resolve, reject) => {
    child.stdout!.once('data', () => resolve(child.pid!));
    child.once('error', reject);
  });
}

async function until<T>(fn: () => T | undefined | null | false, what: string, ms = 10_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const registered = (): number[] =>
  (JSON.parse(fs.readFileSync(path.join(userData, CLI_REGISTRY_FILE), 'utf8')) as CliRegistryFile).processes.map((p) => p.pid);

it("createServices stops an earlier run's leftover CLI before it resolves, records this run's, and the quit leaves the registry empty", async () => {
  const marker = path.join(outside, 'sigterm');
  const left = await leftover(marker);
  const handedOn = await leftover(path.join(outside, 'never'));   // its pid now runs another executable than the one recorded
  const previous = new CliRegistry({ file: path.join(userData, CLI_REGISTRY_FILE), log: () => {} });
  await previous.record(left, process.execPath);
  await previous.record(handedOn, '/Users/alex/.local/bin/claude');
  await previous.flush();

  s = await startServices();
  await until(() => fs.existsSync(marker), 'the SIGTERM');   // sent before createServices resolved
  expect(fs.existsSync(path.join(outside, 'never'))).toBe(false);
  expect(registered()).toEqual([]);

  const api: MuxHandlers = s.handlersFor('window-1');
  const scan = await api.setup.scan();
  const def = scan.candidates.find((c) => c.configDir === null)!;
  const [personal] = await api.setup.importCandidates([{ key: def.key, alias: def.proposedAlias }]);
  await api.setup.completeOnboarding();
  const project = await api.projects.add(repo);
  const id = (await api.conversations.create(project.id, { accountId: personal!.id })).id;
  await api.conversations.send(id, 'Hello');
  const pid = await until(() => s!.sessions.liveState(id)?.pid, 'the session CLI');
  await until(() => registered().includes(pid), 'its registry entry');

  await s.dispose();
  s = undefined;
  expect(registered()).toEqual([]);
});
