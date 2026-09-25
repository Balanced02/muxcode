// The Inbox and Agents story (docs/REMOTE.md §7): the sessions the design samples drew, as the Mac would send them. The deck and
// wall tests read it, and so does anything that renders those screens against fixtures.
//
// Placeholder data only (CLAUDE.md, DESIGN §0): the projects are Harbor, Tempo and Acme, the accounts claude, claude-work,
// claude-client and claude-ops at example.com, and every path is under `/Users/alex`.

import { ACCOUNT_COLORS } from '@shared/accounts';
import type { ClearedEntry } from '@shared/inbox/cleared';
import type {
  Account, AccountUsageState, Conversation, LiveSessionState, MissionStatus, PermissionRequest, Project, SessionSummary,
} from '@shared/models';
import type { AgentActivity } from '@shared/transcript/agentActivity';
import type { BackgroundTask, WorkflowAgentView } from '@shared/transcript/background';

/** Local 5:07 PM on a Friday: a clock the story's times read naturally against. */
export const NOW = new Date(2026, 8, 25, 17, 7, 0).getTime();
export const SEC = 1_000;
export const MIN = 60 * SEC;

function account(id: string, alias: string, monogram: string, color: string): Account {
  return {
    id, alias, monogram, color, configDir: alias === 'claude' ? null : `/Users/alex/.${alias}`, origins: [], appOwned: false,
    identity: { email: `${alias}@example.com` }, kind: 'personal', status: 'ready',
    flags: { plaintextCredentials: false, apiKeyOverride: false, policyLimits: false, keychainItem: true }, tierWeight: 1, addedAt: 0,
  };
}

export const CL = account('acc-cl', 'claude', 'CL', ACCOUNT_COLORS[0]!);
export const CW = account('acc-cw', 'claude-work', 'CW', ACCOUNT_COLORS[1]!);
export const CC = account('acc-cc', 'claude-client', 'CC', ACCOUNT_COLORS[2]!);
export const CO = account('acc-co', 'claude-ops', 'CO', ACCOUNT_COLORS[3]!);
export const ACCOUNTS: Account[] = [CL, CW, CC, CO];

export const HARBOR: Project = { id: 'p-harbor', name: 'Harbor', path: '/Users/alex/Projects/harbor', addedAt: 0 };
export const TEMPO: Project = { id: 'p-tempo', name: 'Tempo', path: '/Users/alex/Projects/tempo', addedAt: 0 };
export const ACME: Project = { id: 'p-acme', name: 'Acme', path: '/Users/alex/Projects/acme', addedAt: 0 };
export const PROJECTS: Project[] = [HARBOR, TEMPO, ACME];

function usage(accountId: string, fiveHour: number): AccountUsageState {
  return {
    accountId, probing: false,
    snapshot: {
      accountId, observedAt: NOW, source: 'probe',
      windows: [
        { key: 'five_hour', label: 'Session', usedPct: fiveHour, resetsAt: NOW + 150 * MIN },
        { key: 'seven_day', label: 'Weekly', usedPct: 30, resetsAt: NOW + 3 * 24 * 60 * MIN },
      ],
    },
  };
}

/** claude has hit its session limit (it resets at 6:13 PM); the other three have room. */
export const RESETS_AT = NOW + 66 * MIN;
export const USAGE: AccountUsageState[] = [
  { ...usage(CL.id, 100), block: { accountId: CL.id, kind: 'five_hour', scope: 'account', resetsAt: RESETS_AT, observedAt: NOW - 12 * MIN } },
  usage(CW.id, 62),
  usage(CC.id, 48),
  usage(CO.id, 9),
];

export function conversation(id: string, title: string, project: Project, o: Partial<Conversation> = {}): Conversation {
  return {
    id, projectId: project.id, title, cwd: project.path, createdAt: NOW - 120 * MIN, updatedAt: NOW - 30 * MIN,
    permissionMode: 'default', segments: [], origin: 'app', ...o,
  };
}

export function live(conversationId: string, accountId: string, o: Partial<LiveSessionState> = {}): LiveSessionState {
  return { conversationId, phase: 'idle', mode: 'chat', accountId, permissionMode: 'default', pendingPermissions: [], model: 'opus', ...o };
}

