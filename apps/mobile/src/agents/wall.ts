// The Agents wall (docs/REMOTE.md §7, DESIGN §6.18): a session's sub-agents and workflow phases as a wall of live monitors.
//
// Every fact on it is the desktop's view model — `@shared/agents/viewModel`, the one the Graph and the Office draw — built from the
// session's BackgroundTask list and its agents' live activity (ARCHITECTURE §5.8e). This module only lays that model out for a phone:
// the phase strip, the lead's tile and one tile per agent, each with a mini screen small enough for half a phone's width. Nothing is
// invented: an agent that is reading shows the path and the range, never the file; one with no transcript yet shows the CLI's own
// prose; a queued one is a ghost with how long it has waited.
//
// Pure TypeScript: no React, no React Native.

import {
  formatAgentTokens, formatMSS, shownAgentType, stateCountItems, testText,
  type AgentNode, type AgentsScope, type AgentsViewModel, type NodeTone, type ScreenModel, type StateCountItem,
} from '@shared/agents/viewModel';
import { stopReasonText } from '@shared/agents/tasks';
import { formatElapsed, plural } from '@shared/format';
import type { Account, PermissionRequest, Project, SessionSummary } from '@shared/models';
import { modelLabel } from '@shared/modelNames';
import { promptKind, requestTarget, requestVerb } from '@shared/permissionRequest';
import type { Hunk } from '@shared/transcript/tools';

import { nodeStopTarget, scopeStopTarget, type StopTarget } from './stop';

// ---- mini screens ------------------------------------------------------------------------------------------------------------

/** One numbered line of a diff, as both the tile and the full-screen monitor draw it. */
export interface DiffLineView {
  /** The new file's line number for an added or unchanged line, the old file's for a removed one. */
  no?: number;
  sign: '+' | '-' | ' ';
  text: string;
}

/** Lines a tile's screen shows: its 68 pt inset holds four rows of 9.5 pt mono. */
export const TILE_LINES = 4;

/** Hunks as numbered rows, in order, with the hunk each came from. */
export function diffLines(hunks: readonly Hunk[]): (DiffLineView & { hunk: number })[] {
  const out: (DiffLineView & { hunk: number })[] = [];
  hunks.forEach((h, hunk) => {
    let oldNo = h.oldStart;
    let newNo = h.newStart;
    for (const line of h.lines) {
      const sign = line[0] === '+' ? '+' : line[0] === '-' ? '-' : ' ';
      const text = line.slice(1);
      if (sign === '-') out.push({ no: oldNo++, sign, text, hunk });
      else if (sign === '+') out.push({ no: newNo++, sign, text, hunk });
      else {
        out.push({ no: newNo++, sign, text, hunk });
        oldNo++;
      }
    }
  });
  return out;
}

/** The last TILE_LINES rows ending at the newest change: what is being written right now, not the context above it. */
export function tileDiffWindow(hunks: readonly Hunk[], size = TILE_LINES): DiffLineView[] {
  const rows = diffLines(hunks);
  let last = -1;
  for (let i = rows.length - 1; i >= 0; i--) {
    if (rows[i]!.sign !== ' ') {
      last = i;
      break;
    }
  }
  const end = last < 0 ? rows.length : last + 1;
  return rows.slice(Math.max(0, end - size), end).map(({ hunk: _hunk, ...row }) => row);
}

export type MiniScreen =
  | { kind: 'diff'; rows: DiffLineView[] }
  | { kind: 'lines'; lines: string[]; footer?: string; footerTone?: 'primary' | 'error' | 'success' }
  | { kind: 'read'; path: string; range?: string; bar?: { from: number; to: number } }
  | { kind: 'text'; title: string; detail?: string; tone?: 'warning' | 'success' | 'error' | 'muted' }
  | { kind: 'center'; title: string; detail?: string };

const basename = (p: string) => p.replace(/\/+$/, '').split('/').pop() || p;

/** "Lines 40–70 of 212", "Lines 40–70", "Line 12", or nothing when the call named no range. */
export function readRange(s: { startLine?: number; endLine?: number; totalLines?: number }): string | undefined {
  if (s.startLine == null) return undefined;
  const span = s.endLine != null && s.endLine !== s.startLine ? `Lines ${s.startLine}–${s.endLine}` : `Line ${s.startLine}`;
  return s.totalLines != null ? `${span} of ${s.totalLines}` : span;
}

