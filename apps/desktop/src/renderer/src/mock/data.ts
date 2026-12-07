// Placeholder data for the mock backend (docs/DESIGN.md: projects Harbor / Tempo / Lumen Studio / Nimbus API; accounts claude /
// claude-work / claude-client / claude-ops; @example.com emails; made-up ids and all-zero UUIDs). Browser-only: no node/electron imports.
// `createMockData(t0, scenario)` builds a fresh mutable state; the group mocks (setupMock, sessionMock, gitMock, terminalMock,
// handoffMock) and mockMux.ts read and mutate it through the MockContext (context.ts).

import type {
  Account,
  AccountId,
  AccountUsageState,
  ActivityEntry,
  AppSettings,
  ChromeBrowser,
  BinaryInfo,
  Conversation,
  DiscoveredSession,
  GitFileChange,
  GitInstallInfo,
  LiveSessionState,
  McpServerInfo,
  Project,
  RecentRepo,
  RemoteState,
  Segment,
  UsageSnapshot,
  WorktreeInfo,
} from '@shared/models';
import type { ChatItem } from '@shared/chat';
import type { BrowserProfile, BrowserProfileStatus } from '@shared/browser';
import { ACCOUNT_COLORS } from '@shared/accounts';
import { EFFORT_LEVELS } from '@shared/effort';
import { NOTIFICATION_DEFAULTS } from '@shared/notifications';
import { MOCK_ACCOUNT_IDS, mockCarerHomeItems, mockShortItems } from './mockChat';
import { applyInboxScenario } from './inboxScenario';
import { applyComputerVariant, type ComputerMockData, type ComputerMockVariant } from './computerMock';

export { MOCK_ACCOUNT_IDS };

export const MOCK_HOME = '/Users/alex';
export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const DAY = 24 * HOUR;

/**
 * `?mock=` scenarios (lib/api.ts). `default` is the design state: claude-work limited on "Carer home layout pass". `grok` adds a Grok
 * account (grok-personal, weekly credits) and a resolved grok, as a Mac with grok-native on its PATH (ARCHITECTURE §2e, §5.3b). `release`
 * is a release build, which carries no claude (docs/RELEASING.md): the system install runs, and Settings › Claude Code has no Bundled.
 */
export const MOCK_SCENARIOS = ['default', 'limited', 'near-limit', 'disconnected', 'empty', 'onboarding', 'running', 'plan', 'inbox', 'grok', 'release'] as const;
export type MockScenario = (typeof MOCK_SCENARIOS)[number];
export const isMockScenario = (s: string): s is MockScenario => (MOCK_SCENARIOS as readonly string[]).includes(s);

export const MOCK_PROJECT_IDS = { harbor: 'proj-harbor', tempo: 'proj-tempo', lumen: 'proj-lumen', nimbus: 'proj-nimbus' } as const;
export const MOCK_MAIN_CONVERSATION_ID = 'conv-carer-home';
/** The sample routine (routinesMock) and the session its latest run started: listed on the Routines page's Runs tab, not under Harbor. */
export const MOCK_ROUTINE_ID = 'routine-pr-summary';
export const MOCK_ROUTINE_CONVERSATION_ID = 'conv-routine-pr-summary';
export const MOCK_ROUTINE_PROMPT = 'Summarise the pull requests opened since yesterday morning and flag anything that needs my review.';
/** A routine run's session title, as RoutineService words it (§5.17): "Morning PR summary · Sep 17". */
export const routineRunTitle = (name: string, at: number): string =>
  `${name} · ${new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`;
