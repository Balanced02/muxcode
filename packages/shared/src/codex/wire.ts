// Codex app-server frames (TF §13), read leniently. Pure TS.
//
// A Codex session is logged and reduced as ACP updates: codexFrameToUpdates turns a turn's frames into the `session/update` shapes
// @shared/transcript/acp reads, so the reducer, the history reader and the tool cards are the ones Grok and Copilot use, and `updates.jsonl`
// never depends on Codex's own item format staying put. Unknown methods and item types give nothing (TF 13.6).

import type { AccountModel, EffortLevel, LimitBlock, UsageWindow } from '../models';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** One ACP update, the value of `params.update`. */
export type CodexAcpUpdate = Obj & { sessionUpdate: string };

/** A command's friendly text: the inner command of `/bin/zsh -lc '…'` (TF 13.9), else the string as sent. */
export function codexCommandText(command: unknown): string {
  const s = typeof command === 'string' ? command : '';
  const m = /^\S*sh -l?c '(.*)'$/s.exec(s);
  return m ? m[1]!.replace(/'\\''/g, "'") : s;
}

const text = (t: string) => [{ type: 'content', content: { type: 'text', text: t } }];

function changePaths(item: Obj): string[] {
  return Array.isArray(item.changes) ? item.changes.flatMap((c) => (isObj(c) && str(c.path) ? [c.path as string] : [])) : [];
}

/** What a started item opens as a tool call; undefined for an item that is not one. */
function toolOpen(item: Obj): CodexAcpUpdate | undefined {
  const toolCallId = str(item.id);
  if (!toolCallId) return undefined;
  const open = (title: string, kind: string, rawInput: Obj, extra: Obj = {}): CodexAcpUpdate => (
    { sessionUpdate: 'tool_call', toolCallId, title, kind, status: 'in_progress', rawInput, ...extra });
  switch (item.type) {
    case 'commandExecution': {
      const command = codexCommandText(item.command);
      return open(command || 'Command', 'execute', { command });
    }
    case 'fileChange': {
      const paths = changePaths(item);
      return open(paths.length === 1 ? `Edit ${paths[0]}` : `Edit ${paths.length} files`, 'edit', { paths }, { locations: paths.map((path) => ({ path })) });
    }
    case 'mcpToolCall':
      return open(`${str(item.server) ?? 'mcp'}: ${str(item.tool) ?? 'tool'}`, 'other', isObj(item.arguments) ? item.arguments : {});
    case 'webSearch':
      return open(str(item.query) ? `Search: ${item.query as string}` : 'Web search', 'search', { query: item.query ?? '' });
    default:
      return undefined;
  }
}

/** The final status of a tool item: Codex's `declined` is a call that did not run (TF 13.9). */
function toolClose(item: Obj): CodexAcpUpdate | undefined {
  const toolCallId = str(item.id);
  if (!toolCallId || !['commandExecution', 'fileChange', 'mcpToolCall', 'webSearch'].includes(item.type as string)) return undefined;
  const status = str(item.status);
  const failed = status === 'failed' || status === 'declined' || (num(item.exitCode) ?? 0) !== 0;
  let out = '';
  if (item.type === 'commandExecution') out = typeof item.aggregatedOutput === 'string' ? item.aggregatedOutput : '';
  else if (item.type === 'fileChange') out = Array.isArray(item.changes) ? item.changes.flatMap((c) => (isObj(c) && typeof c.diff === 'string' ? [c.diff] : [])).join('\n') : '';
  if (status === 'declined') out = 'Declined';
  return { sessionUpdate: 'tool_call_update', toolCallId, status: failed ? 'failed' : 'completed', content: text(out) };
}

/** How a Codex turn status reads as ACP's stop reason. */
export function codexStopReason(status: unknown): 'end_turn' | 'cancelled' | 'error' {
  return status === 'interrupted' ? 'cancelled' : status === 'failed' ? 'error' : 'end_turn';
}

/**
 * The ACP updates one server notification stands for. A message or reasoning item is streamed by its deltas, so its `item/completed`
 * only closes it; a tool item opens at `item/started` and ends at `item/completed`. `userMessage` gives nothing: the driver echoes and logs
 * the owner's text itself.
 */
export function codexFrameToUpdates(method: string, params: unknown): CodexAcpUpdate[] {
  if (!isObj(params)) return [];
  switch (method) {
    case 'item/agentMessage/delta':
      return typeof params.delta === 'string' ? [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: params.delta } }] : [];
    case 'item/reasoning/summaryTextDelta':
    case 'item/reasoning/textDelta':
      return typeof params.delta === 'string' ? [{ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: params.delta } }] : [];
    case 'item/started': {
      const open = isObj(params.item) ? toolOpen(params.item) : undefined;
      return open ? [open] : [];
    }
    case 'item/completed': {
      if (!isObj(params.item)) return [];
      if (params.item.type === 'agentMessage') return [{ sessionUpdate: 'response_completed' }];
      const close = toolClose(params.item);
      return close ? [close] : [];
    }
    case 'turn/completed': {
      const turn = isObj(params.turn) ? params.turn : {};
      // A failed turn closes its items here and says why through TurnEnd (the driver), so the reducer adds no note of its own.
      const stopReason = turn.status === 'interrupted' ? 'cancelled' : 'end_turn';
      return [{ sessionUpdate: 'turn_completed', stopReason, ...(num(turn.durationMs) !== undefined ? { elapsed_ms: turn.durationMs } : {}) }];
    }
    default:
      return [];
  }
}

