// `?mock=inbox` (lib/api.ts): the nine-session story Mission Control's inbox was designed on (DESIGN §6.8 Inbox). Placeholder names
// only (Harbor / Tempo, claude / claude-work / claude-ops, /Users/alex). Five sessions need the owner — a Bash permission, an Edit
// permission, a question, a usage limit and an error — one is ready to review, two run, one is idle. Every field the inbox reads is
// set the way main sets it (PermissionRequest.createdAt, LimitBlock.observedAt, a turn_result that failed…), so the overview shows
// real ages: waiting 6m, 3m, 1m, 12m, 25m. Browser-only: no node/electron imports.

import type { ChatItem } from '@shared/chat';
import type {
  Account, AccountId, AccountUsageState, ActivityEntry, Conversation, GitFileChange, LiveSessionState, PermissionRequest, Project, Segment,
  WorktreeInfo,
} from '@shared/models';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

export const INBOX_CONVERSATION_IDS = {
  berth: 'conv-berth-allocator',
  pontoon: 'conv-pontoon-form',
  tide: 'conv-tide-import',
  invoice: 'conv-invoice-export',
  rate: 'conv-rate-limiter',
  dues: 'conv-dues-report',
  onboarding: 'conv-onboarding-pass',
  schedule: 'conv-schedule-export',
  docs: 'conv-docs-cleanup',
} as const;

export interface InboxScenarioInput {
  t0: number;
  home: string;
  /** Account ids (MOCK_ACCOUNT_IDS) and project ids (MOCK_PROJECT_IDS). */
  ids: { claude: AccountId; work: AccountId; ops: AccountId; client: AccountId; harbor: string; tempo: string };
  accounts: Account[];
  projects: Project[];
  teamModels: NonNullable<Account['models']>;
  usageSnapshot(accountId: AccountId, fiveHour: number, week: number, fiveResets: number | null, weekResets: number, observedAt: number): NonNullable<AccountUsageState['snapshot']>;
  conv(id: string, projectId: string, title: string, accountId: AccountId, minutesAgo: number, extra?: Partial<Conversation>): Conversation;
  segment(index: number, accountId: AccountId, cwd: string, startedAt: number, extra?: Partial<Segment>): Segment;
  items: Map<string, ChatItem[]>;
  live: Map<string, LiveSessionState>;
  changesByCwd: Map<string, GitFileChange[]>;
  branchByCwd: Map<string, string>;
  backgroundCounts: Map<string, { running: number; total: number }>;
}

export interface InboxScenarioOutput {
  accounts: Account[];
  usage: AccountUsageState[];
  projects: Project[];
  conversations: Conversation[];
  activity: ActivityEntry[];
}

/** `n` lines of placeholder code (diff sizes in the story are real counts of these). */
const codeLines = (n: number, make: (i: number) => string) => Array.from({ length: n }, (_, i) => make(i + 1)).join('\n');

