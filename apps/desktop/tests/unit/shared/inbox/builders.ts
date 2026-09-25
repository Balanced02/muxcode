// Placeholder builders for the inbox tests, the shared model's and Mission Control's (Harbor / Tempo, claude / claude-work / claude-ops, /Users/alex).
import type {
  Account, AccountUsageState, Conversation, LiveSessionState, MissionStatus, PermissionRequest, Project, SessionSummary,
} from '@shared/models';

export const NOW = 1_800_000_000_000;
export const MIN = 60_000;

export function account(id: string, alias: string, o: Partial<Account> = {}): Account {
  return {
    id, alias, monogram: alias.slice(0, 2).toUpperCase(), color: '#8C7AE6', configDir: `/Users/alex/.${alias}`, origins: [], appOwned: false,
    identity: { email: `${alias}@example.com` }, kind: 'personal', status: 'ready',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true }, tierWeight: 1, addedAt: 0, ...o,
  };
}

export function project(id: string, name: string, o: Partial<Project> = {}): Project {
  return { id, name, path: `/Users/alex/Projects/${name.toLowerCase()}`, addedAt: 0, ...o };
}

export function limitedUsage(accountId: string, now = NOW, o: { resetsAt?: number | null; observedAt?: number } = {}): AccountUsageState {
  return {
    accountId, probing: false,
    block: { accountId, kind: 'five_hour', scope: 'account', resetsAt: o.resetsAt === undefined ? now + 48 * MIN : o.resetsAt, observedAt: o.observedAt ?? now - 12 * MIN },
  };
}

export function usageWith(accountId: string, fiveHour: number, week: number): AccountUsageState {
  return {
    accountId, probing: false,
    snapshot: {
      accountId, observedAt: NOW, source: 'probe',
      windows: [
        { key: 'five_hour', label: 'Session', usedPct: fiveHour, resetsAt: NOW + 120 * MIN },
        { key: 'seven_day', label: 'Weekly', usedPct: week, resetsAt: NOW + 3 * 24 * 60 * MIN },
      ],
    },
  };
}

export function request(id: string, o: Partial<PermissionRequest> = {}): PermissionRequest {
  return { requestId: `req-${id}`, toolName: 'Bash', input: { command: `npm run ${id}` }, toolUseId: `toolu_${id}`, ...o };
}

export const question = (id: string, o: Partial<PermissionRequest> = {}): PermissionRequest => request(id, {
  toolName: 'AskUserQuestion',
  input: { questions: [{ question: 'Which CSV format should the importer accept?', header: 'Format', multiSelect: false, options: [{ label: 'Port office' }, { label: 'Almanac' }, { label: 'Both' }] }] },
  requiresUserInteraction: true,
  ...o,
});

export interface SummaryOptions {
  accountId?: string;
  updatedAt?: number;
  title?: string;
  live?: Partial<LiveSessionState> | null;
  changes?: SessionSummary['changes'];
  activity?: SessionSummary['activity'];
  cwd?: string;
  backgroundTasks?: SessionSummary['backgroundTasks'];
  branch?: string;
}

export function summary(id: string, projectId: string, status: MissionStatus, o: SummaryOptions = {}): SessionSummary {
  const conversation: Conversation = {
    id, projectId, title: o.title ?? id, cwd: o.cwd ?? `/Users/alex/Projects/${projectId}`, createdAt: 0, updatedAt: o.updatedAt ?? NOW - 60 * MIN,
    permissionMode: 'default', segments: [], origin: 'app',
  };
  const s: SessionSummary = { conversation, status, accountId: o.accountId ?? 'acc-claude' };
  if (o.changes) s.changes = o.changes;
  if (o.activity) s.activity = o.activity;
  if (o.backgroundTasks) s.backgroundTasks = o.backgroundTasks;
  if (o.branch) s.branch = o.branch;
  if (o.live) s.live = live(id, { accountId: o.accountId ?? 'acc-claude', ...o.live });
  return s;
}

export function live(id: string, o: Partial<LiveSessionState> = {}): LiveSessionState {
  return { conversationId: id, phase: 'idle', mode: 'chat', accountId: 'acc-claude', permissionMode: 'default', pendingPermissions: [], ...o };
}