/** A thread's name change, else undefined (the session's title). */
export function codexThreadName(params: unknown): string | undefined {
  return isObj(params) ? str(params.threadName) : undefined;
}

/** `thread/tokenUsage/updated`: the context in use and the window, when given. */
export function codexContext(params: unknown): { tokens?: number; window?: number } | undefined {
  const usage = isObj(params) && isObj(params.tokenUsage) ? params.tokenUsage : undefined;
  if (!usage) return undefined;
  const last = isObj(usage.last) ? usage.last : undefined;
  const tokens = num(last?.totalTokens);
  const window = num(usage.modelContextWindow);
  return { ...(tokens !== undefined ? { tokens } : {}), ...(window !== undefined ? { window } : {}) };
}

/** What a failed turn means for the account (TF 13.5, 13.11). */
export type CodexTurnFailure = 'auth' | 'limit' | 'transient' | 'other';

/** `codexErrorInfo` is a string or a one-key object (TF 13.5); a 401 inside one is the sign-in. */
export function codexFailureKind(error: unknown): CodexTurnFailure {
  const info = isObj(error) ? error.codexErrorInfo : undefined;
  const key = typeof info === 'string' ? info : isObj(info) ? Object.keys(info)[0] : undefined;
  const nested = isObj(info) && key && isObj(info[key]) ? (info[key] as Obj).httpStatusCode : undefined;
  if (key === 'unauthorized' || nested === 401) return 'auth';
  if (key === 'usageLimitExceeded') return 'limit';
  if (key === 'rateLimitExceeded' || key === 'serverOverloaded' || key === 'internalServerError' || nested === 429 || nested === 503 || nested === 529) return 'transient';
  return 'other';
}

/** The window keys a Codex limit maps onto, by length (TF 13.11: the count and lengths vary by plan). */
function windowFor(raw: unknown): UsageWindow | undefined {
  if (!isObj(raw)) return undefined;
  const mins = num(raw.windowDurationMins);
  const used = num(raw.usedPercent);
  const seconds = num(raw.resetsAt);
  let key: UsageWindow['key'];
  let label: string;
  if (mins !== undefined && mins <= 6 * 60) { key = 'five_hour'; label = '5-hour limit'; }
  else if (mins !== undefined && mins >= 6 * 24 * 60) { key = 'seven_day'; label = 'Weekly limit'; }
  else return undefined;
  return { key, label, usedPct: used === undefined ? null : Math.min(100, Math.max(0, used)), resetsAt: seconds === undefined ? null : seconds * 1000 };
}

/**
 * The windows of one rate-limit snapshot: `account/rateLimits/read`'s `rateLimits` or `account/rateLimits/updated`'s. A sparse update's null
 * window is left out, so a merge keeps the last good value (TF 13.11). `resetsAt` is epoch seconds on the wire and leaves here as ms.
 */
export function codexWindows(snapshot: unknown): UsageWindow[] {
  if (!isObj(snapshot)) return [];
  return [windowFor(snapshot.primary), windowFor(snapshot.secondary)].filter((w): w is UsageWindow => w !== undefined);
}

/** The plan of a rate-limit snapshot or `account/read` account, when it says. */
export function codexPlan(v: unknown): string | undefined {
  return isObj(v) ? str(v.planType) : undefined;
}

/** A confirmed usage limit as MuxCode's block: the fullest window's key and reset. */
export function codexLimitBlock(accountId: string, windows: readonly UsageWindow[], message: string | undefined, now: number): LimitBlock {
  const full = [...windows].sort((a, b) => (b.usedPct ?? 0) - (a.usedPct ?? 0))[0];
  return {
    accountId, kind: full?.key ?? 'unknown', scope: 'account', resetsAt: full?.resetsAt ?? null, observedAt: now, ...(message ? { message } : {}),
  };
}

const EFFORTS: ReadonlySet<string> = new Set<EffortLevel>(['low', 'medium', 'high', 'xhigh', 'max']);

/**
 * `model/list`'s `data` as MuxCode's models (TF 13.8), hidden ones left out. Codex's `ultra` effort is not an EffortLevel, so it is not offered.
 */
export function codexModels(list: unknown): AccountModel[] {
  const rows = isObj(list) && Array.isArray(list.data) ? list.data : [];
  const out: AccountModel[] = [];
  for (const raw of rows) {
    if (!isObj(raw) || raw.hidden === true) continue;
    const value = str(raw.id) ?? str(raw.model);
    if (!value) continue;
    const m: AccountModel = { value };
    const displayName = str(raw.displayName);
    if (displayName) m.displayName = displayName;
    const description = str(raw.description);
    if (description) m.description = description;
    if (raw.isDefault === true) m.isDefault = true;
    const levels = Array.isArray(raw.supportedReasoningEfforts)
      ? raw.supportedReasoningEfforts.flatMap((e) => (isObj(e) && typeof e.reasoningEffort === 'string' && EFFORTS.has(e.reasoningEffort) ? [e.reasoningEffort as EffortLevel] : []))
      : [];
    if (levels.length > 0) m.supportedEffortLevels = levels;
    out.push(m);
  }
  return out;
}