export function applyInboxScenario(i: InboxScenarioInput): InboxScenarioOutput {
  const { t0, home, ids: A } = i;
  const at = (minutesAgo: number) => t0 - minutesAgo * MIN;

  // ---- accounts: claude-work is limited; claude-ops is signed in; claude-client is not part of this story ---------------------
  const accounts = i.accounts
    .filter((a) => a.id !== A.client)
    .map((a) => (a.id === A.ops
      ? { ...a, status: 'ready' as const, statusDetail: undefined, flags: { ...a.flags, keychainItem: true }, models: i.teamModels, lastCheckedAt: at(3) }
      : a));
  const workBlock = { accountId: A.work, kind: 'five_hour' as const, scope: 'account' as const, resetsAt: t0 + 48 * MIN, observedAt: at(12), message: "You've hit your session limit" };
  const usage: AccountUsageState[] = [
    { accountId: A.claude, probing: false, snapshot: i.usageSnapshot(A.claude, 62, 40, t0 + 2 * HOUR, t0 + 3 * DAY, at(4)) },
    { accountId: A.work, probing: false, snapshot: { ...i.usageSnapshot(A.work, 100, 64, workBlock.resetsAt, t0 + 4 * DAY, at(4)), source: 'live' }, block: workBlock },
    { accountId: A.ops, probing: false, snapshot: i.usageSnapshot(A.ops, 18, 70, t0 + 3 * HOUR, t0 + 5 * DAY, at(4)) },
  ];

  const projects = i.projects.filter((p) => p.id === A.harbor || p.id === A.tempo);
  const harbor = projects.find((p) => p.id === A.harbor)!;
  const tempo = projects.find((p) => p.id === A.tempo)!;
  const worktree = (repo: string, branch: string, base = 'main'): WorktreeInfo => ({
    path: `${home}/.muxcode/worktrees/${repo}/${branch.replace(/\//g, '-')}`, branch, baseBranch: base, createdByApp: true,
  });

  i.items.clear();
  i.live.clear();
  i.changesByCwd.clear();
  i.branchByCwd.clear();
  i.backgroundCounts.clear();

  const W = {
    berth: worktree('harbor', 'session/berth-allocator'),
    pontoon: worktree('harbor', 'session/pontoon-form'),
    tide: worktree('harbor', 'session/tide-import'),
    invoice: worktree('tempo', 'session/invoice-export'),
    rate: worktree('tempo', 'session/rate-limiter'),
    dues: worktree('harbor', 'session/dues-report'),
    onboarding: worktree('tempo', 'session/onboarding-copy'),
    schedule: worktree('harbor', 'session/schedule-export'),
  };
  for (const w of Object.values(W)) i.branchByCwd.set(w.path, w.branch);
  i.branchByCwd.set(harbor.path, 'main');
  i.branchByCwd.set(tempo.path, 'main');

  const C = INBOX_CONVERSATION_IDS;
  const ask = { permissionMode: 'default' as const };
  // Two sessions keep the model value they were stored with before CLI 2.1.283 renamed `opus[1m]` to `opus` (TF 5.6): the header names
  // them "Opus" all the same (@shared/modelNames listedModelValue), and the stored value still goes to --model as it is.
  const conversations: Conversation[] = [
    i.conv(C.berth, A.harbor, 'Berth allocator overhaul', A.work, 6, { ...ask, worktree: W.berth, model: 'opus[1m]' }),
    i.conv(C.pontoon, A.harbor, 'Pontoon inspection form', A.claude, 3, { ...ask, worktree: W.pontoon, model: 'opus[1m]' }),
    i.conv(C.tide, A.harbor, 'Tide table import', A.ops, 1, { ...ask, worktree: W.tide, model: 'sonnet' }),
    i.conv(C.invoice, A.tempo, 'Invoice export fixes', A.work, 12, { ...ask, worktree: W.invoice }),
    i.conv(C.rate, A.tempo, 'Rate limiter spike', A.claude, 2, { ...ask, worktree: W.rate }),
    i.conv(C.dues, A.harbor, 'Harbour dues report', A.claude, 1, { ...ask, worktree: W.dues }),
    i.conv(C.onboarding, A.tempo, 'Onboarding copy pass', A.ops, 18, { ...ask, worktree: W.onboarding }),
    i.conv(C.schedule, A.harbor, 'Schedule export', A.work, 25, { ...ask, worktree: W.schedule }),
    i.conv(C.docs, A.tempo, 'Docs cleanup', A.claude, 180, { ...ask }),
  ];
  const byId = (id: string) => conversations.find((c) => c.id === id)!;
  // The invoice session's segment ended on the five-hour limit.
  const invoice = byId(C.invoice);
  invoice.segments = [i.segment(0, A.work, invoice.cwd, at(70), { endedAt: at(12), endReason: 'limit_5h' })];

  const live = (id: string, extra: Partial<LiveSessionState>): LiveSessionState => {
    const c = byId(id);
    const accountId = c.segments.at(-1)?.accountId ?? c.initialAccountId ?? A.claude;
    return { conversationId: id, phase: 'idle', mode: 'chat', accountId, model: c.model, permissionMode: c.permissionMode, pendingPermissions: [], pid: 48_500, ...extra };
  };
  const tool = (id: string, toolUseId: string, name: string, input: unknown, ts: number, result?: { text: string; structured?: unknown }): ChatItem => ({
    kind: 'tool_use', id, toolUseId, name, input, ts, segmentIndex: 0,
    ...(result ? { status: 'done' as const, result: { text: result.text, isError: false, ...(result.structured ? { structured: result.structured } : {}) } } : { status: 'running' as const }),
  });
  const said = (id: string, text: string, ts: number): ChatItem => ({ kind: 'assistant_text', id, messageId: id.split(':')[0], text, ts, segmentIndex: 0 });
  const user = (id: string, text: string, ts: number): ChatItem => ({ kind: 'user', id, text, ts, segmentIndex: 0 });
  const readResult = (lines: number) => ({ text: `${lines} lines`, structured: { type: 'text', file: { numLines: lines, startLine: 1, totalLines: lines } } });

  // ---- 1. Berth allocator overhaul: a Bash permission, waiting 6 minutes ----------------------------------------------------------
  {
    const c = byId(C.berth);
    const p = (f: string) => `${c.cwd}/${f}`;
    const request: PermissionRequest = {
      requestId: 'perm-berth-migrate', toolName: 'Bash', displayName: 'Bash', toolUseId: 'toolu_berth_migrate',
      input: { command: 'npm run migrate:berths', description: 'Backfill slot_window for existing berths (runs migrations/0142_berth_slots.sql on the dev database)' },
      description: 'Backfill slot_window for existing berths (runs migrations/0142_berth_slots.sql on the dev database)',
      suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm run migrate:berths' }], behavior: 'allow', destination: 'localSettings' }],
      createdAt: at(6),
    };
    i.items.set(c.id, [
      user('u-berth-1', 'Give berths a slot window and make the allocator honour it. Backfill the existing berths too, and track it as tasks.', at(30)),
      tool('msg_berth1:0', 'toolu_berth_todo', 'TodoWrite', {
        todos: [
          { content: 'Add slot_window to the berth schema', activeForm: 'Adding slot_window to the berth schema', status: 'completed' },
          { content: 'Make the allocator honour slot windows', activeForm: 'Making the allocator honour slot windows', status: 'completed' },
          { content: 'Backfill existing berths', activeForm: 'Backfilling existing berths', status: 'in_progress' },
          { content: 'Re-run the allocator tests', activeForm: 'Re-running the allocator tests', status: 'pending' },
          { content: 'Note the new column in docs/berths.md', activeForm: 'Noting the new column', status: 'pending' },
        ],
      }, at(8), { text: 'Todos updated' }),
      tool('msg_berth1:1', 'toolu_berth_read', 'Read', { file_path: p('src/berths/allocator.ts') }, at(28), readResult(212)),
      tool('msg_berth1:2', 'toolu_berth_schema', 'Edit', {
        file_path: p('src/berths/schema.ts'),
        old_string: '  length_m: number;\n  draft_m: number;',
        new_string: [
          '  lengthM: number;', '  draftM: number;', '  slotWindow: SlotWindow | null;', '}', '', 'export interface SlotWindow {', '  opensAt: string;',
          '  closesAt: string;', '  tideAware: boolean;', '}', '', 'export function hasSlotWindow(b: Berth): boolean {', '  return b.slotWindow !== null;', '}',
        ].join('\n'),
      }, at(24), { text: 'The file has been updated.' }),
      tool('msg_berth1:3', 'toolu_berth_alloc', 'Edit', {
        file_path: p('src/berths/allocator.ts'),
        old_string: codeLines(17, (n) => `  const legacyStep${n} = allocateByLength(berths, vessel, ${n});`),
        new_string: codeLines(48, (n) => `  const slotStep${n} = allocateWithinWindow(berths, vessel, window, ${n});`),
      }, at(19), { text: 'The file has been updated.' }),
      tool('msg_berth1:4', 'toolu_berth_sql', 'Write', {
        file_path: p('migrations/0142_berth_slots.sql'),
        content: codeLines(36, (n) => (n === 1 ? 'ALTER TABLE berths ADD COLUMN slot_window jsonb;' : `-- backfill rule ${n - 1}: keep the window inside the tide table`)),
      }, at(14), { text: 'File created successfully.' }),
      tool('msg_berth1:5', 'toolu_berth_tsc', 'Bash', { command: 'npm run typecheck', description: 'Typecheck the project' }, at(10), { text: 'Found 0 errors.' }),
      said('msg_berth2:0', "The `slot_window` column and the allocator changes are in. Next I'll run the berth migration so every existing berth gets a slot window backfilled, then re-run the allocator tests against it.", at(7)),
      tool('msg_berth2:1', request.toolUseId, 'Bash', request.input, at(6)),
    ]);
    i.live.set(c.id, live(c.id, { phase: 'requires_action', contextTokens: 410_000, contextWindow: 1_000_000, autoCompactPct: 92, pendingPermissions: [request] }));
  }

  // ---- 2. Pontoon inspection form: an Edit permission (+12 −3), "Allow for this session" -------------------------------------------
  {
    const c = byId(C.pontoon);
    const file = `${c.cwd}/src/forms/pontoon.tsx`;
    const input = {
      file_path: file,
      old_string: '  <Field name="deck" label="Deck" />\n  <Field name="rails" label="Rails" />\n  <SubmitButton />',
      new_string: [
        '  <Field name="deck" label="Deck condition" required />', '  <Select name="deckGrade" label="Deck grade" options={DECK_GRADES} />',
        '  <Field name="rails" label="Rails and cleats" required />', '  <Field name="fenders" label="Fenders" />', '  <Field name="lighting" label="Lighting" />',
        '  <PhotoField name="photo" label="Photo of the pontoon" required />', '  <Field name="notes" label="Notes" multiline />',
        '  <Checkbox name="safeToUse" label="Safe to use" />', '  <DateField name="inspectedOn" label="Inspected on" />',
        '  <Field name="inspector" label="Inspector" />', '  <Hint>Every field marked required must be filled in.</Hint>', '  <SubmitButton label="Save inspection" />',
      ].join('\n'),
    };
    const request: PermissionRequest = {
      requestId: 'perm-pontoon-edit', toolName: 'Edit', displayName: 'Edit', toolUseId: 'toolu_pontoon_edit', input,
      suggestions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
      createdAt: at(3),
    };
    i.items.set(c.id, [
      user('u-pontoon-1', 'The pontoon inspection form needs the deck condition, a photo and a "safe to use" check.', at(9)),
      tool('msg_pontoon1:0', 'toolu_pontoon_read', 'Read', { file_path: file }, at(8), readResult(64)),
      said('msg_pontoon1:1', "The form only has deck and rails today. I'll add the missing fields with a required photo, and keep the submit button last.", at(4)),
      tool('msg_pontoon1:2', request.toolUseId, 'Edit', input, at(3)),
    ]);
    i.live.set(c.id, live(c.id, { phase: 'requires_action', contextTokens: 61_000, contextWindow: 1_000_000, autoCompactPct: 92, pendingPermissions: [request] }));
  }

  // ---- 3. Tide table import: a question with three options -------------------------------------------------------------------------
  {
    const c = byId(C.tide);
    const input = {
      questions: [{
        header: 'Format',
        question: 'Which CSV format should the importer accept?',
        multiSelect: false,
        options: [
          { label: 'Port office (.csv)', description: 'Tidal predictions export — comma-separated, one row per high or low water' },
          { label: 'Almanac table (.txt)', description: 'Annual tide table — fixed-width text with a header block' },
          { label: 'Both', description: 'Detect the format from the first line and parse either one' },
        ],
      }],
    };
    const request: PermissionRequest = {
      requestId: 'perm-tide-question', toolName: 'AskUserQuestion', displayName: 'AskUserQuestion', toolUseId: 'toolu_tide_ask', input,
      requiresUserInteraction: true, createdAt: at(1),
    };
    i.items.set(c.id, [
      user('u-tide-1', 'Build the tide table importer. Plan it as tasks first.', at(7)),
      tool('msg_tide1:0', 'toolu_tide_todo', 'TodoWrite', {
        todos: [
          { content: 'Settle the import format', activeForm: 'Settling the import format', status: 'in_progress' },
          { content: 'Write the tide table parser', activeForm: 'Writing the tide table parser', status: 'pending' },
          { content: 'Add fixture tests for each format', activeForm: 'Adding fixture tests', status: 'pending' },
        ],
      }, at(6), { text: 'Todos updated' }),
      tool('msg_tide1:1', 'toolu_tide_read1', 'Read', { file_path: `${c.cwd}/src/import/tides.ts` }, at(5), readResult(88)),
      tool('msg_tide1:2', 'toolu_tide_read2', 'Read', { file_path: `${c.cwd}/fixtures/tides.csv` }, at(4), readResult(24)),
      tool('msg_tide1:3', 'toolu_tide_grep', 'Grep', { pattern: 'parseTide', path: 'src' }, at(3), { text: 'Found 4 matches', structured: { mode: 'content', numMatches: 4 } }),
      said('msg_tide2:0', 'The importer only reads the hand-made sample in `fixtures/tides.csv`. Before I write the parser I need to know which export the harbour office will actually upload.', at(1.2)),
      tool('msg_tide2:1', request.toolUseId, 'AskUserQuestion', input, at(1)),
    ]);
    i.live.set(c.id, live(c.id, { phase: 'requires_action', contextTokens: 44_000, contextWindow: 200_000, pendingPermissions: [request] }));
  }

  // ---- 4. Invoice export fixes: stopped by claude-work's five-hour limit --------------------------------------------------------
  {
    const c = byId(C.invoice);
    i.items.set(c.id, [
      user('u-invoice-1', 'Invoices with a credit note export the wrong total. Fix the export and add a test.', at(40)),
      said('msg_invoice1:0', "The credit note is subtracted twice: once in the line totals and again in the footer. I'll fix the footer and cover it with a test.", at(30)),
      { kind: 'turn_result', id: 'result-invoice-1', durationMs: 48_000, costUsd: 0.32, isError: false, ts: at(29), segmentIndex: 0 },
      { kind: 'limit', id: 'limit-invoice', block: workBlock, ts: at(12), segmentIndex: 0 },
    ]);
    i.live.set(c.id, live(c.id, { phase: 'limited', limit: workBlock, pid: undefined }));
  }

  // ---- 5. Rate limiter spike: a workflow with four agents running ----------------------------------------------------------------
  {
    const c = byId(C.rate);
    i.items.set(c.id, [
      user('u-rate-1', 'Spike a token-bucket rate limiter for the public API and verify it under load.', at(20)),
      said('msg_rate1:0', "I'll prototype the token bucket, then run the verify workflow with four agents hammering the endpoints.", at(10)),
      tool('msg_rate1:1', 'toolu_rate_workflow', 'Workflow', { description: 'Verify' }, at(2)),
    ]);
    i.live.set(c.id, live(c.id, { phase: 'running', contextTokens: 88_000, contextWindow: 1_000_000 }));
    i.backgroundCounts.set(c.id, { running: 4, total: 4 });
  }

  // ---- 6. Harbour dues report: editing ------------------------------------------------------------------------------------------
  {
    const c = byId(C.dues);
    i.items.set(c.id, [
      user('u-dues-1', 'Add a monthly dues report grouped by berth class.', at(6)),
      said('msg_dues1:0', "I'll add the report next to the existing weekly one.", at(2)),
      tool('msg_dues1:1', 'toolu_dues_edit', 'Edit', { file_path: `${c.cwd}/src/reports/dues.ts`, old_string: 'export {};', new_string: 'export function monthlyDues() {}' }, t0 - 40_000),
    ]);
    i.live.set(c.id, live(c.id, { phase: 'running', contextTokens: 32_000, contextWindow: 1_000_000 }));
  }

  // ---- 7. Onboarding copy pass: finished, six files uncommitted in its worktree -----------------------------------------------------
  {
    const c = byId(C.onboarding);
    const change = (path: string, status: GitFileChange['status'], additions: number, deletions: number): GitFileChange =>
      ({ path, status, staged: false, unstaged: true, additions, deletions });
    i.changesByCwd.set(c.cwd, [
      change('src/onboarding/Welcome.tsx', 'M', 22, 9),
      change('src/onboarding/Steps.tsx', 'M', 18, 7),
      change('src/onboarding/copy.ts', 'M', 26, 11),
      change('src/onboarding/Done.tsx', 'M', 9, 2),
      change('src/i18n/en.json', 'M', 6, 2),
      change('src/onboarding/Hints.tsx', 'A', 3, 0),
    ]);
    i.items.set(c.id, [
      user('u-onboarding-1', 'Tighten the onboarding copy: shorter steps, no jargon.', at(40)),
      tool('msg_onb1:0', 'toolu_onb_edit', 'Edit', { file_path: `${c.cwd}/src/onboarding/copy.ts`, old_string: 'Configure your workspace', new_string: 'Set up your workspace' }, at(30), { text: 'The file has been updated.' }),
      said('msg_onb1:1', 'Done: every step is one sentence now, and the jargon is gone. Six files changed; nothing is committed yet.', at(18)),
      { kind: 'turn_result', id: 'result-onb-1', durationMs: 96_000, costUsd: 0.41, isError: false, ts: at(18), segmentIndex: 0 },
    ]);
    i.live.set(c.id, live(c.id, { phase: 'idle', contextTokens: 27_000, contextWindow: 200_000 }));
  }

  // ---- 8. Schedule export: the process exited with an error ----------------------------------------------------------------------
  {
    const c = byId(C.schedule);
    i.items.set(c.id, [
      user('u-schedule-1', 'Export the berth schedule as an .ics feed.', at(30)),
      said('msg_schedule1:0', "I'll generate the feed from the allocator's bookings.", at(27)),
      { kind: 'system_note', id: 'note-schedule-exit', level: 'error', text: 'Claude Code exited (code 1)', ts: at(25), segmentIndex: 0 },
      { kind: 'turn_result', id: 'result-schedule-1', isError: true, ts: at(25), segmentIndex: 0 },
    ]);
    i.live.set(c.id, live(c.id, { phase: 'error', lastError: 'Claude Code exited (code 1)', pid: undefined }));
  }

  // ---- 9. Docs cleanup: idle, its last turn finished three hours ago -------------------------------------------------------------
  {
    const c = byId(C.docs);
    const ts = at(180);
    i.items.set(c.id, [
      user('u-docs-1', 'Clean up the README and the contributing guide.', ts),
      said('msg_docs1:0', 'Both are tidied up and the dead links are gone.', ts + 30_000),
      { kind: 'turn_result', id: 'result-docs-1', durationMs: 22_000, costUsd: 0.05, isError: false, ts: ts + 30_000, segmentIndex: 0 },
    ]);
  }

  return { accounts, usage, projects, conversations, activity: [] };
}
