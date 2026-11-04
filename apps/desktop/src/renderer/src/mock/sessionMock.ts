// Mock: live sessions and the Files tab (conversations.* except the handoff methods, files.*).
// Owner after renderer-foundation: renderer-session. Placeholder data only (see data.ts, mockChat.ts).
//
// On top of the static data it adds:
// - the A SrMh4 transcript details on "Carer home layout pass" (file chips, tool results with line counts, the Edit's patch),
// - a showcase transcript on "Routine editor work" (thinking, subagent, WebFetch/WebSearch/MCP, Write/MultiEdit diffs, Bash output,
//   a denied and a failed call, notes, compact boundary, a summary handoff) for visual QA,
// - the tool calls behind the pending permission requests of "Availability sync fix",
// - scripted turns for `send`: streamed thinking and text, a Read, then an Edit, or a Bash call that waits for permission.
// - a Grok session's own rules (`grok` scenario, ARCHITECTURE §2e): its model and effort in agentSettings.grok, the Claude-only setters
//   and the resume command refused, its "/" list less what MuxCode refuses, a refused command refused in send and as a deny's note, and
//   a deny that ends the turn with the note sent next (grok design D26).

import type { ChatItem } from '@shared/chat';
import type {
  Conversation, EditableFile, FileEntry, FilePreview, FileStamp, FileVersion, LiveSessionState, PermissionMode, PermissionRequest,
  RemovalObstacle, SlashCommandInfo,
} from '@shared/models';
import { notConnectedText } from '@shared/accounts';
import { MAX_ATTACHMENT_BYTES, attachmentFileName, attachmentTooLargeMessage } from '@shared/attachments';
import { FILE_CHANGED_MESSAGE, newPathError } from '@shared/files';
import type { MuxApi } from '@shared/ipc';
import { matchingExitPlanModeSuggestions, matchingPermissionSuggestions, refuseSuppressedUpdates } from '@shared/permissions';
import { denyEndsTurnNote, denyNoteRefusal } from '@shared/permissionRequest';
import { CLEAR_BACKGROUND_MESSAGE, CLEAR_BUSY_MESSAGE, CLEAR_QUEUED_MESSAGE } from '@shared/slashCommands';
import {
  featureUnavailableReason, GROK_NO_TERMINAL, grokSlashMenu, grokSlashRefusal, latestSegmentOf, newSessionUnavailable,
  permissionModeUnavailableReason, providerOf, sessionProvider, type ProviderFeature,
} from '@shared/providers';
import { effortForModel, findModelInfo, isEffortLevel, supportsUltracode } from '@shared/effort';
import { historyWindow } from '@shared/transcript/window';
import type { MockContext } from './context';
import { createBackgroundMock } from './backgroundMock';
import { mockWorktreePreview } from './gitMock';
import {
  HOUR, MIN, MOCK_ACCOUNT_IDS, MOCK_BROWSER_CONVERSATION_ID, MOCK_CHROME_BROWSERS, MOCK_CHROME_CONVERSATION_ID, MOCK_GROK_SLASH_COMMANDS,
  MOCK_MAIN_CONVERSATION_ID,
} from './data';

type HandoffKeys = 'previewSwitch' | 'handoffPreview' | 'regenerateHandoffSummary' | 'continueOn';

/** 64-bit FNV-1a of the bytes as 16 hex characters: the mock's stand-in for main's sha256 prefix (same content, same name). */
function mockContentHash(data: Uint8Array): string {
  let h = 0xcbf29ce484222325n;
  for (const b of data) h = BigInt.asUintN(64, (h ^ BigInt(b)) * 0x100000001b3n);
  return h.toString(16).padStart(16, '0');
}

export interface SessionMock {
  /** setComputer is computerMock's (mockMux.ts composes it in). */
  conversations: Omit<MuxApi['conversations'], HandoffKeys | 'setComputer'>;
  files: MuxApi['files'];
}

type ToolItem = Extract<ChatItem, { kind: 'tool_use' }>;

const CONTINUE_PROMPT = 'Continue from where you left off.';
const DENIED_TEXT = "The user doesn't want to proceed with this tool use. The tool use was rejected.";

/** The composer's "/" menu in the mock: a CLI 2.1.273-style initialize.commands list (built-ins, a project and a user command). */
const MOCK_SLASH_COMMANDS: SlashCommandInfo[] = [
  { name: 'compact', description: 'Clear conversation history but keep a summary in context', argumentHint: '<optional custom summarization instructions>' },
  { name: 'context', description: 'Visualize current context usage as a colored grid' },
  { name: 'usage', description: 'Show plan usage limits', aliases: ['cost', 'stats'] },
  { name: 'init', description: 'Initialize a new CLAUDE.md file with codebase documentation' },
  { name: 'code-review', description: 'Review a pull request', aliases: ['review'] },
  { name: 'security-review', description: 'Complete a security review of the pending changes on the current branch' },
  { name: 'model', description: 'Set the AI model for Claude Code', argumentHint: '[model]' },
  { name: 'effort', description: 'Set effort level for model usage', argumentHint: '[low|medium|high|xhigh|max]' },
  { name: 'rename', description: 'Rename the current conversation', argumentHint: '[name]' },
  { name: 'clear', description: 'Clear conversation history and free up context', aliases: ['reset', 'new'] },
  { name: 'berth-report', description: 'Summarise berth availability for a week (project)', argumentHint: '<week>' },
  { name: 'release-notes', description: 'Draft release notes from merged changes (user)' },
];

/** Time between streamed text chunks of a scripted turn. */
export const MOCK_STREAM_MS = 45;

const CARER_HOME_SOURCE = `import { StyleSheet, Text, View } from 'react-native';
import { Avatar } from '../components/Avatar';
import { ShiftCard } from '../components/ShiftCard';
import { useBreakpoint } from '../hooks/useBreakpoint';
import { spacing } from '../theme/spacing';
import type { Carer, Shift } from '../types';

interface Props {
  carer: Carer;
  shifts: Shift[];
}

function greetingFor(date: Date): string {
  const hour = date.getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

export function CarerHome({ carer, shifts }: Props) {
  const compact = useBreakpoint() === 'compact';
  const greeting = greetingFor(new Date());
  return (
    <View style={styles.screen}>
      <View style={[styles.header, compact && styles.compact]}>
        <Avatar size={40} source={carer.photo} />
        <Text style={styles.greeting} numberOfLines={1}>
          {greeting}, {carer.firstName}
        </Text>
      </View>
      {shifts.map((shift) => (
        <ShiftCard key={shift.id} shift={shift} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, padding: spacing.lg, gap: spacing.md },
  header: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  compact: { gap: spacing.sm },
  greeting: { flex: 1, fontSize: 22, fontWeight: '600' },
});
`;

const REPEAT_SOURCE = `export type Weekday = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';

export interface RepeatRule {
  freq: 'daily' | 'weekly';
  days: Weekday[];
}

const DAYS: Weekday[] = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

export function parseRepeat(rule: string): RepeatRule | null {
  const parts = Object.fromEntries(rule.split(';').map((p) => p.split('=') as [string, string]));
  if (parts.FREQ === 'DAILY') return { freq: 'daily', days: [] };
  if (parts.FREQ !== 'WEEKLY') return null;
  const days = (parts.BYDAY ?? '').split(',').filter((d): d is Weekday => DAYS.includes(d as Weekday));
  return { freq: 'weekly', days };
}

export function formatRepeat(rule: RepeatRule): string {
  if (rule.freq === 'daily') return 'FREQ=DAILY';
  return \`FREQ=WEEKLY;BYDAY=\${rule.days.join(',')}\`;
}
`;