/** Browsers whose Claude in Chrome extension is signed in to the mock's client account (conv-onboarding-copy). */
export const MOCK_CHROME_BROWSERS: ChromeBrowser[] = [
  { deviceId: 'chrome-client-work', name: 'Chrome · Client work', osPlatform: 'macOS', isLocal: true },
  { deviceId: 'chrome-client-review', name: 'Chrome · Review', osPlatform: 'macOS', isLocal: true },
];
export const MOCK_CHROME_CONVERSATION_ID = 'conv-onboarding-copy';
/** The `grok` scenario's Grok account (an app-created home, ARCHITECTURE §5.6). */
export const MOCK_GROK_ACCOUNT_ID = 'acc-grok-personal';
/** The grok the `grok` scenario resolved (AppInfo.grokBinary, ScanResult.grokBinary; §5.3b): the npm package's grok-native. */
export const MOCK_GROK_BINARY: BinaryInfo = {
  path: '/opt/homebrew/lib/node_modules/@xai-official/grok/bin/grok-native', version: '1.0.77', source: 'system',
  systemPath: '/opt/homebrew/lib/node_modules/@xai-official/grok/bin/grok-native', systemVersion: '1.0.77',
};
/** Grok 1.0.77's signed-in lineup (TF 10.5), as AccountService maps it (grok/probe.ts grokModelsFromState). */
export const MOCK_GROK_MODELS: NonNullable<Account['models']> = [
  { value: 'grok-4.7', displayName: 'Grok 4.7', description: 'The default model', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'], isDefault: true },
  { value: 'grok-4.5', displayName: 'Grok 4.5', description: 'An older model', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'] },
];
/** The models a mock Codex home lists. `ultra` stays out: it is no EffortLevel (TF 13.8). */
export const MOCK_CODEX_MODELS: NonNullable<Account['models']> = [
  { value: 'gpt-5-codex', displayName: 'GPT-5 Codex', description: 'The default model', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh'], isDefault: true },
];
/**
 * The `grok` scenario's Grok session (ARCHITECTURE §2e, DESIGN §6.22): "Reminder copy pass" in Tempo on grok-personal, one Grok segment,
 * a finished Write, and a second Write waiting on its permission card (Grok's deny ends the turn) — and ~/.claude's default mode
 * inherited, so the header's warning shows.
 */
export const MOCK_GROK_CONVERSATION_ID = 'conv-grok-reminders';
/** Its Grok session id: a UUIDv7, the shape MuxCode picks for session/new (grok design D19). */
export const MOCK_GROK_SESSION_ID = '00000000-0000-7000-8000-00000000a001';
/** The Grok slash commands the `grok` scenario's session lists (initialize availableCommands, TF 10.5), refused ones included: clients filter. */
export const MOCK_GROK_SLASH_COMMANDS = [
  { name: 'compact', description: 'Summarise the conversation to free up context' },
  { name: 'init', description: 'Create an AGENTS.md for this project' },
  { name: 'review', description: 'Review the pending changes' },
  { name: 'always-approve', description: 'Approve every tool call without asking', argumentHint: 'on|off' },
  { name: 'login', description: 'Sign in to xAI' },
  { name: 'import-claude', description: "Import Claude Code's settings" },
] as const;
/** Agent browser profiles (§5.19): conv-calendar-import drives "Harbor tools". */
export const MOCK_BROWSER_PROFILE_IDS = { harborTools: 'bprof-harbor-tools', clientPortal: 'bprof-client-portal' } as const;
export const MOCK_BROWSER_CONVERSATION_ID = 'conv-calendar-import';
/** Paired remote devices (remoteMock, docs/REMOTE.md §4.3). Placeholder names, like every other name in here. */
export const MOCK_REMOTE_DEVICE_IDS = { phone: 'dev-alex-iphone', tablet: 'dev-alex-pixel' } as const;
/** REMOTE_DEFAULT_PORT, restated rather than imported so the mock stays free of the crypto package. */
export const MOCK_REMOTE_PORT = 7845;

export interface MockData {
  scenario: MockScenario;
  settings: AppSettings;
  binary: BinaryInfo;
  /** The grok CLI, only in the `grok` scenario; the others are a Mac whose grok resolve failed (no AppInfo.grokBinary: Grok off). */
  grokBinary?: BinaryInfo;
  /** The copilot CLI when a caller set one. Absent means the resolve failed (no AppInfo.copilotBinary). */
  copilotBinary?: BinaryInfo;
  /** The codex CLI when a caller set one. Absent means the resolve failed (no AppInfo.codexBinary). */
  codexBinary?: BinaryInfo;
  git: GitInstallInfo;
  models: NonNullable<Account['models']>;
  /** Imported accounts (accounts.list). */
  accounts: Account[];
  /** Every Claude profile "on this machine" (setup.scan candidates; importCandidates copies from here). */
  machineProfiles: Account[];
  usage: AccountUsageState[];
  projects: Project[];
  conversations: Conversation[];
  items: Map<string, ChatItem[]>;
  discovered: DiscoveredSession[];
  live: Map<string, LiveSessionState>;
  changesByCwd: Map<string, GitFileChange[]>;
  branchByCwd: Map<string, string>;
  activity: ActivityEntry[];
  recentRepos: RecentRepo[];
  /** Running/total background sub-agents & workflows per conversation (backgroundMock); surfaced on SessionSummary. */
  backgroundCounts: Map<string, { running: number; total: number }>;
  /** Agent browser profiles and their Chrome state (browserMock, §5.19). */
  browserProfiles: BrowserProfile[];
  browserStatuses: Map<string, BrowserProfileStatus>;
  /** Remote control as Settings › Remote renders it (remoteMock, docs/REMOTE.md §4): the listener, the attempt and the devices. */
  remote: RemoteState;
  /** Computer control (computerMock, plan §6): the helper and permissions, the standing rules and the activity log. */
  computer: ComputerMockData;
}

export const mcp = (source: McpServerInfo['source'], ...names: string[]): McpServerInfo[] => names.map((name) => ({ name, source }));
export const accountFlags = (o: Partial<Account['flags']> = {}): Account['flags'] => ({
  plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true, ...o,
});
export const usageSnapshot = (
  accountId: AccountId, fiveHour: number, week: number, fiveResets: number | null, weekResets: number, observedAt: number,
): UsageSnapshot => ({
  accountId, source: 'probe', observedAt, extraUsageEnabled: false,
  windows: [
    { key: 'five_hour', label: 'Session', usedPct: fiveHour, resetsAt: fiveResets },   // windowLabel (shared/usage/classify)
    { key: 'seven_day', label: 'Weekly', usedPct: week, resetsAt: weekResets },
  ],
});
/** A model-scoped window (Fable weekly, Opus weekly) next to the account windows (windowLabel in shared/usage/classify). */
export const withModelWindow = (snapshot: UsageSnapshot, window: UsageSnapshot['windows'][number]): UsageSnapshot => ({
  ...snapshot, windows: [...snapshot.windows, window],
});
export const slugOfPath = (path: string) => path.replace(/[^A-Za-z0-9]/g, '-');

export function createMockData(t0: number, scenario: MockScenario = 'default', o: { computer?: ComputerMockVariant } = {}): MockData {
  const HOME = MOCK_HOME;
  const A = MOCK_ACCOUNT_IDS;
  const P = MOCK_PROJECT_IDS;

  const settings: AppSettings = {
    onboardingComplete: true,
    claudeBinary: 'bundled',
    idlePollMinutes: 10,
    warnThresholdPct: 85,
    confirmCrossOrgSwitch: true,
    theme: 'dark',
    uiScale: 1,
    newAccountDirPrefix: `${HOME}/.claude-`,
    defaultPermissionMode: 'default',
    defaultAccountId: A.claude,
    worktreesRoot: `${HOME}/.muxcode/worktrees`,
    reposRoots: [`${HOME}/Projects`],
    rightPanelOpen: true,
    offerShellAliases: true,
    defaultEffort: null,
    // The shipped defaults, so Settings › Notifications shows what a new install looks like (DESIGN §6.16).
    notifications: { ...NOTIFICATION_DEFAULTS },
    // The shipped default: a plain mouse-wheel notch zooms the Agents graph (DESIGN §6.1, Zoom).
    graphMouseWheel: 'zoom',
    // The shipped default: WebFetch monitors show MuxCode's own picture of the page (DESIGN §6.1).
    agentPageSnapshots: true,
  };
  let binary: BinaryInfo = {
    path: '/Applications/MuxCode.app/Contents/Resources/app.asar.unpacked/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude',
    version: '2.1.322',
    source: 'bundled',
    systemPath: `${HOME}/.local/bin/claude`,
    systemVersion: '2.1.284',
    bundled: true,
  };
  const git: GitInstallInfo = { installed: true, version: '2.50.1', userName: 'Alex Example', userEmail: 'alex@example.com' };

  // ---- accounts ----------------------------------------------------------------------------------------------
  // The fake CLI's `initialize` lineup (tests/fixtures/fake-claude.mjs returns the same, with prices): CLI 2.1.321's (TF 5.6) — Opus 5.5
  // on `default` and `opus` (the row 2.1.283 renamed from `opus[1m]`), Fable 5.2 on `fable` (Fable 5.1 until 2.1.321), Sonnet 5.5 on
  // `sonnet`, Haiku 5.5 on `haiku` (Haiku 4.5 until 2.1.312), each row naming the id it runs (`resolvedModel`); 2.1.284 lists
  // `claude-fable-5-1`, and a subscriber seven older rows besides. The Team profile has no Fable here so that a model one account lacks
  // has a screen and tests (the new-session picker's fallback, the handoff's warning); a real Team seat on 2.1.284 lists Fable and the
  // seven older rows like a Max account (TF 5.6). Effort support as initialize reports it: low..max on every row, Haiku 5.5's too.
  const effort = { supportsEffort: true, supportedEffortLevels: [...EFFORT_LEVELS], supportsAdaptiveThinking: true };
  const models: NonNullable<Account['models']> = [
    { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks', ...effort },
    { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', description: 'Opus 5.5 · Best for everyday, complex tasks', ...effort },
    { value: 'fable', resolvedModel: 'claude-fable-5-2', displayName: 'Fable', description: 'Fable 5.2 · Most capable for your hardest and longest-running tasks', ...effort },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet', description: 'Sonnet 5.5 · Efficient for routine tasks', ...effort },
    { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku', description: 'Haiku 5.5 · Fastest for quick answers', ...effort },
  ];
  const teamModels = models.filter((m) => !m.value.includes('fable'));
  const machineProfiles: Account[] = [
    {
      id: A.claude, alias: 'claude', monogram: 'CL', color: ACCOUNT_COLORS[0]!, configDir: null,
      origins: [{ kind: 'default' }], appOwned: false,
      identity: {
        accountUuid: '00000000-0000-4000-8000-00000000a001', organizationUuid: '00000000-0000-4000-8000-00000000b001',
        email: 'alex@example.com', displayName: 'Alex', organizationName: "alex@example.com's Organization",
        organizationType: 'claude_max', organizationRateLimitTier: 'default_claude_max_20x', subscriptionType: 'max',
      },
      planLabel: 'Max 20x', kind: 'personal', status: 'ready', flags: accountFlags(), tierWeight: 1, models,
      mcpServers: mcp('user', 'linear', 'github'),
      // The claude.ai sign-in's end (CLI 2.1.318+, TF 1.6): inside the 10-day warning, so the Accounts row and the switcher show it amber.
      signInEndsAt: t0 + 6 * DAY + 5 * HOUR,
      addedAt: t0 - 30 * DAY, lastCheckedAt: t0 - 4 * MIN,
    },
    {
      id: A.work, alias: 'claude-work', monogram: 'CW', color: ACCOUNT_COLORS[1]!, configDir: `${HOME}/.claude-work`,
      origins: [{ kind: 'shellAlias', aliasName: 'claude-work', file: `${HOME}/.zshrc`, line: 6 }], appOwned: false,
      identity: {
        accountUuid: '00000000-0000-4000-8000-00000000a002', organizationUuid: '00000000-0000-4000-8000-00000000b002',
        email: 'work@example.com', displayName: 'Alex', organizationName: 'Acme Ltd', organizationType: 'claude_team',
        organizationRole: 'user', organizationRateLimitTier: 'default_team', userRateLimitTier: 'default_claude_max_5x',
        seatTier: 'team_tier_1', subscriptionType: 'team',
      },
      planLabel: 'Team · 5x seat', kind: 'organization', status: 'ready', flags: accountFlags({ policyLimits: true }), tierWeight: 1, models: teamModels,
      mcpServers: mcp('user', 'linear', 'github', 'sentry'),
      shellAlias: { name: 'claude-work', file: `${HOME}/.zshrc`, line: 6, installedByApp: false },
      signInEndsAt: t0 + 19 * DAY,   // far enough out to be a plain text-3 line
      addedAt: t0 - 30 * DAY, lastCheckedAt: t0 - 2 * MIN,
    },
    {
      id: A.client, alias: 'claude-client', monogram: 'CC', color: ACCOUNT_COLORS[2]!, configDir: `${HOME}/.claude-client`,
      origins: [{ kind: 'createdByApp' }], appOwned: true,
      identity: {
        accountUuid: '00000000-0000-4000-8000-00000000a003', organizationUuid: '00000000-0000-4000-8000-00000000b003',
        email: 'client@example.com', organizationName: "client@example.com's Organization", organizationType: 'claude_pro', subscriptionType: 'pro',
      },
      planLabel: 'Pro', kind: 'personal', status: 'ready', flags: accountFlags(), tierWeight: 1, models,
      mcpServers: mcp('user', 'figma'),
      shellAlias: { name: 'claude-client', file: `${HOME}/.zshrc`, line: 12, installedByApp: true },
      signInEndsAt: t0 + 29 * DAY,   // signed in a day ago: about 30 days
      addedAt: t0 - 1 * DAY, lastCheckedAt: t0 - 9 * MIN,
    },
    {
      id: A.ops, alias: 'claude-ops', monogram: 'CO', color: ACCOUNT_COLORS[3]!, configDir: `${HOME}/.claude-ops`,
      origins: [{ kind: 'discoveredDir' }], appOwned: false,
      identity: {
        accountUuid: '00000000-0000-4000-8000-00000000a004', organizationUuid: '00000000-0000-4000-8000-00000000b002',
        email: 'ops@example.com', organizationName: 'Acme Ltd', organizationType: 'claude_team', subscriptionType: 'team',
      },
      planLabel: 'Team', kind: 'organization', status: 'needs_signin', statusDetail: 'Signed out', flags: accountFlags({ keychainItem: false }),
      tierWeight: 1, mcpServers: [],
      addedAt: t0 - 12 * DAY, lastCheckedAt: t0 - 3 * HOUR,
    },
  ];
  let accounts: Account[] = machineProfiles.map((a) => structuredClone(a));

  // ---- usage -------------------------------------------------------------------------------------------------
  const observedAt = t0 - 4 * MIN;
  const workBlockResets = t0 + 72 * MIN;
  let usage: AccountUsageState[] = [
    {
      accountId: A.claude, probing: false, nextProbeAt: t0 + 6 * MIN,
      snapshot: withModelWindow(usageSnapshot(A.claude, 12, 40, t0 + 2 * HOUR + 13 * MIN, t0 + 3 * DAY, observedAt),
        { key: 'seven_day_overage_included', label: 'Fable weekly', usedPct: 23, resetsAt: t0 + 3 * DAY }),
    },
    {
      accountId: A.work, snapshot: { ...usageSnapshot(A.work, 100, 64, workBlockResets, t0 + 4 * DAY, observedAt), source: 'live' }, probing: false,
      block: { accountId: A.work, kind: 'five_hour', scope: 'account', resetsAt: workBlockResets, observedAt: t0 - 2 * MIN, message: "You've hit your session limit" },
    },
    { accountId: A.client, snapshot: usageSnapshot(A.client, 3, 18, null, t0 + 5 * DAY, observedAt), probing: false, nextProbeAt: t0 + 6 * MIN },
    { accountId: A.ops, probing: false, lastProbeError: 'Not signed in' },
  ];

  // ---- projects / conversations ------------------------------------------------------------------------------
  let projects: Project[] = [
    { id: P.harbor, path: `${HOME}/Projects/harbor`, name: 'Harbor', addedAt: t0 - 20 * DAY, defaultAccountId: A.work, lastOpenedAt: t0 - 18 * MIN },
    { id: P.tempo, path: `${HOME}/Projects/tempo`, name: 'Tempo', addedAt: t0 - 14 * DAY, defaultAccountId: A.claude, lastOpenedAt: t0 - 2 * HOUR },
    { id: P.lumen, path: `${HOME}/Projects/lumen`, name: 'Lumen Studio', addedAt: t0 - 2 * DAY, defaultAccountId: A.client, lastOpenedAt: t0 - 2 * DAY },
    { id: P.nimbus, path: `${HOME}/Projects/nimbus-api`, name: 'Nimbus API', addedAt: t0 - 40 * DAY, lastOpenedAt: t0 - 5 * DAY },
  ];
  const projectPath = (id: string) => projects.find((p) => p.id === id)!.path;
  const segment = (index: number, accountId: AccountId, cwd: string, startedAt: number, extra: Partial<Segment> = {}): Segment => {
    const sid = `00000000-0000-4000-9000-${String(Math.floor(startedAt / 1000) % 1_000_000_000_000).padStart(12, '0')}`;
    const configDir = accounts.find((a) => a.id === accountId)?.configDir ?? null;
    return {
      id: `seg-${sid.slice(-8)}-${index}`, index, accountId, configDir, claudeSessionId: sid,
      transcriptPath: `${configDir ?? `${HOME}/.claude`}/projects/${slugOfPath(cwd)}/${sid}.jsonl`, startedAt, ...extra,
    };
  };
  const conv = (id: string, projectId: string, title: string, accountId: AccountId, minutesAgo: number, extra: Partial<Conversation> = {}): Conversation => {
    const cwd = extra.worktree?.path ?? projectPath(projectId);
    const createdAt = t0 - (minutesAgo + 30) * MIN;
    return {
      id, projectId, title, cwd, createdAt, updatedAt: t0 - minutesAgo * MIN, model: 'opus', permissionMode: 'acceptEdits', origin: 'app',
      initialAccountId: accountId, segments: [segment(0, accountId, cwd, createdAt)], ...extra,
    };
  };
  const harborPath = projectPath(P.harbor);
  const carerSegments = [
    segment(0, A.claude, harborPath, t0 - 64 * MIN, { endedAt: t0 - 18 * MIN, endReason: 'manual' }),
    segment(1, A.work, harborPath, t0 - 18 * MIN, { handoffMode: 'full_history', firstTurnCacheCreationTokens: 38_120, endedAt: t0 - 2 * MIN, endReason: 'limit_5h' }),
  ];
  carerSegments[1]!.forkedFromSegmentId = carerSegments[0]!.id;
  const availabilityWorktree: WorktreeInfo = {
    path: `${HOME}/.muxcode/worktrees/harbor/session-availability-sync`, branch: 'session/availability-sync', baseBranch: 'main', createdByApp: true,
  };
  let conversations: Conversation[] = [
    conv(MOCK_MAIN_CONVERSATION_ID, P.harbor, 'Carer home layout pass', A.claude, 2, { segments: carerSegments }),
    conv('conv-routine-editor', P.harbor, 'Routine editor work', A.work, 120),
    conv('conv-availability', P.harbor, 'Availability sync fix', A.claude, 6, { worktree: availabilityWorktree, model: 'fable', effort: 'max' }),
    conv('conv-onboarding-copy', P.harbor, 'Onboarding copy pass', A.client, 2 * 24 * 60, { chrome: true }),
    conv('conv-repeat-rules', P.tempo, 'Weekly repeat rules', A.claude, 1, { effort: 'high' }),
    conv('conv-calendar-import', P.tempo, 'Import from calendar', A.claude, 24 * 60, { browserProfileId: MOCK_BROWSER_PROFILE_IDS.harborTools }),
    conv('conv-token-sweep', P.tempo, 'Design tokens sweep', A.work, 60),
    conv('conv-pr-review', P.lumen, 'PR review and merge', A.client, 20),
    conv('conv-expo-sdk', P.lumen, 'Expo SDK bump', A.client, 4 * 24 * 60),
    conv('conv-household-split', P.nimbus, 'Household service split', A.claude, 5 * 24 * 60),
    // The session the sample routine's run started 3 hours ago (routinesMock): tagged with the routine, so it is listed on the Runs tab.
    conv(MOCK_ROUTINE_CONVERSATION_ID, P.harbor, routineRunTitle('Morning PR summary', t0 - 3 * HOUR), A.work, 150, {
      routineId: MOCK_ROUTINE_ID, permissionMode: 'default',
    }),
    // Archived: invisible to summaries, to projects.sessions and to the sidebar, and visible only in Settings › Storage › Archived.
    conv('conv-shift-swap', P.harbor, 'Shift swap rules', A.work, 9 * 24 * 60, { archived: true, archivedAt: t0 - 8 * 24 * 60 * MIN }),
    conv('conv-legacy-import', P.tempo, 'Legacy importer spike', A.claude, 40 * 24 * 60, { archived: true, archivedAt: t0 - 30 * 24 * 60 * MIN }),
  ];
  const items = new Map<string, ChatItem[]>();
  items.set(MOCK_MAIN_CONVERSATION_ID, mockCarerHomeItems(t0));
  items.set(MOCK_ROUTINE_CONVERSATION_ID, mockShortItems(
    t0, MOCK_ROUTINE_PROMPT,
    'Three pull requests opened since yesterday morning. #412 (carer home header) is waiting on your review; #409 and #411 are green and approved.',
    150,
  ));
  for (const c of conversations) {
    if (items.has(c.id)) continue;
    items.set(c.id, mockShortItems(t0, `Let's work on: ${c.title.toLowerCase()}.`, `Done a first pass on ${c.title.toLowerCase()}.`, Math.max(1, Math.round((t0 - c.updatedAt) / MIN))));
  }
  let discovered: DiscoveredSession[] = [
    {
      configDir: null, accountId: A.claude, sessionId: '00000000-0000-4000-9000-0000000d0001',
      transcriptPath: `${HOME}/.claude/projects/${slugOfPath(harborPath)}/00000000-0000-4000-9000-0000000d0001.jsonl`,
      cwd: harborPath, title: 'Shift card spacing audit', firstPrompt: 'Audit spacing in ShiftCard against the theme scale.',
      gitBranch: 'main', lastModified: t0 - 26 * HOUR, sizeBytes: 184_311, entrypoint: 'cli',
    },
  ];

  const live = new Map<string, LiveSessionState>();
  const accountOf = (c: Conversation) => c.segments.at(-1)?.accountId ?? c.initialAccountId ?? A.claude;
  const baseLive = (id: string, extra: Partial<LiveSessionState>): LiveSessionState => {
    const c = conversations.find((x) => x.id === id)!;
    return { conversationId: c.id, phase: 'closed', mode: 'chat', accountId: accountOf(c), model: c.model, permissionMode: c.permissionMode, pendingPermissions: [], ...extra };
  };
  const workMcpLive = mcp('user', 'linear', 'github', 'sentry').map((s) => ({ ...s, status: 'connected' as const }));
  // contextWindow / autoCompactPct: the resolved context-window total and the auto-compaction threshold from get_context_usage (the
  // 1M-context models here) so the composer usage popover renders a context row in `npm run dev`.
  live.set(MOCK_MAIN_CONVERSATION_ID, baseLive(MOCK_MAIN_CONVERSATION_ID, {
    phase: 'limited', contextTokens: 38_400, contextWindow: 1_000_000, autoCompactPct: 92, costUsd: 1.84, limit: usage[1]!.block, mcpServers: workMcpLive,
  }));
  live.set('conv-repeat-rules', baseLive('conv-repeat-rules', { phase: 'running', pid: 48_201, contextTokens: 21_900, contextWindow: 1_000_000, autoCompactPct: 92, effort: { requested: 'high', applied: 'high' } }));
  live.set('conv-availability', baseLive('conv-availability', {
    // Max requested; the organisation caps effort at Extra high (get_settings applied.effort).
    phase: 'requires_action', pid: 48_377, contextTokens: 12_300, contextWindow: 1_000_000, autoCompactPct: 92, effort: { requested: 'max', applied: 'xhigh' },
    pendingPermissions: [{
      requestId: 'perm-1', toolName: 'Bash', displayName: 'Bash', toolUseId: 'toolu_perm_1', title: 'Overwrite the generated migration?',
      input: { command: 'npm run db:generate -- --force', description: 'Regenerate the availability migration' },
      createdAt: t0 - 6 * MIN,   // when main received it (PermissionRequest.createdAt): Mission Control's "waiting 6m"
    }],
  }));
  live.set('conv-token-sweep', baseLive('conv-token-sweep', { phase: 'idle', pid: 48_110 }));
  // Claude in Chrome (TF 5.13): two browsers signed in to the client account, the work profile picked.
  live.set('conv-onboarding-copy', baseLive('conv-onboarding-copy', {
    phase: 'idle', pid: 48_314,
    chrome: { launched: true, status: 'connected', browsers: MOCK_CHROME_BROWSERS, pairedDeviceId: MOCK_CHROME_BROWSERS[0]!.deviceId, checkedAt: t0 - MIN },
  }));
  live.set('conv-pr-review', baseLive('conv-pr-review', { phase: 'idle', pid: 48_052 }));

  // ---- git ---------------------------------------------------------------------------------------------------
  const change = (path: string, status: GitFileChange['status'], additions: number, deletions: number): GitFileChange => ({ path, status, staged: false, unstaged: true, additions, deletions });
  const changesByCwd = new Map<string, GitFileChange[]>([
    [harborPath, [
      change('src/screens/CarerHome.tsx', 'M', 18, 4),
      change('src/components/ShiftCard.tsx', 'M', 6, 2),
      change('src/components/Avatar.tsx', 'A', 41, 0),
      change('src/theme/spacing.ts', 'M', 3, 1),
      change('__tests__/CarerHome.test.tsx', 'M', 12, 0),
      change('package.json', 'M', 1, 1),
      change('src/theme/colors.ts', 'M', 4, 1),
      change('src/hooks/useBreakpoint.ts', 'A', 28, 0),
      change('src/screens/ShiftDetail.tsx', 'M', 13, 5),
    ]],
    [`${HOME}/Projects/tempo`, [change('src/routines/RoutineEditor.tsx', 'M', 30, 8), change('src/routines/repeat.ts', 'A', 8, 1)]],
    [availabilityWorktree.path, [change('src/sync/availability.ts', 'M', 22, 6)]],
  ]);
  const branchByCwd = new Map<string, string>([
    [harborPath, 'feature/carer-home'],
    [`${HOME}/Projects/tempo`, 'feat/routines'],
    [availabilityWorktree.path, availabilityWorktree.branch],
  ]);

  // ---- activity / repos --------------------------------------------------------------------------------------
  let activity: ActivityEntry[] = [
    { id: 'act-5', ts: t0 - 2 * DAY, kind: 'workspace_created', text: 'Added project Lumen Studio', projectId: P.lumen },
    { id: 'act-4', ts: t0 - 1 * DAY, kind: 'account_connected', text: 'Connected claude-client', accountId: A.client },
    { id: 'act-3', ts: t0 - 2 * HOUR, kind: 'committed', text: 'Committed 4 files on feat/routines', projectId: P.tempo },
    { id: 'act-2', ts: t0 - 1 * HOUR, kind: 'handoff_summarised', text: 'Summarised session for handoff', conversationId: 'conv-token-sweep' },
    { id: 'act-1', ts: t0 - 18 * MIN, kind: 'account_switched', text: 'Switched Harbor to claude-work', projectId: P.harbor, conversationId: MOCK_MAIN_CONVERSATION_ID, accountId: A.work },
  ];
  const recentRepos: RecentRepo[] = [
    { path: `${HOME}/Projects/harbor`, name: 'harbor', branch: 'feature/carer-home', lastCommitSubject: 'fix(carer-home): responsive header row', lastCommitAt: t0 - 18 * MIN },
    { path: `${HOME}/Projects/tempo`, name: 'tempo', branch: 'feat/routines', lastCommitSubject: 'feat(routines): weekly repeat rules', lastCommitAt: t0 - 2 * HOUR },
    { path: `${HOME}/Projects/lumen`, name: 'lumen', branch: 'main', lastCommitSubject: 'chore: bump expo sdk', lastCommitAt: t0 - 2 * DAY },
    { path: `${HOME}/Projects/nimbus-api`, name: 'nimbus-api', branch: 'main', lastCommitSubject: 'refactor: split household service', lastCommitAt: t0 - 5 * DAY },
  ];

  // ---- scenarios ---------------------------------------------------------------------------------------------
  const setUsage = (id: AccountId, patch: Partial<AccountUsageState>) => {
    usage = usage.map((u) => (u.accountId === id ? { accountId: id, probing: false, ...patch } : u));
  };
  const dropCarerLimitItem = () => items.set(MOCK_MAIN_CONVERSATION_ID, (items.get(MOCK_MAIN_CONVERSATION_ID) ?? []).filter((i) => i.kind !== 'limit'));
  const workSnapshot = (fiveHour: number, week: number) => ({ ...usageSnapshot(A.work, fiveHour, week, t0 + 72 * MIN, t0 + 4 * DAY, observedAt), source: 'live' as const });
  const backgroundCounts = new Map<string, { running: number; total: number }>();
  let grokBinary: BinaryInfo | undefined;
  let copilotBinary: BinaryInfo | undefined;
  let codexBinary: BinaryInfo | undefined;

  switch (scenario) {
    case 'default':
      break;
    case 'limited': {
      // Both claude and claude-work are limited; only claude-client can take new requests.
      const resets = t0 + 3 * HOUR + 10 * MIN;
      setUsage(A.claude, {
        snapshot: usageSnapshot(A.claude, 100, 71, resets, t0 + 3 * DAY, observedAt),
        block: { accountId: A.claude, kind: 'five_hour', scope: 'account', resetsAt: resets, observedAt: t0 - 6 * MIN, message: "You've hit your session limit" },
      });
      live.set('conv-repeat-rules', { ...live.get('conv-repeat-rules')!, phase: 'limited', limit: usage[0]!.block });
      break;
    }
    case 'near-limit': {
      setUsage(A.work, {
        snapshot: workSnapshot(92, 64),
        warning: { accountId: A.work, kind: 'five_hour', usedPct: 92, resetsAt: t0 + 72 * MIN, observedAt: t0 - 2 * MIN },
      });
      setUsage(A.claude, { snapshot: usageSnapshot(A.claude, 34, 88, t0 + 2 * HOUR, t0 + 3 * DAY, observedAt) });
      live.set(MOCK_MAIN_CONVERSATION_ID, { ...live.get(MOCK_MAIN_CONVERSATION_ID)!, phase: 'idle', limit: undefined, pid: 48_420, warning: usage[1]!.warning });
      const seg = conversations[0]!.segments[1]!;
      delete seg.endedAt;
      delete seg.endReason;
      dropCarerLimitItem();
      break;
    }
    case 'disconnected': {
      accounts = accounts.map((a) => (a.id === A.work ? { ...a, status: 'needs_signin', statusDetail: 'Signed out', flags: accountFlags({ policyLimits: true, keychainItem: false }) } : a));
      setUsage(A.work, { lastProbeError: 'Not signed in' });
      live.set(MOCK_MAIN_CONVERSATION_ID, { ...live.get(MOCK_MAIN_CONVERSATION_ID)!, phase: 'closed', limit: undefined, lastError: 'claude-work needs to be connected again' });
      conversations[0]!.segments[1]!.endReason = 'auth';
      dropCarerLimitItem();
      break;
    }
    case 'running': {
      setUsage(A.work, { snapshot: workSnapshot(71, 58) });
      const seg = conversations[0]!.segments[1]!;
      delete seg.endedAt;
      delete seg.endReason;
      dropCarerLimitItem();
      const list = items.get(MOCK_MAIN_CONVERSATION_ID)!;
      list.push(
        { kind: 'user', id: 'u-run-1', text: 'Yes, run the snapshot tests.', ts: t0 - 40_000, segmentIndex: 1 },
        {
          kind: 'tool_use', id: 'msg_run:0', toolUseId: 'toolu_bash_run', name: 'Bash', status: 'running', ts: t0 - 30_000, segmentIndex: 1,
          input: { command: 'npm test -- CarerHome', description: 'Run the CarerHome tests' },
        },
        { kind: 'assistant_text', id: 'msg_run:1', messageId: 'msg_run', text: 'Running the CarerHome snapshot tests', streaming: true, ts: t0 - 8_000, segmentIndex: 1 },
      );
      live.set(MOCK_MAIN_CONVERSATION_ID, { ...live.get(MOCK_MAIN_CONVERSATION_ID)!, phase: 'running', limit: undefined, pid: 48_420 });
      break;
    }
    case 'plan': {
      // A session paused on an ExitPlanMode request: the plan card decides how it continues. Bypass is enabled so the whole
      // permission-mode UI (chip menu, ⇧Tab cycle, bypass confirmation) is demoable here.
      settings.allowBypassPermissions = true;
      const seg = conversations[0]!.segments[1]!;
      delete seg.endedAt;
      delete seg.endReason;
      dropCarerLimitItem();
      conversations[0]!.permissionMode = 'plan';
      const planText = [
        "Here's the plan for the carer home layout pass:",
        '',
        '1. **Extract the header spacing** into `spacing.md` so compact and regular windows share one scale.',
        '2. **Add `useBreakpoint`** and switch `CarerHome` to it, replacing the hard-coded width checks.',
        '3. **Update the snapshot tests** for the new compact layout.',
        '',
        'No files change until you approve.',
      ].join('\n');
      const list = items.get(MOCK_MAIN_CONVERSATION_ID)!;
      list.push(
        { kind: 'user', id: 'u-plan-1', text: 'Plan the responsive header work before touching anything.', ts: t0 - 60_000, segmentIndex: 1 },
        { kind: 'assistant_text', id: 'msg_plan:0', messageId: 'msg_plan', text: planText, ts: t0 - 20_000, segmentIndex: 1 },
        { kind: 'tool_use', id: 'msg_plan:1', toolUseId: 'toolu_plan_1', name: 'ExitPlanMode', input: {}, status: 'running', ts: t0 - 10_000, segmentIndex: 1 },
      );
      live.set(MOCK_MAIN_CONVERSATION_ID, {
        ...live.get(MOCK_MAIN_CONVERSATION_ID)!, phase: 'requires_action', limit: undefined, pid: 48_420, permissionMode: 'plan',
        pendingPermissions: [{
          requestId: 'perm-plan', toolName: 'ExitPlanMode', displayName: 'Exit plan mode', toolUseId: 'toolu_plan_1', input: {},
          title: 'Ready to start?', createdAt: t0 - 10_000,   // stamped on arrival, as SessionManager does (the ExitPlanMode call above)
          suggestions: [
            { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
            { type: 'setMode', mode: 'default', destination: 'session' },
          ],
        }],
      });
      break;
    }
    case 'empty': {
      accounts = accounts.filter((a) => a.id === A.claude);
      usage = usage.filter((u) => u.accountId === A.claude);
      projects = [];
      conversations = [];
      items.clear();
      live.clear();
      changesByCwd.clear();
      discovered = [];
      activity = [];
      break;
    }
    case 'inbox': {
      // Mission Control's inbox story (mock/inboxScenario.ts): nine sessions, five of which need the owner.
      ({ accounts, usage, projects, conversations, activity } = applyInboxScenario({
        t0, home: HOME, ids: { claude: A.claude, work: A.work, ops: A.ops, client: A.client, harbor: P.harbor, tempo: P.tempo },
        accounts, projects, teamModels, usageSnapshot, conv, segment, items, live, changesByCwd, branchByCwd, backgroundCounts,
      }));
      break;
    }
    case 'grok': {
      // A Grok account beside the Claude ones (§2e): an app-created home, the tier verbatim as its plan, weekly credits as `seven_day`.
      grokBinary = { ...MOCK_GROK_BINARY };
      accounts.push({
        id: MOCK_GROK_ACCOUNT_ID, alias: 'grok-personal', monogram: 'GP', color: ACCOUNT_COLORS[4]!, configDir: `${HOME}/.grok-personal`,
        origins: [{ kind: 'createdByApp' }], appOwned: true, provider: 'grok',
        identity: { accountUuid: '00000000-0000-7000-8000-00000000c001', email: 'grok@example.com', displayName: 'Alex Example', subscriptionType: 'SuperGrok' },
        planLabel: 'SuperGrok', kind: 'personal', status: 'ready',
        flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: false },
        tierWeight: 1, models: MOCK_GROK_MODELS, modelsCliVersion: '1.0.77', addedAt: t0 - 3 * DAY, lastCheckedAt: t0 - 12 * MIN,
      });
      usage.push({
        accountId: MOCK_GROK_ACCOUNT_ID, probing: false, nextProbeAt: t0 + 18 * MIN,
        snapshot: {
          provider: 'grok', accountId: MOCK_GROK_ACCOUNT_ID, source: 'probe', observedAt: t0 - 12 * MIN, subscriptionType: 'SuperGrok',
          windows: [{ key: 'seven_day', label: 'Weekly credits', usedPct: 23, resetsAt: t0 + 4 * DAY + 6 * HOUR }],
        },
      });
      // A Grok session on it (§2e, DESIGN §6.22): its own segment (provider, the Grok transcript path, the exact cwd), its model and effort
      // in agentSettings.grok (`model` above stays Claude's), a finished Write, and a second waiting on Grok's permission card.
      const tempo = projectPath(P.tempo);
      const startedAt = t0 - 26 * MIN;
      const grokHome = `${HOME}/.grok-personal`;
      conversations.push({
        ...conv(MOCK_GROK_CONVERSATION_ID, P.tempo, 'Reminder copy pass', MOCK_GROK_ACCOUNT_ID, 1, { permissionMode: 'default', agentSettings: { grok: { model: 'grok-4.7', effort: 'high' } } }),
        segments: [{
          id: 'seg-grok-a001-0', index: 0, provider: 'grok', accountId: MOCK_GROK_ACCOUNT_ID, configDir: grokHome, claudeSessionId: MOCK_GROK_SESSION_ID,
          grokCwd: tempo, transcriptPath: `${grokHome}/sessions/${encodeURIComponent(tempo)}/${MOCK_GROK_SESSION_ID}/updates.jsonl`, startedAt,
        }],
      });
      const g = (n: number) => startedAt + n * 20_000;
      const sid = MOCK_GROK_SESSION_ID;
      const changelog = '## Unreleased\n\n- Reminders now say when they will repeat ("Every Monday at 9:00").\n';
      const strings = 'export const reminderCopy = {\n  title: "Remind me",\n  repeat: (rule: string) => `Repeats ${rule}`,\n};\n';
      items.set(MOCK_GROK_CONVERSATION_ID, [
        { kind: 'user', id: `acp:${sid}:u0`, text: 'Add a changelog line for the reminder repeat copy, then tidy the reminder strings.', ts: g(0), segmentIndex: 0 },
        { kind: 'assistant_text', id: `acp:${sid}:t:p0:0`, text: "I'll add the changelog entry first.", ts: g(1), segmentIndex: 0 },
        {
          kind: 'tool_use', id: 'acp:tool:call-grok-write-0', toolUseId: 'call-grok-write-0', name: 'Write', status: 'done', ts: g(2), segmentIndex: 0,
          input: { file_path: `${tempo}/CHANGELOG.md`, content: changelog },
          result: { text: 'Wrote CHANGELOG.md', isError: false, structured: { type: 'create', filePath: `${tempo}/CHANGELOG.md`, originalFile: '' } },
        },
        { kind: 'assistant_text', id: `acp:${sid}:t:p0:1`, text: 'Added the entry under **Unreleased**. Now the reminder strings.', ts: g(3), segmentIndex: 0 },
        {
          kind: 'tool_use', id: 'acp:tool:call-grok-write-1', toolUseId: 'call-grok-write-1', name: 'Write', status: 'running', ts: g(4), segmentIndex: 0,
          input: { file_path: `${tempo}/src/reminders/copy.ts`, content: strings },
        },
      ]);
      live.set(MOCK_GROK_CONVERSATION_ID, baseLive(MOCK_GROK_CONVERSATION_ID, {
        provider: 'grok', phase: 'requires_action', pid: 48_630, model: 'grok-4.7', effort: { requested: 'high', applied: 'high' },
        contextTokens: 18_400, contextWindow: 256_000, inheritedPermissionMode: { mode: 'acceptEdits', source: 'user' },
        pendingPermissions: [{
          requestId: 'acp-1-0', toolName: 'Write', toolUseId: 'call-grok-write-1', title: 'Write `src/reminders/copy.ts`', createdAt: g(4),
          input: { file_path: `${tempo}/src/reminders/copy.ts`, content: strings },
          // Only a session-scoped allow_always option is offered (grok design D27), and Grok's deny ends the turn (TF 10.5).
          suggestions: [{ type: 'acpOption', optionId: 'allow-edits-session', name: 'Yes, allow all edits during this session', destination: 'session' }],
          denyEndsTurn: true,
        }],
      }));
      break;
    }
    case 'onboarding': {
      settings.onboardingComplete = false;
      delete settings.defaultAccountId;
      accounts = [];
      usage = [];
      projects = [];
      conversations = [];
      items.clear();
      live.clear();
      changesByCwd.clear();
      discovered = [];
      activity = [];
      break;
    }
    case 'release': {
      // No bundled claude (BinaryInfo.bundled false): the stored default 'bundled' runs the system install, with no warning (§5.3).
      const systemPath = `${HOME}/.local/bin/claude`;
      binary = { path: systemPath, version: '2.1.284', source: 'system', systemPath, systemVersion: '2.1.284', bundled: false };
      break;
    }
  }

  const browserProfiles: BrowserProfile[] = [
    { id: MOCK_BROWSER_PROFILE_IDS.harborTools, name: 'Harbor tools', color: '#6A9BCC', createdAt: t0 - 9 * DAY, lastUsedAt: t0 - 3 * MIN, showWindow: true },
    { id: MOCK_BROWSER_PROFILE_IDS.clientPortal, name: 'Client portal', color: '#7FB069', createdAt: t0 - 4 * DAY, showWindow: false },
  ];
  const browserStatuses = new Map<string, BrowserProfileStatus>([
    // The design session's two tabs (browserMock.ts). Harbor tools has Show window on, so its running Chrome has a window, as in main.
    [MOCK_BROWSER_PROFILE_IDS.harborTools, { profileId: MOCK_BROWSER_PROFILE_IDS.harborTools, state: 'running', tabs: 2, windowVisible: true }],
  ]);
  if (conversations.some((c) => c.id === MOCK_BROWSER_CONVERSATION_ID)) {
    live.set(MOCK_BROWSER_CONVERSATION_ID, baseLive(MOCK_BROWSER_CONVERSATION_ID, {
      phase: 'idle', pid: 48_402, browser: { profileId: MOCK_BROWSER_PROFILE_IDS.harborTools, connected: true, sites: ['calendar.example.com'] },
    }));
  }
  // Computer control (`?computer=`, computerMock.ts): Settings' half always, the design session's half when it exists.
  const computer = applyComputerVariant(o.computer ?? 'idle', t0, settings, conversations, live);

  // Remote control starts off, because that is how the app ships: the listener is not bound until the owner turns it on
  // (REMOTE.md §4.3). The two devices stay listed either way — they live in the registry, not in the socket.
  const remote: RemoteState = {
    enabled: false, host: '', port: MOCK_REMOTE_PORT, addresses: [], tailscale: false, phase: 'off',
    devices: [
      {
        id: MOCK_REMOTE_DEVICE_IDS.phone, name: "Alex's iPhone", platform: 'ios', app: '1.0.3 (42)',
        pairedAt: t0 - 9 * DAY, lastSeenAt: t0 - 40_000, connected: true, notify: true,
        // One device with a capability armed, so the countdown and the honest warning are visible in the mock (§3.4).
        caps: { write: true, shell: false, bypass: false, rules: false }, capsUntil: t0 + 6 * HOUR,
      },
      {
        id: MOCK_REMOTE_DEVICE_IDS.tablet, name: "Alex's Pixel", platform: 'android', app: '1.0.3 (42)',
        pairedAt: t0 - 21 * DAY, lastSeenAt: t0 - 2 * DAY, connected: false, notify: true,
        caps: { write: false, shell: false, bypass: false, rules: false },
      },
    ],
  };

  return {
    scenario, settings, binary, ...(grokBinary ? { grokBinary } : {}), ...(copilotBinary ? { copilotBinary } : {}), ...(codexBinary ? { codexBinary } : {}), git, models, accounts, machineProfiles, usage, projects, conversations, items,
    discovered, live, changesByCwd, branchByCwd, activity, recentRepos, backgroundCounts, browserProfiles, browserStatuses, remote, computer,
  };
}
