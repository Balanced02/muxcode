// Shared plumbing for the mock backend: one MockContext per createMockMux() call. Every group mock (setupMock, sessionMock,
// gitMock, terminalMock, handoffMock) receives it and reads/mutates `ctx.data`, emits MuxEvents and replies with clones.
// Browser-only code: no node/electron imports. It never calls unimplemented shared stubs.

import type {
  Account,
  AccountId,
  ActivityEntry,
  Conversation,
  GitStatus,
  LiveSessionState,
  MissionStatus,
  Project,
  SessionSummary,
  TaskItem,
} from '@shared/models';
import type { ChatItem } from '@shared/chat';
import type { MuxEvent } from '@shared/ipc';
import { MOCK_HOME, createMockData, type MockData, type MockScenario } from './data';
import type { ComputerMockVariant } from './computerMock';
import { tasksFromItems } from '@shared/transcript/tasks';

export interface MockMuxOptions {
  /** `?mock=` scenario (data.ts). Default 'default' (the design state). */
  scenario?: MockScenario;
  /** Delay before a mock login succeeds. Default 2000 ms. */
  loginDelayMs?: number;
  /** Artificial latency for every call. Default 0. */
  latencyMs?: number;
  now?: () => number;
  /** `?agents=crowd`: the main session also runs a 30-agent workflow (the Agents views' stress case, backgroundMock.ts). */
  agents?: 'crowd';
  /** `?computer=<variant>`: the state computer control opens in (computerMock.ts). Default 'idle'. */
  computer?: ComputerMockVariant;
  /** Opens a session window's URL (windowsMock.ts). lib/api.ts passes one in a plain browser only; without it nothing opens. */
  openWindow?: (url: string) => void;
}

export interface MockContext {
  data: MockData;
  options: Required<Pick<MockMuxOptions, 'loginDelayMs' | 'latencyMs'>> & MockMuxOptions;
  home: string;
  /** Time the data was generated at. */
  t0: number;
  now(): number;
  uuid(): string;

  emit(e: MuxEvent): void;
  addListener(cb: (e: MuxEvent) => void): () => void;
  /** Resolve with a structured clone after the configured latency. */
  reply<T>(value: T): Promise<T>;
  fail(message: string): Promise<never>;
  sleep(ms: number): Promise<void>;

  accountById(id: AccountId | undefined): Account | undefined;
  findAccount(id: AccountId): Account;
  projectOf(id: string): Project | undefined;
  findProject(id: string): Project;
  findConversation(id: string): Conversation;
  currentAccountId(c: Conversation): AccountId;

  liveState(c: Conversation): LiveSessionState;
  /** Store + emit session.state + summaries.changed. */
  setLive(s: LiveSessionState): void;
  /** Bump updatedAt + emit conversation.updated. */
  touch(c: Conversation): void;
  /** Upsert items by id + emit session.items. */
  pushItems(conversationId: string, items: ChatItem[]): void;

  gitStatus(cwd: string): GitStatus;
  tasksOf(items: ChatItem[]): TaskItem[];
  summaryOf(c: Conversation): SessionSummary;
  summaries(): SessionSummary[];

  logActivity(e: Omit<ActivityEntry, 'id' | 'ts'>): void;
  emitAccounts(): void;
  emitUsage(): void;
  emitProjects(): void;
  emitSummaries(): void;
}

