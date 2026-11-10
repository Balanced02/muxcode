// The main-process service graph and IPC handlers (ARCHITECTURE §5.10) against the fake CLI, a temp HOME (a default profile +
// one shell-alias profile), a temp userData dir, a fake keychain and a temp git repository. No Electron: createServices() takes the
// Electron bindings as recorders. One or more calls per MuxApi group, plus the guards and the per-window release.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IPC_CHANNELS, splitChannel, type CreateConversationOptions, type MuxEvent, type MuxHandlers } from '@shared/ipc';
import type { AccountUsageState, LiveSessionState } from '@shared/models';
import { modelLabel } from '@shared/modelNames';
import { commandsProbeArgs, probeArgs } from '../../../src/main/claude/args';
import type { KeychainProbe } from '../../../src/main/claude/keychain';
import { GROK_PATH_NOT_SEARCHED } from '../../../src/main/grok/binary';
import { GROK_NO_DEFAULT } from '@shared/providers';
import type { ShellEnvCaptureResult } from '../../../src/main/env/shellEnv';
import { fakeSecretCrypto } from '../../setup/fakeSecrets';
import { fakeBrowserBindings } from '../../setup/fakeBrowserBindings';
import { createServices, type ElectronBindings, type Services } from '../../../src/main/services';
import type { ShownNotification } from '../../../src/main/sessions/notifier';
import {
  addProfile, aliasLine, FAKE_CLAUDE_BIN, fakeClaudeEnv, makeTempDir, makeTempHome, makeUsage, readInvocationLog, setAuthFailure, setLoginExpiresAt,
  setScenario, writeDefaultProfile, writeRcFile, writeTranscript, type ProfileInfo, type TempHome,
} from '../../fixtures/home.mjs';
import { makeGitFixture, type GitFixture } from '../../unit/main/git/gitFixture';
import { childPtyFactory, type ChildPtyFactory } from '../../unit/main/terminal/childPty';

const USER = 'alex';
// A seat that lacks Fable (and `opus`), so that the handoff preview's "model not available" and the live initialize's own lineup are
// tested against a list the personal profile's differs from. A real Team seat on CLI 2.1.284 lists Fable and the rest of a Max
// account's 12 rows (TF 5.6); the e2e harness's TEAM_MODELS carries that lineup.
const TEAM_MODELS = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks' },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet', description: 'Sonnet 5.5 · Efficient for routine tasks' },
  { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku', description: 'Haiku 5.5 · Fastest for quick answers' },   // Haiku 4.5 until 2.1.312
];
const LEAK_BAIT = {
  CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', ANTHROPIC_API_KEY: 'fake-not-a-key', AI_AGENT: 'claude',
  // TF 10.2: dropped for every child, Claude ones and shells included (ARCHITECTURE §0 rule 3).
  XAI_API_KEY: 'fake-not-a-key', GROK_AUTH: '/Users/alex/fake-auth.json', GROK_HOME: '/Users/alex/.grok-other', GROVE_AUTH_TOKEN: 'fake-not-a-token',
  CODEX_HOME: '/Users/alex/.codex-other',
};

let h: TempHome;
let outside: string;
let userData: string;
let logFile: string;
let gitFx: GitFixture;
let repo: string;
let work: ProfileInfo;
let blankDir: string;
let pty: ChildPtyFactory;
let s: Services;
let api: MuxHandlers;
let events: MuxEvent[];
let calls: { openExternal: string[]; revealed: string[]; copied: string[]; trashed: string[]; picked: string[] };
/** What the notification host would have shown, and what the dock badge would say (§5.8b). */
let notified: ShownNotification[];
let badge: { text: string; bounces: number };
const savedMuxHome = process.env.MUXCODE_HOME;

const keychain: KeychainProbe = { itemExists: async () => false, listServices: async () => [] };

function electron(): ElectronBindings {
  return {
    appVersion: '0.1.0-test', platform: 'darwin',
    openExternal: async (url) => void calls.openExternal.push(url),
    pickDirectory: async (owner) => {
      calls.picked.push(owner);
      return repo;
    },
    revealPath: (p) => void calls.revealed.push(p),
    copyText: (t) => void calls.copied.push(t),
    trashItem: async (p) => {
      calls.trashed.push(p);
      fs.rmSync(p, { recursive: true, force: true });
    },
    ...fakeSecretCrypto(),
    ...fakeBrowserBindings(),
  };
}

/** path -> sha256 of every file under dir (profile write detection). */
function snapshot(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (d: string) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) out.set(p, createHash('sha256').update(fs.readFileSync(p)).digest('hex'));
    }
  };
  walk(dir);
  return out;
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function waitFor<T>(fn: () => T | undefined | null | false, what: string, timeoutMs = 15_000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

const lastState = (conversationId: string): LiveSessionState | undefined => {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type === 'session.state' && e.state.conversationId === conversationId) return e.state;
  }
  return undefined;
};

beforeEach(async () => {
  h = makeTempHome({ prefix: 'muxcode-handlers-' });
  outside = makeTempDir('muxcode-handlers-out-');
  userData = path.join(outside, 'userData');
  fs.mkdirSync(userData, { recursive: true });
  logFile = path.join(outside, 'fake-claude.log');
  process.env.MUXCODE_HOME = h.home;
  const now = Date.now();
  writeDefaultProfile(h.home, { account: { email: 'alex@example.com', orgType: 'claude_max' }, usage: makeUsage({ fiveHour: 12, sevenDay: 40, now }) });
  work = addProfile(h.home, 'work', {
    account: { email: 'alex@acme.example', orgType: 'claude_team', orgName: 'Acme Ltd' }, models: TEAM_MODELS,
    usage: makeUsage({ fiveHour: 30, sevenDay: 55, subscriptionType: 'team', now }),
  });
  // An alias to a dir that exists but has no global config: listed by the scan, never given to `claude auth status`.
  blankDir = path.join(h.home, '.claude-blank');
  fs.mkdirSync(blankDir);
  writeRcFile(h.home, '.zshrc', ['# test rc', aliasLine('claude-work', '~/.claude-work'), aliasLine('claude-blank', '~/.claude-blank')]);

  gitFx = makeGitFixture('muxcode-handlers-git-');
  repo = gitFx.initRepo('harbor', { 'README.md': '# Harbor\n', 'src/app.ts': 'export const app = 1;\n' });
  pty = childPtyFactory();
  events = [];
  calls = { openExternal: [], revealed: [], copied: [], trashed: [], picked: [] };
  notified = [];
  badge = { text: '', bounces: 0 };

  await startServices();
});

/** The service graph over this test's HOME and userData (beforeEach; a test may dispose it and start it again over what it persisted). */
async function startServices(): Promise<void> {
  s = await createServices({
    home: h.home, userData, user: USER, electron: electron(), keychain,
    baseEnv: {
      ...LEAK_BAIT, ...fakeClaudeEnv(h.home, { extra: { FAKE_CLAUDE_LOG: logFile } }), SHELL: '/bin/sh',
      GIT_CONFIG_GLOBAL: gitFx.gitconfig, GIT_CONFIG_NOSYSTEM: '1',
    },
    resolveBinary: async () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.273', source: 'env' }),
    gitBinaryDeps: { developerToolsInstalled: async () => true },
    probeDir: path.join(userData, 'probe'), loginDir: path.join(userData, 'login'),
    gitWatch: () => () => {}, ptySpawn: pty.spawn, storeDebounceMs: 5,
    notificationHost: {
      focused: () => false,
      show: (n) => void notified.push(n),
      badge: (text) => { badge.text = text; },
      bounce: () => { badge.bounces += 1; },
    },
  });
  fs.mkdirSync(path.join(userData, 'probe'), { recursive: true });
  s.onEvent((e) => events.push(e));
  api = s.handlersFor('window-1');
}

afterEach(async () => {
  vi.restoreAllMocks();
  await s?.dispose();
  await pty?.killAll();
  gitFx?.cleanup();
  h?.cleanup();
  fs.rmSync(outside, { recursive: true, force: true });
  if (savedMuxHome === undefined) delete process.env.MUXCODE_HOME;
  else process.env.MUXCODE_HOME = savedMuxHome;
});

/** Scan + import both signed-in profiles, like onboarding does. */
async function onboard() {
  const scan = await api.setup.scan();
  const def = scan.candidates.find((c) => c.configDir === null)!;
  const team = scan.candidates.find((c) => c.configDir === work.configDir)!;
  const list = await api.setup.importCandidates([{ key: def.key, alias: def.proposedAlias }, { key: team.key, alias: team.proposedAlias }]);
  await api.setup.completeOnboarding();
  return { scan, personal: list.find((a) => a.configDir === null)!, team: list.find((a) => a.configDir === work.configDir)! };
}