/** Where the range sits in the file, as fractions for the tile's bar. Only when the total is known. */
function readBar(s: { startLine?: number; endLine?: number; totalLines?: number }): { from: number; to: number } | undefined {
  if (s.startLine == null || !s.totalLines) return undefined;
  const from = Math.min(1, Math.max(0, (s.startLine - 1) / s.totalLines));
  const to = Math.min(1, Math.max(from, (s.endLine ?? s.startLine) / s.totalLines));
  return { from, to };
}

/**
 * A WebFetch as words: the host, and what Claude asked of the page while it runs or what came back once it ended. A phone never gets
 * the Mac's picture of the page (REMOTE.md §7: `projectAgentActivity` drops it), so this is all a phone monitor says about a fetch.
 */
export function webText(s: Extract<ScreenModel, { kind: 'web' }>): { title: string; detail?: string; tone?: 'error' | 'muted' } {
  const host = s.domain || s.url;
  const firstLine = (t?: string) => t?.split('\n').find((l) => l.trim() !== '');
  switch (s.callStatus) {
    case 'running':
      return { title: `Fetching ${host}`, ...(s.prompt ? { detail: `Asked: ${s.prompt}` } : {}) };
    case 'error':
      return { title: `Couldn't fetch ${host}`, tone: 'error', ...(firstLine(s.result) ? { detail: firstLine(s.result) } : {}) };
    case 'denied':
      return { title: `Fetch denied: ${host}`, tone: 'muted' };
    default: {
      const title = s.redirect ? `${host} redirects to ${s.redirect}` : s.status != null && s.status >= 400 ? `${host} answered ${s.status}` : `Fetched ${host}`;
      return { title, ...(s.status != null && s.status >= 400 ? { tone: 'error' as const } : {}), detail: firstLine(s.result) ?? 'Nothing came back.' };
    }
  }
}

/** A WebSearch's footer: "searching…", "3 results", or how the call ended. */
export function webSearchMeta(s: Extract<ScreenModel, { kind: 'websearch' }>): string {
  if (s.callStatus === 'running') return 'searching…';
  if (s.callStatus === 'ok') return plural(s.count ?? s.results.length, 'result');
  return s.callStatus === 'error' ? 'the search failed' : 'denied';
}