export function summary(
  c: Conversation, status: MissionStatus, accountId: string, o: Partial<Omit<SessionSummary, 'conversation' | 'status'>> = {},
): SessionSummary {
  return { conversation: c, status, accountId, ...o };
}

export const CARER_COMMAND = 'npm test -- CarerHome --updateSnapshot';

export const CARER_REQUEST: PermissionRequest = {
  requestId: 'perm-carer-snapshots', toolName: 'Bash', displayName: 'Bash', toolUseId: 'toolu_carer_snapshots',
  input: { command: CARER_COMMAND, description: 'Update the CarerHome snapshots after the layout change' },
  createdAt: NOW - 6 * MIN,
};

export const TONE_REQUEST: PermissionRequest = {
  requestId: 'perm-copy-tone', toolName: 'AskUserQuestion', toolUseId: 'toolu_copy_tone', requiresUserInteraction: true,
  input: {
    questions: [{
      question: 'Which tone should the empty-state copy use?', header: 'Tone', multiSelect: false,
      options: [
        { label: 'Warm and plain', description: 'Short sentences, second person, no exclamation marks.' },
        { label: 'Neutral and brief', description: 'One line per state, no personality.' },
        { label: 'Match the marketing site', description: 'Reuse its headline voice.' },
      ],
    }],
  },
  createdAt: NOW - 3 * MIN,
};

export const CARER = summary(
  conversation('conv-carer', 'Carer home layout pass', HARBOR, { updatedAt: NOW - 6 * MIN }),
  'awaiting', CW.id,
  {
    branch: 'feature/carer-home', backgroundTasks: { running: 1, total: 1 },
    activity: { kind: 'question', text: `Bash ${CARER_COMMAND}`, at: NOW - 6 * MIN },
    live: live('conv-carer', CW.id, { phase: 'requires_action', pendingPermissions: [CARER_REQUEST], backgroundTasks: { running: 1, total: 1 } }),
  },
);

export const COPY = summary(
  conversation('conv-copy', 'Onboarding copy pass', TEMPO, { updatedAt: NOW - 3 * MIN }),
  'awaiting', CC.id,
  {
    branch: 'copy/empty-states', activity: { kind: 'question', text: 'Which tone should the empty-state copy use?', at: NOW - 3 * MIN },
    live: live('conv-copy', CC.id, { phase: 'requires_action', pendingPermissions: [TONE_REQUEST] }),
  },
);

export const INVOICE = summary(
  conversation('conv-invoice', 'Invoice export fixes', TEMPO, { updatedAt: NOW - 12 * MIN }),
  'awaiting', CL.id,
  {
    activity: { kind: 'limited', text: 'session limit reached', at: NOW - 12 * MIN },
    live: live('conv-invoice', CL.id, { phase: 'limited', limit: USAGE[0]!.block! }),
  },
);

export const HOUSEHOLD = summary(
  conversation('conv-household', 'Household service split', ACME, { updatedAt: NOW - 25 * MIN }),
  'idle', CO.id,
  {
    activity: { kind: 'error', text: 'Claude Code exited (code 1)', at: NOW - 25 * MIN },
    live: live('conv-household', CO.id, { phase: 'error', lastError: 'Claude Code exited (code 1)' }),
  },
);

export const REPEAT = summary(
  conversation('conv-repeat', 'Weekly repeat rules', TEMPO, { updatedAt: NOW - 18 * MIN }),
  'review', CO.id,
  { changes: { files: 6, additions: 84, deletions: 31 }, activity: { kind: 'finished', text: 'finished', at: NOW - 18 * MIN } },
);

export const RUNNING = [
  summary(conversation('conv-sync', 'Availability sync fix', HARBOR, { updatedAt: NOW - MIN }), 'running', CC.id, {
    activity: { kind: 'tool', text: 'edit src/sync/calendar.ts', at: NOW - 42 * SEC },
    live: live('conv-sync', CC.id, { phase: 'running' }),
  }),
  summary(conversation('conv-pr', 'PR review and merge', TEMPO, { updatedAt: NOW - MIN }), 'running', CW.id, {
    activity: { kind: 'tool', text: 'bash gh pr checks 214', at: NOW - 60 * SEC },
    live: live('conv-pr', CW.id, { phase: 'running' }),
  }),
];