export function createSessionMock(ctx: MockContext, o: { closeFor?(conversationId: string): void } = {}): SessionMock {
  const { data } = ctx;
  const harborPath = `${ctx.home}/Projects/harbor`;

  const fileTree = (cwd: string): string[] =>
    cwd === harborPath
      ? ['README.md', 'package.json', '__tests__/CarerHome.test.tsx', 'assets/carer-avatar.png', 'src/components/Avatar.tsx',
        'src/components/ShiftCard.tsx', 'src/data/shifts.fixture.json', 'src/hooks/useBreakpoint.ts', 'src/routines/RoutineEditor.tsx',
        'src/routines/repeat.ts', 'src/screens/CarerHome.tsx', 'src/screens/ShiftDetail.tsx', 'src/theme/colors.ts', 'src/theme/spacing.ts']
      : ['README.md', 'package.json', 'src/index.ts'];
  const entry = (path: string, type: FileEntry['type']): FileEntry => ({ path, name: path.split('/').at(-1)!, type, ...(type === 'file' ? { size: 1_024 + path.length * 37 } : {}) });

  /** The session runs on Grok (its live tag, latest segment or account): main's Grok branches (§2e) apply. */
  const isGrok = (c: Conversation): boolean => {
    const latest = latestSegmentOf(c.segments);
    return sessionProvider(data.live.get(c.id), latest, ctx.accountById(ctx.currentAccountId(c))) === 'grok';
  };
  /** A Claude-only setter on a Grok session: main's refusal (featureUnavailableReason), else undefined. */
  const grokRefusal = (c: Conversation, feature: ProviderFeature): string | undefined => (isGrok(c) ? featureUnavailableReason(feature, 'grok') : undefined);

  /** Like SessionManager.syncEffort: the request clamped to the model; a "running" session applies it at once (no org cap in the mock). */
  const withEffort = (s: LiveSessionState, c: Conversation): LiveSessionState => {
    if (isGrok(c)) {
      // Grok's effort is agentSettings.grok's, read back from the session (config_option_update, TF 10.5).
      const models = ctx.accountById(s.accountId)?.models;
      const requested = effortForModel(c.agentSettings?.grok?.effort, models, s.model ?? c.agentSettings?.grok?.model ?? models?.find((m) => m.isDefault)?.value);
      const running = s.pid !== undefined && s.phase !== 'closed';
      return { ...s, effort: running ? { requested, applied: requested } : { requested } };
    }
    const requested = effortForModel(c.effort, ctx.accountById(s.accountId)?.models, s.model ?? c.model);
    const running = s.pid !== undefined && s.phase !== 'closed';
    return { ...s, effort: running ? { requested, applied: requested } : { requested } };
  };

  /** Like SessionManager.syncUltracode: reflect the stored request; a "running" session applies it at once (get_settings readback). */
  /** Claude in Chrome runs with a mock process (the mock restarts instantly): its browsers are connected; none without a process. */
  const withChrome = (s: LiveSessionState, c: Conversation): LiveSessionState => {
    const running = s.pid !== undefined && s.phase !== 'closed';
    if (!c.chrome || !running) {
      const { chrome: _drop, ...rest } = s;
      void _drop;
      return rest;
    }
    const paired = s.chrome?.pairedDeviceId ?? MOCK_CHROME_BROWSERS[0]!.deviceId;
    return { ...s, chrome: { launched: true, status: 'connected', browsers: MOCK_CHROME_BROWSERS, pairedDeviceId: paired, checkedAt: Date.now() } };
  };

  const withUltracode = (s: LiveSessionState, c: Conversation): LiveSessionState => {
    if (!c.ultracode) {
      const { ultracode: _drop, ...rest } = s;
      void _drop;
      return rest;
    }
    const running = s.pid !== undefined && s.phase !== 'closed';
    return { ...s, ultracode: running ? { requested: true, applied: true } : { requested: true } };
  };

  seedTranscripts(ctx, harborPath);

  // ---- scripted turns ----------------------------------------------------------------------------------------------
  const timers = new Map<string, Set<ReturnType<typeof setTimeout>>>();
  /** Permission requests raised by a script, and what to do once they are answered. */
  const waiting = new Map<string, { turn: string; segmentIndex: number }>();

  const later = (id: string, ms: number, fn: () => void) => {
    const set = timers.get(id) ?? new Set();
    const t = setTimeout(() => {
      set.delete(t);
      try {
        fn();
      } catch (err) {
        console.error('[mock] scripted turn failed', err);
      }
    }, ms);
    set.add(t);
    timers.set(id, set);
  };
  const cancelTimers = (id: string) => {
    for (const t of timers.get(id) ?? []) clearTimeout(t);
    timers.delete(id);
  };
  const itemsOf = (id: string) => data.items.get(id) ?? [];
  const setPhase = (c: Conversation, patch: Partial<LiveSessionState>) => ctx.setLive({ ...ctx.liveState(c), ...patch });

  /** A step sequence with cumulative delays. */
  const sequence = (id: string) => {
    let at = 0;
    return {
      step(ms: number, fn: () => void) {
        at += ms;
        later(id, at, fn);
      },
      /** Stream `text` into one assistant_text item, then commit it. */
      stream(itemId: string, text: string, segmentIndex: number, parentToolUseId?: string) {
        const words = text.split(/(?<=\s)/);
        const chunk = Math.max(1, Math.ceil(words.length / 18));
        for (let n = chunk; n < words.length; n += chunk) {
          const partial = words.slice(0, n).join('');
          this.step(MOCK_STREAM_MS, () => ctx.pushItems(id, [{ kind: 'assistant_text', id: itemId, messageId: itemId.split(':')[0], text: partial, streaming: true, ts: ctx.now(), segmentIndex, parentToolUseId }]));
        }
        this.step(MOCK_STREAM_MS, () => ctx.pushItems(id, [{ kind: 'assistant_text', id: itemId, messageId: itemId.split(':')[0], text, ts: ctx.now(), segmentIndex, parentToolUseId }]));
      },
    };
  };

  /** A user message starts a scripted turn (SessionManager.writeUser): the item, the §9.4 auto-title, the running phase. */
  const startTurn = (c: Conversation, messages: { id?: string; text: string }[]) => {
    const id = c.id;
    const state = ctx.liveState(c);
    const segmentIndex = Math.max(0, c.segments.length - 1);
    const turn = ctx.uuid().slice(0, 8);
    ctx.pushItems(id, messages.map((m, i) => ({
      kind: 'user' as const, id: i === messages.length - 1 ? `u-${turn}` : (m.id ?? `u-${ctx.uuid().slice(0, 8)}`), text: m.text, ts: ctx.now(), segmentIndex,
      ...(m.text.trim() === CONTINUE_PROMPT ? { synthetic: true } : {}),
    })));
    const first = messages[0]!.text;
    // §9.4 auto-title: the first prompt, one line of at most 80 characters, while the title was never set by the user.
    if ((c as { titleSource?: string }).titleSource !== 'user' && (!c.title || c.title === 'New session') && first.trim() !== CONTINUE_PROMPT) {
      c.title = first.trim().split('\n', 1)[0]!.replace(/\s+/g, ' ').slice(0, 80);
      ctx.emitSummaries();
    }
    ctx.touch(c);
    setPhase(c, { phase: 'running', pid: state.pid ?? 48_900 });
    runTurn(c, turn, messages.map((m) => m.text).join('\n\n'), segmentIndex);
  };

  /** §5.8 message queue: once the turn ends, an "interrupt and send" message goes alone, otherwise everything queued in one turn. */
  const flushQueue = (c: Conversation) => {
    const s = ctx.liveState(c);
    const queued = s.queuedMessages ?? [];
    if (!queued.length || s.phase !== 'idle') return;
    const batch = queued[0]!.interrupt ? queued.slice(0, 1) : queued.slice();
    const rest = queued.slice(batch.length);
    ctx.setLive({ ...s, queuedMessages: rest.length ? rest : undefined });
    startTurn(c, batch);
  };

  /**
   * Send now on CLI 2.1.292 (SessionManager.send, TF 5.4): the running turn steps aside for the person's message — what streams stops, a
   * running tool moves to the background ("Moved to background", not an error), its cards go with its script — and nothing is interrupted.
   */
  const preemptTurn = (c: Conversation) => {
    const id = c.id;
    cancelTimers(id);
    const s = ctx.liveState(c);
    const touched: ChatItem[] = [];
    for (const it of itemsOf(id)) {
      if ((it.kind === 'assistant_text' || it.kind === 'thinking') && it.streaming) touched.push({ ...it, streaming: false });
      else if (it.kind === 'tool_use' && it.status === 'running') touched.push({ ...it, status: 'done', result: { text: '', isError: false, movedToBackground: true } });
    }
    for (const p of s.pendingPermissions) waiting.delete(p.requestId);
    if (touched.length) ctx.pushItems(id, touched);
    if (s.pendingPermissions.length) ctx.setLive({ ...s, pendingPermissions: [] });
  };

  /** Interrupts the running scripted turn (SessionManager.interrupt): open items finish, a note marks it, the session idles. */
  const interruptTurn = (c: Conversation) => {
    const id = c.id;
    cancelTimers(id);
    const s = ctx.liveState(c);
    const touched: ChatItem[] = [];
    for (const it of itemsOf(id)) {
      if ((it.kind === 'assistant_text' || it.kind === 'thinking') && it.streaming) touched.push({ ...it, streaming: false });
      else if (it.kind === 'tool_use' && it.status === 'running') touched.push({ ...it, status: 'error', result: { text: 'Interrupted by user', isError: true } });
    }
    for (const p of s.pendingPermissions) waiting.delete(p.requestId);
    if (touched.length || s.phase === 'running' || s.phase === 'requires_action') {
      touched.push({ kind: 'system_note', id: `note-${ctx.uuid().slice(0, 8)}`, level: 'info', text: 'Interrupted by user', ts: ctx.now(), segmentIndex: Math.max(0, c.segments.length - 1) });
    }
    if (touched.length) ctx.pushItems(id, touched);
    ctx.setLive({ ...s, phase: 'idle', pendingPermissions: [] });
  };

  const finishTurn = (c: Conversation, turn: string, segmentIndex: number, text: string, delay = 200) => {
    const seq = sequence(c.id);
    seq.step(delay, () => undefined);
    seq.stream(`msg_${turn}_end:0`, text, segmentIndex);
    seq.step(120, () => {
      const started = itemsOf(c.id).find((i) => i.id === `u-${turn}`)?.ts ?? ctx.now() - 4_000;
      ctx.pushItems(c.id, [{ kind: 'turn_result', id: `result-${turn}`, durationMs: Math.max(800, ctx.now() - started), costUsd: 0.02, isError: false, ts: ctx.now(), segmentIndex }]);
      const s = ctx.liveState(c);
      setPhase(c, { phase: s.pendingPermissions.length ? 'requires_action' : 'idle', contextTokens: (s.contextTokens ?? 12_000) + 1_800 });
      ctx.touch(c);
      flushQueue(c);
    });
  };

  const runTurn = (c: Conversation, turn: string, prompt: string, segmentIndex: number) => {
    const id = c.id;
    const file = fileTree(c.cwd).find((f) => f.startsWith('src/') && /\.tsx?$/.test(f)) ?? 'src/index.ts';
    const abs = `${c.cwd}/${file}`;
    // "clean …" asks to remove the build output: a request the CLI marks to confirm deliberately and never remember (TF 5.5), so the
    // mock shows that card — Deny first, no Always allow, no ↵ / `a` approve.
    const wantsClean = /\bclean\b/i.test(prompt);
    const wantsCommand = wantsClean || /\b(test|tests|run|npm|build|lint|install|check)\b/i.test(prompt);
    const seq = sequence(id);
    seq.step(220, () => ctx.pushItems(id, [{ kind: 'thinking', id: `msg_${turn}:0`, text: 'Reading the request', streaming: true, ts: ctx.now(), segmentIndex }]));
    seq.step(480, () => ctx.pushItems(id, [{
      kind: 'thinking', id: `msg_${turn}:0`, ts: ctx.now(), segmentIndex,
      text: `The request: "${prompt.split('\n')[0]!.slice(0, 80)}". Look at ${file} first, then make the smallest change that does it.`,
    }]));
    seq.stream(`msg_${turn}:1`, `I'll start with \`${file.split('/').at(-1)}\` to see how it is put together.`, segmentIndex);
    const read: ToolItem = { kind: 'tool_use', id: `msg_${turn}:2`, toolUseId: `toolu_read_${turn}`, name: 'Read', input: { file_path: abs }, status: 'running', ts: 0, segmentIndex };
    seq.step(260, () => ctx.pushItems(id, [{ ...read, ts: ctx.now() }]));
    seq.step(520, () => ctx.pushItems(id, [{
      ...read, ts: ctx.now(), status: 'done',
      result: { text: '     1\timport { StyleSheet } from \'react-native\';\n     2\t…', isError: false, structured: { type: 'text', file: { filePath: abs, numLines: 58, startLine: 1, totalLines: 58 } } },
    }]));

    if (wantsCommand) {
      const command = wantsClean ? 'rm -rf dist' : /\btest/i.test(prompt) ? 'npm test -- CarerHome' : 'npm run lint';
      const bash: ToolItem = {
        kind: 'tool_use', id: `msg_${turn}:3`, toolUseId: `toolu_bash_${turn}`, name: 'Bash', status: 'running', ts: 0, segmentIndex,
        input: { command, description: wantsClean ? 'Remove the build output' : command.includes('test') ? 'Run the CarerHome tests' : 'Lint the project' },
      };
      seq.step(300, () => {
        ctx.pushItems(id, [{ ...bash, ts: ctx.now() }]);
        const request: PermissionRequest = {
          requestId: `perm-${turn}`, toolName: 'Bash', displayName: 'Bash', toolUseId: bash.toolUseId, input: bash.input,
          title: `Run ${command}?`, description: (bash.input as { description: string }).description,
          // A suppressed request reaches the renderer without suggestions: main drops them (ARCHITECTURE §5.8).
          ...(wantsClean
            ? { suppressAlwaysAllowRule: true, defaultToNo: true }
            : { suggestions: [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: `${command.split(' -- ')[0]}:*` }], behavior: 'allow', destination: 'localSettings' }] }),
          createdAt: ctx.now(),   // stamped on arrival, as SessionManager does
        };
        waiting.set(request.requestId, { turn, segmentIndex });
        const s = ctx.liveState(c);
        setPhase(c, { phase: 'requires_action', pendingPermissions: [...s.pendingPermissions, request] });
      });
      return;
    }

    const edit: ToolItem = {
      kind: 'tool_use', id: `msg_${turn}:3`, toolUseId: `toolu_edit_${turn}`, name: 'Edit', status: 'running', ts: 0, segmentIndex,
      input: { file_path: abs, old_string: '  header: { flexDirection: \'row\', alignItems: \'center\', gap: 12 },', new_string: '  header: { flexDirection: \'row\', alignItems: \'center\', gap: spacing.md },\n  headerCompact: { paddingHorizontal: spacing.sm },' },
    };
    seq.step(320, () => ctx.pushItems(id, [{ ...edit, ts: ctx.now() }]));
    seq.step(600, () => {
      ctx.pushItems(id, [{
        ...edit, ts: ctx.now(), status: 'done',
        result: {
          text: 'The file has been updated.', isError: false,
          structured: {
            filePath: abs, oldString: '', newString: '', originalFile: null, userModified: false, replaceAll: false,
            structuredPatch: [{
              oldStart: 45, oldLines: 3, newStart: 45, newLines: 4,
              lines: ['   screen: { flex: 1, padding: spacing.lg, gap: spacing.md },', "-  header: { flexDirection: 'row', alignItems: 'center', gap: 12 },", "+  header: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },", '+  headerCompact: { paddingHorizontal: spacing.sm },', '   compact: { gap: spacing.sm },'],
            }],
          },
        },
      }]);
      finishTurn(c, turn, segmentIndex, 'Done. The header gap now comes from `spacing.md`, and compact windows get their own horizontal padding.');
    });
  };

  // Background work (sub-agents / workflows / background tasks): conversations.{backgroundTasks,stopBackgroundTask,agentTranscript}.
  const backgroundMock = createBackgroundMock(ctx);

  const conversations: SessionMock['conversations'] = {
    ...backgroundMock.conversations,
    create: (projectId, opts) => {
      const p = ctx.findProject(projectId);
      const account = ctx.accountById(opts.accountId);
      // Like SessionManager.create: a Grok account only while the Mac runs Grok sessions (AppInfo.grokBinary, the `grok` scenario).
      const refused = newSessionUnavailable(account, !!data.grokBinary, data.copilotBinary !== undefined, data.codexBinary !== undefined);
      if (refused) return ctx.fail(refused);
      const worktree = opts.worktree
        ? {
          path: `${data.settings.worktreesRoot}/${p.path.split('/').at(-1)}/${opts.worktree.branch.replace(/\//g, '-')}`, branch: opts.worktree.branch,
          baseBranch: opts.worktree.baseBranch ?? data.branchByCwd.get(p.path) ?? 'main', createdByApp: true,
        }
        : undefined;
      const c: Conversation = {
        id: `conv-${ctx.uuid().slice(0, 8)}`, projectId, title: opts.title ?? 'New session', cwd: worktree?.path ?? p.path,
        createdAt: ctx.now(), updatedAt: ctx.now(), model: opts.model, permissionMode: opts.permissionMode ?? data.settings.defaultPermissionMode,
        segments: [], origin: 'app', initialAccountId: opts.accountId, worktree,
      };
      // Like SessionManager.create: the pick (null = model default), else settings.defaultEffort, clamped to the account's model. A Grok
      // session's model and effort are agentSettings.grok's (§2e), its levels Grok's (no max).
      const requested = opts.effort === undefined ? data.settings.defaultEffort : opts.effort;
      if (providerOf(account) === 'grok') {
        delete c.model;
        const effort = effortForModel(requested, account?.models, opts.model ?? account?.models?.find((m) => m.isDefault)?.value);
        c.agentSettings = { grok: { ...(opts.model ? { model: opts.model } : {}), ...(effort && effort !== 'max' ? { effort } : {}) } };
      } else {
        const effort = effortForModel(requested, account?.models, opts.model);
        if (effort) c.effort = effort;
      }
      data.conversations.push(c);
      if (worktree) data.branchByCwd.set(worktree.path, worktree.branch);
      data.items.set(c.id, []);
      ctx.logActivity({ kind: 'session_created', text: `Started ${c.title} in ${p.name}`, projectId, conversationId: c.id, accountId: opts.accountId });
      ctx.emit({ type: 'conversation.updated', conversation: c });
      ctx.emitSummaries();
      return ctx.reply(c);
    },
    importDiscovered: (projectId, session) => {
      const c: Conversation = {
        id: `conv-${ctx.uuid().slice(0, 8)}`, projectId, title: session.title, cwd: session.cwd,
        createdAt: session.lastModified, updatedAt: ctx.now(), permissionMode: data.settings.defaultPermissionMode, origin: 'imported',
        initialAccountId: session.accountId,
        segments: [{
          id: `seg-${ctx.uuid().slice(0, 8)}`, index: 0, accountId: session.accountId ?? data.accounts[0]!.id, configDir: session.configDir,
          claudeSessionId: session.sessionId, transcriptPath: session.transcriptPath, startedAt: session.lastModified,
        }],
      };
      data.conversations.push(c);
      const d = data.discovered.find((x) => x.sessionId === session.sessionId);
      if (d) d.linkedConversationId = c.id;
      data.items.set(c.id, [{ kind: 'user', id: `${c.id}-u0`, text: session.firstPrompt ?? session.title, ts: session.lastModified, segmentIndex: 0 }]);
      ctx.emit({ type: 'conversation.updated', conversation: c });
      ctx.emitSummaries();
      return ctx.reply(c);
    },
    open: (id, opts) => {
      const c = ctx.findConversation(id);
      const items = data.items.get(id) ?? [];
      // Like SessionManager.open: `limit` returns the newest page and what is left before it.
      const limit = opts?.limit;
      if (typeof limit !== 'number' || !Number.isInteger(limit) || limit < 1) return ctx.reply({ conversation: c, items, live: ctx.liveState(c) });
      const page = historyWindow(items, items.length, limit);
      return ctx.reply({ conversation: c, items: page.items, live: ctx.liveState(c), ...(page.earlier ? { earlier: page.earlier } : {}) });
    },
    loadEarlier: (id, beforeItemId, limit) => {
      ctx.findConversation(id);
      const items = data.items.get(id) ?? [];
      const at = items.findIndex((i) => i.id === beforeItemId);
      if (at < 0) return ctx.fail('This part of the conversation changed. Open the session again to load it.');
      const page = historyWindow(items, at, limit);
      return ctx.reply(page.earlier ? { items: page.items, earlier: page.earlier } : { items: page.items });
    },
    rename: (id, title) => {
      const c = ctx.findConversation(id);
      c.title = title;
      Object.assign(c, { titleSource: 'user' });   // ARCHITECTURE §9.4: a user rename is never overwritten by auto-titles
      ctx.touch(c);
      ctx.emitSummaries();
      return ctx.reply(c);
    },
    archive: (id) => {
      const c = ctx.findConversation(id);
      o.closeFor?.(c.id);   // as main: a window of it closes, giving nothing back (ARCHITECTURE §5.10 closeFor)
      c.archived = true;
      c.archivedAt = ctx.now();
      ctx.touch(c);
      ctx.emitSummaries();
      return ctx.reply(undefined);
    },
    clearContext: (id, opts) => {
      // The mock's version of a fresh context: the seam item, and everything above it left exactly where it is. Refused as main refuses
      // it (SessionManager.assertCanClearContext): a turn, the mock's background work, or messages queued.
      const c = ctx.findConversation(id);
      const live = ctx.data.live.get(id);
      if (live?.phase === 'running' || live?.phase === 'requires_action') return ctx.fail(CLEAR_BUSY_MESSAGE);
      if ((ctx.data.backgroundCounts.get(id)?.running ?? 0) > 0) return ctx.fail(CLEAR_BACKGROUND_MESSAGE);
      if (live?.queuedMessages?.length) return ctx.fail(CLEAR_QUEUED_MESSAGE);
      const items = ctx.data.items.get(id) ?? [];
      const segmentIndex = (items.at(-1)?.segmentIndex ?? 0) + 1;
      const accountId = ctx.data.live.get(id)?.accountId ?? c.initialAccountId ?? '';
      ctx.pushItems(id, [{
        kind: 'account_switch', id: `switch:mock-clear-${segmentIndex}`, fromAccountId: accountId, toAccountId: accountId,
        ts: ctx.now(), segmentIndex, handoffMode: 'clean', cleared: true,
      }]);
      // Whatever followed `/clear` on the line: it lands in the fresh context as the owner's own first message.
      const rest = typeof opts?.message === 'string' ? opts.message.trim() : '';
      if (rest) {
        ctx.pushItems(id, [{ kind: 'user', id: `user:mock-clear-${segmentIndex}`, text: rest, ts: ctx.now(), segmentIndex }]);
      }
      return ctx.reply(undefined);
    },
    unarchive: (id) => {
      // Both keys go, like the store: "not archived" is the key absent, never `archived: false`.
      const c = ctx.findConversation(id);
      delete c.archived;
      delete c.archivedAt;
      ctx.touch(c);
      ctx.emitSummaries();
      return ctx.reply(undefined);
    },
    previewRemove: (id) => {
      // What a full removal destroys (SessionManager.previewRemove): one entry per segment, since every account handoff writes its
      // own transcript under its own profile (TF 3.1). `file-history/<sid>/` is listed apart from the transcripts — those are copies
      // of the owner's own source files. Sizes and counts are placeholders.
      const c = ctx.findConversation(id);
      const transcripts = c.segments.map((seg) => ({
        path: seg.transcriptPath,
        accountAlias: ctx.accountById(seg.accountId)?.alias ?? 'account',
        sizeBytes: 184_311 + seg.index * 96_400,
      }));
      const profileOf = (transcriptPath: string) => transcriptPath.replace(/\/projects\/.*$/, '');
      const fileHistory = c.segments.map((seg) => ({
        path: `${profileOf(seg.transcriptPath)}/file-history/${seg.claudeSessionId}`,
        fileCount: 3 + seg.index,
      }));
      const otherPaths = c.segments.flatMap((seg) => [
        seg.transcriptPath.replace(/\.jsonl$/, ''),                       // the <sid>/ subagent sidecar
        seg.transcriptPath.replace(/\.jsonl$/, '.desktop-released.json'),
        `${profileOf(seg.transcriptPath)}/tasks/${seg.claudeSessionId}`,
      ]);
      const worktree = mockWorktreePreview(ctx, c);
      // A worktree the app did not create is never removed; the dialog says so instead of silently skipping it.
      const blocked: RemovalObstacle[] = c.worktree && !c.worktree.createdByApp
        ? [{ what: c.worktree.path, reason: "MuxCode didn't create this worktree, so it stays.", kind: 'worktree' }]
        : [];
      const out = { transcripts, fileHistory, otherPaths, blocked };
      return ctx.reply(worktree ? { ...out, worktree } : out);
    },
    remove: (id, opts) => {
      // In the mock nothing is on disk, so the result reports what the options asked for: the paths previewRemove listed as the
      // ones that go, and the same `blocked` entries it listed as the ones that stay. The notice is built from this, not from `opts`.
      const c = ctx.findConversation(id);
      const deleted = opts?.transcripts ? c.segments.map((seg) => seg.transcriptPath).filter((p): p is string => !!p) : [];
      const worktreeRemoved = !!opts?.worktree && !!c.worktree?.createdByApp;
      if (worktreeRemoved && c.worktree) deleted.push(c.worktree.path);
      const blocked: RemovalObstacle[] = opts?.worktree && c.worktree && !c.worktree.createdByApp
        ? [{ what: c.worktree.path, reason: "MuxCode didn't create this worktree, so it stays.", kind: 'worktree' }]
        : [];
      data.conversations.splice(data.conversations.indexOf(c), 1);
      data.live.delete(id);
      data.items.delete(id);
      o.closeFor?.(c.id);
      ctx.emitSummaries();
      return ctx.reply({ removed: true, deleted, worktreeRemoved, blocked });
    },
    send: (id, text, opts) => {
      const c = ctx.findConversation(id);
      // Like main's Grok branch: a refused command never reaches grok (TF 10.7, TF 10.3).
      const refused = isGrok(c) ? grokSlashRefusal(text) : undefined;
      if (refused) return ctx.fail(refused);
      const state = ctx.liveState(c);
      const account = ctx.accountById(state.accountId);
      const busy = state.phase === 'running' || state.phase === 'starting' || state.phase === 'requires_action';
      if (busy) {
        // §5.8 message queue: held until the running turn ends. Send now plays 2.1.292's, the mock's CLI: the message reaches Claude at
        // once, nothing is interrupted (a running tool moves to the background) and what was queued waits for its turn; a slash command
        // never goes now and queues like ↵.
        const now = opts?.interrupt === true && !text.trimStart().startsWith('/');
        if (now && state.phase !== 'starting') {
          preemptTurn(c);
          startTurn(c, [{ text }]);
          return ctx.reply(undefined);
        }
        ctx.setLive({ ...state, queuedMessages: [...(state.queuedMessages ?? []), { id: ctx.uuid(), text, ts: ctx.now() }] });
        return ctx.reply(undefined);
      }
      if (state.phase === 'limited') return ctx.fail(`${account?.alias ?? 'This account'} isn't available for new requests`);
      if (account && (account.status === 'needs_signin' || account.status === 'error')) return ctx.fail(notConnectedText(account));
      startTurn(c, [...(state.queuedMessages ?? []), { text }]);
      if (state.queuedMessages?.length) ctx.setLive({ ...ctx.liveState(c), queuedMessages: undefined });
      return ctx.reply(undefined);
    },
    dequeue: (id, messageId) => {
      const c = ctx.findConversation(id);
      const s = ctx.liveState(c);
      const queued = s.queuedMessages ?? [];
      const taken = messageId === undefined ? queued : queued.filter((m) => m.id === messageId);
      if (taken.length) {
        const rest = queued.filter((m) => !taken.includes(m));
        ctx.setLive({ ...s, queuedMessages: rest.length ? rest : undefined });
      }
      return ctx.reply(taken.map((m) => m.text));
    },
    // As SessionManager: nothing to stop with no turn running; the interrupted turn's end sends what is queued, unless `holdQueue` keeps
    // it for the owner's next send.
    interrupt: (id, opts) => {
      const c = ctx.findConversation(id);
      const phase = ctx.liveState(c).phase;
      if (phase !== 'running' && phase !== 'requires_action') return ctx.reply(undefined);
      interruptTurn(c);
      if (opts?.holdQueue !== true) flushQueue(c);
      return ctx.reply(undefined);
    },
    stop: (id) => {
      const c = ctx.findConversation(id);
      cancelTimers(id);
      ctx.setLive({ ...ctx.liveState(c), phase: 'closed', pid: undefined, pendingPermissions: [] });
      return ctx.reply(undefined);
    },
    setModel: (id, model) => {
      const c = ctx.findConversation(id);
      if (isGrok(c)) {
        // A Grok session's model is agentSettings.grok's: the Claude model stays for a later Claude segment (§2e).
        if (!ctx.accountById(ctx.currentAccountId(c))?.models?.some((m) => m.value === model)) return ctx.fail(`Grok doesn't offer ${model} on this account`);
        c.agentSettings = { ...c.agentSettings, grok: { ...c.agentSettings?.grok, model } };
        ctx.touch(c);
        ctx.setLive(withEffort({ ...ctx.liveState(c), model }, c));
        return ctx.reply(undefined);
      }
      c.model = model;
      ctx.touch(c);
      ctx.setLive(withEffort({ ...ctx.liveState(c), model }, c));
      return ctx.reply(undefined);
    },
    // list_models control request: the session's selectable catalog. In the mock that is the account's initialize models (SessionManager
    // falls back to Account.models when there is no live process, and a local session's list_models equals initialize).
    slashCommands: (id) => {
      // A Grok session lists grok's own commands, less the ones MuxCode refuses (main filters what it sends, §2e).
      const c = id ? data.conversations.find((x) => x.id === id) : undefined;
      if (c && isGrok(c)) return ctx.reply(grokSlashMenu(MOCK_GROK_SLASH_COMMANDS.map((x) => ({ ...x }))));
      return ctx.reply(MOCK_SLASH_COMMANDS.map((x) => ({ ...x })));
    },
    // Like AttachmentStore.save: the same name and cap rules, a content hash prefix (FNV-1a here: no crypto in a plain browser), nothing
    // written anywhere. The path is where main would have put it.
    saveAttachment: (id, file) => {
      ctx.findConversation(id);
      const data = file?.data;
      if (!(data instanceof Uint8Array)) return ctx.fail('Nothing to attach');
      if (data.byteLength > MAX_ATTACHMENT_BYTES) return ctx.fail(attachmentTooLargeMessage(file.name, data.byteLength));
      return ctx.reply(`${ctx.home}/.muxcode/attachments/${id}/${attachmentFileName(mockContentHash(data), file.name, file.type)}`);
    },
    listModels: (id) => {
      const c = ctx.findConversation(id);
      return ctx.reply(ctx.accountById(ctx.currentAccountId(c))?.models ?? []);
    },
    setEffort: (id, effort) => {
      const c = ctx.findConversation(id);
      if (effort !== null && !isEffortLevel(effort)) return ctx.fail(`Unknown effort level: ${String(effort)}`);
      if (isGrok(c)) {
        const grok = { ...c.agentSettings?.grok };
        if (effort) grok.effort = effort;
        else delete grok.effort;
        c.agentSettings = { ...c.agentSettings, grok };
        ctx.touch(c);
        ctx.setLive(withEffort(ctx.liveState(c), c));
        return ctx.reply(undefined);
      }
      if (effort) c.effort = effort;
      else delete c.effort;
      ctx.touch(c);
      ctx.setLive(withEffort(ctx.liveState(c), c));
      return ctx.reply(undefined);
    },
    setUltracode: (id, on) => {
      const c = ctx.findConversation(id);
      const grokOff = grokRefusal(c, 'ultracode');
      if (grokOff) return ctx.fail(grokOff);
      const s = ctx.liveState(c);
      // Ultracode cannot run on a model without xhigh (the CLI's get_settings ultracodeAvailable is false, TF 5.10); main then reverts
      // the toggle with a warn notice. The mock refuses the call instead, which the renderer reports as a failed change.
      if (on && !supportsUltracode(findModelInfo(ctx.accountById(s.accountId)?.models, s.model ?? c.model ?? 'default'))) {
        return ctx.fail('ultracode is not available');
      }
      if (on) c.ultracode = true;
      else delete c.ultracode;
      ctx.touch(c);
      ctx.setLive(withUltracode(ctx.liveState(c), c));
      return ctx.reply(undefined);
    },
    setChrome: (id, on) => {
      const c = ctx.findConversation(id);
      const grokOff = grokRefusal(c, 'chrome');
      if (grokOff) return ctx.fail(grokOff);
      if (on) c.chrome = true;
      else delete c.chrome;
      ctx.touch(c);
      ctx.setLive(withChrome(ctx.liveState(c), c));
      return ctx.reply(undefined);
    },
    checkChrome: (id) => {
      const c = ctx.findConversation(id);
      const s = withChrome(ctx.liveState(c), c);
      ctx.setLive(s);
      return ctx.reply(s.chrome);
    },
    selectChromeBrowser: (id, deviceId) => {
      const c = ctx.findConversation(id);
      const s = ctx.liveState(c);
      if (!s.chrome?.launched) return ctx.fail('Claude in Chrome is not running in this session');
      if (!s.chrome.browsers?.some((b) => b.deviceId === deviceId)) return ctx.fail("That browser isn't connected");
      const next: LiveSessionState = { ...s, chrome: { ...s.chrome, pairedDeviceId: deviceId, checkedAt: Date.now() } };
      ctx.setLive(next);
      return ctx.reply(next.chrome);
    },
    setBrowserProfile: (id, profileId) => {
      const c = ctx.findConversation(id);
      const grokOff = grokRefusal(c, 'agentBrowser');
      if (grokOff) return ctx.fail(grokOff);
      if (profileId !== null && !ctx.data.browserProfiles.some((p) => p.id === profileId)) return ctx.fail('Unknown browser profile');
      if (profileId) c.browserProfileId = profileId;
      else delete c.browserProfileId;
      ctx.touch(c);
      const s = ctx.liveState(c);
      const running = s.pid !== undefined && s.phase !== 'closed';
      ctx.setLive({ ...s, browser: profileId ? { profileId, connected: running, sites: [] } : undefined });
      return ctx.reply(undefined);
    },
    setPermissionMode: (id, mode: PermissionMode) => {
      const c = ctx.findConversation(id);
      const unsupported = isGrok(c) ? permissionModeUnavailableReason(mode, 'grok') : undefined;
      if (unsupported) return ctx.fail(unsupported);
      c.permissionMode = mode;
      ctx.touch(c);
      ctx.setLive({ ...ctx.liveState(c), permissionMode: mode });
      return ctx.reply(undefined);
    },
    respondPermission: (id, requestId, decision) => {
      const c = ctx.findConversation(id);
      const s = ctx.liveState(c);
      const request = s.pendingPermissions.find((p) => p.requestId === requestId);
      if (!request) return ctx.fail(`No pending permission request ${requestId}`);
      // Like main: "Always allow" only accepts the request's own CLI suggestions — except an ExitPlanMode approval, which also accepts
      // the two documented session-scoped setMode answers (matchingExitPlanModeSuggestions), so the mock rejects exactly what main rejects.
      // A suppressed request (TF 5.5) takes none at all, with main's own sentence.
      if (decision.behavior === 'allow' && Array.isArray(decision.updatedPermissions) && decision.updatedPermissions.length) {
        try {
          refuseSuppressedUpdates(request, decision.updatedPermissions);
          if (request.toolName === 'ExitPlanMode') matchingExitPlanModeSuggestions(decision.updatedPermissions, request.suggestions);
          else matchingPermissionSuggestions(decision.updatedPermissions, request.suggestions);
        } catch (e) {
          return ctx.fail(e instanceof Error ? e.message : String(e));
        }
      }
      const rest = s.pendingPermissions.filter((p) => p.requestId !== requestId);
      if (request.denyEndsTurn && decision.behavior === 'deny') {
        // Grok's reject ends its whole turn (TF 10.5): the call is denied, a note says why the turn stopped, and the owner's note goes out
        // as the next message once it has (grok design D26) — through the queue, where the owner can still see it. A plain deny's message
        // is no note (denyEndsTurnNote), and a note that is a command MuxCode refuses is refused as send refuses it, the card still waiting.
        const refused = denyNoteRefusal(decision.message);
        if (refused) return ctx.fail(refused);
        const segmentIndex = Math.max(0, c.segments.length - 1);
        const denied = itemsOf(id).find((i): i is ToolItem => i.kind === 'tool_use' && i.toolUseId === request.toolUseId);
        if (denied) ctx.pushItems(id, [{ ...denied, status: 'denied', result: { text: DENIED_TEXT, isError: true } }]);
        ctx.pushItems(id, [{ kind: 'system_note', id: `note-${requestId}`, level: 'info', text: 'Grok stopped this turn because a tool was denied.', ts: ctx.now(), segmentIndex }]);
        const note = denyEndsTurnNote(decision.message);
        const queued = [...(s.queuedMessages ?? []), ...(note ? [{ id: ctx.uuid(), text: note, ts: ctx.now() }] : [])];
        waiting.delete(requestId);
        ctx.setLive({ ...s, pendingPermissions: rest, phase: rest.length ? 'requires_action' : 'idle', queuedMessages: queued.length ? queued : undefined });
        ctx.touch(c);
        flushQueue(c);
        return ctx.reply(undefined);
      }
      // A setMode update (an ExitPlanMode approval) changes the session's permission mode, like a CLI set_permission_mode.
      const setMode = decision.behavior === 'allow'
        ? (decision.updatedPermissions ?? []).find(
            (u): u is { type: 'setMode'; mode: PermissionMode } => !!u && typeof u === 'object' && (u as { type?: unknown }).type === 'setMode',
          )
        : undefined;
      if (setMode) {
        c.permissionMode = setMode.mode;
        ctx.touch(c);
      }
      ctx.setLive({ ...s, pendingPermissions: rest, phase: rest.length ? 'requires_action' : 'running', ...(setMode ? { permissionMode: setMode.mode } : {}) });
      const tool = itemsOf(id).find((i): i is ToolItem => i.kind === 'tool_use' && i.toolUseId === request.toolUseId);
      const script = waiting.get(requestId);
      waiting.delete(requestId);
      const turn = script?.turn ?? ctx.uuid().slice(0, 8);
      const segmentIndex = script?.segmentIndex ?? Math.max(0, c.segments.length - 1);
      const allow = decision.behavior === 'allow';

      if (tool) {
        later(id, allow ? 700 : 120, () => {
          const command = (tool.input as { command?: string }).command ?? '';
          const output = tool.name === 'Bash'
            ? command.includes('test')
              ? '> harbor-app@1.4.0 test\n> jest CarerHome\n\nPASS __tests__/CarerHome.test.tsx\n  CarerHome\n    ✓ renders greeting and avatar (24 ms)\n    ✓ truncates long carer names (9 ms)\n    ✓ matches compact snapshot (31 ms)\n\nTests:       3 passed, 3 total\nTime:        1.84 s'
              : command.startsWith('rm ') ? '' : 'Done in 2.1s.'
            : 'The file has been updated.';
          ctx.pushItems(id, [allow
            ? { ...tool, status: 'done', result: { text: output, isError: false, ...(tool.name === 'Bash' ? { structured: { stdout: output, stderr: '', interrupted: false } } : {}) } }
            : { ...tool, status: 'denied', result: { text: DENIED_TEXT, isError: true } }]);
        });
      }
      if (rest.length === 0) {
        const cleaned = tool?.name === 'Bash' && String((tool.input as { command?: unknown }).command ?? '').startsWith('rm ');
        const reply = allow
          ? cleaned ? 'Removed the build output.' : script ? 'All three CarerHome tests pass, including the compact snapshot.' : 'Done. Tell me if you want me to keep going.'
          : "Okay, I won't run that. Let me know how you'd like to continue.";
        finishTurn(c, turn, segmentIndex, reply, allow ? 1_000 : 300);
      }
      return ctx.reply(undefined);
    },
    scheduleResumeAtReset: (id) => {
      const c = ctx.findConversation(id);
      const s = ctx.liveState(c);
      ctx.setLive({ ...s, scheduledResumeAt: s.limit?.resetsAt ?? ctx.now() + HOUR });
      return ctx.reply(undefined);
    },
    cancelScheduledResume: (id) => {
      const c = ctx.findConversation(id);
      ctx.setLive({ ...ctx.liveState(c), scheduledResumeAt: undefined });
      return ctx.reply(undefined);
    },
    terminalCommand: (id) => {
      const c = ctx.findConversation(id);
      if (isGrok(c)) return ctx.fail(GROK_NO_TERMINAL);   // like main (D18): never `claude --resume <grok id>` with a Grok home
      const seg = c.segments.at(-1);
      const account = ctx.findAccount(ctx.currentAccountId(c));
      // Default account: CLAUDE_CONFIG_DIR stays unset; others pass the exact dir, shell-quoted.
      const quote = (v: string) => `'${v.replace(/'/g, `'\\''`)}'`;
      const prefix = account.configDir ? `CLAUDE_CONFIG_DIR=${quote(account.configDir)} ` : '';
      return ctx.reply(`cd ${quote(c.cwd)} && ${prefix}claude${seg ? ` --resume ${seg.claudeSessionId}` : ''}`);
    },
    tasks: (id) => {
      ctx.findConversation(id);
      return ctx.reply(ctx.tasksOf(data.items.get(id) ?? []));
    },
  };

  // The mock's files, per cwd: fileTree's paths with generated texts, editable in memory (files.open / write / create / rename / remove).
  interface MockFile { content: string; binary: boolean; truncated: boolean; size?: number; mtimeMs: number }
  const disks = new Map<string, { files: Map<string, MockFile>; dirs: Set<string> }>();
  const initialFile = (path: string): MockFile => {
    const ext = path.split('.').at(-1);
    const mtimeMs = ctx.t0 - HOUR;
    if (ext === 'png') return { content: '', binary: true, truncated: false, size: 48_213, mtimeMs };
    if (path === 'src/screens/CarerHome.tsx') return { content: CARER_HOME_SOURCE, binary: false, truncated: false, mtimeMs };
    if (path === 'src/routines/repeat.ts') return { content: REPEAT_SOURCE, binary: false, truncated: false, mtimeMs };
    if (path === 'src/data/shifts.fixture.json') {
      const content = `[\n${Array.from({ length: 60 }, (_, i) => `  { "id": "shift-${i + 1}", "carer": "carer-${(i % 4) + 1}", "start": "09:00", "end": "13:00" }`).join(',\n')}\n`;
      return { content, binary: false, truncated: true, size: 2_400_000, mtimeMs };
    }
    if (ext === 'json') return { content: '{\n  "name": "harbor-app",\n  "private": true,\n  "scripts": {\n    "test": "jest"\n  }\n}\n', binary: false, truncated: false, mtimeMs };
    if (ext === 'md') return { content: '# Harbor\n\nCarer scheduling app (placeholder project).\n', binary: false, truncated: false, mtimeMs };
    return { content: `// ${path}\nexport {};\n`, binary: false, truncated: false, mtimeMs };
  };
  const disk = (cwd: string) => {
    let d = disks.get(cwd);
    if (!d) {
      d = { files: new Map(fileTree(cwd).map((f) => [f, initialFile(f)])), dirs: new Set() };
      disks.set(cwd, d);
    }
    return d;
  };
  const allDirs = (cwd: string) => {
    const d = disk(cwd);
    const out = new Set(d.dirs);
    for (const f of d.files.keys()) for (let i = f.indexOf('/'); i > 0; i = f.indexOf('/', i + 1)) out.add(f.slice(0, i));
    return out;
  };
  const languageOf = (path: string) => {
    const ext = path.split('.').at(-1);
    return ext === 'tsx' ? 'tsx' : ext === 'ts' ? 'typescript' : ext === 'json' ? 'json' : ext === 'md' ? 'markdown' : undefined;
  };
  const stampOf = (f: MockFile): FileStamp => ({ mtimeMs: f.mtimeMs, size: f.size ?? f.content.length });
  const hashOf = (text: string) => {
    let h = 5381;
    for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) >>> 0;
    return h.toString(16);
  };
  const versionOf = (f: MockFile): FileVersion => ({ ...stampOf(f), hash: hashOf(f.content) });
  const outside = (path: string) => path.startsWith('/') || path.split('/').includes('..');
  const nextMtime = (cwd: string) => Math.max(ctx.now(), ...[...disk(cwd).files.values()].map((f) => f.mtimeMs + 1));

  const files: MuxApi['files'] = {
    list: (cwd, dir = '') => {
      const prefix = dir ? `${dir.replace(/\/+$/, '')}/` : '';
      const children = new Map<string, FileEntry>();
      for (const p of [...disk(cwd).files.keys(), ...allDirs(cwd)]) {
        if (!p.startsWith(prefix) || p === prefix.slice(0, -1)) continue;
        const [head, ...rest] = p.slice(prefix.length).split('/');
        const path = `${prefix}${head}`;
        if (!children.has(path)) children.set(path, entry(path, rest.length || allDirs(cwd).has(path) ? 'dir' : 'file'));
      }
      const list = [...children.values()].sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
      return ctx.reply(list);
    },
    read: (cwd, path) => {
      if (outside(path)) return ctx.fail('Path is outside the project');
      const f = disk(cwd).files.get(path);
      if (!f) return ctx.fail(`ENOENT: ${path}`);
      const language = languageOf(path);
      const preview: FilePreview = { path, content: f.content, truncated: f.truncated, binary: f.binary, size: f.size ?? f.content.length, ...(f.binary || !language ? {} : { language }) };
      return ctx.reply(preview);
    },
    search: (cwd, query, limit = 50) => {
      const q = query.toLowerCase();
      if (!q) return ctx.reply([]);
      const hits = [...disk(cwd).files.keys()].filter((f) => {
        let i = 0;
        for (const ch of f.toLowerCase()) if (ch === q[i]) i++;
        return i === q.length;
      });
      return ctx.reply(hits.slice(0, limit).map((f) => entry(f, 'file')));
    },
    open: (cwd, path) => {
      if (outside(path)) return ctx.fail('Path is outside the project');
      const f = disk(cwd).files.get(path);
      if (!f) return ctx.fail(`ENOENT: ${path}`);
      const language = languageOf(path);
      return ctx.reply<EditableFile>({
        path, content: f.binary ? '' : f.content, version: versionOf(f), binary: f.binary, tooLarge: false, bom: false,
        eol: f.content.includes('\r\n') ? 'crlf' : 'lf', readOnly: false, ...(language ? { language } : {}),
      });
    },
    write: (cwd, path, content, opts) => {
      if (outside(path)) return ctx.fail('Path is outside the project');
      const d = disk(cwd);
      const f = d.files.get(path);
      const expected = opts?.expected;
      if (expected && (!f || (versionOf(f).hash !== expected.hash))) return ctx.fail(FILE_CHANGED_MESSAGE);
      const next: MockFile = { content, binary: false, truncated: false, mtimeMs: nextMtime(cwd) };
      d.files.set(path, next);
      return ctx.reply(versionOf(next));
    },
    create: (cwd, path, kind) => {
      const problem = newPathError(path);
      if (problem) return ctx.fail(problem);
      const rel = path.trim().replace(/\/+$/, '');
      const d = disk(cwd);
      if (d.files.has(rel) || allDirs(cwd).has(rel)) return ctx.fail(`“${rel}” already exists`);
      if (kind === 'dir') d.dirs.add(rel);
      else d.files.set(rel, { content: '', binary: false, truncated: false, mtimeMs: nextMtime(cwd) });
      return ctx.reply(entry(rel, kind));
    },
    rename: (cwd, from, to) => {
      const problem = newPathError(to);
      if (problem) return ctx.fail(problem);
      const target = to.trim().replace(/\/+$/, '');
      const d = disk(cwd);
      if (target !== from && (d.files.has(target) || allDirs(cwd).has(target))) return ctx.fail(`“${target}” already exists`);
      if (d.files.has(from)) {
        const f = d.files.get(from)!;
        d.files.delete(from);
        d.files.set(target, f);
        return ctx.reply(entry(target, 'file'));
      }
      if (!allDirs(cwd).has(from)) return ctx.fail(`Not found: ${from}`);
      if (`${target}/`.startsWith(`${from}/`)) return ctx.fail("A folder can't be moved into itself");
      for (const [p, f] of [...d.files]) if (p.startsWith(`${from}/`)) { d.files.delete(p); d.files.set(target + p.slice(from.length), f); }
      for (const p of [...d.dirs]) if (p === from || p.startsWith(`${from}/`)) { d.dirs.delete(p); d.dirs.add(target + p.slice(from.length)); }
      return ctx.reply(entry(target, 'dir'));
    },
    remove: (cwd, path) => {
      const d = disk(cwd);
      if (!d.files.delete(path)) {
        if (!allDirs(cwd).has(path)) return ctx.fail(`Not found: ${path}`);
        for (const p of [...d.files.keys()]) if (p.startsWith(`${path}/`)) d.files.delete(p);
        for (const p of [...d.dirs]) if (p === path || p.startsWith(`${path}/`)) d.dirs.delete(p);
      }
      return ctx.reply(undefined);
    },
    versions: (cwd, paths) => {
      const d = disk(cwd);
      return ctx.reply(Object.fromEntries(paths.map((p) => {
        const f = d.files.get(p);
        return [p, f ? stampOf(f) : null];
      })));
    },
  };

  return { conversations, files };
}

