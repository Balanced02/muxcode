// Test harness for SessionManager against the fake CLI (ARCHITECTURE §0 rule 8, §7): a temp HOME with two profiles
// (default = personal Max, ~/.claude-work = Team "Acme Ltd"), a temp git repository as the project, app stores in a temp userData.
// Nothing here touches a real profile, the real claude binary or the global git config.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ChatItem } from '@shared/chat';
import type { MuxEvent } from '@shared/ipc';
import type { Account, AppSettings, BinaryInfo, LiveSessionState, Project } from '@shared/models';
import { ActivityLog, type ActivityFile } from '../../../src/main/activity/ActivityLog';
import { GitService } from '../../../src/main/git/GitService';
import { ConversationStore } from '../../../src/main/sessions/ConversationStore';
import { SessionManager, type SessionManagerOptions } from '../../../src/main/sessions/SessionManager';
import { regenerateWithClaude } from '../../../src/main/sessions/handoff';
import { createNotificationService, type NotificationService, type ShownNotification } from '../../../src/main/sessions/notifier';
import { TranscriptIndex } from '../../../src/main/sessions/TranscriptIndex';
import { defaultSettings } from '../../../src/main/settings';
import { JsonStore } from '../../../src/main/store/jsonStore';
import { UsageMonitor } from '../../../src/main/usage/UsageMonitor';
import {
  addProfile, FAKE_CLAUDE_BIN, fakeClaudeEnv, makeTempHome, makeUsage, readInvocationLog, writeDefaultProfile, type InvocationLogLine,
  type ProfileInfo, type TempHome,
} from '../../fixtures/home.mjs';
import { makeGitFixture, type GitFixture } from '../../unit/main/git/gitFixture';

/**
 * Env a developer shell could leak into the app: every one of these must be dropped from the child env. The Grok, xAI and Grove keys
 * (TF 10.2) are dropped for a Claude child too, so the goldens' envKeys stay what they were before Grok (ARCHITECTURE §0 rule 3).
 */
export const LEAK_BAIT: Record<string, string> = {
  CLAUDECODE: '1', CLAUDE_CODE_ENTRYPOINT: 'cli', CLAUDE_CODE_SESSION_ID: 'parent-session', ANTHROPIC_API_KEY: 'fake-not-a-key',
  CLAUDE_CONFIG_DIR: '/Users/alex/.claude-other', CLAUDE_CODE_RETRY_WATCHDOG: '1', AI_AGENT: 'claude', NODE_OPTIONS: '--max-old-space-size=4096', DEBUG: '1',
  XAI_API_KEY: 'fake-not-a-key', GROK_AUTH: '/Users/alex/fake-auth.json', GROK_HOME: '/Users/alex/.grok-other', GROK_LEADER_SOCKET: '/Users/alex/fake.sock',
  GROK_CONFIG: '{"models":{"default":"fake"}}', GROVE_AUTH_TOKEN: 'fake-not-a-token', CODEX_HOME: '/Users/alex/.codex-other',
};

