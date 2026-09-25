// A ScreenModel as rows of monitor text: the Graph's DOM monitors (MonitorScreen) and the Office's canvas screens (drawScreen, part
// 2) both paint from this, so a card's mini monitor and a desk's screen always say the same thing. Pure: no React, no DOM.
//
// Nothing here is invented to fill a screen: a Read shows its path and range (there is no file content in the preview), a search
// its pattern and the matches it returned, a command its output tail. Empty space stays empty.

import { formatElapsed, plural } from '@shared/format';
import { agoText, formatAgentTokens, formatMSS, stateLabel, testText, toolKindOf, type LineIcon, type ScreenModel } from '@shared/agents/viewModel';

export type ScreenRowKind = 'add' | 'del' | 'ctx' | 'hunk' | 'cmd' | 'out' | 'err' | 'text' | 'meta';

export interface ScreenRow {
  kind: ScreenRowKind;
  /** The file line number (diff rows). */
  no?: number;
  text: string;
  /** A coloured row: a test result line. */
  tone?: 'success' | 'error';
}

export interface ScreenLines {
  /** The monitor's title bar: a kind icon and the path, command or pattern. */
  bar: { icon: LineIcon; title: string };
  rows: ScreenRow[];
  /** A one-line status under the rows: "Edit schedule.ts · +6 −3 · hunk 2 of 2", "$ npm test · running 0:12". */
  footer?: string;
}

const basename = (p: string) => p.replace(/\/+$/, '').split('/').pop() || p;
const lines = (s: string | undefined) => (s ? s.replace(/\r\n/g, '\n').split('\n') : []);

function testRow(t: { passed: number; failed: number; skipped?: number }): ScreenRow {
  return { kind: 'meta', text: `${t.failed > 0 ? '✗' : '✓'} ${testText(t)}`, tone: t.failed > 0 ? 'error' : 'success' };
}

/** "last: bash npm test", then the test run that call printed (only when its testSummary landed with it). */
function lastRows(m: { last?: string; test?: { passed: number; failed: number; skipped?: number } }): ScreenRow[] {
  const rows: ScreenRow[] = [];
  if (m.last) rows.push({ kind: 'meta', text: `last: ${m.last}` });
  if (m.test) rows.push(testRow(m.test));
  return rows;
}

/** The diff rows of the edit's LAST hunk (the change being made), windowed to `max` rows starting just before its first change. */
function editRows(m: Extract<ScreenModel, { kind: 'edit' }>, max: number): ScreenRow[] {
  const h = m.hunks.at(-1);
  if (!h) return [];
  const rows: ScreenRow[] = [];
  let oldNo = h.oldStart;
  let newNo = h.newStart;
  for (const raw of h.lines) {
    const l = raw === '' ? ' ' : raw;
    const sign = l[0];
    const text = l.slice(1);
    if (sign === '+') rows.push({ kind: 'add', no: newNo++, text });
    else if (sign === '-') rows.push({ kind: 'del', no: oldNo++, text });
    else if (sign === ' ') {
      rows.push({ kind: 'ctx', no: newNo, text });
      oldNo++;
      newNo++;
    }
  }
  if (rows.length <= max) return rows;
  const firstChange = rows.findIndex((r) => r.kind === 'add' || r.kind === 'del');
  const start = Math.max(0, Math.min(firstChange - 1, rows.length - max));
  return rows.slice(start, start + max);
}