// ---- static transcript detail ----------------------------------------------------------------------------------------

function seedTranscripts(ctx: MockContext, harborPath: string): void {
  const { data } = ctx;
  const main = data.items.get(MOCK_MAIN_CONVERSATION_ID);
  if (main) data.items.set(MOCK_MAIN_CONVERSATION_ID, carerHomeDetail(main, harborPath));
  if (data.items.has('conv-routine-editor') && data.conversations.some((c) => c.id === 'conv-routine-editor')) {
    const c = data.conversations.find((x) => x.id === 'conv-routine-editor')!;
    data.items.set(c.id, routineEditorShowcase(c.updatedAt, harborPath));
  }
  const chromeConv = data.conversations.find((x) => x.id === MOCK_CHROME_CONVERSATION_ID);
  if (chromeConv && data.items.has(chromeConv.id)) data.items.set(chromeConv.id, chromeShowcase(chromeConv.updatedAt));
  const browserConv = data.conversations.find((x) => x.id === MOCK_BROWSER_CONVERSATION_ID);
  if (browserConv && data.items.has(browserConv.id)) data.items.set(browserConv.id, agentBrowserShowcase(browserConv.updatedAt));
  const availability = data.live.get('conv-availability');
  if (availability && data.items.has('conv-availability')) {
    const c = data.conversations.find((x) => x.id === 'conv-availability')!;
    const bash = availability.pendingPermissions[0];
    const t = c.updatedAt;
    const edit: PermissionRequest = {
      requestId: 'perm-2', toolName: 'Edit', displayName: 'Edit', toolUseId: 'toolu_perm_2', title: 'Update the availability sync schedule?', createdAt: ctx.now(),
      input: {
        file_path: `${c.cwd}/src/sync/availability.ts`,
        old_string: "export const SYNC_INTERVAL = '15m';\nexport const RETRIES = 1;",
        new_string: "export const SYNC_INTERVAL = '5m';\nexport const RETRIES = 3;\nexport const BACKOFF_MS = 2_000;",
      },
    };
    if (bash) {
      bash.suggestions ??= [{ type: 'addRules', rules: [{ toolName: 'Bash', ruleContent: 'npm run db:generate:*' }], behavior: 'allow', destination: 'localSettings' }];
      availability.pendingPermissions = [bash, edit];
      data.items.get(c.id)!.push(
        { kind: 'user', id: 'u-avail-2', text: 'The availability sync drops updates after a retry. Regenerate the migration and tighten the schedule.', ts: t - 40_000, segmentIndex: 0 },
        { kind: 'assistant_text', id: 'msg_avail:0', messageId: 'msg_avail', text: 'The generated migration is stale, so I need to regenerate it before changing the schedule.', ts: t - 30_000, segmentIndex: 0 },
        { kind: 'tool_use', id: 'msg_avail:1', toolUseId: bash.toolUseId, name: 'Bash', input: bash.input, status: 'running', ts: t - 20_000, segmentIndex: 0 },
        { kind: 'tool_use', id: 'msg_avail:2', toolUseId: edit.toolUseId, name: 'Edit', input: edit.input, status: 'running', ts: t - 18_000, segmentIndex: 0 },
      );
    }
  }
}