export function createMockContext(o: MockMuxOptions = {}): MockContext {
  const now = o.now ?? (() => Date.now());
  const t0 = now();
  const data = createMockData(t0, o.scenario ?? 'default', { computer: o.computer });
  const latency = o.latencyMs ?? 0;
  const listeners = new Set<(e: MuxEvent) => void>();
  const clone = <T>(v: T): T => structuredClone(v);

  const uuid = (): string => {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
  };

  const ctx: MockContext = {
    data,
    options: { ...o, loginDelayMs: o.loginDelayMs ?? 2000, latencyMs: latency },
    home: MOCK_HOME,
    t0,
    now,
    uuid,

    emit(e) {
      for (const l of [...listeners]) {
        try {
          l(clone(e));
        } catch (err) {
          console.error('[mockMux] listener failed', err);
        }
      }
    },
    addListener(cb) {
      listeners.add(cb);
      return () => {
        listeners.delete(cb);
      };
    },
    async reply(value) {
      if (latency > 0) await new Promise((r) => setTimeout(r, latency));
      return clone(value);
    },
    fail: (message) => Promise.reject(new Error(message)),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),

    accountById: (id) => data.accounts.find((a) => a.id === id),
    findAccount(id) {
      const a = ctx.accountById(id);
      if (!a) throw new Error(`mock: unknown account ${id}`);
      return a;
    },
    projectOf: (id) => data.projects.find((p) => p.id === id),
    findProject(id) {
      const p = ctx.projectOf(id);
      if (!p) throw new Error(`mock: unknown project ${id}`);
      return p;
    },
    findConversation(id) {
      const c = data.conversations.find((x) => x.id === id);
      if (!c) throw new Error(`mock: unknown conversation ${id}`);
      return c;
    },
    currentAccountId(c) {
      return (
        c.segments.at(-1)?.accountId ?? c.initialAccountId ?? ctx.projectOf(c.projectId)?.defaultAccountId ??
        data.settings.defaultAccountId ?? data.accounts[0]?.id ?? ''
      );
    },

    liveState(c) {
      return data.live.get(c.id) ?? {
        conversationId: c.id, phase: 'closed', mode: 'chat', accountId: ctx.currentAccountId(c), model: c.model,
        permissionMode: c.permissionMode, pendingPermissions: [],
      };
    },
    setLive(s) {
      data.live.set(s.conversationId, s);
      ctx.emit({ type: 'session.state', state: s });
      ctx.emitSummaries();
    },
    touch(c) {
      c.updatedAt = now();
      ctx.emit({ type: 'conversation.updated', conversation: c });
    },
    pushItems(conversationId, items) {
      const list = data.items.get(conversationId) ?? [];
      for (const item of items) {
        const i = list.findIndex((x) => x.id === item.id);
        if (i >= 0) list[i] = item;
        else list.push(item);
      }
      data.items.set(conversationId, list);
      ctx.emit({ type: 'session.items', conversationId, items });
    },

    gitStatus(cwd) {
      const files = data.changesByCwd.get(cwd) ?? [];
      const known = data.projects.some((p) => p.path === cwd) || data.conversations.some((c) => c.cwd === cwd);
      if (!known) return { isRepo: false, ahead: 0, behind: 0, files: [], additions: 0, deletions: 0 };
      const branch = data.branchByCwd.get(cwd) ?? 'main';
      return {
        isRepo: true, root: cwd, branch, head: 'a1b2c3d', upstream: `origin/${branch}`,
        ahead: files.length ? 1 : 0, behind: 0, files,
        additions: files.reduce((n, f) => n + f.additions, 0), deletions: files.reduce((n, f) => n + f.deletions, 0),
      };
    },
    tasksOf(items) {
      return tasksFromItems(items);   // the shared derived view main uses (TodoWrite / Task* tools)
    },
    summaryOf(c) {
      const l = data.live.get(c.id);
      const items = data.items.get(c.id) ?? [];
      const status = ctx.gitStatus(c.cwd);
      const lastResult = [...items].reverse().find((i) => i.kind === 'turn_result');
      const lastTurnOk = lastResult?.kind === 'turn_result' && !lastResult.isError;
      const bg = data.backgroundCounts.get(c.id);
      let mission: MissionStatus = 'idle';
      // same precedence as missionStatus (ARCHITECTURE §3): awaiting > running > review > idle. A session with any running
      // background task is `running` — never review/idle — even when its main turn is idle (contract mission-status rule).
      if (l && (l.pendingPermissions.length > 0 || l.phase === 'requires_action' || l.phase === 'limited')) mission = 'awaiting';
      else if (l && ['starting', 'running', 'switching'].includes(l.phase)) mission = 'running';
      else if (bg && bg.running > 0) mission = 'running';
      else if (l && l.phase === 'idle' && lastTurnOk && status.files.length > 0) mission = 'review';
      let activity: SessionSummary['activity'];
      const pending = l?.pendingPermissions[0];
      const runningTool = [...items].reverse().find((i) => i.kind === 'tool_use' && i.status === 'running');
      if (pending) activity = { kind: 'question', text: pending.title ?? pending.displayName ?? pending.toolName, at: c.updatedAt };
      else if (l?.phase === 'running' && runningTool?.kind === 'tool_use') {
        const input = runningTool.input as { command?: string; file_path?: string };
        activity = { kind: 'tool', text: `${runningTool.name.toLowerCase()} ${input.command ?? input.file_path?.split('/').at(-1) ?? ''}`.trim(), at: runningTool.ts };
      } else if (l?.phase === 'running') activity = { kind: 'tool', text: 'read RoutineEditor.tsx', at: now() - 12_000 };
      else if (l?.phase === 'limited') {
        const alias = ctx.accountById(l.accountId)?.alias ?? 'account';
        activity = { kind: 'limited', text: `${alias} limited · resets soon`, at: l.limit?.observedAt ?? c.updatedAt };
      } else if (l?.phase === 'error' || (lastResult?.kind === 'turn_result' && lastResult.isError)) {
        // Like missionActivity: a failed turn is the session's latest activity, timed by that turn (the inbox's "waiting 25m").
        const note = [...items].reverse().find((i) => i.kind === 'system_note' && i.level === 'error');
        const text = l?.lastError ?? (note?.kind === 'system_note' ? note.text : undefined) ?? 'error';
        activity = { kind: 'error', text: text.split('\n')[0]!.trim() || 'error', at: lastResult?.ts ?? c.updatedAt };
      } else if (lastTurnOk) activity = { kind: 'finished', text: 'finished · all checks green', at: c.updatedAt };
      return {
        conversation: c, live: l, status: mission, accountId: ctx.currentAccountId(c), branch: c.worktree?.branch ?? status.branch, activity,
        changes: status.isRepo ? { files: status.files.length, additions: status.additions, deletions: status.deletions } : undefined,
        ...(bg && bg.total > 0 ? { backgroundTasks: bg } : {}),
      };
    },
    summaries: () => data.conversations.filter((c) => !c.archived).sort((a, b) => b.updatedAt - a.updatedAt).map(ctx.summaryOf),

    logActivity(e) {
      const full: ActivityEntry = { ...e, id: `act-${uuid().slice(0, 8)}`, ts: now() };
      data.activity.push(full);
      ctx.emit({ type: 'activity.added', entry: full });
    },
    emitAccounts: () => ctx.emit({ type: 'accounts.changed', accounts: data.accounts }),
    emitUsage: () => ctx.emit({ type: 'usage.changed', states: data.usage }),
    emitProjects: () => ctx.emit({ type: 'projects.changed', projects: data.projects }),
    emitSummaries: () => ctx.emit({ type: 'summaries.changed', summaries: ctx.summaries() }),
  };
  return ctx;
}