/** The rows a monitor shows for a node's screen, at most `maxRows` of them. `now` (epoch ms) ages the "for 0:42" / "8s ago" texts. */
export function screenLines(m: ScreenModel, maxRows: number, now: number = Date.now()): ScreenLines {
  const max = Math.max(1, Math.floor(maxRows));
  const cap = (rows: ScreenRow[]) => rows.slice(0, max);
  switch (m.kind) {
    case 'edit': {
      const n = m.hunks.length;
      const stats = `+${m.additions} −${m.deletions}`;
      return {
        bar: { icon: 'edit', title: m.path },
        rows: editRows(m, max),
        footer: [`Edit ${basename(m.path)}`, stats, n > 1 ? `hunk ${n} of ${n}` : undefined].filter(Boolean).join(' · '),
      };
    }
    case 'bash': {
      const cmd = lines(m.command);
      const cmdRows: ScreenRow[] = cmd.slice(0, 2).map((l, i) => ({ kind: 'cmd', text: i === 0 ? `$ ${l}` : `  ${l}` }));
      const tail: ScreenRow[] = [];
      if (m.test) tail.push(testRow(m.test));
      const room = Math.max(0, max - cmdRows.length - tail.length);
      const out = lines(m.output).filter((l, i, all) => !(i === all.length - 1 && l === ''));
      const outRows: ScreenRow[] = out.slice(Math.max(0, out.length - room)).map((text) => ({ kind: m.stderr ? 'err' : 'out', text }));
      if (outRows.length === 0 && m.running && room > 0) outRows.push({ kind: 'meta', text: 'running…' });
      const status = m.running ? `running ${formatMSS(now - m.at)}` : m.stderr ? 'error' : 'done';
      return {
        bar: { icon: 'bash', title: cmd[0] ?? m.command },
        rows: cap([...cmdRows, ...outRows, ...tail]),
        footer: [`$ ${cmd[0] ?? m.command}`, status, m.outputLines && m.outputLines > out.length ? plural(m.outputLines, 'line') : undefined]
          .filter(Boolean).join(' · '),
      };
    }
    case 'read': {
      const range = m.startLine != null
        ? `Lines ${m.startLine}${m.endLine != null && m.endLine !== m.startLine ? `–${m.endLine}` : ''}${m.totalLines != null ? ` of ${m.totalLines}` : ''}`
        : m.totalLines != null ? plural(m.totalLines, 'line') : 'Whole file';
      return {
        bar: { icon: 'read', title: m.path },
        rows: cap([{ kind: 'text', text: m.path }, { kind: 'meta', text: range }]),
        footer: `Read ${basename(m.path)}`,
      };
    }
    case 'search': {
      const head: ScreenRow[] = [{ kind: 'cmd', text: `${m.tool} "${m.pattern}"` }];
      if (m.meta) head.push({ kind: 'meta', text: m.meta });
      const room = Math.max(0, max - head.length);
      return {
        bar: { icon: 'search', title: `"${m.pattern}"` },
        rows: cap([...head, ...m.lines.slice(0, room).map((text): ScreenRow => ({ kind: 'out', text }))]),
        footer: [m.tool, m.meta ?? 'searching…'].join(' · '),
      };
    }
    case 'tool': {
      const status = m.status === 'running' ? 'running…' : m.status === 'ok' ? 'done' : m.status === 'denied' ? 'denied' : 'failed';
      return {
        bar: { icon: toolKindOf(m.tool), title: m.tool },
        rows: cap([{ kind: 'text', text: m.text }, { kind: 'meta', text: status }]),
        footer: m.tool,
      };
    }
    case 'prose':
      return {
        bar: { icon: toolKindOf(m.tool), title: 'Progress report' },
        rows: cap([
          { kind: 'text', text: m.text },
          ...(m.updatedAt != null ? [{ kind: 'meta' as const, text: `updated ${agoText(m.updatedAt, now)}` }] : []),
        ]),
        footer: "The CLI's latest progress report",
      };
    case 'thinking':
      return {
        bar: { icon: 'think', title: 'Thinking' },
        rows: cap([{ kind: 'text', text: 'Thinking…' }, ...lastRows(m)]),
      };
    case 'quiet':
      return {
        bar: { icon: 'quiet', title: 'No activity' },
        rows: cap([
          { kind: 'text', text: m.since != null ? `No activity for ${formatElapsed(now - m.since)}` : 'No activity' },
          ...lastRows(m),
        ]),
      };
    case 'wrapping':
      return {
        bar: { icon: 'done', title: 'Wrapping up' },
        rows: cap([{ kind: 'text', text: 'Wrapping up' }, ...lastRows(m)]),
      };
    case 'paused':
      return { bar: { icon: 'quiet', title: 'Paused' }, rows: [{ kind: 'text', text: 'Paused' }] };
    case 'done': {
      const counts = [
        m.toolCalls != null ? plural(m.toolCalls, 'tool call') : undefined,
        m.tokens != null ? `${formatAgentTokens(m.tokens)} tokens` : undefined,
      ].filter(Boolean).join(' · ');
      const rows: ScreenRow[] = [
        { kind: 'text', text: m.cached ? 'Reused a cached result' : m.durationMs != null ? `Finished in ${formatElapsed(m.durationMs)}` : 'Finished' },
      ];
      if (counts) rows.push({ kind: 'meta', text: counts });
      if (m.test) rows.push(testRow(m.test));
      if (m.summary) rows.push({ kind: 'text', text: m.summary });
      return { bar: { icon: 'done', title: m.cached ? 'Cached' : 'Done' }, rows: cap(rows) };
    }
    case 'failed': {
      const err = lines(m.error).filter(Boolean);
      const rows: ScreenRow[] = (err.length ? err : ['Failed']).map((text): ScreenRow => ({ kind: 'err', text }));
      if (m.last) rows.push({ kind: 'meta', text: `last: ${m.last}` });
      return { bar: { icon: 'fail', title: 'Failed' }, rows: cap(rows) };
    }
    case 'halted': {
      const label = stateLabel(m.state);
      return {
        bar: { icon: 'halt', title: label },
        rows: cap([{ kind: 'text', text: label }, ...(m.last ? [{ kind: 'meta' as const, text: `last: ${m.last}` }] : [])]),
      };
    }
    case 'queued':
      return {
        bar: { icon: 'queued', title: 'Queued' },
        rows: cap([
          { kind: 'text', text: 'Queued · waiting to start' },
          ...(m.queuedAt != null ? [{ kind: 'meta' as const, text: `for ${formatMSS(now - m.queuedAt)}` }] : []),
        ]),
      };
    case 'starting':
      return {
        bar: { icon: 'queued', title: 'Starting' },
        rows: cap([
          { kind: 'text', text: 'Starting…' },
          ...(m.startedAt != null ? [{ kind: 'meta' as const, text: `started ${agoText(m.startedAt, now)}` }] : []),
        ]),
      };
  }
}