/** A page screenshot for the mock's Claude in Chrome turn (an SVG, so it scales; ASCII text only for btoa). */
function mockPageShot(title: string, lines: string[], accent: string): string {
  const esc = (t: string) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const font = 'font-family="Helvetica, Arial, sans-serif"';
  const body = lines.map((l, i) => `<text x="72" y="${236 + i * 42}" ${font} font-size="24" fill="#4b4b48">${esc(l)}</text>`).join('');
  const buttonY = 268 + lines.length * 42;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" viewBox="0 0 1280 800"><rect width="1280" height="800" fill="#f7f7f5"/>`
    + `<rect width="1280" height="64" fill="#ffffff"/><rect x="40" y="22" width="132" height="20" rx="5" fill="${accent}"/>`
    + `<rect x="1040" y="20" width="200" height="24" rx="12" fill="#ececea"/><text x="72" y="160" ${font} font-size="44" font-weight="700" fill="#1f1f1e">${esc(title)}</text>`
    + `${body}<rect x="72" y="${buttonY}" width="196" height="54" rx="9" fill="${accent}"/><text x="118" y="${buttonY + 35}" ${font} font-size="22" fill="#ffffff">Continue</text></svg>`;
  return `data:image/svg+xml;base64,${btoa(svg)}`;
}