/** A tile's screen, from the view model's ScreenModel. */
export function miniScreen(screen: ScreenModel, now: number, o: { stateLabel: string } = { stateLabel: '' }): MiniScreen {
  switch (screen.kind) {
    case 'edit':
      return { kind: 'diff', rows: tileDiffWindow(screen.hunks) };
    case 'bash': {
      const output = (screen.output ?? '').split('\n').filter((l) => l !== '');
      const lines = [`$ ${screen.command.split('\n')[0] ?? ''}`, ...output.slice(-(TILE_LINES - 2))];
      if (screen.running) return { kind: 'lines', lines, footer: `running ${formatMSS(now - screen.at)}`, footerTone: 'primary' };
      if (screen.test) return { kind: 'lines', lines, footer: testText(screen.test), footerTone: screen.test.failed > 0 ? 'error' : 'success' };
      return { kind: 'lines', lines };
    }
    case 'read': {
      const range = readRange(screen);
      const bar = readBar(screen);
      return { kind: 'read', path: screen.path, ...(range ? { range } : {}), ...(bar ? { bar } : {}) };
    }
    case 'search':
      return { kind: 'lines', lines: [`${screen.tool} "${screen.pattern}"`, ...screen.lines.slice(0, TILE_LINES - 2)], ...(screen.meta ? { footer: screen.meta } : {}) };
    case 'web':
      return { kind: 'text', ...webText(screen) };
    case 'websearch':
      return {
        kind: 'lines', lines: [`"${screen.query}"`, ...screen.results.slice(0, TILE_LINES - 2).map((r) => r.title)], footer: webSearchMeta(screen),
        ...(screen.callStatus === 'running' ? { footerTone: 'primary' as const } : screen.callStatus === 'error' ? { footerTone: 'error' as const } : {}),
      };
    case 'tool':
      return { kind: 'text', title: screen.tool, detail: screen.text };
    case 'prose':
      return { kind: 'text', title: screen.text, ...(screen.tool ? { detail: screen.tool } : {}) };
    case 'queued':
      return { kind: 'center', title: 'Queued · waiting to start', ...(screen.queuedAt != null ? { detail: `for ${formatMSS(now - screen.queuedAt)}` } : {}) };
    case 'starting':
      return { kind: 'center', title: 'Starting…' };
    case 'thinking':
    case 'wrapping':
      return { kind: 'text', title: o.stateLabel || (screen.kind === 'thinking' ? 'Thinking' : 'Wrapping up'), ...(screen.last ? { detail: `last: ${screen.last}` } : {}) };
    case 'quiet':
      return {
        kind: 'text', tone: 'warning', title: screen.since != null ? `No activity for ${formatElapsed(now - screen.since)}` : 'No activity',
        ...(screen.last ? { detail: `last: ${screen.last}` } : {}),
      };
    case 'paused':
      return { kind: 'text', tone: 'warning', title: 'Paused' };
    case 'done': {
      const title = screen.cached ? 'Cached' : screen.durationMs != null ? `Finished in ${formatElapsed(screen.durationMs)}` : 'Finished';
      const detail = screen.summary ?? (screen.test ? testText(screen.test) : undefined);
      return { kind: 'text', tone: 'success', title, ...(detail ? { detail } : {}) };
    }
    case 'failed':
      return { kind: 'text', tone: 'error', title: 'Failed', ...(screen.error ? { detail: screen.error.split('\n')[0] } : {}) };
    case 'halted':
      // Why it stopped, when the CLI said ("Stopped at its background time limit", TF 5.8), else the state.
      return {
        kind: 'text', tone: 'muted', title: stopReasonText(screen.stopReason) ?? (o.stateLabel || 'Stopped'),
        ...(screen.last ? { detail: `last: ${screen.last}` } : {}),
      };
  }
}

// ---- tiles ---------------------------------------------------------------------------------------------------------------------

export interface Pill {
  label: string;
  tone: NodeTone;
  /** The pill carries a live dot: the agent is working right now. */
  dot?: boolean;
}

export interface ActivityText {
  text: string;
  stats?: { add: number; del: number };
  /** The lead's "Answer in Inbox": a link rather than a status line. */
  link?: boolean;
}

export interface AgentTile {
  kind: 'agent';
  key: string;
  name: string;
  monogram: string;
  color: string;
  /** Queued: drawn as a ghost with a dashed outline, never as an empty screen. */
  ghost: boolean;
  done: boolean;
  live: boolean;
  pill: Pill;
  screen: MiniScreen;
  activity: ActivityText;
  foot: string;
  accessibilityLabel: string;
  /** A long press (or VoiceOver's Stop action) asks to stop it: a standalone live agent of a chat session (src/agents/stop.ts). */
  stop?: StopTarget;
}

export interface LeadTile {
  kind: 'lead';
  key: 'lead';
  needsYou: boolean;
  pill: Pill;
  screen: MiniScreen;
  activity: ActivityText;
  foot: string;
  accessibilityLabel: string;
  /** The workflow's one Stop, from the lead's tile as from its page: the run stops as a whole. */
  stop?: StopTarget;
}

export type WallTile = LeadTile | AgentTile;

