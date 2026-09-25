// A ScreenModel as rows of monitor text: the Graph's DOM monitors (MonitorScreen) and the Office's canvas screens (drawScreen, part
// 2) both paint from this, so a card's mini monitor and a desk's screen always say the same thing. Pure: no React, no DOM.
//
// Nothing here is invented to fill a screen: a Read shows the lines main read from disk (§5.8f) or, without them, its path and range;
// a search its pattern and the matches it returned; a command its output tail; a web fetch MuxCode's own picture of the page and
// what Claude found (webFrame). Empty space stays empty.

import { formatElapsed, plural } from '@shared/format';
import type { PageSnapshotReason, PageSnapshotRef, ReadContent } from '@shared/transcript/agentActivity';
import {
  agoText, formatAgentTokens, formatMSS, stateLabel, testText, toolKindOf, type LineIcon, type ScreenModel,
} from '@shared/agents/viewModel';
import { isSnapshotSrc } from './snapshotSrc';

export type ScreenRowKind = 'add' | 'del' | 'ctx' | 'hunk' | 'cmd' | 'out' | 'err' | 'text' | 'meta'
  | 'code' | 'tab' | 'query' | 'file' | 'match' | 'result' | 'url';

export interface ScreenRow {
  kind: ScreenRowKind;
  /** The file line number (diff, code and match rows). */
  no?: number;
  text: string;
  /** A coloured row: a test result line. */
  tone?: 'success' | 'error';
  /** code rows: inside the range the Read asked for. */
  hl?: true;
  /** query, result and file rows: secondary text drawn right-aligned in text-3 ("in src · *.ts", a domain, "3 matches"). */
  note?: string;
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

type HiddenReason = Extract<ReadContent, { state: 'hidden' }>['reason'];

/** Why a Read's lines are not on screen (DESIGN §6.1 "Monitor screens"; the texts the E2E matches). */
export const READ_HIDDEN_TEXT: Record<HiddenReason, string> = {
  secret: 'Contents hidden: this looks like a secrets file',
  outside: "Contents hidden: outside this session's project",
  binary: 'Binary file: contents not shown',
  large: 'Too large to show here',
  unreadable: "Couldn't read this file",
};

/** A hidden reason's text; an unknown reason (a newer main) still says the contents are hidden. */
export function readHiddenText(reason: string): string {
  return READ_HIDDEN_TEXT[reason as HiddenReason] ?? 'Contents hidden';
}

/**
 * The icon a placard shows (DESIGN §6.1 "Monitor screens"): WebScreen and MonitorScreen map it to a lucide icon, drawScreen to its own
 * glyph. A web monitor with no picture: `page` (none asked for), `loading`, `off`, `blocked` (a local or non-web address), `approval`,
 * `failed`, `not-page`, `blank`, `skipped`, `picture` (the renderer could not show it). A hidden read: its reason.
 */
export type PlacardIcon = 'page' | 'loading' | 'off' | 'blocked' | 'approval' | 'failed' | 'not-page' | 'blank' | 'skipped' | 'picture' | HiddenReason;

/** One line under a hidden read's reason: what MuxCode's rule is (§5.8f), not a guess about the file. */
export const READ_HIDDEN_DETAIL: Record<HiddenReason, string> = {
  secret: 'Files that look like keys, tokens or .env files are never shown.',
  outside: "Only files inside this session's project are shown.",
  binary: 'Only text files are shown.',
  large: 'Files over 4 MB are not read.',
  unreadable: 'It may have moved, or it cannot be opened.',
};

/** A hidden read's placard: its icon, the reason and the rule behind it (an unknown reason: a generic hidden note). */
export function readHiddenPlacard(reason: string): { icon: PlacardIcon; text: string; detail?: string } {
  const known = reason in READ_HIDDEN_TEXT ? (reason as HiddenReason) : undefined;
  return known ? { icon: known, text: READ_HIDDEN_TEXT[known], detail: READ_HIDDEN_DETAIL[known] } : { icon: 'secret', text: readHiddenText(reason) };
}

/** "Lines 40–70 of 212", "212 lines", "Whole file". */
export function readRangeText(m: { startLine?: number; endLine?: number; totalLines?: number }): string {
  if (m.startLine != null) {
    const of = m.totalLines != null ? ` of ${m.totalLines}` : '';
    // One line is "Line 1", not "Lines 1"; without an end the range runs on from its first line.
    if (m.endLine === m.startLine) return `Line ${m.startLine}${of}`;
    return m.endLine != null ? `Lines ${m.startLine}–${m.endLine}${of}` : `From line ${m.startLine}${of}`;
  }
  return m.totalLines != null ? plural(m.totalLines, 'line') : 'Whole file';
}

/** A read's place in its file as [left, width] fractions, when its range and the file's length are known (a meter under a placard). */
export function readMeterOf(m: { startLine?: number; endLine?: number; totalLines?: number }): [number, number] | undefined {
  if (!m.totalLines || m.startLine == null) return undefined;
  const end = m.endLine ?? m.startLine;
  return [(m.startLine - 1) / m.totalLines, Math.max(0.01, (end - m.startLine + 1) / m.totalLines)];
}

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

/** A read shows its file's tab (the editor look) only on a screen with room for it: the panel and the desk, not a card. */
const TAB_MIN_ROWS = 12;

/**
 * A read with its lines from disk, as an editor: a path tab, then numbered code rows with the range the Read asked for highlighted.
 * A read of the whole file highlights nothing. The window starts two lines above the range (never above the first line main read),
 * and moves up when fewer rows than the screen holds would be left below it.
 */
function editorRows(
  m: Extract<ScreenModel, { kind: 'read' }>, c: Extract<ReadContent, { state: 'lines' }>, max: number,
): { rows: ScreenRow[]; footer: string } {
  const name = basename(m.path);
  const total = c.totalLines;
  const whole = m.startLine == null || (m.startLine <= 1 && (m.endLine == null || m.endLine >= total));
  const from = whole ? undefined : m.startLine;
  const to = whole ? undefined : m.endLine ?? Number.POSITIVE_INFINITY;
  const tab = max >= TAB_MIN_ROWS;
  const room = Math.max(0, max - (tab ? 1 : 0));
  const n = c.lines.length;
  let start = from != null ? Math.max(0, Math.max(c.firstLine, from - 2) - c.firstLine) : 0;
  if (n - start < room) start = Math.max(0, n - room);
  const code = c.lines.slice(start, start + room).map((text, i): ScreenRow => {
    const no = c.firstLine + start + i;
    return { kind: 'code', no, text, ...(from != null && to != null && no >= from && no <= to ? { hl: true as const } : {}) };
  });
  const rows: ScreenRow[] = [...(tab ? [{ kind: 'tab' as const, text: name }] : []), ...code];
  if (n === 0 && rows.length < max) rows.push({ kind: 'meta', text: 'Empty file' });
  let range = plural(total, 'line');
  if (from != null) {
    const end = Math.min(m.endLine ?? total, Math.max(total, from));
    range = end > from ? `Lines ${from}–${end} of ${total}` : `Line ${from} of ${total}`;
  }
  return { rows: rows.slice(0, max), footer: `Read ${name} · ${range}` };
}

/**
 * A Grep or Glob as a search panel: the pattern in a box (its glob and path beside it), the count, then each file once with its
 * matching lines under it. Grep's content lines are "path:12:text" (":" a match, "-" context, "--" between groups), files mode one
 * path per line, and a single-file grep "12:text" (TF 5.16).
 */
function searchRows(m: Extract<ScreenModel, { kind: 'search' }>, max: number): ScreenRow[] {
  const note = [m.glob, m.path && `in ${m.path}`].filter(Boolean).join(' · ');
  const head: ScreenRow[] = [{ kind: 'query', text: m.pattern, ...(note ? { note } : {}) }];
  const body: ScreenRow[] = [];
  let lastFile: string | undefined;
  for (const raw of m.lines) {
    if (raw === '--') continue;
    let file: string;
    let no: number | undefined;
    let text = '';
    const full = /^(.*?):(\d+)[:-](.*)$/.exec(raw);
    const bare = full ? null : /^(\d+)[:-](.*)$/.exec(raw);
    if (full) {
      file = full[1]!;
      no = Number(full[2]);
      text = full[3]!;
    } else if (bare) {
      file = m.path ?? '';
      no = Number(bare[1]);
      text = bare[2]!;
    } else {
      file = raw;
    }
    if (file && file !== lastFile) body.push({ kind: 'file', text: file });
    if (file) lastFile = file;
    if (no != null) body.push({ kind: 'match', no, text });
  }
  // The count sits under the box when the screen has room for it, or when there is nothing else to show.
  if (max > 4 || body.length === 0) head.push({ kind: 'meta', text: m.running ? 'Searching…' : m.meta ?? 'No matches' });
  const room = Math.max(0, max - head.length);
  let shown = body.slice(0, room);
  if ((body.length > room || m.truncated) && room > 0) {
    const more: ScreenRow = { kind: 'meta', text: 'More in the full result' };
    shown = shown.length >= room ? [...shown.slice(0, room - 1), more] : [...shown, more];
  }
  return [...head, ...shown].slice(0, max);
}

/** "docs.example.com › guides › berths": a search result's address under its title, as a search page shows it. */
function urlCrumb(url: string, domain: string): string {
  let host = domain;
  let segs: string[] = [];
  try {
    const u = new URL(url);
    host ||= u.hostname.replace(/^www\./, '');
    segs = u.pathname.split('/').filter(Boolean).slice(0, 2).map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
  } catch {
    host ||= url;
  }
  return segs.length ? `${host} › ${segs.join(' › ')}` : host;
}

/** A WebSearch as a search page: the query box, the count, then each result's title (and, with room, its address under it). */
function webSearchRows(m: Extract<ScreenModel, { kind: 'websearch' }>, max: number): ScreenRow[] {
  const note = m.allowedDomains?.length ? `only ${m.allowedDomains.join(', ')}` : m.blockedDomains?.length ? `not ${m.blockedDomains.join(', ')}` : undefined;
  const rows: ScreenRow[] = [{ kind: 'query', text: m.query, ...(note ? { note } : {}) }];
  const status: ScreenRow = m.callStatus === 'error'
    ? { kind: 'err', text: 'The search failed' }
    : {
      kind: 'meta',
      text: m.callStatus === 'running' ? 'Searching the web…' : m.callStatus === 'denied' ? 'Denied' : m.count ? plural(m.count, 'result') : 'No results',
    };
  if (max > 4 || m.results.length === 0) rows.push(status);
  const two = max >= TAB_MIN_ROWS;
  for (const r of m.results) {
    const title = r.title || r.domain || r.url;
    if (two) {
      if (rows.length + 2 > max) break;
      rows.push({ kind: 'result', text: title }, { kind: 'url', text: urlCrumb(r.url, r.domain) });
    } else {
      if (rows.length + 1 > max) break;
      rows.push({ kind: 'result', text: title, ...(r.domain ? { note: r.domain } : {}) });
    }
  }
  return rows.slice(0, max);
}

// ---- the web monitor ------------------------------------------------------------------------------------------------------------

type WebModel = Extract<ScreenModel, { kind: 'web' }>;

/** A web monitor's frame: the address bar, MuxCode's picture of the page (or why there is none), and what Claude asked or found. */
export interface WebFrame {
  /** `host` keeps "www." and a port; `path` is pathname + search ('' for '/'). Never the URL's user or password. */
  address: { secure: boolean; host: string; path: string };
  /** MuxCode is loading its picture. */
  loading: boolean;
  /** A ready picture whose src is MuxCode's own (isSnapshotSrc); anything else is never loaded. */
  image?: { src: string; width: number; height: number };
  /**
   * Why there is no picture (DESIGN §6.1; the E2E matches these texts), with the placard's icon and a one-line detail. None when a
   * picture is shown, or none was asked for (the placard then shows the host alone).
   */
  notice?: WebNotice;
  /** "Asked of the page" while the call runs, then "What Claude found" (or why not). */
  sheet?: { title: string; body: string; tone: 'default' | 'muted' | 'error' };
}

export interface WebNotice {
  text: string;
  tone: 'muted' | 'error';
  icon: PlacardIcon;
  /** What MuxCode's rule or the failure was, in one line. */
  detail?: string;
}

/** The picture could not be shown by the renderer itself (the image failed to load, or its src was not MuxCode's own). */
export const WEB_PICTURE_FAILED = "Couldn't show the picture";
/** The notice for WEB_PICTURE_FAILED. */
export const WEB_PICTURE_FAILED_NOTICE: WebNotice = { text: WEB_PICTURE_FAILED, tone: 'muted', icon: 'picture' };

const NOTICE: Record<PageSnapshotReason, WebNotice> = {
  off: { text: 'Snapshots are off', tone: 'muted', icon: 'off', detail: 'Turned off in Settings › Appearance.' },
  local: { text: 'Local address: not loaded', tone: 'muted', icon: 'blocked', detail: 'MuxCode never loads pages on this Mac or its network.' },
  scheme: { text: 'Not a web address: not loaded', tone: 'muted', icon: 'blocked', detail: 'Only http and https pages are loaded.' },
  approval: { text: 'Waiting until the fetch is allowed', tone: 'muted', icon: 'approval', detail: 'MuxCode loads the page once the fetch may go ahead.' },
  timeout: { text: "Couldn't load: timeout", tone: 'error', icon: 'failed', detail: 'Nothing painted within 8 seconds.' },
  'not-page': { text: 'Not a web page: nothing to show', tone: 'muted', icon: 'not-page', detail: 'The address is a download or a file.' },
  blank: { text: 'Blank without scripts: nothing to show', tone: 'muted', icon: 'blank', detail: 'The page needs scripts, and MuxCode loads pages without them.' },
  crashed: { text: "Couldn't load: the page crashed", tone: 'error', icon: 'failed', detail: 'The page stopped while loading.' },
  skipped: { text: 'Not loaded: too many pages at once', tone: 'muted', icon: 'skipped', detail: 'A later look at this page tries again.' },
  error: { text: "Couldn't load the page", tone: 'error', icon: 'failed', detail: 'The address did not answer: its name, its certificate or the connection.' },
};

const LOADING_NOTICE: WebNotice = { text: 'Loading the page…', tone: 'muted', icon: 'loading', detail: 'MuxCode loads it itself, without scripts or cookies.' };

function snapshotNotice(s: PageSnapshotRef): WebNotice {
  if (s.state === 'loading') return { ...LOADING_NOTICE };
  if (s.state === 'ready') return { ...WEB_PICTURE_FAILED_NOTICE };
  const known = s.reason ? NOTICE[s.reason] : undefined;
  if (known) return { ...known };
  return s.state === 'blocked' ? { text: 'Not loaded', tone: 'muted', icon: 'blocked' } : { ...NOTICE.error };
}

function webAddress(m: WebModel): WebFrame['address'] {
  try {
    const u = new URL(m.url);
    const path = u.pathname === '/' && !u.search ? '' : `${u.pathname}${u.search}`;
    return { secure: m.secure, host: u.host, path };
  } catch {
    return { secure: m.secure, host: m.domain || m.url, path: '' };
  }
}

function webSheet(m: WebModel): WebFrame['sheet'] {
  // A sheet holds a few lines: paragraph gaps would spend them on nothing.
  const body = lines(m.result).map((l) => l.trimEnd()).filter((l) => l.trim() !== '').join('\n');
  switch (m.callStatus) {
    case 'running':
      return m.prompt ? { title: 'Asked of the page', body: m.prompt, tone: 'muted' } : undefined;
    case 'ok':
      if (m.redirect) return { title: `Redirected to ${m.redirect}, not followed`, body, tone: 'muted' };
      if (m.status != null && m.status >= 400) return { title: `The server answered ${m.status}`, body, tone: 'error' };
      return { title: 'What Claude found', body: body.trim() ? body : 'Nothing came back.', tone: 'default' };
    case 'error':
      return { title: 'The fetch failed', body, tone: 'error' };
    case 'denied':
      return { title: 'Denied', body: '', tone: 'muted' };
  }
}

const positive = (n: number | undefined, fallback: number) => (n != null && Number.isFinite(n) && n > 0 ? n : fallback);

/** The web monitor's frame for a WebFetch screen: one source for the DOM (WebScreen) and the texture (drawScreen). */
export function webFrame(m: WebModel): WebFrame {
  const s = m.snapshot;
  const out: WebFrame = { address: webAddress(m), loading: s?.state === 'loading' };
  if (s?.state === 'ready' && isSnapshotSrc(s.src)) out.image = { src: s.src, width: positive(s.width, 1024), height: positive(s.height, 640) };
  else if (s) out.notice = snapshotNotice(s);
  const sheet = webSheet(m);
  if (sheet) out.sheet = sheet;
  return out;
}

function webFooter(m: WebModel, now: number): string {
  const d = m.domain || m.url;
  switch (m.callStatus) {
    case 'running':
      return `fetch ${d} · fetching ${formatMSS(now - m.at)}`;
    case 'ok':
      return `fetch ${d}${m.status ? ` · ${m.status}` : ''} · done`;
    case 'error':
      return `fetch ${d} · failed`;
    case 'denied':
      return `fetch ${d} · denied`;
  }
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
      const bar = { icon: 'read' as const, title: m.path };
      const c = m.content;
      if (c?.state === 'lines') return { bar, ...editorRows(m, c, max) };
      if (c?.state === 'hidden') {
        return {
          bar,
          rows: cap([
            ...(max >= TAB_MIN_ROWS ? [{ kind: 'tab' as const, text: basename(m.path) }] : []),
            { kind: 'meta', text: readHiddenText(c.reason) },
            { kind: 'meta', text: readRangeText(m) },
          ]),
          footer: `Read ${basename(m.path)} · contents hidden`,
        };
      }
      return {
        bar,
        rows: cap([{ kind: 'text', text: m.path }, { kind: 'meta', text: readRangeText(m) }]),
        footer: `Read ${basename(m.path)}`,
      };
    }
    case 'search':
      return {
        // The panel is titled by its tool: the pattern is in the query box right under it (and in the footer), not said three times.
        bar: { icon: 'search', title: m.tool },
        rows: searchRows(m, max),
        footer: `${m.tool} "${m.pattern}" · ${m.running ? 'searching…' : m.meta ?? 'no matches'}`,
      };
    case 'websearch': {
      const running = m.callStatus === 'running';
      return {
        bar: { icon: 'web', title: 'Web search' },
        rows: webSearchRows(m, max),
        footer: `search "${m.query}" · ${running ? `searching ${formatMSS(now - m.at)}` : m.callStatus === 'ok' ? plural(m.count ?? 0, 'result') : m.callStatus}`,
      };
    }
    case 'web': {
      // The frame itself (address, picture, notice, sheet) is webFrame's; these rows are its text, for the signature and tests.
      const f = webFrame(m);
      const rows: ScreenRow[] = [];
      if (f.notice) rows.push({ kind: 'meta', text: f.notice.text, ...(f.notice.tone === 'error' ? { tone: 'error' as const } : {}) });
      if (f.sheet) {
        rows.push({ kind: 'text', text: f.sheet.title, ...(f.sheet.tone === 'error' ? { tone: 'error' as const } : {}) });
        for (const l of lines(f.sheet.body)) if (l.trim()) rows.push({ kind: 'out', text: l });
      }
      return { bar: { icon: 'web', title: m.domain || m.url }, rows: cap(rows), footer: webFooter(m, now) };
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