/** conv-onboarding-copy: a Claude in Chrome turn (TF 5.13) with screenshots, for `npm run dev` and the renderer tests. */
function chromeShowcase(t: number): ChatItem[] {
  const url = 'https://staging.harbor.example.com/onboarding';
  const shot = (title: string, lines: string[]) => ({ src: mockPageShot(title, lines, '#d97757'), mediaType: 'image/svg+xml' });
  const tool = (n: number, name: string, input: Record<string, unknown>, text: string, secondsAgo: number, images?: { src: string; mediaType: string }[]): ChatItem => ({
    kind: 'tool_use', id: `msg_chrome:${n}`, toolUseId: `toolu_chrome_${n}`, name: `mcp__claude-in-chrome__${name}`, input, status: 'done',
    ts: t - secondsAgo * 1000, segmentIndex: 0, result: { text, isError: false, ...(images ? { images } : {}) },
  });
  return [
    { kind: 'user', id: 'u-chrome-1', text: 'Walk through the onboarding flow on staging in Chrome and check the copy on each step.', ts: t - 90_000, segmentIndex: 0 },
    { kind: 'assistant_text', id: 'msg_chrome:0', messageId: 'msg_chrome', text: "I'll open the staging onboarding flow and screenshot each step.", ts: t - 88_000, segmentIndex: 0 },
    tool(1, 'tabs_context_mcp', { createIfEmpty: true }, JSON.stringify({ availableTabs: [{ tabId: 1204, title: 'New Tab', url: 'chrome://newtab/' }], tabGroupId: 88 }), 86),
    tool(2, 'navigate', { url, tabId: 1204 }, `Navigated to ${url}`, 80),
    tool(3, 'computer', { action: 'screenshot', tabId: 1204 }, '[image]', 76, [shot('Welcome to Harbor', ['Set up your berths in three steps.', 'You can change this later in Settings.'])]),
    tool(4, 'find', { query: 'Continue button', tabId: 1204 }, 'Found 1 match: ref_12 button "Continue"', 70),
    tool(5, 'computer', { action: 'left_click', ref: 'ref_12', tabId: 1204 }, 'Clicked ref_12', 66),
    tool(6, 'computer', { action: 'screenshot', tabId: 1204 }, '[image]', 62, [shot('Add your moorings', ['Step 2 of 3', 'Name each mooring and its length.'])]),
    {
      kind: 'assistant_text', id: 'msg_chrome:7', messageId: 'msg_chrome', ts: t - 58_000, segmentIndex: 0,
      text: 'Step 1 still says **berths** while step 2 says **moorings**. The product copy uses moorings, so step 1 should change to “Set up your moorings in three steps.”',
    },
    { kind: 'turn_result', id: 'result-chrome', durationMs: 32_400, costUsd: 0.06, isError: false, ts: t - 58_000, segmentIndex: 0 },
  ];
}

