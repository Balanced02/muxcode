// One agent, full screen (docs/REMOTE.md §7, DESIGN §6.18): the whole of what its monitor shows, its recent calls and the facts about
// it, its Stop where the Mac has one (src/agents/stop.ts), and a page in a pager that swipes from agent to agent in wall order.
//
// The same view model as the wall (`@shared/agents/viewModel`), shown larger: the whole diff with its line numbers instead of the four
// newest rows, a command's output tail, a read's path and range (never the file), a search's first matches, a fetch's address and
// what came back (never the Mac's picture of the page), a web search's result titles. What the model does not
// know is not drawn — a recent call carries no diff counts, so the activity list shows none — and the transcript is a separate tab,
// fetched on demand (`conversations.agentTranscript`, one round trip, paged at 300 items by the `pageLimit` guard).
//
// Pure TypeScript: no React, no React Native.

import {
  formatAgentTokens, formatMSS, shownAgentType, testText,
  type AgentNode, type AgentsScope, type NodeTone,
} from '@shared/agents/viewModel';
import { stopReasonText } from '@shared/agents/tasks';
import type { AgentToolStatus } from '@shared/transcript/agentActivity';
import { formatClock, formatElapsed, plural, timeAgo } from '@shared/format';

import { READ_ONLY_STOP_HINT, nodeStopTarget, scopeStopTarget, type StopTarget } from './stop';
import { diffLines, readRange, webSearchMeta, webText, type DiffLineView } from './wall';

export type MonitorScreen =
  | { kind: 'diff'; path: string; rows: (DiffLineView & { hunkStart: boolean })[]; summary: string; add: number; del: number; running: boolean; truncated: boolean }
  | {
    kind: 'bash'; command: string; description?: string; output: string[]; outputLines?: number; stderr: boolean; running: boolean;
    status?: { text: string; tone: 'primary' | 'error' | 'success' | 'muted' };
  }
  | { kind: 'read'; path: string; range?: string; bar?: { from: number; to: number } }
  | { kind: 'search'; title: string; meta?: string; lines: string[] }
  | { kind: 'text'; title: string; detail?: string; tone?: 'warning' | 'success' | 'error' | 'muted' };

export interface ActivityRow {
  id: string;
  status: AgentToolStatus;
  tool: string;
  target: string;
  age: string;
}

export interface DetailRow {
  label: string;
  value: string;
  /** Drawn as a mono chip: a branch. */
  chip?: boolean;
}

export interface MonitorPage {
  key: string;
  /** "Verify the release · Implement". */
  context: string;
  title: string;
  monogram: string;
  color: string;
  pill: { label: string; tone: NodeTone; dot?: boolean };
  /** The monitor is live: the agent is working and the phone is receiving its activity. */
  live: boolean;
  /** "opus · worktree · 3m 26s · 6.2k tok". */
  meta: string;
  screen: MonitorScreen;
  activity: ActivityRow[];
  /** "9 tool calls". */
  calls?: string;
  details: DetailRow[];
  /** What `conversations.agentTranscript` needs, when this agent has a transcript to read. */
  transcript?: { taskId: string; agentId?: string; runId?: string };
  /** Its Stop, beside the state (src/agents/stop.ts): a standalone live agent of a chat session. A workflow's agent has none. */
  stop?: StopTarget;
  /** Said under the details, instead of a Stop, for a live agent of a session the Mac cannot stop it in (a terminal's: /tasks). */
  stopHint?: string;
}

/** "now", "38s", "1m" — how long ago a recent call was made. */
function age(at: number, now: number): string {
  return timeAgo(at, now, 'short');
}