export const ACCOUNTS = [
  account('acc-claude', 'claude', { color: '#D97757' }),
  account('acc-claude-work', 'claude-work'),
  account('acc-claude-ops', 'claude-ops', { color: '#5B8DEF' }),
];
export const USAGE: Record<string, AccountUsageState> = {
  'acc-claude': usageWith('acc-claude', 62, 40),
  'acc-claude-work': { ...limitedUsage('acc-claude-work'), snapshot: usageWith('acc-claude-work', 100, 64).snapshot },
  'acc-claude-ops': usageWith('acc-claude-ops', 18, 70),
};

/** The sample's nine sessions, as main would summarise them. */
export function sampleSummaries(): SessionSummary[] {
  return [
    summary('berth', 'p-harbor', 'awaiting', {
      title: 'Berth allocator overhaul', accountId: 'acc-claude-work', updatedAt: NOW - 6 * MIN,
      live: { phase: 'requires_action', pendingPermissions: [request('migrate', { createdAt: NOW - 6 * MIN, suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm run migrate' }], behavior: 'allow', destination: 'localSettings' }] })] },
    }),
    summary('pontoon', 'p-harbor', 'awaiting', {
      title: 'Pontoon inspection form', updatedAt: NOW - 3 * MIN,
      live: {
        phase: 'requires_action',
        pendingPermissions: [request('pontoon', {
          toolName: 'Edit', createdAt: NOW - 3 * MIN, suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
          input: { file_path: '/Users/alex/Projects/p-harbor/src/forms/pontoon.tsx', old_string: 'a\nb\nc', new_string: Array.from({ length: 12 }, (_, i) => `line ${i}`).join('\n') },
        })],
      },
    }),
    summary('tide', 'p-harbor', 'awaiting', {
      title: 'Tide table import', accountId: 'acc-claude-ops', updatedAt: NOW - 1 * MIN,
      live: { phase: 'requires_action', accountId: 'acc-claude-ops', pendingPermissions: [question('tide', { createdAt: NOW - 1 * MIN })] },
    }),
    summary('invoice', 'p-tempo', 'awaiting', {
      title: 'Invoice export fixes', accountId: 'acc-claude-work', updatedAt: NOW - 12 * MIN,
      live: { phase: 'limited', accountId: 'acc-claude-work', limit: limitedUsage('acc-claude-work').block },
      activity: { kind: 'limited', text: 'session limit reached', at: NOW - 12 * MIN },
    }),
    summary('rate', 'p-tempo', 'running', {
      title: 'Rate limiter spike', updatedAt: NOW - 2 * MIN, live: { phase: 'running' },
      activity: { kind: 'tool', text: 'workflow Verify', at: NOW - 2 * MIN }, backgroundTasks: { running: 4, total: 4 },
    }),
    summary('dues', 'p-harbor', 'running', {
      title: 'Harbour dues report', updatedAt: NOW - 1 * MIN, live: { phase: 'running' },
      activity: { kind: 'tool', text: 'edit src/reports/dues.ts', at: NOW - 40_000 },
    }),
    summary('onboarding', 'p-tempo', 'review', {
      title: 'Onboarding copy pass', accountId: 'acc-claude-ops', updatedAt: NOW - 18 * MIN, live: { phase: 'idle', accountId: 'acc-claude-ops' },
      changes: { files: 6, additions: 84, deletions: 31 }, activity: { kind: 'finished', text: 'finished', at: NOW - 18 * MIN },
    }),
    summary('schedule', 'p-harbor', 'idle', {
      title: 'Schedule export', accountId: 'acc-claude-work', updatedAt: NOW - 25 * MIN,
      live: { phase: 'error', accountId: 'acc-claude-work', lastError: 'Claude Code exited (code 1)' },
      activity: { kind: 'error', text: 'Claude Code exited (code 1)', at: NOW - 25 * MIN },
    }),
    summary('docs', 'p-tempo', 'idle', {
      title: 'Docs cleanup', updatedAt: NOW - 180 * MIN, activity: { kind: 'finished', text: 'finished', at: NOW - 180 * MIN },
    }),
  ];
}