/** conv-calendar-import: an agent browser turn (§5.19) on the "Harbor tools" profile, with a screenshot. */
function agentBrowserShowcase(t: number): ChatItem[] {
  const url = 'https://calendar.example.com/team/harbor';
  const tool = (n: number, name: string, input: Record<string, unknown>, text: string, secondsAgo: number, images?: { src: string; mediaType: string }[]): ChatItem => ({
    kind: 'tool_use', id: `msg_browser:${n}`, toolUseId: `toolu_browser_${n}`, name: `mcp__muxcode-browser__${name}`, input, status: 'done',
    ts: t - secondsAgo * 1000, segmentIndex: 0, result: { text, isError: false, ...(images ? { images } : {}) },
  });
  return [
    { kind: 'user', id: 'u-browser-1', text: 'Import the harbour team calendar: open it in the browser and list the next three events.', ts: t - 70_000, segmentIndex: 0 },
    { kind: 'assistant_text', id: 'msg_browser:0', messageId: 'msg_browser', text: "I'll open the team calendar in the Harbor tools browser.", ts: t - 68_000, segmentIndex: 0 },
    tool(1, 'navigate', { url }, `Page: Harbor team — Calendar — ${url}`, 66),
    tool(2, 'snapshot', {}, `Page: Harbor team — Calendar — ${url}

- heading "Harbor team" [level=1] [ref=e3]
- list "Upcoming" [ref=e8]:
  - listitem: Mon 9:00 Pontoon inspection [ref=e9]
  - listitem: Tue 14:00 Fuel delivery [ref=e10]
  - listitem: Thu 8:30 Crane booking [ref=e11]`, 62),
    tool(3, 'click', { ref: 'e9', element: 'Pontoon inspection' }, `Clicked Pontoon inspection (e9).
Page: Pontoon inspection — ${url}/events/pontoon`, 58),
    tool(4, 'screenshot', {}, `Page: Pontoon inspection — ${url}/events/pontoon`, 55, [{ src: mockPageShot('Pontoon inspection', ['Monday 9:00 - 10:30', 'Berths 12-18, North pontoon'], '#6a9bcc'), mediaType: 'image/svg+xml' }]),
    {
      kind: 'assistant_text', id: 'msg_browser:5', messageId: 'msg_browser', ts: t - 50_000, segmentIndex: 0,
      text: 'The next three events are the pontoon inspection (Mon 9:00), the fuel delivery (Tue 14:00) and the crane booking (Thu 8:30).',
    },
    { kind: 'turn_result', id: 'result-browser', durationMs: 21_800, costUsd: 0.05, isError: false, ts: t - 50_000, segmentIndex: 0 },
  ];
}