export const IDLE = [
  summary(conversation('conv-sdk', 'Expo SDK bump', ACME, { updatedAt: NOW - 120 * MIN }), 'idle', CC.id, {
    activity: { kind: 'finished', text: 'finished', at: NOW - 120 * MIN },
  }),
  summary(conversation('conv-routine', 'Routine editor work', HARBOR, { updatedAt: NOW - 180 * MIN }), 'idle', CW.id, {
    activity: { kind: 'finished', text: 'finished', at: NOW - 180 * MIN },
  }),
];

/** Every session on the Mac: four need the owner, one is ready to review, two run and two are idle. */
export const SUMMARIES: SessionSummary[] = [CARER, COPY, INVOICE, HOUSEHOLD, REPEAT, ...RUNNING, ...IDLE];

/** Three decisions this phone made earlier today, newest first. */
export const CLEARED: ClearedEntry[] = [
  { id: 'c3', at: NOW - 26 * MIN, conversationId: 'conv-tokens', title: 'Design tokens sweep', verb: 'Allowed', tool: 'Bash', target: 'npm run lint' },
  { id: 'c2', at: NOW - 69 * MIN, conversationId: 'conv-routine', title: 'Routine editor work', verb: 'Answered' },
  { id: 'c1', at: NOW - 95 * MIN, conversationId: 'conv-sdk', title: 'Expo SDK bump', verb: 'Denied' },
];

// ---- the workflow on Carer home layout pass ----------------------------------------------------------------------------

const AGENT = 'workflow-subagent';

export const WF_AGENTS: WorkflowAgentView[] = [
  {
    index: 0, label: 'Draft the verification plan', phaseIndex: 0, phaseTitle: 'Plan', agentId: 'wfa-dt', agentType: 'Explore', state: 'done',
    model: 'sonnet', tokens: 3_100, toolCalls: 6, durationMs: 42_000, queuedAt: NOW - 252 * SEC, startedAt: NOW - 250 * SEC,
  },
  {
    index: 1, label: 'Add the repeat helper', phaseIndex: 1, phaseTitle: 'Implement', agentId: 'wfa-at', agentType: AGENT, state: 'running',
    model: 'opus', isolation: 'worktree', tokens: 6_200, toolCalls: 9, queuedAt: NOW - 208 * SEC, startedAt: NOW - 206 * SEC,
    lastProgressAt: NOW - 2 * SEC, lastToolName: 'Edit', lastToolSummary: 'Editing repeat.ts', attempt: 1,
  },
  {
    index: 2, label: 'Update the booking copy', phaseIndex: 1, phaseTitle: 'Implement', agentId: 'wfa-ub', agentType: AGENT, state: 'running',
    model: 'sonnet', tokens: 4_000, toolCalls: 5, queuedAt: NOW - 208 * SEC, startedAt: NOW - 206 * SEC, lastProgressAt: NOW - 3 * SEC,
  },
  {
    index: 3, label: 'Run the routine tests', phaseIndex: 2, phaseTitle: 'Verify', agentId: 'wfa-rt', agentType: AGENT, state: 'running',
    model: 'sonnet', tokens: 2_200, toolCalls: 3, queuedAt: NOW - 110 * SEC, startedAt: NOW - 99 * SEC, lastProgressAt: NOW - 1 * SEC,
  },
  { index: 4, label: 'Typecheck the app', phaseIndex: 2, phaseTitle: 'Verify', agentId: 'wfa-ta', agentType: AGENT, state: 'queued', model: 'haiku', queuedAt: NOW - 42 * SEC },
];

export const WORKFLOW: BackgroundTask = {
  id: 'wf-verify', kind: 'workflow', status: 'running', background: true, source: 'live', title: 'Verify the release', name: 'Verify the release',
  model: 'opus', toolUseId: 'toolu_workflow_verify', startedAt: NOW - 250 * SEC, lastActivity: 'Implement: Add the repeat helper',
  usage: { tokens: 15_500 },
  workflow: {
    runId: 'run-verify',
    phases: [{ index: 0, title: 'Plan' }, { index: 1, title: 'Implement' }, { index: 2, title: 'Verify' }],
    agents: WF_AGENTS,
    agentCount: 5,
  },
};