/** "Edit repeat.ts +12 −3", "Read Booking.tsx · 40–70", "$ npx vitest run src/lib", "last: Read repeat.ts", "Verify · haiku". */
export function tileActivity(n: AgentNode): ActivityText {
  const s = n.screen;
  switch (s.kind) {
    case 'edit':
      return { text: `Edit ${basename(s.path)}`, stats: { add: s.additions, del: s.deletions } };
    case 'read': {
      const range = s.startLine != null ? ` · ${s.startLine}${s.endLine != null && s.endLine !== s.startLine ? `–${s.endLine}` : ''}` : '';
      return { text: `Read ${basename(s.path)}${range}` };
    }
    case 'bash':
      return { text: `$ ${s.command.split('\n')[0] ?? ''}` };
    case 'search':
      return { text: `${s.tool} "${s.pattern}"${s.meta ? ` · ${s.meta}` : ''}` };
    case 'queued':
    case 'starting': {
      const where = [n.phaseTitle, n.model].filter(Boolean).join(' · ');
      return { text: where || shownAgentType(n.agentType) || 'Waiting to start' };
    }
    default: {
      const c = n.activity?.current;
      if (c && s.kind !== 'tool' && s.kind !== 'prose') return { text: `last: ${c.tool} ${basename(c.target || c.text)}` };
      return { text: [n.line.verb, n.line.target].filter(Boolean).join(' ') };
    }
  }
}

/** "3m 26s · 6.2k tok", "6 tool calls · 3.1k tok" once done, "no tool calls yet" while queued. */
export function tileFoot(n: AgentNode): string {
  if (n.state === 'queued') return 'no tool calls yet';
  const tokens = n.counters.tokens != null ? `${formatAgentTokens(n.counters.tokens)} tok` : undefined;
  if (n.state === 'done' || n.state === 'cached') {
    const calls = n.counters.toolCalls != null ? plural(n.counters.toolCalls, 'tool call') : undefined;
    return [calls, tokens].filter(Boolean).join(' · ') || 'Done';
  }
  const elapsed = n.counters.elapsedMs != null ? formatElapsed(n.counters.elapsedMs) : undefined;
  return [elapsed, tokens].filter(Boolean).join(' · ') || shownAgentType(n.agentType) || '';
}

export function agentTile(n: AgentNode, now: number): AgentTile {
  const done = n.state === 'done' || n.state === 'cached';
  const activity = tileActivity(n);
  const stop = nodeStopTarget(n);
  return {
    kind: 'agent',
    key: n.key,
    name: n.name,
    monogram: n.monogram,
    color: n.color,
    ghost: n.state === 'queued',
    done,
    live: n.live,
    pill: { label: n.stateLabel, tone: n.tone, ...(n.live ? { dot: true } : {}) },
    screen: miniScreen(n.screen, now, { stateLabel: n.stateLabel }),
    activity,
    foot: tileFoot(n),
    accessibilityLabel: `${n.name}, ${n.stateLabel}. ${activity.text}`,
    ...(stop ? { stop } : {}),
  };
}

/**
 * The lead session's model, named as the model chip and the Mac's header pill name it (`modelLabel`, @shared/modelNames): "Sonnet" for a
 * session running claude-sonnet-5-5, "Opus" for a stored opus[1m], never the raw id. Undefined when nothing names one.
 */
export function leadModelName(summary: SessionSummary | undefined, account: Account | undefined): string | undefined {
  const chosen = summary?.conversation.model;
  const running = summary?.live?.model;
  if (!summary || (!chosen && !running && !account?.models?.length)) return undefined;
  return modelLabel(chosen, running, account?.models);
}

/** The lead's own tile: waiting on the owner when the session has a request pending, else the run's own status. */
export function leadTile(scope: AgentsScope, o: { summary?: SessionSummary; account?: Account }): LeadTile {
  const request: PermissionRequest | undefined = o.summary?.live?.pendingPermissions[0];
  const model = leadModelName(o.summary, o.account);
  const foot = [o.account?.alias, model].filter(Boolean).join(' · ') || scope.lead.agentsLabel;
  const stop = scopeStopTarget(scope);
  if (request) {
    const kind = promptKind(request);
    const detail = kind === 'tool' ? requestTarget(request, o.summary?.conversation.cwd) : kind === 'plan' ? 'A plan to approve' : 'A question to answer';
    return {
      kind: 'lead', key: 'lead', needsYou: true,
      pill: { label: 'Needs you', tone: 'warning' },
      screen: { kind: 'text', tone: 'warning', title: 'Waiting on you', detail: kind === 'tool' ? `${requestVerb(request)}\n${detail}` : detail },
      activity: { text: 'Answer in Inbox', link: true },
      foot,
      accessibilityLabel: `Lead session, needs you: ${requestVerb(request)}`,
      ...(stop ? { stop } : {}),
    };
  }
  const lead = scope.lead;
  return {
    kind: 'lead', key: 'lead', needsYou: false,
    pill: { label: lead.statusLabel, tone: lead.tone, ...(lead.live ? { dot: true } : {}) },
    // "5 agents so far" while the run goes on, "5 agents" once it is over (the view model's agentsLabel is "5 so far" / "5").
    screen: { kind: 'text', title: lead.scopeLine, detail: `${plural(lead.agentsKnown, 'agent')}${lead.live ? ' so far' : ''}` },
    activity: { text: lead.tokens != null ? `${lead.tokensLabel} ${formatAgentTokens(lead.tokens)}` : lead.statusLabel },
    foot,
    accessibilityLabel: `Lead session, ${lead.statusLabel}`,
    ...(stop ? { stop } : {}),
  };
}