/** The A SrMh4 main column on top of mockChat's "Carer home layout pass" items (ids and order unchanged, detail added). */
function carerHomeDetail(items: ChatItem[], harbor: string): ChatItem[] {
  const out: ChatItem[] = [];
  for (const it of items) {
    if (it.id === 'u-1' && it.kind === 'user') {
      const t = it.ts;
      out.push(
        { kind: 'user', id: 'u-0', text: "What's left on the carer home layout work?", ts: t - 6 * MIN, segmentIndex: 0 },
        { kind: 'thinking', id: 'msg_00:0', text: 'Check the recent commits and the screens folder before answering.', ts: t - 6 * MIN + 4_000, segmentIndex: 0 },
        {
          kind: 'tool_use', id: 'msg_00:1', toolUseId: 'toolu_git_log', name: 'Bash', status: 'done', ts: t - 6 * MIN + 6_000, segmentIndex: 0,
          input: { command: 'git log --oneline -4', description: 'Show recent commits' },
          result: {
            text: 'a1b2c3d fix(carer-home): responsive header row\n9f8e7d6 feat(theme): compact spacing scale\n5c4b3a2 refactor(shift-card): extract Avatar\n1a2b3c4 chore: bump expo sdk', isError: false,
            structured: { stdout: 'a1b2c3d fix(carer-home): responsive header row\n9f8e7d6 feat(theme): compact spacing scale\n5c4b3a2 refactor(shift-card): extract Avatar\n1a2b3c4 chore: bump expo sdk\n', stderr: '', interrupted: false },
          },
        },
        {
          kind: 'tool_use', id: 'msg_00:2', toolUseId: 'toolu_glob_screens', name: 'Glob', status: 'done', ts: t - 6 * MIN + 7_000, segmentIndex: 0,
          input: { pattern: 'src/screens/**/*.tsx' },
          result: { text: `${harbor}/src/screens/CarerHome.tsx\n${harbor}/src/screens/ShiftDetail.tsx`, isError: false, structured: { numFiles: 2, filenames: ['src/screens/CarerHome.tsx', 'src/screens/ShiftDetail.tsx'], durationMs: 12, truncated: false } },
        },
        {
          kind: 'assistant_text', id: 'msg_00:3', messageId: 'msg_00', ts: t - 6 * MIN + 12_000, segmentIndex: 0,
          text: 'Yesterday\'s session finished the spacing work:\n\n- `Avatar` is its own component\n- `theme/spacing` has a **compact** scale\n\nThe header overlap on narrow windows is still open, and the snapshot tests need updating.',
        },
        { kind: 'turn_result', id: 'result-0', durationMs: 14_200, costUsd: 0.05, isError: false, ts: t - 6 * MIN + 12_000, segmentIndex: 0 },
        { ...it, text: "Pick the carer home layout pass back up and track what's left as tasks." },
      );
      continue;
    }
    if (it.id === 'msg_01:0' && it.kind === 'tool_use') {
      out.push(
        { kind: 'assistant_text', id: 'msg_01:t', messageId: 'msg_01', text: 'Picked up the task list from the local session record — three items were still open when the previous session ended.', ts: it.ts, segmentIndex: it.segmentIndex },
        it,
        { kind: 'turn_result', id: 'result-1', durationMs: 8_400, costUsd: 0.03, isError: false, ts: it.ts, segmentIndex: it.segmentIndex },
      );
      continue;
    }
    if (it.id === 'u-2' && it.kind === 'user') {
      out.push({ ...it, text: `${it.text}\n\n@src/screens/CarerHome.tsx @src/components/ShiftCard.tsx` });
      continue;
    }
    if (it.id === 'msg_02:1' && it.kind === 'tool_use') {
      out.push({
        ...it,
        result: { text: '     1\timport { StyleSheet, Text, View } from \'react-native\';\n     2\timport { Avatar } from \'../components/Avatar\';\n     …', isError: false, structured: { type: 'text', file: { filePath: `${harbor}/src/screens/CarerHome.tsx`, numLines: 142, startLine: 1, totalLines: 142 } } },
      });
      continue;
    }
    if (it.id === 'msg_02:2' && it.kind === 'tool_use') {
      out.push({ ...it, result: { ...(it.result ?? { isError: false, text: '' }), structured: { mode: 'count', numFiles: 3, numMatches: 3, filenames: ['src/screens/CarerHome.tsx', 'src/screens/ShiftDetail.tsx', 'src/components/ShiftCard.tsx'] } } });
      continue;
    }
    if (it.id === 'msg_02:3' && it.kind === 'tool_use') {
      out.push({
        ...it,
        result: {
          text: 'The file has been updated.', isError: false,
          structured: {
            filePath: `${harbor}/src/screens/CarerHome.tsx`, userModified: false, replaceAll: false, originalFile: null,
            structuredPatch: [{
              oldStart: 61, oldLines: 5, newStart: 61, newLines: 6,
              lines: [
                ' export function CarerHome({ carer }: Props) {',
                '-  <View style={styles.header}>',
                '-    <Text style={styles.greeting}>Good morning</Text>',
                '+  <View style={[styles.header, compact && styles.compact]}>',
                '+    <Avatar size={40} source={carer.photo} />',
                '+    <Text style={styles.greeting} numberOfLines={1}>',
                '       {greeting}, {carer.firstName}',
                '     </Text>',
              ],
            }],
          },
        },
      });
      continue;
    }
    out.push(it);
  }
  return out;
}