export const TASKS: BackgroundTask[] = [WORKFLOW];

export const ACTIVITY: AgentActivity[] = [
  {
    agentId: 'wfa-dt', runId: 'run-verify', state: 'done', updatedAt: NOW - 208 * SEC,
    recent: [{ toolUseId: 'tu-dt-read', tool: 'Read', target: 'src/lib/repeat.ts', status: 'ok', at: NOW - 215 * SEC, endedAt: NOW - 214 * SEC }],
    current: {
      toolUseId: 'tu-dt-read', tool: 'Read', target: 'src/lib/repeat.ts', status: 'ok', at: NOW - 215 * SEC, endedAt: NOW - 214 * SEC,
      text: 'read src/lib/repeat.ts', preview: { kind: 'read', path: 'src/lib/repeat.ts' },
    },
  },
  {
    agentId: 'wfa-at', runId: 'run-verify', state: 'tool', updatedAt: NOW - 2 * SEC,
    recent: [
      { toolUseId: 'tu-at-grep', tool: 'Grep', target: '"nextRepeat"', status: 'ok', at: NOW - 70 * SEC, endedAt: NOW - 69 * SEC },
      { toolUseId: 'tu-at-read', tool: 'Read', target: 'src/lib/repeat.ts', status: 'ok', at: NOW - 64 * SEC, endedAt: NOW - 63 * SEC },
      { toolUseId: 'tu-at-edit1', tool: 'Edit', target: 'src/lib/repeat.ts', status: 'ok', at: NOW - 38 * SEC, endedAt: NOW - 37 * SEC },
      { toolUseId: 'tu-at-edit2', tool: 'Edit', target: 'src/lib/repeat.ts', status: 'running', at: NOW - 2 * SEC },
    ],
    current: {
      toolUseId: 'tu-at-edit2', tool: 'Edit', target: 'src/lib/repeat.ts', status: 'running', at: NOW - 2 * SEC, text: 'edit src/lib/repeat.ts',
      preview: {
        kind: 'edit', path: 'src/lib/repeat.ts', additions: 5, deletions: 1,
        hunks: [{
          oldStart: 41, oldLines: 5, newStart: 41, newLines: 9,
          lines: [
            ' export function nextRepeat(rule, from) {',
            '   const step = STEP_DAYS[rule.every];',
            '-  let next = addDays(from, step);',
            '+  let next = addDays(startOf(from), step);',
            '+  while (skips(rule, next))',
            '+    next = addDays(next, 1);',
            '+  if (rule.until && next > rule.until)',
            '+    return null;',
            '   return next;',
            ' }',
          ],
        }],
      },
    },
  },
  {
    agentId: 'wfa-ub', runId: 'run-verify', state: 'tool', updatedAt: NOW - 3 * SEC,
    recent: [{ toolUseId: 'tu-ub-read', tool: 'Read', target: 'src/screens/Booking.tsx', status: 'running', at: NOW - 3 * SEC }],
    current: {
      toolUseId: 'tu-ub-read', tool: 'Read', target: 'src/screens/Booking.tsx', status: 'running', at: NOW - 3 * SEC, text: 'read src/screens/Booking.tsx',
      preview: { kind: 'read', path: 'src/screens/Booking.tsx', startLine: 40, endLine: 70, totalLines: 212 },
    },
  },
  {
    agentId: 'wfa-rt', runId: 'run-verify', state: 'tool', updatedAt: NOW - 1 * SEC,
    recent: [{ toolUseId: 'tu-rt-bash', tool: 'Bash', target: 'npx vitest run src/lib', status: 'running', at: NOW - 12 * SEC }],
    current: {
      toolUseId: 'tu-rt-bash', tool: 'Bash', target: 'npx vitest run src/lib', status: 'running', at: NOW - 12 * SEC, text: 'bash npx vitest run src/lib',
      preview: { kind: 'bash', command: 'npx vitest run src/lib', output: '   ✓ weekly on weekdays\n   ✓ skips the listed days\n', outputLines: 2 },
    },
  },
];