function screenOf(n: AgentNode, now: number): MonitorScreen {
  const s = n.screen;
  switch (s.kind) {
    case 'edit': {
      const rows = diffLines(s.hunks);
      const hunks = new Set(rows.map((r) => r.hunk)).size;
      return {
        kind: 'diff', path: s.path, add: s.additions, del: s.deletions, running: s.running, truncated: s.truncated,
        rows: rows.map(({ hunk, ...r }, i) => ({ ...r, hunkStart: i > 0 && rows[i - 1]!.hunk !== hunk })),
        summary: [n.activity?.current?.tool ?? 'Edit', hunks > 1 ? plural(hunks, 'hunk') : undefined].filter(Boolean).join(' · '),
      };
    }
    case 'bash': {
      const output = (s.output ?? '').split('\n');
      if (output.at(-1) === '') output.pop();
      const status = s.running
        ? { text: `running ${formatMSS(now - s.at)}`, tone: 'primary' as const }
        : s.test
          ? { text: testText(s.test), tone: s.test.failed > 0 ? 'error' as const : 'success' as const }
          : s.stderr
            ? { text: 'wrote to stderr', tone: 'error' as const }
            : undefined;
      return {
        kind: 'bash', command: s.command, ...(s.description ? { description: s.description } : {}), output, stderr: s.stderr, running: s.running,
        ...(s.outputLines != null ? { outputLines: s.outputLines } : {}), ...(status ? { status } : {}),
      };
    }
    case 'read': {
      const range = readRange(s);
      const bar = s.startLine != null && s.totalLines
        ? { from: Math.max(0, (s.startLine - 1) / s.totalLines), to: Math.min(1, (s.endLine ?? s.startLine) / s.totalLines) }
        : undefined;
      return { kind: 'read', path: s.path, ...(range ? { range } : {}), ...(bar ? { bar } : {}) };
    }
    case 'search':
      return { kind: 'search', title: `${s.tool} "${s.pattern}"`, ...(s.meta ? { meta: s.meta } : {}), lines: s.lines };
    case 'web': {
      const t = webText(s);
      // The whole of what came back (the Mac already capped it), not only its first line.
      const detail = s.callStatus === 'ok' || s.callStatus === 'error' ? (s.result || t.detail) : t.detail;
      return { kind: 'text', title: t.title, ...(t.tone ? { tone: t.tone } : {}), ...(detail ? { detail } : {}) };
    }
    case 'websearch':
      return { kind: 'search', title: `WebSearch "${s.query}"`, meta: webSearchMeta(s), lines: s.results.map((r) => `${r.title} · ${r.domain}`) };
    case 'queued':
      return { kind: 'text', title: 'Queued · waiting to start', ...(s.queuedAt != null ? { detail: `Waiting for ${formatMSS(now - s.queuedAt)}` } : {}) };
    case 'starting':
      return { kind: 'text', title: 'Starting…', detail: 'Its transcript has not been written yet.' };
    case 'tool':
      return { kind: 'text', title: s.tool, detail: s.text };
    case 'prose':
      return { kind: 'text', title: s.text, detail: "From the CLI's own progress line: this agent's transcript has not been read yet." };
    case 'thinking':
    case 'wrapping':
      return { kind: 'text', title: n.stateLabel, ...(s.last ? { detail: `Last: ${s.last}` } : {}) };
    case 'quiet':
      return {
        kind: 'text', tone: 'warning', title: s.since != null ? `No activity for ${formatElapsed(now - s.since)}` : 'No activity',
        ...(s.last ? { detail: `Last: ${s.last}` } : {}),
      };
    case 'paused':
      return { kind: 'text', tone: 'warning', title: 'Paused' };
    case 'done': {
      const title = s.cached ? 'Cached: reused an earlier result' : s.durationMs != null ? `Finished in ${formatElapsed(s.durationMs)}` : 'Finished';
      const detail = s.summary ?? (s.test ? testText(s.test) : s.last ? `Last: ${s.last}` : undefined);
      return { kind: 'text', tone: 'success', title, ...(detail ? { detail } : {}) };
    }
    case 'failed':
      return { kind: 'text', tone: 'error', title: 'Failed', ...(s.error ? { detail: s.error } : {}) };
    case 'halted':
      // Why it stopped, when the CLI said (TF 5.8), as its tile says it; else the state. MuxCode's own stop gives no reason: "Stopped".
      return { kind: 'text', tone: 'muted', title: stopReasonText(s.stopReason) ?? n.stateLabel, ...(s.last ? { detail: `Last: ${s.last}` } : {}) };
  }
}