export interface Harness {
  h: TempHome;
  home: string;
  userData: string;
  logFile: string;
  repo: string;
  gitFx: GitFixture;
  defaultProfile: ProfileInfo;
  workProfile: ProfileInfo;
  personal: Account;
  work: Account;
  accounts: Account[];
  settings: AppSettings;
  /** The binary the next spawns use (default: the fake CLI; adversarial tests swap in scripted-claude.mjs) and where it came from
   *  (BinaryInfo.source; default 'env', as MUXCODE_CLAUDE_BIN gives it). */
  binary: { path: string; source?: BinaryInfo['source'] };
  /** Extra env for the next spawns (FAKE_CLAUDE_* switches). */
  extraEnv: Record<string, string>;
  /** Added to Date.now() for the manager and the usage monitor (the fake CLI keeps the real clock). */
  clock: { offsetMs: number };
  /** Replaces regenerateWithClaude for the next regenerateHandoffSummary calls (default: the real one-shot turn on the fake CLI). */
  regenerate?: typeof regenerateWithClaude;
  /** The manager's projectCommands (the "/" list without a running process); default: none known (undefined). */
  projectCommands?: SessionManagerOptions['projectCommands'];
  /** The manager's tool-result image sink (screenshots); default: none, so items keep no images. */
  toolImages?: SessionManagerOptions['toolImages'];
  forgetToolImages?: SessionManagerOptions['forgetToolImages'];
  /** The manager's agent browser host (§5.19); default: none, so no session gets browser tools. */
  browser?: SessionManagerOptions['browser'];
  /** The manager's computer control host (§5.21); default: none, so no session declares muxcode-computer. */
  computer?: SessionManagerOptions['computer'];
  /** The manager's crash registry (§5.4); default: none, so no spawn is recorded and no refusal reaps. Read at each use. */
  cliRegistry?: SessionManagerOptions['cliRegistry'];
  /**
   * The grok the manager's Grok sessions run (§5.8 Grok sessions); default: none (a Mac whose grok resolve failed), so every Grok path
   * refuses with GROK_SESSIONS_UNAVAILABLE and no test reaches a grok it did not choose. Grok tests set it to fake-grok explicitly.
   * Read at each start.
   */
  grokBinary?: BinaryInfo;
  /**
   * The copilot the manager's Copilot sessions run; default: none (a Mac whose copilot resolve failed), so every Copilot path
   * refuses with COPILOT_SESSIONS_UNAVAILABLE and no test reaches a copilot it did not choose. Copilot tests set it to fake-copilot.
   * Read at each start.
   */
  copilotBinary?: BinaryInfo;
  /** The codex the manager's Codex sessions run; default none, as `copilotBinary`. Codex tests set it to fake-codex. */
  codexBinary?: BinaryInfo;
  store: ConversationStore;
  activity: ActivityLog;
  usage: UsageMonitor;
  git: GitService;
  index: TranscriptIndex;
  sm: SessionManager;
  project: Project;
  events: MuxEvent[];
  /** Notifications the real service decided to SHOW (§5.8b), not every event raised. */
  notifications: ShownNotification[];
  /** The dock badge text the service last set, and how many times it asked for a bounce. */
  badge: { text: string; bounces: number };
  /** Whether a MuxCode window is focused, as the service sees it. Default false, so an unattended Mac is the default case. */
  focused: { value: boolean };
  /** Simulates an app restart: disposes the manager, flushes and reloads the stores, builds a new manager. */
  restart(): Promise<void>;
  log(): InvocationLogLine[];
  items(conversationId: string): ChatItem[];
  state(conversationId: string): LiveSessionState | undefined;
  waitFor<T>(fn: () => T | undefined | null | false | Promise<T | undefined | null | false>, what: string, timeoutMs?: number): Promise<T>;
  /** Sends and waits for the turn's result plus a settled phase (idle / limited / error by default). */
  sendAndWait(conversationId: string, text: string, done?: (s: LiveSessionState) => boolean): Promise<LiveSessionState>;
  sha(file: string): string;
  cleanup(): Promise<void>;
}

function account(id: string, alias: string, profile: ProfileInfo, kind: Account['kind']): Account {
  const oa = profile.oauthAccount!;
  return {
    id, alias, color: '#D97757', configDir: profile.configDir, origins: [profile.configDir === null ? { kind: 'default' } : { kind: 'discoveredDir' }],
    appOwned: false, kind, status: 'ready', tierWeight: 1, addedAt: 0, monogram: alias === 'claude' ? 'CL' : 'CW',
    identity: {
      email: oa.emailAddress, accountUuid: oa.accountUuid, organizationUuid: oa.organizationUuid, organizationName: oa.organizationName,
      organizationType: oa.organizationType,
    },
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true },
    models: [{ value: 'default' }, { value: 'opus' }, { value: 'sonnet' }, { value: 'haiku' }],
  };
}

export interface HarnessOptions {
  /**
   * The SessionManager's `home` (default: the temp HOME). Only the live Grok suite (tests/live/grokLive.test.ts, MUXCODE_LIVE=1 and
   * MUXCODE_LIVE_GROK=1) sets it, to the real HOME, so that a Grok account with `configDir: null` is the owner's default `~/.grok`. The
   * manager then gets no account at all (the live suite adds its Grok one): a Claude account there would be the real `~/.claude`.
   */
  managerHome?: string;
}