/** Every transcript element in one session (visual QA of the renderer). Ends with a successful turn. */
function routineEditorShowcase(end: number, harbor: string): ChatItem[] {
  let t = end - 34 * MIN;
  const at = (seconds: number) => (t += seconds * 1000);
  const A = MOCK_ACCOUNT_IDS;
  const tool = (id: string, name: string, input: unknown, status: ToolItem['status'], result?: ToolItem['result'], parentToolUseId?: string, seg = 0): ToolItem =>
    ({ kind: 'tool_use', id, toolUseId: `toolu_${id.replace(/[^a-z0-9]/gi, '_')}`, name, input, status, result, parentToolUseId, ts: at(3), segmentIndex: seg });
  const agentId = 'toolu_msg_re1_2';
  const testOutput = [
    '> harbor-app@1.4.0 test',
    '> jest routines',
    '',
    'PASS src/routines/__tests__/repeat.test.ts',
    '  parseRepeat',
    '    ✓ reads a weekly rule with days (3 ms)',
    '    ✓ reads a daily rule (1 ms)',
    '    ✓ rejects monthly rules (1 ms)',
    '  formatRepeat',
    '    ✓ writes FREQ=WEEKLY with BYDAY (1 ms)',
    '    ✓ writes FREQ=DAILY (1 ms)',
    'PASS src/routines/__tests__/RoutineEditor.test.tsx',
    '  RoutineEditor',
    '    ✓ shows the day picker for weekly repeats (41 ms)',
    '    ✓ saves the selected days (28 ms)',
    '',
    'Test Suites: 2 passed, 2 total',
    'Tests:       7 passed, 7 total',
    'Time:        2.31 s',
  ].join('\n');

  return [
    { kind: 'user', id: 'u-re-1', text: 'Add weekly repeat rules to the routine editor, then run the routine tests.\n\n@src/routines/RoutineEditor.tsx @src/routines/repeat.ts', imageCount: 1, ts: at(0), segmentIndex: 0 },
    { kind: 'thinking', id: 'msg_re1:0', text: 'The editor stores a free-form `repeat` string today. A small RRULE-style helper keeps the UI simple and makes the tests straightforward.', ts: at(4), segmentIndex: 0 },
    { kind: 'assistant_text', id: 'msg_re1:1', messageId: 'msg_re1', text: "I'll check how routines are stored before changing the editor.", ts: at(2), segmentIndex: 0 },
    tool('msg_re1:2', 'Task', { description: 'Explore routine storage', prompt: 'Find where routines and their repeat field are stored and read.', subagent_type: 'Explore' }, 'done',
      { text: 'Routines are stored in src/routines/store.ts as plain objects; only RoutineEditor reads `repeat`.', isError: false }),
    tool('msg_sub1:0', 'Glob', { pattern: 'src/routines/**/*.ts' }, 'done', { text: '', isError: false, structured: { numFiles: 6, filenames: [] } }, agentId),
    tool('msg_sub1:1', 'Read', { file_path: `${harbor}/src/routines/store.ts` }, 'done', { text: '', isError: false, structured: { type: 'text', file: { numLines: 88 } } }, agentId),
    tool('msg_sub1:2', 'Grep', { pattern: 'repeat', path: 'src/routines' }, 'done', { text: '', isError: false, structured: { mode: 'count', numFiles: 2, numMatches: 7 } }, agentId),
    { kind: 'assistant_text', id: 'msg_sub1:3', text: 'Routines are stored in `src/routines/store.ts` as plain objects. `repeat` is a free-form string that only `RoutineEditor` reads, so a helper can own the format.', ts: at(2), segmentIndex: 0, parentToolUseId: agentId },
    tool('msg_re1:3', 'WebFetch', { url: 'https://docs.example.com/rrule/weekly', prompt: 'How are weekly BYDAY rules written?' }, 'done',
      { text: 'Weekly rules use FREQ=WEEKLY with BYDAY=MO,WE,FR (two-letter day codes, comma separated).', isError: false, structured: { code: 200, codeText: 'OK', bytes: 18_240, durationMs: 420 } }),
    tool('msg_re1:4', 'WebSearch', { query: 'RRULE weekly BYDAY examples' }, 'done',
      { text: 'Found 3 results: RRULE basics, BYDAY reference, recurring events guide.', isError: false, structured: { results: [{}, {}, {}] } }),
    tool('msg_re1:5', 'mcp__linear__get_issue', { issueId: 'HAR-142' }, 'done', { text: 'HAR-142 · Weekly repeat rules · In progress · Assignee: you', isError: false }),
    { kind: 'assistant_text', id: 'msg_re2:0', messageId: 'msg_re2', text: 'Adding a `repeat.ts` helper and wiring it into the editor.', ts: at(3), segmentIndex: 0 },
    tool('msg_re2:1', 'Write', { file_path: `${harbor}/src/routines/repeat.ts`, content: REPEAT_SOURCE }, 'done', { text: 'File created successfully.', isError: false }),
    tool('msg_re2:2', 'MultiEdit', {
      file_path: `${harbor}/src/routines/RoutineEditor.tsx`,
      edits: [
        { old_string: "import { TextField } from '../components/TextField';", new_string: "import { TextField } from '../components/TextField';\nimport { DayPicker } from '../components/DayPicker';\nimport { formatRepeat, parseRepeat } from './repeat';" },
        { old_string: '      <TextField label="Repeat" value={routine.repeat} onChange={setRepeat} />', new_string: '      {rule?.freq === \'weekly\' && (\n        <DayPicker days={rule.days} onChange={(days) => setRepeat(formatRepeat({ freq: \'weekly\', days }))} />\n      )}' },
      ],
    }, 'done', { text: 'Applied 2 edits.', isError: false }),
    tool('msg_re2:3', 'Bash', { command: 'npm test -- routines', description: 'Run the routine tests' }, 'done', { text: testOutput, isError: false, structured: { stdout: testOutput, stderr: '', interrupted: false } }),
    tool('msg_re2:4', 'Bash', { command: 'rm -rf node_modules/.cache', description: 'Clear the test cache' }, 'denied', { text: DENIED_TEXT, isError: true }),
    tool('msg_re2:5', 'Read', { file_path: `${harbor}/src/routines/legacy.ts` }, 'error', { text: '<tool_use_error>File does not exist.</tool_use_error>', isError: true }),
    { kind: 'system_note', id: 'note-re-1', level: 'warn', text: 'API retry: the service is overloaded (attempt 2 of 10)', ts: at(5), segmentIndex: 0 },
    tool('msg_re2:6', 'TodoWrite', {
      todos: [
        { content: 'Add a repeat rule helper', activeForm: 'Adding a repeat rule helper', status: 'completed' },
        { content: 'Show a day picker for weekly repeats', activeForm: 'Showing a day picker for weekly repeats', status: 'completed' },
        { content: 'Run the routine tests', activeForm: 'Running the routine tests', status: 'completed' },
        { content: 'Keyboard support for the day picker', activeForm: 'Adding keyboard support to the day picker', status: 'in_progress' },
        { content: 'Update the routine editor docs', activeForm: 'Updating the routine editor docs', status: 'pending' },
      ],
    }, 'done', { text: 'Todos have been modified successfully.', isError: false }),
    {
      kind: 'assistant_text', id: 'msg_re2:7', messageId: 'msg_re2', ts: at(4), segmentIndex: 0,
      text: 'Weekly repeats work end to end:\n\n1. `repeat.ts` parses and formats `FREQ=WEEKLY;BYDAY=MO,WE`\n2. The editor shows a day picker when **Weekly** is selected\n\n```ts\nformatRepeat({ freq: \'weekly\', days: [\'MO\', \'WE\'] });\n// => \'FREQ=WEEKLY;BYDAY=MO,WE\'\n```\n\nAll 7 routine tests pass.',
    },
    { kind: 'turn_result', id: 'result-re-2', durationMs: 96_000, costUsd: 0.42, isError: false, ts: at(1), segmentIndex: 0 },
    { kind: 'compact_boundary', id: 'compact-re-1', preTokens: 142_000, ts: at(60), segmentIndex: 0 },
    { kind: 'account_switch', id: 'switch-re-1', fromAccountId: A.claude, toAccountId: A.work, handoffMode: 'summary', ts: at(30), segmentIndex: 1 },
    {
      kind: 'user', id: 'u-re-3', handoffSummary: true, ts: at(1), segmentIndex: 1,
      text: 'Continuing a session from another account. Handoff summary:\n\nPROJECT\nharbor — Branch feature/carer-home, 2 files modified, tests passing.\n\nOBJECTIVE\nKeyboard support for the day picker.\n\nDECISIONS\nRepeat rules use RRULE strings via src/routines/repeat.ts. The day picker only shows for weekly repeats.\n\nNEXT\nKeyboard support for the day picker. Update the routine editor docs.',
    },
    { kind: 'user', id: 'u-re-4', text: CONTINUE_PROMPT, synthetic: true, ts: at(1), segmentIndex: 1 },
    { kind: 'assistant_text', id: 'msg_re3:0', messageId: 'msg_re3', text: 'Picking up from the summary: the day picker still needs arrow-key navigation, so that is next.', ts: at(6), segmentIndex: 1 },
    { kind: 'turn_result', id: 'result-re-3', durationMs: 6_100, costUsd: 0.02, isError: false, ts: end, segmentIndex: 1 },
  ];
}