describe('handlers', () => {
  it('cover every MuxApi method (IPC_CHANNELS)', () => {
    const missing = IPC_CHANNELS.filter((channel) => {
      const { group, method } = splitChannel(channel);
      return typeof (api[group] as unknown as Record<string, unknown>)[method] !== 'function';
    });
    expect(missing).toEqual([]);
    expect(s.handlersFor('window-1')).toBe(api);
    expect(s.handlersFor('window-2')).not.toBe(api);
  });

  it('app: real AppInfo, validated settings, guarded shell calls', async () => {
    const info = await api.app.getInfo();
    expect(info).toMatchObject({ name: 'MuxCode', version: '0.1.0-test', platform: 'darwin', home: h.home, userDataDir: userData });
    expect(info.binary).toMatchObject({ path: FAKE_CLAUDE_BIN, version: '2.1.273' });
    // §4, §5.3b: the grok CLI beside it, always resolved. None here: the vitest setup drops a developer's MUXCODE_GROK_BIN, and a home
    // that is not the OS user's own never has its PATH searched, so the real grok beside node is never found (and never run).
    expect(info.grokBinary).toMatchObject({ path: '', version: null, source: 'system' });
    expect(info.grokBinary!.warning).toMatch(/doesn't look for grok on the PATH/);
    expect(info.settings.onboardingComplete).toBe(false);
    expect(info.git?.installed).toBe(true);
    expect(info.git?.userName).toBe('Alex');

    const next = await api.app.updateSettings({ idlePollMinutes: 15, worktreesRoot: 'relative/path' } as never);
    expect(next.idlePollMinutes).toBe(15);
    expect(next.worktreesRoot).toBe(`${h.home}/.muxcode/worktrees`);   // a relative path falls back to the default
    await s.dispose();
    expect(JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8')).idlePollMinutes).toBe(15);
  });

  it('app: settings changed from any window reach every window, and a folder picker opens on the window that asked (§5.10)', async () => {
    const changed = () => events.filter((e): e is Extract<MuxEvent, { type: 'settings.changed' }> => e.type === 'settings.changed');
    const lighter = await api.app.updateSettings({ theme: 'light' });
    expect(changed().map((e) => e.settings)).toEqual([lighter]);
    // Another window's change, and one main makes itself (onboarding done), each once, with every setting as main now holds them.
    const other = s.handlersFor('window-2');
    const bigger = await other.app.updateSettings({ uiScale: 1.3 });
    expect(bigger).toMatchObject({ theme: 'light', uiScale: 1.3 });
    await api.setup.completeOnboarding();
    expect(changed().map((e) => e.settings)).toEqual([lighter, bigger, s.settings()]);
    expect(changed().at(-1)!.settings).toMatchObject({ theme: 'light', uiScale: 1.3, onboardingComplete: true });

    // The open panel is a sheet on the window whose page asked, never on the focused one (it may be on another desktop).
    expect(await other.app.pickDirectory()).toBe(repo);
    expect(await api.app.pickDirectory()).toBe(repo);
    expect(calls.picked).toEqual(['window-2', 'window-1']);
  });

  it('app: a Notifications patch flips one switch without resetting the group, and Test fires the real path (§5.8b)', async () => {
    expect((await api.app.getInfo()).settings.notifications)
      .toEqual({ approvals: true, turns: true, limits: true, badge: true, needsYouSound: 'Glass', doneSound: 'Tink' });

    const quieter = await api.app.updateSettings({ notifications: { doneSound: null } });
    expect(quieter.notifications).toEqual({ approvals: true, turns: true, limits: true, badge: true, needsYouSound: 'Glass', doneSound: null });
    const off = await api.app.updateSettings({ notifications: { turns: false } });
    expect(off.notifications).toEqual({ approvals: true, turns: false, limits: true, badge: true, needsYouSound: 'Glass', doneSound: null });
    // An unknown sound name never becomes silence: only null does.
    expect((await api.app.updateSettings({ notifications: { needsYouSound: 'Nonesuch' } })).notifications!.needsYouSound).toBe('Glass');

    await api.app.updateSettings({ notifications: { needsYouSound: 'Submarine' } });
    await api.app.testNotification();
    expect(notified).toEqual([{
      kind: 'approval', conversationId: '', title: 'Harbor · Berth desk check', body: 'Needs your approval — Bash', sound: 'Submarine',
    }]);
    expect(badge).toEqual({ text: '', bounces: 0 });   // a sample is not a session waiting: the dock stays clean
  });

  it('app: openExternal only opens http/https/mailto, revealPath only absolute paths', async () => {
    await api.app.openExternal('https://claude.ai/oauth/authorize?code=true');
    await api.app.openExternal('mailto:alex@example.com');
    await expect(api.app.openExternal('file:///etc/passwd')).rejects.toThrow(/file:/);
    await expect(api.app.openExternal('javascript:alert(1)')).rejects.toThrow();
    await expect(api.app.openExternal('not a url')).rejects.toThrow();
    expect(calls.openExternal).toEqual(['https://claude.ai/oauth/authorize?code=true', 'mailto:alex@example.com']);

    await api.app.revealPath(repo);
    await expect(api.app.revealPath('relative/dir')).rejects.toThrow(/absolute/);
    expect(calls.revealed).toEqual([repo]);
    await api.app.copyText('claude --resume abc');
    expect(calls.copied).toEqual(['claude --resume abc']);
    expect(await api.app.pickDirectory()).toBe(repo);
  });

  it('setup: the scan finds both profiles, runs auth status only where a global config exists and writes nothing into profiles', async () => {
    const before = snapshot(h.home);
    const scan = await api.setup.scan();
    expect(snapshot(h.home)).toEqual(before);

    const byDir = new Map(scan.candidates.map((c) => [c.configDir, c]));
    expect(byDir.get(null)).toMatchObject({ status: 'ready', proposedAlias: 'claude', exists: true });
    expect(byDir.get(work.configDir)).toMatchObject({ status: 'ready', proposedAlias: 'claude-work' });
    expect(byDir.get(blankDir)).toMatchObject({ exists: true, status: 'needs_signin' });
    expect(byDir.get(blankDir)!.authStatus).toBeUndefined();

    const authRuns = readInvocationLog(logFile).filter((l) => l.argv.includes('auth'));
    expect(authRuns.map((l) => l.CLAUDE_CONFIG_DIR).sort()).toEqual([work.configDir, null].sort());
    expect(authRuns.every((l) => l.leakedKeys.length === 0)).toBe(true);

    const { personal, team } = await onboard();
    expect(personal.alias).toBe('claude');
    expect(team).toMatchObject({ alias: 'claude-work', kind: 'organization' });
    expect((await api.app.getInfo()).settings.onboardingComplete).toBe(true);
    expect(events.some((e) => e.type === 'accounts.changed' && e.accounts.length === 2)).toBe(true);
    expect((await api.activity.list()).map((e) => e.kind)).toContain('account_connected');
  });

  it('accounts + usage: probes fill models and usage; rankFor ranks for a session; mcpServers is cwd-guarded', async () => {
    const { personal, team } = await onboard();
    expect(await api.accounts.list()).toHaveLength(2);
    const settings = await api.accounts.setDefault(team.id);
    expect(settings.defaultAccountId).toBe(team.id);

    const states: AccountUsageState[] = await api.usage.refresh(personal.id);
    expect(states.find((x) => x.accountId === personal.id)?.snapshot?.windows.some((w) => w.key === 'five_hour')).toBe(true);
    await api.usage.refresh(team.id);
    const accounts = await api.accounts.list();
    // SPEC FEATURE 2: after initialize the probe also sends list_models and merges any models it advertises that initialize omitted
    // (the fake CLI's list_models appends a synthetic claude-opus-4-8 to each profile's lineup), so Account.models is the full catalog.
    expect(accounts.find((a) => a.id === personal.id)?.models?.map((m) => m.value)).toEqual(['default', 'opus', 'fable', 'sonnet', 'haiku', 'claude-opus-4-8']);
    expect(accounts.find((a) => a.id === team.id)?.models?.map((m) => m.value)).toEqual(['default', 'sonnet', 'haiku', 'claude-opus-4-8']);
    // Sonnet 5.5 is the `sonnet` row's content on CLI 2.1.284 (TF 5.6): the probe keeps the id it runs, which names the row a live
    // session's system/init reports (the phone's Model sheet shows it), and the version its description carries.
    expect(accounts.find((a) => a.id === personal.id)?.models?.find((m) => m.value === 'sonnet')).toMatchObject({
      resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet', description: 'Sonnet 5.5 · Efficient for routine tasks · $2/$10 per Mtok',
      supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
    });
    // The probe also keeps initialize.commands: the composer's "/" menu before a session process exists.
    const probedCommands = accounts.find((a) => a.id === personal.id)?.slashCommands?.map((c) => c.name);
    expect(probedCommands).toEqual(['clear', 'code-review', 'compact', 'context', 'focus', 'init', 'security-review', 'usage']);
    expect(events.some((e) => e.type === 'usage.changed')).toBe(true);

    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: personal.id, model: 'claude-fable-5-1[1m]' });
    expect((await api.conversations.slashCommands(conv.id)).map((c) => c.name)).toEqual(probedCommands);
    // Before the session's process runs, the "/" menu lists what a session in the project would, its own commands included: a commands
    // probe from the neutral probe folder with --add-dir and hooks off (§5.5 probeCommands, TF 5.6), again once a command file changes.
    fs.mkdirSync(path.join(repo, '.claude', 'commands'), { recursive: true });
    fs.writeFileSync(path.join(repo, '.claude', 'commands', 'berth-report.md'), '---\ndescription: Summarise berth availability\n---\nSummarise\n');
    const listed = await api.conversations.slashCommands(conv.id);
    expect(listed.map((c) => c.name)).toEqual(['berth-report', ...probedCommands!]);
    expect(listed[0]).toEqual({ name: 'berth-report', description: 'Summarise berth availability (project)' });
    const commandProbes = () => readInvocationLog(logFile).filter((l) => l.argv.includes('{"disableAllHooks":true}'));
    expect(commandProbes().at(-1)).toMatchObject({
      argv: commandsProbeArgs({ addDirs: [fs.realpathSync(repo)] }), cwd: path.join(userData, 'probe'), CLAUDE_CONFIG_DIR: null, leakedKeys: [],
    });
    const probes = commandProbes().length;
    expect((await api.conversations.slashCommands(conv.id)).map((c) => c.name)).toEqual(['berth-report', ...probedCommands!]);
    expect(commandProbes()).toHaveLength(probes);                                             // unchanged files: the same list, no probe
    const ranked = await api.usage.rankFor(conv.id);
    expect(ranked.map((r) => r.accountId).sort()).toEqual([personal.id, team.id].sort());
    expect(ranked.at(-1)).toMatchObject({ accountId: personal.id, eligible: false });
    // The Team profile has no Fable: the handoff preview says the session's model is not available there.
    const preview = await api.conversations.previewSwitch(conv.id, team.id);
    expect(preview.modelAvailable).toBe(false);

    await expect(api.accounts.mcpServers(personal.id, '/etc')).rejects.toThrow(/Not a MuxCode project/);
    await expect(api.accounts.mcpServers(personal.id, project.path)).resolves.toEqual(expect.any(Array));
  });

  it('a live session fills its account models from initialize when no probe ran yet (active accounts are not polled, TF 4.7)', async () => {
    const { team } = await onboard();
    expect((await api.accounts.list()).find((a) => a.id === team.id)?.models ?? []).toEqual([]);
    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: team.id });
    await api.conversations.send(conv.id, 'Plan the routine editor');
    await waitFor(() => lastState(conv.id)?.phase === 'idle' && events.some((e) => e.type === 'session.items' && e.conversationId === conv.id
      && e.items.some((i) => i.kind === 'turn_result')), 'the first turn');
    expect((await api.accounts.list()).find((a) => a.id === team.id)?.models?.map((m) => m.value)).toEqual(['default', 'sonnet', 'haiku']);
    expect(events.some((e) => e.type === 'accounts.changed' && e.accounts.find((a) => a.id === team.id)?.models?.length === 3)).toBe(true);
  });

  it('a turn that loses the sign-in marks the account until a turn the API answers; refresh and a restart keep it (§5.6, TF 1.6)', async () => {
    const { personal, team } = await onboard();
    const project = await api.projects.add(repo);
    const changedTeam = () => {
      for (let i = events.length - 1; i >= 0; i--) {
        const e = events[i]!;
        if (e.type === 'accounts.changed') return e.accounts.find((a) => a.id === team.id);
      }
      return undefined;
    };
    setScenario(work.dir, 'auth_failed');
    setAuthFailure(work.dir, 'expired');
    const conv = await api.conversations.create(project.id, { accountId: team.id });
    await api.conversations.send(conv.id, 'Plan the berth report');
    await waitFor(() => lastState(conv.id)?.phase === 'error' && changedTeam()?.signInLost, 'the failed turn to mark claude-work');
    expect(changedTeam()).toMatchObject({ status: 'needs_signin', statusDetail: 'Sign-in expired', signInLost: { reason: 'expired' } });
    const authStatusRuns = () => readInvocationLog(logFile).filter((l) => l.argv[0] === 'auth' && l.argv[1] === 'status').length;
    // `auth status` still reads signed in (it only checks locally): a refresh leaves the mark.
    const statusRuns = authStatusRuns();
    expect(await api.accounts.refresh(team.id)).toMatchObject({ status: 'needs_signin', statusDetail: 'Sign-in expired' });
    expect(authStatusRuns()).toBe(statusRuns + 1);

    // Never the target when a limit hits, and a new session on it says why.
    const other = await api.conversations.create(project.id, { accountId: personal.id });
    expect((await api.usage.rankFor(other.id)).find((r) => r.accountId === team.id)).toMatchObject({ eligible: false, reason: 'sign-in expired' });
    await expect(api.conversations.continueOn(other.id, team.id, { mode: 'clean', acknowledgeCrossOrg: true }))
      .rejects.toThrow('claude-work needs to be connected again: its sign-in expired');
    const fresh = await api.conversations.create(project.id, { accountId: team.id });
    await expect(api.conversations.send(fresh.id, 'Start the berth report')).rejects.toThrow('claude-work needs to be connected again: its sign-in expired');

    // The failed session's CLI is still live: once the sign-in works again, its next answered turn clears the mark.
    setScenario(work.dir, null);
    await api.conversations.send(conv.id, 'Try again');
    await waitFor(() => lastState(conv.id)?.phase === 'idle' && changedTeam()?.status === 'ready', 'the answered turn to clear claude-work');
    expect((await api.accounts.list()).find((a) => a.id === team.id)?.signInLost).toBeUndefined();

    // Revoked this time, then a restart: the mark is MuxCode's own, in accounts.json.
    setScenario(work.dir, 'auth_failed');
    setAuthFailure(work.dir, 'revoked');
    await api.conversations.send(conv.id, 'And once more');
    await waitFor(() => changedTeam()?.signInLost?.reason === 'revoked', 'the second mark');
    await s.dispose();
    events = [];
    await startServices();
    expect((await api.accounts.list()).find((a) => a.id === team.id))
      .toMatchObject({ status: 'needs_signin', statusDetail: 'Sign-in was revoked', signInLost: { reason: 'revoked' } });
    expect(readInvocationLog(logFile).some((l) => l.argv[0] === 'auth' && l.argv[1] === 'login')).toBe(false);
  });

  it("the sign-in's end: auth status dates it at import, a session's result moves it, and the account carries it (§5.6, TF 1.6)", async () => {
    const { team } = await onboard();
    expect((await api.accounts.list()).find((a) => a.id === team.id)?.signInEndsAt).toBe(Date.parse('2099-06-15T12:00:00.000Z'));
    const project = await api.projects.add(repo);
    setLoginExpiresAt(work.dir, '2027-01-20T10:00:00.000Z');            // renewed elsewhere: the next result says so, no refresh runs
    const authStatusRuns = () => readInvocationLog(logFile).filter((l) => l.argv[0] === 'auth' && l.argv[1] === 'status').length;
    const runs = authStatusRuns();
    const conv = await api.conversations.create(project.id, { accountId: team.id });
    await api.conversations.send(conv.id, 'Plan the berth report');
    await waitFor(() => events.some((e) => e.type === 'accounts.changed' && e.accounts.find((a) => a.id === team.id)?.signInEndsAt === Date.UTC(2027, 0, 20, 10)),
      'the result to date claude-work');
    expect((await api.accounts.list()).find((a) => a.id === team.id)?.signInEndsAt).toBe(Date.UTC(2027, 0, 20, 10));
    expect(authStatusRuns()).toBe(runs);
  });

  it('a notice about a session reaches the windows with its conversationId: the relay passes it on (§5.10 session windows)', async () => {
    const { personal } = await onboard();
    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: personal.id, permissionMode: 'bypassPermissions' });
    await api.conversations.send(conv.id, 'Plan the routine editor');   // bypass is off in Settings: the session drops to Ask
    const notice = await waitFor(() => events.find((e) => e.type === 'notice' && /dropped to Ask/.test(e.message)), 'the notice');
    expect(notice).toEqual({ type: 'notice', level: 'warn', message: 'Bypass permissions is off in Settings, so this session dropped to Ask.', conversationId: conv.id });
    s.notice('info', 'About MuxCode itself');
    expect(events.at(-1)).toEqual({ type: 'notice', level: 'info', message: 'About MuxCode itself' });   // app-level: no id
  });

  it("a live session's initialize keeps the models the last probe merged from list_models (SPEC FEATURE 2)", async () => {
    const { team } = await onboard();
    await api.usage.refresh(team.id);   // the probe merges list_models: the fake's synthetic claude-opus-4-8 joins the lineup
    const catalog = ['default', 'sonnet', 'haiku', 'claude-opus-4-8'];
    expect((await api.accounts.list()).find((a) => a.id === team.id)?.models?.map((m) => m.value)).toEqual(catalog);
    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: team.id });
    await api.conversations.send(conv.id, 'Plan the routine editor');
    await waitFor(() => lastState(conv.id)?.phase === 'idle' && events.some((e) => e.type === 'session.items' && e.conversationId === conv.id
      && e.items.some((i) => i.kind === 'turn_result')), 'the first turn');
    // The session's initialize (which has no list_models entries) is merged into the catalog, not swapped in: Opus 4.8 stays offered.
    expect((await api.accounts.list()).find((a) => a.id === team.id)?.models?.map((m) => m.value)).toEqual(catalog);
  });

  it("a live session's initialize replaces a catalog another CLI version listed: 2.1.280's `opus[1m]` does not stay beside `opus`", async () => {
    const { personal } = await onboard();
    await api.usage.refresh(personal.id);
    // A probe stamps the catalog with the version of the binary that listed it (the harness's binary says 2.1.273).
    expect((await api.accounts.list()).find((a) => a.id === personal.id)?.modelsCliVersion).toBe('2.1.273');
    // The catalog 2.1.280 listed, persisted before the update: the app quits, accounts.json holds it, the app starts on the new binary.
    await s.dispose();
    const file = path.join(userData, 'accounts.json');
    const saved = JSON.parse(fs.readFileSync(file, 'utf8')) as { accounts: Record<string, unknown>[] };
    Object.assign(saved.accounts.find((a) => a.id === personal.id)!, {
      modelsCliVersion: '2.1.280',
      models: [
        { value: 'default', displayName: 'Default (recommended)', description: 'Opus 5.5 with 1M context · Best for everyday, complex tasks' },
        { value: 'opus[1m]', displayName: 'Opus (1M context)', description: 'Opus 5.5 with 1M context · Most capable for complex work' },
        { value: 'claude-fable-5-1[1m]', displayName: 'Fable', description: 'Fable 5.1 with 1M context' },
        { value: 'sonnet', displayName: 'Sonnet', description: 'Sonnet 5 · Efficient for routine tasks' },
        { value: 'haiku', displayName: 'Haiku', description: 'Haiku 4.5 · Fastest for quick answers' },
      ],
    });
    fs.writeFileSync(file, JSON.stringify(saved));
    events = [];
    await startServices();
    expect((await api.accounts.list()).find((a) => a.id === personal.id)).toMatchObject({ modelsCliVersion: '2.1.280' });
    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: personal.id, model: 'opus[1m]' });
    await api.conversations.send(conv.id, 'Plan the routine editor');
    await waitFor(() => lastState(conv.id)?.phase === 'idle' && events.some((e) => e.type === 'session.items' && e.conversationId === conv.id
      && e.items.some((i) => i.kind === 'turn_result')), 'the first turn');
    // The session's initialize (2.1.273 here, not 2.1.280) is the catalog now: no "Opus (1M context)" beside "Opus", which names the
    // stored opus[1m] (TF 5.6). The account stays active, so no probe would have replaced it while the session runs.
    const account = (await api.accounts.list()).find((a) => a.id === personal.id)!;
    expect(account.models?.map((m) => m.value)).toEqual(['default', 'opus', 'fable', 'sonnet', 'haiku']);
    expect(account.modelsCliVersion).toBe('2.1.273');
    expect(modelLabel('opus[1m]', undefined, account.models)).toBe('Opus');
    // Display only: the stored model still reaches --model byte for byte.
    const argv = readInvocationLog(logFile).filter((l) => l.argv.includes('--input-format')).at(-1)!.argv;
    expect(argv[argv.indexOf('--model') + 1]).toBe('opus[1m]');
  });

  it('conversations.continueOn: a model the target account lacks is not forced on it (the target default runs)', async () => {
    const { personal, team } = await onboard();
    await api.usage.refresh(team.id);                                    // the Team profile's models: no Fable
    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: personal.id, model: 'claude-fable-5-1[1m]' });
    await api.conversations.send(conv.id, 'Plan the routine editor');
    await waitFor(() => lastState(conv.id)?.phase === 'idle' && events.some((e) => e.type === 'session.items' && e.conversationId === conv.id
      && e.items.some((i) => i.kind === 'turn_result')), 'the first turn');
    const argAfter = (argv: string[], flag: string) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
    expect(argAfter(readInvocationLog(logFile).filter((l) => l.argv.includes('--input-format')).at(-1)!.argv, '--model')).toBe('claude-fable-5-1[1m]');

    await expect(api.conversations.continueOn(conv.id, team.id, { mode: 'clean' })).rejects.toThrow(/organization/);   // §0 rule 7
    await api.conversations.continueOn(conv.id, team.id, { mode: 'clean', acknowledgeCrossOrg: true });
    const last = readInvocationLog(logFile).filter((l) => l.argv.includes('--input-format')).at(-1)!;
    expect(last.CLAUDE_CONFIG_DIR).toBe(work.configDir);
    expect(last.argv).not.toContain('--model');
    expect((await api.conversations.open(conv.id)).conversation.model).toBeUndefined();
    expect((await api.activity.list()).find((e) => e.kind === 'account_switched')?.text).toBe('Switched harbor to claude-work');
  });

  it('conversations.continueOn (full_history) with a Claude terminal: a limited target is refused before the TUI stops; the chat view follows the switch', async () => {
    const { personal, team } = await onboard();
    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: personal.id });
    await api.conversations.open(conv.id);                               // the chat view is open
    const claude = await api.terminal.open(conv.id, { cols: 80, rows: 24, kind: 'claude' });
    const output = () => events.filter((e) => e.type === 'terminal.data' && e.terminalId === claude.terminalId).map((e) => (e as { data: string }).data).join('');
    await api.terminal.write(claude.terminalId, 'remember the lighthouse\n');
    await waitFor(() => output().includes('Echo: remember the lighthouse'), 'the TUI reply');
    const exited = () => events.some((e) => e.type === 'terminal.exit' && e.terminalId === claude.terminalId);

    s.usage.ingestBlock({ accountId: team.id, kind: 'five_hour', scope: 'account', resetsAt: Date.now() + 3_600_000, observedAt: Date.now() });
    await expect(api.conversations.continueOn(conv.id, team.id, { mode: 'full_history', acknowledgeCrossOrg: true })).rejects.toThrow(/claude-work is limited/);
    await new Promise((r) => setTimeout(r, 100));
    expect(exited()).toBe(false);
    expect(s.terminals.info(claude.terminalId)).toMatchObject({ accountId: personal.id });
    expect(s.store.getConversation(conv.id)!.segments).toHaveLength(1);
    expect(pty.calls).toHaveLength(1);

    const realGetAll = s.usage.getAll.bind(s.usage);   // the limit reset
    vi.spyOn(s.usage, 'getAll').mockImplementation(() => realGetAll().map((x) => (x.accountId === team.id ? { ...x, block: undefined } : x)));
    const mark = events.length;
    await api.conversations.continueOn(conv.id, team.id, { mode: 'full_history', acknowledgeCrossOrg: true });
    expect(s.store.latestSegment(conv.id)).toMatchObject({ accountId: team.id, handoffMode: 'full_history' });
    // The chat view (no process: the TUI is the writer) gets the switch divider and the new account without reopening.
    await waitFor(() => events.slice(mark).some((e) => e.type === 'session.items' && e.conversationId === conv.id && e.reset
      && e.items.some((i) => i.kind === 'account_switch' && i.toAccountId === team.id)), 'a history reset with the switch');
    await waitFor(() => lastState(conv.id)?.accountId === team.id, 'the chat state on the target account');
    expect(exited()).toBe(false);
    await api.terminal.close(claude.terminalId);
  });

  it('conversations.continueOn (full_history) with a Claude terminal: a model-scoped block is judged on the model the fork runs, not a stale chat model', async () => {
    const { personal, team } = await onboard();
    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: personal.id });   // no model picked
    await api.conversations.send(conv.id, 'Plan the routine editor');
    await waitFor(() => lastState(conv.id)?.phase === 'idle' && events.some((e) => e.type === 'session.items' && e.conversationId === conv.id
      && e.items.some((i) => i.kind === 'turn_result')), 'the chat turn');
    expect(lastState(conv.id)?.model).toBe('claude-opus-5-5');   // the chat's init: the plan default, never stored on the conversation
    expect(s.store.getConversation(conv.id)!.model).toBeUndefined();
    const claude = await api.terminal.open(conv.id, { cols: 80, rows: 24, kind: 'claude' });   // the chat process stops; its state stays
    const output = () => events.filter((e) => e.type === 'terminal.data' && e.terminalId === claude.terminalId).map((e) => (e as { data: string }).data).join('');
    await api.terminal.write(claude.terminalId, 'remember the lighthouse\n');
    await waitFor(() => output().includes('Echo: remember the lighthouse'), 'the TUI reply');
    // `/model sonnet` and a turn in the TUI: its transcript's newest assistant record runs Sonnet; the chat state still says Opus.
    const transcript = s.store.latestSegment(conv.id)!.transcriptPath;
    const lines = fs.readFileSync(transcript, 'utf8').trim().split('\n');
    const assistant = JSON.parse([...lines].reverse().find((l) => JSON.parse(l).type === 'assistant')!);
    fs.appendFileSync(transcript, `${JSON.stringify({ ...assistant, uuid: 'sonnet-turn', message: { ...assistant.message, id: 'msg-sonnet', model: 'claude-sonnet-5-5' } })}\n`);

    // An Opus-only block on the target: the fork runs Sonnet, so it goes ahead (main's TerminalManager rule, TF 4.5).
    s.usage.ingestBlock({ accountId: team.id, kind: 'seven_day_opus', scope: 'model', resetsAt: Date.now() + 3_600_000, observedAt: Date.now() });
    await api.conversations.continueOn(conv.id, team.id, { mode: 'full_history', acknowledgeCrossOrg: true });
    expect(s.store.latestSegment(conv.id)).toMatchObject({ accountId: team.id, handoffMode: 'full_history' });
    expect(s.terminals.info(claude.terminalId)).toMatchObject({ accountId: team.id });
    await api.terminal.close(claude.terminalId);
  });

  it('conversations.continueOn (summary / clean) with a Claude terminal: every check runs before it closes, and only the Claude terminal closes', async () => {
    const { personal, team } = await onboard();
    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: personal.id });
    const claude = await api.terminal.open(conv.id, { cols: 80, rows: 24, kind: 'claude' });
    const shell = await api.terminal.open(conv.id, { cols: 80, rows: 24, kind: 'shell' });
    expect(s.terminals.claudeTerminalFor(conv.id)).toBe(claude.terminalId);
    const exited = (terminalId: string) => events.some((e) => e.type === 'terminal.exit' && e.terminalId === terminalId);

    // Refused handoffs: a missing organization acknowledgement (§0 rule 7), a limited target, a policy that excludes the target.
    await expect(api.conversations.continueOn(conv.id, team.id, { mode: 'summary' })).rejects.toThrow(/organization/);
    s.usage.ingestBlock({ accountId: team.id, kind: 'five_hour', scope: 'account', resetsAt: Date.now() + 3_600_000, observedAt: Date.now() });
    await expect(api.conversations.continueOn(conv.id, team.id, { mode: 'clean', acknowledgeCrossOrg: true })).rejects.toThrow(/limited/);
    await api.projects.update(project.id, { allowedAccountIds: [personal.id] });
    await expect(api.conversations.continueOn(conv.id, team.id, { mode: 'summary', acknowledgeCrossOrg: true })).rejects.toThrow(/not allowed/);
    await new Promise((r) => setTimeout(r, 100));
    expect(exited(claude.terminalId)).toBe(false);
    expect(exited(shell.terminalId)).toBe(false);
    expect(s.terminals.info(claude.terminalId)).toMatchObject({ kind: 'claude' });
    expect(s.terminals.info(shell.terminalId)).toMatchObject({ kind: 'shell' });

    // A valid summary handoff closes the TUI (the new chat process becomes the writer); the dock shell keeps running.
    await api.projects.update(project.id, { allowedAccountIds: undefined });
    const realGetAll = s.usage.getAll.bind(s.usage);   // the limit reset
    vi.spyOn(s.usage, 'getAll').mockImplementation(() => realGetAll().map((x) => (x.accountId === team.id ? { ...x, block: undefined } : x)));
    await api.conversations.continueOn(conv.id, team.id, { mode: 'summary', acknowledgeCrossOrg: true });
    await waitFor(() => exited(claude.terminalId), 'the Claude terminal closes');
    expect(exited(shell.terminalId)).toBe(false);
    expect(s.terminals.claudeTerminalFor(conv.id)).toBeUndefined();
    expect(s.terminals.info(shell.terminalId)).toMatchObject({ kind: 'shell' });
    expect(s.store.latestSegment(conv.id)).toMatchObject({ accountId: team.id, handoffMode: 'summary' });
    await api.terminal.close(shell.terminalId);
  });

  it('conversations.continueOn to a Grok account with a Claude TUI open: refused in every mode before the TUI stops, and it keeps running (grok design D17)', async () => {
    const { personal } = await onboard();
    // A Grok account as grok-accounts.json holds one (a later build, or hand-made), loaded at start (§5.6). Its home is never used here.
    await s.dispose();
    fs.writeFileSync(path.join(userData, 'grok-accounts.json'), `${JSON.stringify({ version: 1, accounts: [{
      id: 'acc-grok', alias: 'grok', color: '#4E9F72', configDir: null, origins: [{ kind: 'default' }], appOwned: false,
      identity: { email: 'alex@example.com' }, kind: 'personal', status: 'ready', flags: {}, tierWeight: 1, addedAt: 1,
    }] })}\n`);
    events = [];
    await startServices();
    expect((await api.accounts.list()).find((a) => a.id === 'acc-grok')).toMatchObject({ provider: 'grok', configDir: null });
    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: personal.id });
    const claude = await api.terminal.open(conv.id, { cols: 80, rows: 24, kind: 'claude' });
    const output = () => events.filter((e) => e.type === 'terminal.data' && e.terminalId === claude.terminalId).map((e) => (e as { data: string }).data).join('');
    await api.terminal.write(claude.terminalId, 'remember the lighthouse\n');
    await waitFor(() => output().includes('Echo: remember the lighthouse'), 'the TUI reply');
    const exited = () => events.some((e) => e.type === 'terminal.exit' && e.terminalId === claude.terminalId);

    // full_history is the mode that went straight to TerminalManager.switchAccount before: refused first, as summary and clean are. No
    // grok here (a test home's PATH is never searched, §5.3b): the resolve's warning is the refusal, before anything stops.
    for (const mode of ['full_history', 'summary', 'clean'] as const) {
      await expect(api.conversations.continueOn(conv.id, 'acc-grok', { mode, acknowledgeCrossOrg: true })).rejects.toThrow(GROK_PATH_NOT_SEARCHED);
    }
    await new Promise((r) => setTimeout(r, 100));
    expect(exited()).toBe(false);
    expect(s.terminals.info(claude.terminalId)).toMatchObject({ kind: 'claude', accountId: personal.id });
    expect(s.terminals.claudeTerminalFor(conv.id)).toBe(claude.terminalId);
    expect(s.store.getConversation(conv.id)!.segments).toHaveLength(1);
    expect(pty.calls).toHaveLength(1);
    await api.terminal.write(claude.terminalId, 'still there?\n');
    await waitFor(() => output().includes('Echo: still there?'), 'the TUI still answers');
    // Nothing ran `claude` against the Grok account's home: a Grok null is ~/.grok, never the default Claude profile.
    expect((await api.usage.getAll()).find((u) => u.accountId === 'acc-grok')).toEqual({ accountId: 'acc-grok', probing: false });
    // A default account is never a Grok one, whichever path sets it (§2): Settings and a project refuse it as accounts.setDefault does.
    await expect(api.app.updateSettings({ defaultAccountId: 'acc-grok' })).rejects.toThrow(GROK_NO_DEFAULT);
    await expect(api.projects.update(project.id, { defaultAccountId: 'acc-grok' })).rejects.toThrow(GROK_NO_DEFAULT);
    await expect(api.accounts.setDefault('acc-grok')).rejects.toThrow(GROK_NO_DEFAULT);
    expect((await api.app.getInfo()).settings.defaultAccountId).not.toBe('acc-grok');
    expect(s.store.getProject(project.id)?.defaultAccountId).toBeUndefined();
    expect((await api.projects.update(project.id, { defaultAccountId: personal.id })).defaultAccountId).toBe(personal.id);
    await api.terminal.close(claude.terminalId);
  });

  it('projects + conversations: add logs activity, sessions lists discovered transcripts, a chat turn runs on the fake CLI', async () => {
    const { personal } = await onboard();
    const project = await api.projects.add(repo);
    expect(await api.projects.add(repo)).toEqual(project);                 // idempotent, one activity entry
    expect((await api.activity.list()).filter((e) => e.kind === 'workspace_created').map((e) => e.text)).toEqual(['Added project harbor']);
    expect(events.some((e) => e.type === 'projects.changed')).toBe(true);
    expect(await api.projects.list()).toHaveLength(1);

    const t = writeTranscript(path.join(h.home, '.claude'), { cwd: project.path, turns: [{ user: 'Fix the flaky test', assistant: 'Done.' }] });
    const listed = await api.projects.sessions(project.id);
    expect(listed.discovered.map((d) => d.transcriptPath)).toEqual([t.path]);
    expect(listed.discovered[0]!.linkedConversationId).toBeUndefined();

    const conv = await api.conversations.create(project.id, { accountId: personal.id });
    await api.conversations.send(conv.id, 'Remember the codeword PAPAYA-42');
    await waitFor(() => events.some((e) => e.type === 'session.items' && e.conversationId === conv.id && e.items.some((i) => i.kind === 'turn_result'))
      && lastState(conv.id)?.phase === 'idle', 'the first turn');
    const opened = await api.conversations.open(conv.id);
    expect(opened.items.filter((i) => i.kind === 'assistant_text').map((i) => (i as { text: string }).text)).toEqual(['Echo: Remember the codeword PAPAYA-42']);
    expect((await api.projects.summaries()).map((x) => x.conversation.id)).toEqual([conv.id]);
    expect(await api.conversations.terminalCommand(conv.id)).toContain('claude --resume');
    expect(await api.conversations.tasks(conv.id)).toEqual([]);
    const log = readInvocationLog(logFile).filter((l) => l.argv.includes('--input-format'));
    expect(log.every((l) => l.leakedKeys.length === 0 && l.CLAUDE_CODE_ENTRYPOINT === 'sdk-ts')).toBe(true);

    await api.conversations.archive(conv.id);
    expect((await api.projects.sessions(project.id)).conversations).toEqual([]);
    expect(await api.projects.summaries()).toEqual([]);
    // Archived is read-only, not merely hidden: nothing may queue work on a session that is in no list (§5.8).
    await expect(api.conversations.send(conv.id, 'Are you there?')).rejects.toThrow(/archived/i);
    // ...and it is the only list it is in, so it is also the only way back.
    expect((await api.storage.archived()).map((a) => a.conversation.id)).toEqual([conv.id]);

    await api.conversations.unarchive(conv.id);
    expect((await api.projects.sessions(project.id)).conversations.map((c) => c.id)).toEqual([conv.id]);
    expect((await api.projects.summaries()).map((x) => x.conversation.id)).toEqual([conv.id]);
    expect(await api.storage.archived()).toEqual([]);
    // Restoring starts nothing: no process came back with the record.
    expect(lastState(conv.id)?.phase === 'running').toBe(false);
    expect(await api.conversations.open(conv.id)).toBeTruthy();   // still readable, still resumable by hand

    await api.projects.remove(project.id);
    expect(await api.projects.list()).toEqual([]);
  });

  it('routines: Run now starts a new session with the prompt, records the run and activity; edits validate; persisted until deleted', async () => {
    const { personal } = await onboard();
    const project = await api.projects.add(repo);
    const input = {
      name: 'Morning PR summary', prompt: 'Summarise the pull requests opened since yesterday', projectId: project.id, accountId: personal.id,
      permissionMode: 'acceptEdits' as const, schedule: { kind: 'weekdays' as const, time: '09:00' }, enabled: true,
    };
    await expect(api.routines.create({ ...input, schedule: { kind: 'cron', expression: '0 9 * * MON' } })).rejects.toThrow(/day of week/);
    const routine = await api.routines.create(input);
    expect(routine).toMatchObject({ name: 'Morning PR summary', runs: [], nextRunAt: expect.any(Number) });
    expect(routine.nextRunAt!).toBeGreaterThan(Date.now());
    expect(events.some((e) => e.type === 'routines.changed' && e.routines.some((r) => r.id === routine.id))).toBe(true);

    const run = await api.routines.runNow(routine.id);
    expect(run).toMatchObject({ trigger: 'manual', status: 'started', conversationId: expect.any(String) });
    const conversationId = run.conversationId!;
    await waitFor(() => lastState(conversationId)?.phase === 'idle' && events.some((e) => e.type === 'session.items' && e.conversationId === conversationId
      && e.items.some((i) => i.kind === 'assistant_text' && i.text === 'Echo: Summarise the pull requests opened since yesterday')), 'the routine turn');
    const { conversation } = await api.conversations.open(conversationId);
    // The run's session is tagged with its routine (the Runs tab lists it, not the project); conversations.create can never tag one.
    expect(conversation).toMatchObject({ projectId: project.id, permissionMode: 'acceptEdits', routineId: routine.id });
    expect(conversation.title).toMatch(/^Morning PR summary · [A-Z][a-z]{2} \d{1,2}$/);
    const forged = await api.conversations.create(project.id, { accountId: personal.id, routineId: routine.id } as CreateConversationOptions);
    expect(forged).not.toHaveProperty('routineId');
    expect(s.store.getConversation(forged.id)).not.toHaveProperty('routineId');
    expect((await api.routines.list())[0]!.runs).toEqual([run]);
    expect((await api.activity.list()).find((e) => e.kind === 'routine_ran')).toMatchObject({ text: 'Ran routine “Morning PR summary” in harbor', conversationId });

    const paused = await api.routines.update(routine.id, { enabled: false });
    expect(paused).toMatchObject({ enabled: false });
    expect(paused.nextRunAt).toBeUndefined();
    await s.routines.flush();
    expect(JSON.parse(fs.readFileSync(path.join(userData, 'routines.json'), 'utf8')).routines[0]).toMatchObject({ id: routine.id, enabled: false, runs: [run] });
    await api.routines.remove(routine.id);
    expect(await api.routines.list()).toEqual([]);
    await expect(api.routines.runNow(routine.id)).rejects.toThrow('That routine no longer exists');
    expect(s.store.getConversation(conversationId)?.routineId).toBe(routine.id);   // sessions from earlier runs stay, still tagged
  });

  it('prompts: recorded per project, this session first; unknown sessions rejected; persisted; forgotten with the project', async () => {
    const { personal } = await onboard();
    const project = await api.projects.add(repo);
    const a = await api.conversations.create(project.id, { accountId: personal.id });
    const b = await api.conversations.create(project.id, { accountId: personal.id });
    await api.prompts.record(a.id, { text: 'Plan the carer home layout pass' });
    await api.prompts.record(b.id, { text: 'Fix the header spacing', attachments: [{ path: 'src/screens/CarerHome.tsx', kind: 'file' }] });
    await api.prompts.record(a.id, { text: '  Run the snapshot tests  ' });
    await api.prompts.record(a.id, { text: 'Run the snapshot tests' });   // a repeat
    expect((await api.prompts.history(a.id)).map((e) => [e.conversationId, e.text])).toEqual([
      [a.id, 'Run the snapshot tests'], [a.id, 'Plan the carer home layout pass'], [b.id, 'Fix the header spacing'],
    ]);
    expect((await api.prompts.history(b.id))[0]).toMatchObject({ text: 'Fix the header spacing', attachments: [{ path: 'src/screens/CarerHome.tsx', kind: 'file' }], projectId: project.id });
    await expect(api.prompts.record('conv-nope', { text: 'x' })).rejects.toThrow('Unknown session: conv-nope');
    await expect(api.prompts.history('conv-nope')).rejects.toThrow('Unknown session: conv-nope');

    await s.prompts.flush();
    expect(JSON.parse(fs.readFileSync(path.join(userData, 'prompt-history.json'), 'utf8')).entries).toHaveLength(3);

    // A record-only removal keeps them (nothing on disk is touched); removing the session's content takes its messages with it,
    // and leaves the other session's alone.
    await api.conversations.remove(a.id);
    expect((await api.prompts.history(b.id)).map((e) => e.conversationId).sort()).toEqual([a.id, a.id, b.id].sort());
    await api.conversations.remove(b.id, { transcripts: true });
    expect(s.prompts.list(project.id, a.id).map((e) => e.conversationId)).toEqual([a.id, a.id]);

    await api.projects.remove(project.id);
    await s.prompts.flush();
    expect(JSON.parse(fs.readFileSync(path.join(userData, 'prompt-history.json'), 'utf8')).entries).toEqual([]);
  });

  it('browser.removeProfile: blocks new Chromes, stops its Chrome, detaches every session (archived too) and deletes without waiting for restarts', async () => {
    const { personal } = await onboard();
    const project = await api.projects.add(repo);
    const harbor = await api.browser.createProfile({ name: 'Harbor tools' });
    const tempo = await api.browser.createProfile({ name: 'Tempo admin' });
    const active = await api.conversations.create(project.id, { accountId: personal.id });
    const archived = await api.conversations.create(project.id, { accountId: personal.id });
    const other = await api.conversations.create(project.id, { accountId: personal.id });
    await api.conversations.setBrowserProfile(active.id, harbor.id);
    await api.conversations.setBrowserProfile(archived.id, harbor.id);
    await api.conversations.setBrowserProfile(other.id, tempo.id);
    await api.conversations.archive(archived.id);
    await api.app.updateSettings({ defaultBrowserProfileId: harbor.id });
    const dir = s.browserProfiles.dirFor(harbor.id);
    expect(fs.existsSync(dir)).toBe(true);

    const beginRemove = vi.spyOn(s.agentBrowser, 'beginRemove');
    const stop = vi.spyOn(s.agentBrowser, 'stop');
    const endRemove = vi.spyOn(s.agentBrowser, 'endRemove');
    const remove = vi.spyOn(s.browserProfiles, 'remove');
    // A live session's restart takes seconds: here each one waits until the test lets it finish.
    let finishRestarts!: () => void;
    const restarts = new Promise<void>((r) => (finishRestarts = r));
    const realSet = s.sessions.setBrowserProfile.bind(s.sessions);
    const setBrowserProfile = vi.spyOn(s.sessions, 'setBrowserProfile').mockImplementation(async (id, profileId) => {
      await realSet(id, profileId);
      await restarts;
    });

    let settled = false;
    const removing = api.browser.removeProfile(harbor.id).finally(() => (settled = true));
    await waitFor(() => !fs.existsSync(dir) && !s.browserProfiles.get(harbor.id), 'the folder deleted while the restarts still run', 5_000);
    expect(settled).toBe(false);
    expect(setBrowserProfile.mock.calls.map((c) => c[0]).sort()).toEqual([active.id, archived.id].sort());
    expect(s.store.getConversation(active.id)?.browserProfileId).toBeUndefined();
    expect(s.store.getConversation(archived.id)?.browserProfileId).toBeUndefined();
    expect(s.store.getConversation(other.id)?.browserProfileId).toBe(tempo.id);
    expect(s.settings().defaultBrowserProfileId).toBeUndefined();
    finishRestarts();
    await removing;

    // Nothing can start a Chrome on the profile from before its Chrome stops until after its folder is gone.
    expect(beginRemove).toHaveBeenCalledWith(harbor.id);
    expect(stop).toHaveBeenCalledWith(harbor.id);
    expect(endRemove).toHaveBeenCalledWith(harbor.id);
    const [begun] = beginRemove.mock.invocationCallOrder;
    expect(begun).toBeLessThan(stop.mock.invocationCallOrder[0]!);
    expect(stop.mock.invocationCallOrder[0]).toBeLessThan(Math.min(...setBrowserProfile.mock.invocationCallOrder));
    expect(Math.max(...setBrowserProfile.mock.invocationCallOrder)).toBeLessThan(remove.mock.invocationCallOrder[0]!);
    expect(remove.mock.invocationCallOrder[0]).toBeLessThan(endRemove.mock.invocationCallOrder[0]!);
    expect((await api.browser.profiles()).map((p) => p.name)).toEqual(['Tempo admin']);
    await expect(api.browser.removeProfile(harbor.id)).rejects.toThrow('Unknown browser profile');
  });

  it('browser.updateProfile: changing Show window closes the agent Chrome, but never a sign-in window or a Chrome a browser tool is using', async () => {
    await onboard();
    const harbor = await api.browser.createProfile({ name: 'Harbor tools' });
    const stop = vi.spyOn(s.agentBrowser, 'stop').mockResolvedValue(undefined);
    await api.browser.updateProfile(harbor.id, { name: 'Harbor desk' });
    expect(stop).not.toHaveBeenCalled();
    // A new profile is headless, so turning the window ON is the change (§5.19).
    await api.browser.updateProfile(harbor.id, { showWindow: true });
    expect(stop).toHaveBeenCalledWith(harbor.id);
    stop.mockClear();
    // A browser tool runs on the profile: closing Chrome would cut it off, so the change waits for Chrome's next start (DESIGN §6.14).
    const busy = vi.spyOn(s.agentBrowser, 'agentActiveOn').mockReturnValue(true);
    expect(await api.browser.updateProfile(harbor.id, { showWindow: false })).toMatchObject({ showWindow: false });
    expect(busy).toHaveBeenCalledWith(harbor.id);
    expect(stop).not.toHaveBeenCalled();
    busy.mockReturnValue(false);
    await api.browser.updateProfile(harbor.id, { showWindow: true });
    expect(stop).toHaveBeenCalledWith(harbor.id);
    stop.mockClear();
    // The running Chrome is headless (Show window went on while a tool ran, so it kept its mode): turning Show window off again matches
    // that Chrome, and closing it would only close its tabs. Turning it on closes it, as before.
    const launched = vi.spyOn(s.agentBrowser, 'launchedWithWindow').mockReturnValue(false);
    expect(await api.browser.updateProfile(harbor.id, { showWindow: false })).toMatchObject({ showWindow: false });
    expect(launched).toHaveBeenCalledWith(harbor.id);
    expect(stop).not.toHaveBeenCalled();
    launched.mockReturnValue(false);
    await api.browser.updateProfile(harbor.id, { showWindow: true });
    expect(stop).toHaveBeenCalledWith(harbor.id);
    stop.mockClear();
    launched.mockRestore();
    vi.spyOn(s.agentBrowser, 'isSigningIn').mockReturnValue(true);
    expect(await api.browser.updateProfile(harbor.id, { showWindow: false })).toMatchObject({ showWindow: false });
    expect(stop).not.toHaveBeenCalled();
  });

  it('browser (§5.19a): the in-app browser validates first, then needs a known session; setViewport(null) and activities never throw', async () => {
    const { personal } = await onboard();
    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: personal.id });
    const size = { width: 1000, height: 700, zoom: 1, dpr: 2 };
    const move = { kind: 'mouse', type: 'move', x: 1, y: 2, button: 'none', buttons: 0, clickCount: 0, modifiers: 0 } as const;
    // The guards run before anything is looked up.
    await expect(api.browser.setViewport(conv.id, 's1', { width: 0, height: 700, zoom: 1, dpr: 2 })).rejects.toThrow('Bad browser viewport');
    await expect(api.browser.setViewport(conv.id, '', size)).rejects.toThrow('Bad browser viewport');
    await expect(api.browser.input(conv.id, 't1', { kind: 'mouse' } as never)).rejects.toThrow('Bad browser input');
    await expect(api.browser.input(conv.id, '', move)).rejects.toThrow('Bad browser input');
    await expect(api.browser.clipboard(conv.id, 't1', 'print' as never)).rejects.toThrow('Bad browser input');
    await expect(api.browser.navigate(conv.id, 't1', { kind: 'home' } as never)).rejects.toThrow('Bad browser input');
    await expect(api.browser.navigate(conv.id, 't1', { kind: 'url', input: 'x'.repeat(8_193) })).rejects.toThrow('Bad browser input');
    await expect(api.browser.answer(conv.id, 't1', 'p1', { kind: 'select', index: -1 })).rejects.toThrow('Bad browser input');
    await expect(api.browser.openTab(conv.id, 42 as never)).rejects.toThrow('Bad browser input');
    // An unknown session rejects every call but two.
    const gone = 'conv-gone';
    for (const call of [
      () => api.browser.setViewport(gone, 's1', size), () => api.browser.input(gone, 't1', move), () => api.browser.clipboard(gone, 't1', 'copy'),
      () => api.browser.navigate(gone, 't1', { kind: 'back' }), () => api.browser.openTab(gone), () => api.browser.closeTab(gone, 't1'),
      () => api.browser.selectTab(gone, 't1'), () => api.browser.setFollow(gone, true), () => api.browser.answer(gone, 't1', 'p1', { kind: 'files', pick: false }),
      () => api.browser.watch(gone),
    ]) {
      await expect((async () => call())()).rejects.toThrow(`Unknown session: ${gone}`);
    }
    await expect(api.browser.setViewport(gone, 's1', null)).resolves.toBeUndefined();   // a deleted session's surface unmounting
    await expect(api.browser.unwatch(gone)).resolves.toBeUndefined();
    expect(await api.browser.activities()).toEqual([]);

    // A known session without a profile: honest answers, nothing launched.
    await expect(api.browser.openTab(conv.id, 'harbor.example.com')).rejects.toThrow('This session has no browser profile. Choose one from the browser chip in the toolbar.');
    await expect(api.browser.setViewport(conv.id, 's1', size)).resolves.toBeUndefined();
    const enqueue = vi.spyOn(s.agentBrowser, 'input');
    const sent = api.browser.input(conv.id, 'target-x', move);
    expect(enqueue).toHaveBeenCalledWith(conv.id, 'target-x', move);   // synchronous up to the enqueue: two calls never overtake
    await expect(sent).resolves.toBeUndefined();   // a tab that is not there: dropped
    await expect(api.browser.clipboard(conv.id, 'target-x', 'paste')).resolves.toBeUndefined();
    await expect(api.browser.navigate(conv.id, 'target-x', { kind: 'back' })).rejects.toThrow('That tab is closed.');
    await expect(api.browser.selectTab(conv.id, 'target-x')).rejects.toThrow('That tab is closed.');
    await expect(api.browser.closeTab(conv.id, 'target-x')).resolves.toBeUndefined();
    await expect(api.browser.answer(conv.id, 'target-x', 'p1', { kind: 'dialog', accept: true })).resolves.toBeUndefined();
    expect(await api.browser.setFollow(conv.id, false)).toMatchObject({ conversationId: conv.id, follow: false, tabs: [], chrome: 'stopped', agentActive: false });
    expect(await api.browser.watch(conv.id)).toMatchObject({ conversationId: conv.id, tabs: [], chrome: 'stopped', streaming: false });
    expect((await api.browser.watch(conv.id)).profileId).toBeUndefined();
    await api.browser.unwatch(conv.id);

    // With a profile, a refused address rejects before Chrome starts.
    const harbor = await api.browser.createProfile({ name: 'Harbor tools' });
    await api.conversations.setBrowserProfile(conv.id, harbor.id);
    const launch = vi.spyOn(s.agentBrowser, 'contextFor');
    await expect(api.browser.openTab(conv.id, 'javascript:alert(1)')).rejects.toThrow('Only web pages (http and https) can be opened here.');
    expect(launch).not.toHaveBeenCalled();
    expect(await api.browser.watch(conv.id)).toMatchObject({ profileId: harbor.id, chrome: 'stopped', tabs: [] });
    await api.browser.unwatch(conv.id);
  });

  it('browser (§5.19a): a window that goes away (a reload, a crash) stops its watches and drops its surfaces\' sizes; another window\'s stay', async () => {
    const { personal } = await onboard();
    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: personal.id });
    const second = await api.conversations.create(project.id, { accountId: personal.id });
    const size = { width: 1000, height: 700, zoom: 1, dpr: 2 };
    const watch = vi.spyOn(s.agentBrowser, 'watch');
    const unwatch = vi.spyOn(s.agentBrowser, 'unwatch');
    const setViewport = vi.spyOn(s.agentBrowser, 'setViewport');
    await api.browser.setViewport(conv.id, 'surface-a', size);
    await api.browser.setViewport(conv.id, 'surface-b', size);
    await api.browser.setViewport(conv.id, 'surface-b', null);   // unmounted: not this window's any more
    await api.browser.watch(conv.id);
    await api.browser.watch(second.id);
    const other = s.handlersFor('window-2');
    await other.browser.watch(conv.id);
    setViewport.mockClear();
    unwatch.mockClear();
    watch.mockClear();

    await s.releaseOwner('window-1');   // it never sent unwatch or setViewport(null) itself
    expect(setViewport.mock.calls).toEqual([[conv.id, 'surface-a', null]]);
    expect(unwatch.mock.calls).toEqual([[second.id, { keepSurfaces: true }]]);   // window-2 still watches conv
    await s.releaseOwner('window-1');   // idempotent
    expect(unwatch).toHaveBeenCalledTimes(1);

    // The gone window's late calls start nothing and size nothing.
    await api.browser.watch(conv.id);
    await api.browser.setViewport(conv.id, 'surface-c', size);
    expect(watch).not.toHaveBeenCalled();
    expect(setViewport).toHaveBeenCalledTimes(1);

    await s.releaseOwner('window-2');
    expect(unwatch.mock.calls).toEqual([[second.id, { keepSurfaces: true }], [conv.id, { keepSurfaces: true }]]);
  });

  it('browser.unwatch (§5.10): one window letting go of a session\'s browser keeps another window\'s screencast and its surfaces\' sizes', async () => {
    const { personal } = await onboard();
    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: personal.id });
    const size = { width: 1000, height: 700, zoom: 1, dpr: 2 };
    const unwatch = vi.spyOn(s.agentBrowser, 'unwatch');
    const setViewport = vi.spyOn(s.agentBrowser, 'setViewport');
    const other = s.handlersFor('window-2');
    // The main window and a session window both show it for a moment (the session moving between them).
    await api.browser.setViewport(conv.id, 'surface-main', size);
    await api.browser.watch(conv.id);
    await other.browser.setViewport(conv.id, 'surface-popout', { ...size, width: 1200 });
    await other.browser.watch(conv.id);
    setViewport.mockClear();

    await api.browser.unwatch(conv.id);
    expect(unwatch).not.toHaveBeenCalled();                                   // window-2's Viewer runs on
    expect(setViewport.mock.calls).toEqual([[conv.id, 'surface-main', null]]);   // only the caller's own surface goes
    await api.browser.unwatch(conv.id);                                       // again: nothing of its own is left
    expect(unwatch).not.toHaveBeenCalled();
    expect(setViewport).toHaveBeenCalledTimes(1);

    // The last window to let go stops it, and a surface of a window whose watch has not arrived yet keeps its size.
    await api.browser.setViewport(conv.id, 'surface-main', size);
    setViewport.mockClear();
    await other.browser.unwatch(conv.id);
    expect(setViewport.mock.calls).toEqual([[conv.id, 'surface-popout', null]]);
    expect(unwatch.mock.calls).toEqual([[conv.id, { keepSurfaces: true }]]);
    // A window that never watched has nothing to stop, and never stops another's.
    await api.browser.watch(conv.id);
    unwatch.mockClear();
    await s.handlersFor('window-3').browser.unwatch(conv.id);
    expect(unwatch).not.toHaveBeenCalled();
    await expect(api.browser.unwatch(42 as unknown as string)).resolves.toBeUndefined();   // never guarded, never thrown
    expect(unwatch).not.toHaveBeenCalled();
  });

  it('browser.removeProfile: a Chrome still on the folder refuses the delete and leaves sessions, settings and the folder alone', async () => {
    const { personal } = await onboard();
    const project = await api.projects.add(repo);
    const harbor = await api.browser.createProfile({ name: 'Harbor tools' });
    const conv = await api.conversations.create(project.id, { accountId: personal.id });
    await api.conversations.setBrowserProfile(conv.id, harbor.id);
    await api.app.updateSettings({ defaultBrowserProfileId: harbor.id });
    const dir = s.browserProfiles.dirFor(harbor.id);
    // A Chrome running on this Mac holds the folder (TF 5.14): this test process stands in for it.
    fs.symlinkSync(`${os.hostname()}-${process.pid}`, path.join(dir, 'SingletonLock'));

    const beginRemove = vi.spyOn(s.agentBrowser, 'beginRemove');
    const endRemove = vi.spyOn(s.agentBrowser, 'endRemove');
    const setBrowserProfile = vi.spyOn(s.sessions, 'setBrowserProfile');
    const remove = vi.spyOn(s.browserProfiles, 'remove');
    await expect(api.browser.removeProfile(harbor.id)).rejects.toThrow('Quit the Chrome that has “Harbor tools” open, then delete the profile.');
    expect(beginRemove).toHaveBeenCalledWith(harbor.id);
    expect(endRemove).toHaveBeenCalledWith(harbor.id);   // the profile works again
    expect(setBrowserProfile).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(s.store.getConversation(conv.id)?.browserProfileId).toBe(harbor.id);
    expect(s.settings().defaultBrowserProfileId).toBe(harbor.id);
    expect((await api.browser.profiles()).map((p) => p.id)).toEqual([harbor.id]);
    expect(fs.existsSync(dir)).toBe(true);

    fs.rmSync(path.join(dir, 'SingletonLock'));
    await api.browser.removeProfile(harbor.id);
    expect(s.store.getConversation(conv.id)?.browserProfileId).toBeUndefined();
    expect(fs.existsSync(dir)).toBe(false);
  });

  it("projects.remove and conversations.remove close a session's agent browser tabs once its process has stopped", async () => {
    const { personal } = await onboard();
    const project = await api.projects.add(repo);
    const kept = await api.conversations.create(project.id, { accountId: personal.id });
    const removed = await api.conversations.create(project.id, { accountId: personal.id });
    const archived = await api.conversations.create(project.id, { accountId: personal.id });
    await api.conversations.archive(archived.id);
    const stop = vi.spyOn(s.sessions, 'stop');
    const sessionRemove = vi.spyOn(s.sessions, 'remove');
    const release = vi.spyOn(s.agentBrowser, 'releaseConversation');
    const orderOf = (spy: { mock: { calls: unknown[][]; invocationCallOrder: number[] } }, id: string) => {
      const i = spy.mock.calls.findIndex((c) => c[0] === id);
      expect(i, id).toBeGreaterThanOrEqual(0);
      return spy.mock.invocationCallOrder[i]!;
    };

    await api.conversations.remove(removed.id);
    expect(orderOf(sessionRemove, removed.id)).toBeLessThan(orderOf(release, removed.id));

    await api.projects.remove(project.id);
    for (const id of [kept.id, archived.id]) expect(orderOf(stop, id)).toBeLessThan(orderOf(release, id));
    expect(release.mock.calls.map((c) => c[0]).sort()).toEqual([removed.id, kept.id, archived.id].sort());
  });

  it('git + files: cwd-guarded; commit logs activity; watch refs are per window and released with it', async () => {
    const project = await api.projects.add(repo);
    await expect(api.git.status('/')).rejects.toThrow(/Not a MuxCode project/);
    await expect(api.files.read(path.dirname(repo), 'harbor/README.md')).rejects.toThrow(/Not a MuxCode project/);

    gitFx.write(repo, 'src/new.ts', 'export const n = 2;\n');
    const status = await api.git.status(project.path);
    expect(status).toMatchObject({ isRepo: true, branch: 'main' });
    expect(status.files.map((f) => f.path)).toEqual(['src/new.ts']);
    expect((await api.git.branches(project.path)).local).toEqual(['main']);
    expect((await api.git.diff(project.path, 'src/new.ts')).patch).toContain('+export const n = 2;');
    expect((await api.files.list(project.path)).map((f) => f.name)).toEqual(['src', 'README.md']);
    expect((await api.files.search(project.path, 'new')).map((f) => f.path)).toEqual(['src/new.ts']);
    expect((await api.files.read(project.path, 'README.md')).content).toBe('# Harbor\n');

    const result = await api.git.commit(project.path, 'Add n');
    expect(result.ok).toBe(true);
    expect((await api.activity.list()).find((e) => e.kind === 'committed')).toMatchObject({ text: 'Committed 1 file on main', projectId: project.id });

    const watched: string[] = [];
    const unwatched: string[] = [];
    const git = s.git as unknown as { watch(c: string): void; unwatch(c: string): void };
    const realWatch = git.watch.bind(git);
    const realUnwatch = git.unwatch.bind(git);
    git.watch = (c) => { watched.push(c); realWatch(c); };
    git.unwatch = (c) => { unwatched.push(c); realUnwatch(c); };
    const other = s.handlersFor('window-2');
    await api.git.watch(project.path);
    await api.git.watch(project.path);
    await other.git.watch(project.path);
    await other.git.unwatch(project.path);
    await other.git.unwatch(project.path);                               // below its own refs: ignored
    expect(unwatched).toHaveLength(1);
    await s.releaseOwner('window-1');
    expect(watched).toHaveLength(3);
    expect(unwatched).toHaveLength(3);
    await s.releaseOwner('window-1');                                    // idempotent
    expect(unwatched).toHaveLength(3);
  });

  it('conversations.watchAgents: refs are per window, never dropped below its own, and released with it', async () => {
    const { personal } = await onboard();
    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: personal.id });
    await expect(api.conversations.watchAgents('conv-nope')).rejects.toThrow(/Unknown session/);
    const other = s.handlersFor('window-2');
    expect(await api.conversations.watchAgents(conv.id)).toEqual([]);   // no transcript yet, so no agents
    await api.conversations.watchAgents(conv.id);
    await other.conversations.watchAgents(conv.id);
    expect(s.agentActivity.refs(conv.id)).toBe(3);
    await other.conversations.unwatchAgents(conv.id);
    await other.conversations.unwatchAgents(conv.id);                        // below its own refs: ignored
    await other.conversations.unwatchAgents(42 as unknown as string);        // never guarded, never thrown
    expect(s.agentActivity.refs(conv.id)).toBe(2);
    await s.releaseOwner('window-1');
    expect(s.agentActivity.refs(conv.id)).toBe(0);
    await s.releaseOwner('window-1');                                        // idempotent
    expect(s.agentActivity.refs(conv.id)).toBe(0);
  });

  it('terminal: a window\'s terminals close when it is released; archive closes a session\'s terminals', async () => {
    const { personal } = await onboard();
    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: personal.id });
    const { terminalId } = await api.terminal.open(conv.id, { cols: 100, rows: 30, kind: 'shell' });
    await api.terminal.write(terminalId, 'echo muxcode-terminal-ok\n');
    await waitFor(() => events.some((e) => e.type === 'terminal.data' && e.terminalId === terminalId && e.data.includes('muxcode-terminal-ok')), 'shell output');
    await api.terminal.resize(terminalId, 120, 40);
    expect(pty.calls[0]!.env.MUXCODE_SESSION_ID).toBe(conv.id);

    await s.releaseOwner('window-1');
    await waitFor(() => events.some((e) => e.type === 'terminal.exit' && e.terminalId === terminalId), 'terminal exit on release');

    const again = s.handlersFor('window-1');
    const second = await again.terminal.open(conv.id, { cols: 80, rows: 24 });
    await again.conversations.archive(conv.id);
    await waitFor(() => events.some((e) => e.type === 'terminal.exit' && e.terminalId === second.terminalId), 'terminal exit on archive');
  });

  it("terminal.open with a typed-in command's limitTaskId hands that command to the terminal for the summary, until the terminal exits (§5.8 summaries)", async () => {
    const { personal } = await onboard();
    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: personal.id });
    const noted = vi.spyOn(s.sessions, 'noteLimitHandoff');
    const ended = vi.spyOn(s.sessions, 'endLimitHandoffs');
    const handed = await api.terminal.open(conv.id, { cols: 80, rows: 24, kind: 'shell', initialInput: 'npm run dev', limitTaskId: 'bdevsrv01' });
    expect(noted.mock.calls).toEqual([[conv.id, 'bdevsrv01', handed.terminalId]]);
    // A plain shell, or a task id with nothing typed in for it, is no hand-off.
    const plain = await api.terminal.open(conv.id, { cols: 80, rows: 24, kind: 'shell', limitTaskId: 'bdevsrv01' });
    const typed = await api.terminal.open(conv.id, { cols: 80, rows: 24, kind: 'shell', initialInput: 'npm run dev' });
    expect(noted).toHaveBeenCalledTimes(1);
    // Its tab closed: the terminal has gone, and so has the hand-off.
    expect(ended).not.toHaveBeenCalledWith(handed.terminalId);
    await api.terminal.close(handed.terminalId);
    await waitFor(() => ended.mock.calls.some(([id]) => id === handed.terminalId), 'the hand-off ended with its terminal');
    for (const t of [plain, typed]) await api.terminal.close(t.terminalId);
  });

  it('git.removeWorktree: refuses ignored files before anything stops, lists them, then closes the terminals and removes with force', async () => {
    const { personal } = await onboard();
    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: personal.id, worktree: { branch: 'session/cleanup' } });
    const wt = conv.worktree!;
    fs.appendFileSync(path.join(repo, '.git', 'info', 'exclude'), 'dist/\n');   // shared by every worktree of the repo
    fs.mkdirSync(path.join(wt.path, 'dist'));
    fs.writeFileSync(path.join(wt.path, 'dist', 'bundle.js'), 'built\n');
    const { terminalId } = await api.terminal.open(conv.id, { cols: 80, rows: 24, kind: 'shell' });

    await expect(api.git.removeWorktree(conv.id)).rejects.toThrow(/ignored entry \(dist\/\)/);
    expect(events.some((e) => e.type === 'terminal.exit' && e.terminalId === terminalId)).toBe(false);   // nothing was stopped
    expect(fs.existsSync(path.join(wt.path, 'dist', 'bundle.js'))).toBe(true);
    expect(await api.git.previewRemoveWorktree(conv.id)).toEqual({ path: wt.path, branch: 'session/cleanup', changedFiles: [], ignoredFiles: ['dist/'], ignoredTruncated: false });

    const reviewed = await api.git.previewRemoveWorktree(conv.id);
    await expect(api.git.removeWorktree(conv.id, { force: true })).rejects.toThrow(/lists you reviewed/);   // force needs what the user saw
    expect(events.some((e) => e.type === 'terminal.exit' && e.terminalId === terminalId)).toBe(false);
    await api.git.removeWorktree(conv.id, { force: true, expected: reviewed });
    await waitFor(() => events.some((e) => e.type === 'terminal.exit' && e.terminalId === terminalId), 'the worktree shell closes');
    expect(fs.existsSync(wt.path)).toBe(false);
    expect((await api.projects.sessions(project.id)).conversations.find((c) => c.id === conv.id)).toMatchObject({ cwd: project.path });
    await expect(api.git.previewRemoveWorktree(conv.id)).rejects.toThrow(/no worktree/);
  });

  it('git.removeWorktree with force: a file written after the reviewed preview refuses the removal before anything stops', async () => {
    const { personal } = await onboard();
    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: personal.id, worktree: { branch: 'session/agent-edits' } });
    const wt = conv.worktree!;
    fs.writeFileSync(path.join(wt.path, 'README.md'), '# Harbor, edited by the agent\n');
    fs.writeFileSync(path.join(wt.path, 'notes.md'), 'draft\n');
    const { terminalId } = await api.terminal.open(conv.id, { cols: 80, rows: 24, kind: 'shell' });
    const reviewed = await api.git.previewRemoveWorktree(conv.id);
    expect(reviewed.changedFiles.sort()).toEqual(['README.md', 'notes.md']);

    // While the dialog was open, the agent (or a shell) wrote more: the confirmation did not cover it.
    fs.mkdirSync(path.join(wt.path, 'src'), { recursive: true });
    fs.writeFileSync(path.join(wt.path, 'src', 'late.ts'), 'export const late = 1;\n');
    await expect(api.git.removeWorktree(conv.id, { force: true, expected: reviewed })).rejects.toThrow(/changed since you reviewed it \(src\/late\.ts\)/);
    await expect(api.git.removeWorktree(conv.id, { force: true, expected: { changedFiles: 'README.md', ignoredFiles: [] } as never })).rejects.toThrow(/lists you reviewed/);
    await new Promise((r) => setTimeout(r, 100));
    expect(events.some((e) => e.type === 'terminal.exit' && e.terminalId === terminalId)).toBe(false);   // nothing was stopped
    expect(fs.readFileSync(path.join(wt.path, 'src', 'late.ts'), 'utf8')).toBe('export const late = 1;\n');
    expect((await api.projects.sessions(project.id)).conversations.find((c) => c.id === conv.id)?.worktree?.path).toBe(wt.path);

    // A file the user reviewed that is gone by now is fine: nothing outside the reviewed lists is deleted.
    fs.rmSync(path.join(wt.path, 'notes.md'));
    fs.rmSync(path.join(wt.path, 'src', 'late.ts'));
    await api.git.removeWorktree(conv.id, { force: true, expected: reviewed });
    expect(fs.existsSync(wt.path)).toBe(false);
  });

  it('SessionManager.removeWorktree checks again after the chat process stopped (it may write while stopping)', async () => {
    const { personal } = await onboard();
    const project = await api.projects.add(repo);
    const conv = await api.conversations.create(project.id, { accountId: personal.id, worktree: { branch: 'session/stopping' } });
    const wt = conv.worktree!;
    fs.writeFileSync(path.join(wt.path, 'notes.md'), 'draft\n');
    const reviewed = await api.git.previewRemoveWorktree(conv.id);
    await api.conversations.send(conv.id, 'Plan the berth editor');
    await waitFor(() => lastState(conv.id)?.phase === 'idle' && events.some((e) => e.type === 'session.items' && e.conversationId === conv.id
      && e.items.some((i) => i.kind === 'turn_result')), 'the first turn');
    const sm = s.sessions as unknown as { stopProcess: (...a: unknown[]) => Promise<void> };
    const realStop = sm.stopProcess.bind(s.sessions);
    vi.spyOn(sm, 'stopProcess').mockImplementation(async (...a: unknown[]) => {
      await realStop(...a);
      fs.writeFileSync(path.join(wt.path, 'written-on-exit.md'), 'late\n');   // e.g. a hook or tool that finished on the way out
    });
    await expect(s.sessions.removeWorktree(conv.id, { force: true, expected: reviewed })).rejects.toThrow(/written-on-exit\.md/);
    expect(fs.existsSync(path.join(wt.path, 'written-on-exit.md'))).toBe(true);
  });

  it('dispose runs the quit sequence and flushes every store', async () => {
    const { personal } = await onboard();
    const project = await api.projects.add(repo);
    await api.conversations.create(project.id, { accountId: personal.id, title: 'Carer home layout pass' });
    await s.dispose();
    await s.dispose();                                                   // idempotent
    for (const f of ['settings.json', 'accounts.json', 'projects.json', 'conversations.json', 'activity.json']) {
      expect(fs.existsSync(path.join(userData, f)), f).toBe(true);
    }
    expect(JSON.parse(fs.readFileSync(path.join(userData, 'conversations.json'), 'utf8')).conversations[0].title).toBe('Carer home layout pass');
    await expect(api.conversations.create(project.id, { accountId: personal.id })).rejects.toThrow();
  });

  it('dispose ends a usage probe still running (one that came due while the windows were being asked): no CLI outlives the quit', async () => {
    // A graph whose CLI never answers get_usage: the usage probe hangs (its own timeout is 20 s), onboarding's probes (no get_usage) do not.
    const data = path.join(outside, 'userData-probe-at-quit');
    fs.mkdirSync(path.join(data, 'probe'), { recursive: true });
    const x = await createServices({
      home: h.home, userData: data, user: USER, electron: electron(), keychain,
      baseEnv: { ...fakeClaudeEnv(h.home, { extra: { FAKE_CLAUDE_LOG: logFile, FAKE_CLAUDE_HANG: 'get_usage' } }), SHELL: '/bin/sh' },
      resolveBinary: async () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.273', source: 'env' }),
      gitBinaryDeps: { developerToolsInstalled: async () => true },
      probeDir: path.join(data, 'probe'), loginDir: path.join(data, 'login'), gitWatch: () => () => {}, ptySpawn: pty.spawn, storeDebounceMs: 5,
    });
    try {
      const xa = x.handlersFor('window-1');
      const scan = await xa.setup.scan();
      const def = scan.candidates.find((c) => c.configDir === null)!;
      const [personal] = await xa.setup.importCandidates([{ key: def.key, alias: def.proposedAlias }]);
      const before = readInvocationLog(logFile).length;
      const refreshed = xa.usage.refresh(personal!.id);
      const probe = await waitFor(() => readInvocationLog(logFile).slice(before).find((l) => JSON.stringify(l.argv) === JSON.stringify(probeArgs())),
        'the usage probe to start');
      await new Promise((r) => setTimeout(r, 300));             // initialize answered; get_usage hangs
      expect(alive(probe.pid)).toBe(true);
      const t0 = Date.now();
      await x.dispose();
      expect(alive(probe.pid)).toBe(false);                      // gone before dispose resolved, not 20 s later
      expect(Date.now() - t0).toBeLessThan(8_000);
      await refreshed;
    } finally {
      await x.dispose();
    }
  });
});