export async function makeHarness(o: HarnessOptions = {}): Promise<Harness> {
  const h = makeTempHome({ prefix: 'muxcode-sessions-' });
  const home = h.home;
  const userData = h.path('userData');
  fs.mkdirSync(userData, { recursive: true });
  const logFile = h.path('fake-claude.log');
  const startedAt = Date.now();
  const defaultProfile = writeDefaultProfile(home, {
    account: { email: 'alex@example.com', orgType: 'claude_max' },
    usage: makeUsage({ fiveHour: 12, sevenDay: 40, now: startedAt }),
  });
  const workProfile = addProfile(home, 'work', {
    account: { email: 'work@example.com', orgType: 'claude_team', orgName: 'Acme Ltd' },
    usage: makeUsage({ fiveHour: 30, sevenDay: 55, subscriptionType: 'team', now: startedAt }),
  });
  const personal = account('acc-personal', 'claude', defaultProfile, 'personal');
  const work = account('acc-work', 'claude-work', workProfile, 'organization');
  const accounts = o.managerHome === undefined ? [personal, work] : [];

  const gitFx = makeGitFixture('muxcode-sessions-git-');
  const repo = gitFx.initRepo('harbor', { 'README.md': '# Harbor\n', 'src/app.ts': 'export const app = 1;\n' });
  const settings: AppSettings = { ...defaultSettings(home, () => false), worktreesRoot: path.join(gitFx.dir, 'worktrees') };
  const extraEnv: Record<string, string> = {};
  const clock = { offsetMs: 0 };
  const now = () => Date.now() + clock.offsetMs;
  const baseEnv = () => ({ ...LEAK_BAIT, ...fakeClaudeEnv(home, { extra: { FAKE_CLAUDE_LOG: logFile, ...extraEnv } }) });

  const git = new GitService({ baseEnv: gitFx.baseEnv, watch: () => () => {} });
  const usage = new UsageMonitor({
    accounts: () => accounts, probe: async () => ({ ok: false, durationMs: 0, error: 'no probes in tests' }), readCached: async () => undefined,
    settings: () => settings, now,
  });
  const index = new TranscriptIndex({ home, accounts: () => accounts });
  const makeActivity = async () => {
    const log = new ActivityLog({ store: new JsonStore<ActivityFile>({ path: path.join(userData, 'activity.json'), defaults: () => ({ version: 1, entries: [] }), debounceMs: 5 }) });
    await log.load();
    return log;
  };
  const makeStore = async () => {
    const store = new ConversationStore({ dir: userData, debounceMs: 5 });
    await store.load();
    return store;
  };

  const events: MuxEvent[] = [];
  // The real notification service, with the Electron side replaced by three recorders: the tests then cover the whole path
  // (SessionManager raises an event → the service decides → this is what the owner would have seen).
  const notifications: ShownNotification[] = [];
  const badge = { text: '', bounces: 0 };
  const focused = { value: false };
  const notifier: NotificationService = createNotificationService({
    settings: () => settings,
    focused: () => focused.value,
    show: (n) => void notifications.push(n),
    badge: (text) => { badge.text = text; },
    bounce: () => { badge.bounces += 1; },
  });
  const harness = {} as Harness;
  const makeManager = (store: ConversationStore, activity: ActivityLog) => {
    const sm = new SessionManager({
      store, accounts: () => accounts, binary: () => ({ path: harness.binary.path, version: '2.1.273', source: harness.binary.source ?? 'env' }), baseEnv, usage, index,
      home: o.managerHome ?? home, copilotSessionsRoot: path.join(userData, 'copilot-sessions'), codexSessionsRoot: path.join(userData, 'codex-sessions'),
      git, activity, settings: () => settings, now, mcpServers: async (a) => (a.configDir === null ? [{ name: 'linear', source: 'user' }] : [{ name: 'github', source: 'user' }]),
      regenerate: (opts) => (harness.regenerate ?? regenerateWithClaude)(opts),
      projectCommands: async (a, cwd) => harness.projectCommands?.(a, cwd),
      toolImages: (image) => harness.toolImages?.(image),
      forgetToolImages: async (paths) => harness.forgetToolImages?.(paths),
      browser: {
        hasProfile: (id) => harness.browser?.hasProfile(id) ?? false,
        tools: () => harness.browser?.tools() ?? [],
        get instructions() { return harness.browser?.instructions ?? ''; },
        get version() { return harness.browser?.version ?? '0.0.0'; },
        call: (c, p, tool, args, ctx) => harness.browser!.call(c, p, tool, args, ctx),
        siteFor: (c, p, tool, args) => harness.browser?.siteFor(c, p, tool, args),
        release: async (c) => harness.browser?.release(c),
      },
      computer: {
        declared: (c) => harness.computer?.declared(c) ?? false,
        tools: () => harness.computer?.tools() ?? [],
        get instructions() { return harness.computer?.instructions ?? ''; },
        get version() { return harness.computer?.version ?? '0.0.0'; },
        call: (ctx, tool, args) => harness.computer!.call(ctx, tool, args),
        release: async (c, why) => harness.computer?.release(c, why),
        turnEnded: (c) => harness.computer?.turnEnded(c),
        permissionModeChanged: (c, mode) => harness.computer?.permissionModeChanged?.(c, mode),
      },
      get cliRegistry() { return harness.cliRegistry; },
      grokBinary: () => harness.grokBinary,
      copilotBinary: () => harness.copilotBinary,
      codexBinary: () => harness.codexBinary,
    });
    sm.on('event', (e: MuxEvent) => events.push(e));
    sm.notifications = notifier;
    return sm;
  };

  const store = await makeStore();
  const activity = await makeActivity();
  const project = await store.addProject(repo);

  Object.assign(harness, {
    h, home, userData, logFile, repo: project.path, gitFx, defaultProfile, workProfile, personal, work, accounts, settings, extraEnv, clock,
    binary: { path: FAKE_CLAUDE_BIN },
    store, activity, usage, git, index, project, events, notifications, badge, focused, sm: makeManager(store, activity),
  });

  harness.restart = async () => {
    await harness.sm.dispose();
    await harness.store.flush();
    await harness.activity.flush();
    harness.events.length = 0;
    harness.store = await makeStore();
    harness.activity = await makeActivity();
    harness.sm = makeManager(harness.store, harness.activity);
  };
  harness.log = () => readInvocationLog(logFile);
  harness.items = (id) => {
    const out: ChatItem[] = [];
    const at = new Map<string, number>();
    for (const e of events) {
      if (e.type !== 'session.items' || e.conversationId !== id) continue;
      if (e.reset) {
        out.length = 0;
        at.clear();
      }
      if (e.removedIds?.length) {
        // Retracted output leaves first (session.items removedIds, like the renderer's sessionStore).
        const kept = out.filter((i) => !e.removedIds!.includes(i.id));
        out.length = 0;
        at.clear();
        for (const i of kept) {
          at.set(i.id, out.length);
          out.push(i);
        }
      }
      for (const item of e.items) {
        const i = at.get(item.id);
        if (i === undefined) {
          at.set(item.id, out.length);
          out.push(item);
        } else out[i] = item;
      }
    }
    return out;
  };
  harness.state = (id) => {
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i]!;
      if (e.type === 'session.state' && e.state.conversationId === id) return e.state;
    }
    return undefined;
  };
  harness.waitFor = async (fn, what, timeoutMs = 10_000) => {
    const start = Date.now();
    for (;;) {
      const v = await fn();
      if (v) return v;
      if (Date.now() - start > timeoutMs) throw new Error(`timed out waiting for ${what}`);
      await new Promise((r) => setTimeout(r, 15));
    }
  };
  harness.sendAndWait = async (id, text, done = (s) => s.phase === 'idle' || s.phase === 'limited' || s.phase === 'error') => {
    const results = () => harness.items(id).filter((i) => i.kind === 'turn_result').length;
    const before = results();
    await harness.sm.send(id, text);
    return harness.waitFor(() => {
      const s = harness.state(id);
      return results() > before && s && done(s) ? s : undefined;
    }, `the turn "${text}"`);
  };
  harness.sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  harness.cleanup = async () => {
    await harness.sm.dispose();
    usage.stop();
    git.dispose();
    await harness.store.flush();
    await harness.activity.flush();
    gitFx.cleanup();
    h.cleanup();
  };
  return harness;
}

/** True while `pid` exists. */
export function alive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}