export function monitorPage(n: AgentNode, scope: AgentsScope, now: number): MonitorPage {
  const context = [scope.title, n.phaseTitle].filter(Boolean).join(' · ');
  const meta = [
    n.model,
    n.isolation === 'worktree' ? 'worktree' : n.isolation === 'remote' ? 'remote' : undefined,
    n.counters.elapsedMs != null && n.state !== 'queued' ? formatElapsed(n.counters.elapsedMs) : undefined,
    n.counters.tokens != null ? `${formatAgentTokens(n.counters.tokens)} tok` : undefined,
  ].filter(Boolean).join(' · ');
  const recent = [...(n.activity?.recent ?? [])].reverse();
  const activity = recent.map((c): ActivityRow => ({ id: c.toolUseId, status: c.status, tool: c.tool, target: c.target, age: age(c.at, now) }));
  const calls = n.counters.toolCalls ?? (activity.length > 0 ? activity.length : undefined);
  const details: DetailRow[] = [];
  if (n.phaseTitle) details.push({ label: 'Phase', value: n.attempt != null ? `${n.phaseTitle} · attempt ${n.attempt}` : n.phaseTitle });
  const type = shownAgentType(n.agentType);
  if (type) details.push({ label: 'Type', value: type });
  if (n.branch) details.push({ label: 'Worktree', value: n.branch, chip: true });
  if (n.timing.startedAt != null) details.push({ label: 'Started', value: `${formatClock(n.timing.startedAt)} · ${timeAgo(n.timing.startedAt, now, 'long')}` });
  if (n.timing.endedAt != null && !n.live) details.push({ label: 'Ended', value: formatClock(n.timing.endedAt) });
  if (n.error && n.state === 'failed') details.push({ label: 'Error', value: n.error.split('\n')[0]! });
  const stop = nodeStopTarget(n);
  return {
    key: n.key,
    context,
    title: n.name,
    monogram: n.monogram,
    color: n.color,
    pill: { label: n.stateLabel, tone: n.tone, ...(n.live ? { dot: true } : {}) },
    live: n.live && !!n.activity,
    meta,
    screen: screenOf(n, now),
    activity,
    ...(calls != null ? { calls: plural(calls, 'tool call') } : {}),
    details,
    ...(n.openable ? { transcript: { taskId: n.taskId, ...(n.agentId ? { agentId: n.agentId } : {}), ...(n.runId ? { runId: n.runId } : {}) } } : {}),
    ...(stop ? { stop } : n.standalone && n.live && n.source !== 'live' ? { stopHint: READ_ONLY_STOP_HINT } : {}),
  };
}

/** "3 of 6 · swipe for Update the booking copy", or "6 of 6 · swipe back for …" on the last page. */
export function pagerCaption(order: readonly { key: string; name: string }[], key: string): string {
  const at = order.findIndex((p) => p.key === key);
  if (at < 0 || order.length === 0) return '';
  const next = order[at + 1];
  const prev = order[at - 1];
  const hint = next ? ` · swipe for ${next.name}` : prev ? ` · swipe back for ${prev.name}` : '';
  return `${at + 1} of ${order.length}${hint}`;
}

/** The lead's own page: the run it orchestrates, and what the session wants from the owner when it wants something. */
export interface LeadPage {
  key: 'lead';
  context: string;
  title: string;
  pill: { label: string; tone: NodeTone; dot?: boolean };
  meta: string;
  details: DetailRow[];
  /** "Bash · npm test -- CarerHome": the request waiting on the owner, answered in the Inbox. */
  waiting?: string;
  summary?: string;
  /** The workflow's one Stop, beside the lead's state: the run stops as a whole (src/agents/stop.ts). Sub-agents' lead has none. */
  stop?: StopTarget;
  /** Said under the details, instead of a Stop, for a live workflow of a session the Mac cannot stop it in (a terminal's: /tasks). */
  stopHint?: string;
}

export function leadPage(scope: AgentsScope, o: { waiting?: string; accountAlias?: string; model?: string }): LeadPage {
  const lead = scope.lead;
  const details: DetailRow[] = [{ label: 'Agents', value: lead.agentsLabel }];
  if (lead.tokens != null) details.push({ label: lead.tokensLabel, value: formatAgentTokens(lead.tokens) });
  if (lead.startedAt != null) details.push({ label: 'Started', value: formatClock(lead.startedAt) });
  const stop = scopeStopTarget(scope);
  return {
    key: 'lead',
    context: scope.title,
    title: 'Lead session',
    pill: o.waiting ? { label: 'Needs you', tone: 'warning' } : { label: lead.statusLabel, tone: lead.tone, ...(lead.live ? { dot: true } : {}) },
    meta: [o.accountAlias, o.model, lead.elapsedMs != null ? formatElapsed(lead.elapsedMs) : undefined].filter(Boolean).join(' · '),
    details,
    ...(o.waiting ? { waiting: o.waiting } : {}),
    ...(lead.summary ? { summary: lead.summary } : {}),
    ...(stop ? { stop } : scope.readOnlyHint ? { stopHint: READ_ONLY_STOP_HINT } : {}),
  };
}