describe('createServices', () => {
  it('surfaces a missing claude binary and a git stub without developer tools as startup notices', async () => {
    const home = makeTempHome({ prefix: 'muxcode-handlers-notice-' });
    const data = makeTempDir('muxcode-handlers-notice-data-');
    try {
      const x = await createServices({
        home: home.home, userData: data, user: USER, electron: electron(), keychain,
        baseEnv: { PATH: '/usr/bin:/bin', HOME: home.home },
        resolveBinary: async () => ({ path: '', version: null, source: 'bundled', warning: 'The bundled claude binary is missing and no system install was found.' }),
        gitBinaryDeps: {
          isExecutable: (p) => p === '/usr/bin/git', realpath: (p) => p, developerToolsInstalled: async () => false,
        },
        probeDir: path.join(data, 'probe'), loginDir: path.join(data, 'login'), gitWatch: () => () => {},
      });
      try {
        expect(x.gitBinary).toBe('/usr/bin/git');
        expect(x.startupNotices().map((n) => n.level)).toEqual(['error', 'warn']);
        expect(x.startupNotices()[0]!.message).toMatch(/bundled claude binary is missing/);
        expect(x.startupNotices()[1]!.message).toMatch(/xcode-select --install/);
      } finally {
        await x.dispose();
      }
    } finally {
      home.cleanup();
      fs.rmSync(data, { recursive: true, force: true });
    }
  });

  it('retries a login-shell capture that fell back and uses the retried env for later spawns', async () => {
    const home = makeTempHome({ prefix: 'muxcode-handlers-env-' });
    const data = makeTempDir('muxcode-handlers-env-data-');
    const captures: (number | undefined)[] = [];
    let release!: () => void;
    const retried = new Promise<void>((r) => { release = r; });
    try {
      const x = await createServices({
        home: home.home, userData: data, user: USER, electron: electron(), keychain,
        captureShellEnv: async ({ timeoutMs }): Promise<ShellEnvCaptureResult> => {
          captures.push(timeoutMs);
          if (captures.length === 1) return { env: { PATH: '/usr/bin:/bin' }, source: 'fallback', error: 'timed out', durationMs: 5000 };
          await retried;
          return { env: { PATH: '/opt/homebrew/bin:/usr/bin:/bin', MUXCODE_TEST_MARK: 'login-shell' }, source: 'shell', durationMs: 7000 };
        },
        resolveBinary: async () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.273', source: 'env' }),
        gitBinary: '/usr/bin/git',
        probeDir: path.join(data, 'probe'), loginDir: path.join(data, 'login'), gitWatch: () => () => {},
      });
      try {
        expect(captures).toEqual([undefined, 20_000]);
        expect(x.baseEnv().MUXCODE_TEST_MARK).toBeUndefined();
        release();
        await waitFor(() => x.baseEnv().MUXCODE_TEST_MARK === 'login-shell', 'the retried env');
      } finally {
        await x.dispose();
      }
    } finally {
      home.cleanup();
      fs.rmSync(data, { recursive: true, force: true });
    }
  });

  it('tags the sessions of routine runs from before Conversation.routineId at startup (run records, activity, titles), without reordering them (§5.17)', async () => {
    const home = makeTempHome({ prefix: 'muxcode-handlers-backfill-' });
    const data = makeTempDir('muxcode-handlers-backfill-data-');
    const harbor = path.join(data, 'Projects', 'harbor');
    fs.mkdirSync(harbor, { recursive: true });
    const record = (id: string, updatedAt: number, o: Record<string, unknown> = {}) => ({
      id, projectId: 'proj-harbor', cwd: harbor, title: 'Morning PR summary · Sep 16', createdAt: updatedAt, updatedAt, permissionMode: 'default',
      segments: [], origin: 'app', ...o,
    });
    const write = (file: string, value: unknown) => fs.writeFileSync(path.join(data, file), JSON.stringify(value));
    write('projects.json', { version: 1, projects: [{ id: 'proj-harbor', path: harbor, name: 'harbor', addedAt: 1_000 }] });
    write('conversations.json', { version: 1, conversations: [
      record('conv-run', 2_000), record('conv-failed', 3_000), record('conv-mine', 4_000, { title: 'Berth planner' }),
      record('conv-other', 5_000, { routineId: 'routine-triage' }),
      // Older than the 20 kept run records: found by the activity log (a deleted routine's) and by the run's title.
      record('conv-deleted', 1_500, { title: 'Nightly deps check · Sep 1', titleSource: 'user' }),
      record('conv-titled', 1_800, { title: 'Morning PR summary · Sep 2', titleSource: 'user' }),
    ] });
    write('activity.json', { version: 1, entries: [
      { id: 'act-1', ts: 1_500, kind: 'routine_ran', text: 'Ran routine “Nightly deps check” in harbor', projectId: 'proj-harbor',
        conversationId: 'conv-deleted', accountId: 'acc-work' },
    ] });
    const run = (id: string, o: Record<string, unknown>) => ({ id, at: 2_000, trigger: 'schedule', status: 'started', ...o });
    write('routines.json', { version: 1, routines: [{
      id: 'routine-pr-summary', name: 'Morning PR summary', prompt: 'Summarise the pull requests opened since yesterday.', projectId: 'proj-harbor',
      accountId: 'acc-work', schedule: { kind: 'manual' }, permissionMode: 'default', enabled: true, createdAt: 1_000, updatedAt: 1_000,
      runs: [
        run('run-3', { conversationId: 'conv-other' }),   // tagged with another routine already: left alone
        run('run-2', { status: 'failed', reason: 'The account is limited', conversationId: 'conv-failed' }),
        run('run-1', { conversationId: 'conv-run' }),
      ],
    }] });
    const start = () => createServices({
      home: home.home, userData: data, user: USER, electron: electron(), keychain,
      baseEnv: { PATH: '/usr/bin:/bin', HOME: home.home },
      resolveBinary: async () => ({ path: FAKE_CLAUDE_BIN, version: '2.1.273', source: 'env' }),
      gitBinary: '/usr/bin/git',
      probeDir: path.join(data, 'probe'), loginDir: path.join(data, 'login'), gitWatch: () => () => {}, storeDebounceMs: 5,
    });
    try {
      const x = await start();
      try {
        expect(x.store.getConversation('conv-run')).toMatchObject({ routineId: 'routine-pr-summary', updatedAt: 2_000 });
        expect(x.store.getConversation('conv-failed')).toMatchObject({ routineId: 'routine-pr-summary', updatedAt: 3_000 });
        expect(x.store.getConversation('conv-other')?.routineId).toBe('routine-triage');
        expect(x.store.getConversation('conv-mine')).not.toHaveProperty('routineId');
        expect(x.store.getConversation('conv-deleted')).toMatchObject({ routineId: 'removed:Nightly deps check', updatedAt: 1_500 });
        expect(x.store.getConversation('conv-titled')).toMatchObject({ routineId: 'routine-pr-summary', updatedAt: 1_800 });
        expect(x.store.listAllConversations().map((c) => c.id)).toEqual(['conv-other', 'conv-mine', 'conv-failed', 'conv-run', 'conv-titled', 'conv-deleted']);
      } finally {
        await x.dispose();
      }
      const saved = JSON.parse(fs.readFileSync(path.join(data, 'conversations.json'), 'utf8')) as { conversations: { id: string; routineId?: string }[] };
      expect(Object.fromEntries(saved.conversations.map((c) => [c.id, c.routineId ?? null]))).toEqual({
        'conv-run': 'routine-pr-summary', 'conv-failed': 'routine-pr-summary', 'conv-mine': null, 'conv-other': 'routine-triage',
        'conv-deleted': 'removed:Nightly deps check', 'conv-titled': 'routine-pr-summary',
      });
      const again = await start();   // the next start finds nothing left to tag
      try {
        expect(again.store.getConversation('conv-run')?.routineId).toBe('routine-pr-summary');
        expect(again.store.getConversation('conv-mine')).not.toHaveProperty('routineId');
      } finally {
        await again.dispose();
      }
    } finally {
      home.cleanup();
      fs.rmSync(data, { recursive: true, force: true });
    }
  });
});