// ---- the phase strip -----------------------------------------------------------------------------------------------------------

export interface PhaseMember {
  key: string;
  monogram: string;
  color: string;
  ghost: boolean;
  done: boolean;
}

export interface PhaseCell {
  key: string;
  number?: string;
  title: string;
  members: PhaseMember[];
  /** One bar segment per agent, in its tone. */
  bars: NodeTone[];
  progress: string;
  status: AgentsScope['columns'][number]['status'];
}

/** The strip: one cell per phase in order (an "Agents" cell for agents that report none). Empty for a scope of plain sub-agents. */
export function phaseStrip(scope: AgentsScope): PhaseCell[] {
  if (scope.kind !== 'workflow') return [];
  return scope.columns.map((c) => {
    const nodes = c.nodeKeys.map((k) => scope.byKey[k]!).filter(Boolean);
    return {
      key: c.key,
      ...(c.number ? { number: c.number } : {}),
      title: c.title,
      members: nodes.map((n) => ({ key: n.key, monogram: n.monogram, color: n.color, ghost: n.state === 'queued', done: n.state === 'done' || n.state === 'cached' })),
      bars: nodes.map((n) => n.tone),
      progress: c.progressLabel,
      status: c.status,
    };
  });
}

// ---- the wall ------------------------------------------------------------------------------------------------------------------

export interface WallModel {
  /** "Harbor · Carer home layout pass": whose agents these are. */
  context: string;
  /** The scope: the workflow's name, or "Sub-agents". */
  title: string;
  live: boolean;
  /** "4m 10s so far" while live, "Ran for 6m" when over. */
  elapsed?: string;
  counts: StateCountItem[];
  phases: PhaseCell[];
  tiles: WallTile[];
  /** Every agent in wall order, for the full-screen pager (the lead first). */
  order: string[];
  scopes: AgentsViewModel['scopes'];
  scopeKey: string;
}

export function wallModel(view: AgentsViewModel, o: {
  summary?: SessionSummary; projects: readonly Project[]; accounts: readonly Account[]; now: number;
}): WallModel | undefined {
  const scope = view.scope;
  if (!scope) return undefined;
  const c = o.summary?.conversation;
  const project = c ? o.projects.find((p) => p.id === c.projectId)?.name : undefined;
  const accountId = o.summary?.live?.accountId ?? o.summary?.accountId;
  const account = o.accounts.find((a) => a.id === accountId);
  const elapsedMs = scope.lead.elapsedMs;
  const elapsed = elapsedMs == null ? undefined : scope.live ? `${formatElapsed(elapsedMs)} so far` : `Ran for ${formatElapsed(elapsedMs)}`;
  const lead = leadTile(scope, { ...(o.summary ? { summary: o.summary } : {}), ...(account ? { account } : {}) });
  const tiles: WallTile[] = [lead, ...scope.nodes.map((n) => agentTile(n, o.now))];
  return {
    context: [project, c?.title].filter(Boolean).join(' · '),
    title: scope.title,
    live: scope.live,
    ...(elapsed ? { elapsed } : {}),
    counts: stateCountItems(scope.counts),
    phases: phaseStrip(scope),
    tiles,
    order: tiles.map((t) => t.key),
    scopes: view.scopes,
    scopeKey: scope.key,
  };
}
