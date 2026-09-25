// @vitest-environment jsdom
// The Night shift at its edges (DESIGN §6.1 "Agents view styles"): every kind of screen a desk can show is painted without a crash and
// without a made-up value ("undefined", "NaN"), a desk's texture is repainted only when what it shows changes, and the room, its
// seats and its HUD hold up with no agents, one, a workflow with no phases, forty agents, and activity for an agent the task list
// does not know. The desk screens are canvas 2D, which jsdom does not have: they paint onto a recording context here, and what they
// would draw is read back as text. Placeholder data only (Harbor).
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { AgentActivity } from '@shared/transcript/agentActivity';
import type { BackgroundTask, WorkflowAgentView } from '@shared/transcript/background';
import { buildAgentsView, type AgentNode, type AgentsScope, type ScreenModel } from '@shared/agents/viewModel';
import {
  SCREEN_BAR_H, SCREEN_FOOT_H, SCREEN_H, SCREEN_ROW_H, SCREEN_ROWS, SCREEN_ROWS_GAP, SCREEN_W, WEB_CHROME_H, WEB_PAGE_H, WEB_SHEET_H,
} from '../../../../../src/renderer/src/components/session/agents/monitor/screenGeometry';
import { screenLines } from '../../../../../src/renderer/src/components/session/agents/monitor/screenLines';
import { OfficeCloseup } from '../../../../../src/renderer/src/components/session/agents/office/hud/OfficeCloseup';
import { OfficeHud } from '../../../../../src/renderer/src/components/session/agents/office/hud/OfficeHud';
import type { DeskAnchor } from '../../../../../src/renderer/src/components/session/agents/office/hud/hudStore';
import { deskLayout } from '../../../../../src/renderer/src/components/session/agents/office/officeLayout';
import { officeSummary } from '../../../../../src/renderer/src/components/session/agents/office/officeModel';
import { assignSeats, deskCapacity, OFFICE_MAX_DESKS } from '../../../../../src/renderer/src/components/session/agents/office/officeSeats';
import {
  drawScreen, FALLBACK_PALETTE, screenSignature, type ScreenImage,
} from '../../../../../src/renderer/src/components/session/agents/office/screens/drawScreen';
import { installDomShims } from '../fixtures';
import { NOW, RUN, manyAgents, workflowTask } from './fixtures';

beforeAll(installDomShims);
afterEach(cleanup);

/** A 2D context that records the text it is asked to draw (11 px per character, for the fitting). */
class RecordingContext {
  texts: string[] = [];
  font = '';
  fillStyle: string | CanvasGradient = '';
  strokeStyle = '';
  lineWidth = 1;
  lineCap = 'butt';
  lineJoin = 'miter';
  textAlign = 'left';
  textBaseline = 'alphabetic';
  measureText(t: string) {
    return { width: t.length * 11 };
  }
  fillText(t: string) {
    this.texts.push(t);
  }
  fillRect() {}
  beginPath() {}
  arc() {}
  fill() {}
  stroke() {}
  moveTo() {}
  lineTo() {}
  arcTo() {}
  closePath() {}
  setLineDash() {}
  save() {}
  restore() {}
  globalAlpha = 1;
  images: unknown[][] = [];
  drawImage(...args: unknown[]) {
    this.images.push(args);
  }
}

function paint(node: AgentNode, now = NOW): string[] {
  const ctx = new RecordingContext();
  drawScreen(ctx as unknown as CanvasRenderingContext2D, node, now, FALLBACK_PALETTE);
  return ctx.texts;
}

function paintWith(node: AgentNode, img?: ScreenImage): RecordingContext {
  const ctx = new RecordingContext();
  drawScreen(ctx as unknown as CanvasRenderingContext2D, node, NOW, FALLBACK_PALETTE, img);
  return ctx;
}

const tool = (agentId: string, t: Partial<AgentActivity> & Pick<AgentActivity, 'state'>): AgentActivity => ({
  agentId, runId: RUN, updatedAt: NOW - 2_000, recent: [], ...t,
});

/** One agent per kind of screen a live run can show. */
const LIVE: WorkflowAgentView[] = [
  { index: 0, label: 'Queued sweep', phaseIndex: 0, phaseTitle: 'Implement', state: 'queued', queuedAt: NOW - 42_000 },
  { index: 1, label: 'Starting sweep', phaseIndex: 0, phaseTitle: 'Implement', agentId: 'a-start', state: 'running', startedAt: NOW - 3_000 },
  { index: 2, label: 'Schedule writer', phaseIndex: 0, phaseTitle: 'Implement', agentId: 'a-edit', state: 'running', startedAt: NOW - 90_000 },
  { index: 3, label: 'Test runner', phaseIndex: 1, phaseTitle: 'Verify', agentId: 'a-bash', state: 'running', startedAt: NOW - 90_000 },
  { index: 4, label: 'Dues reader', phaseIndex: 1, phaseTitle: 'Verify', agentId: 'a-read', state: 'running', startedAt: NOW - 90_000 },
  { index: 5, label: 'Berth search', phaseIndex: 1, phaseTitle: 'Verify', agentId: 'a-grep', state: 'running', startedAt: NOW - 90_000 },
  { index: 6, label: 'Tracker sync', phaseIndex: 1, phaseTitle: 'Verify', agentId: 'a-mcp', state: 'running', startedAt: NOW - 90_000 },
  { index: 7, label: 'Tide notes', phaseIndex: 1, phaseTitle: 'Verify', agentId: 'a-prose', state: 'running', startedAt: NOW - 90_000, lastToolName: 'Read', lastToolSummary: 'Reading the tide tables', lastProgressAt: NOW - 8_000 },
  { index: 8, label: 'Planner', phaseIndex: 2, phaseTitle: 'Review', agentId: 'a-think', state: 'running', startedAt: NOW - 90_000 },
  { index: 9, label: 'Stalled check', phaseIndex: 2, phaseTitle: 'Review', agentId: 'a-idle', state: 'running', startedAt: NOW - 900_000 },
  { index: 10, label: 'Reporter', phaseIndex: 2, phaseTitle: 'Review', agentId: 'a-wrap', state: 'running', startedAt: NOW - 90_000 },
  { index: 11, label: 'Berth types', phaseIndex: 2, phaseTitle: 'Review', agentId: 'a-done', state: 'done', startedAt: NOW - 300_000, durationMs: 112_000, toolCalls: 7, tokens: 9_100 },
  { index: 12, label: 'Type checker', phaseIndex: 2, phaseTitle: 'Review', agentId: 'a-fail', state: 'error', error: 'Typecheck failed\nsrc/berths/schedule.ts(4,1): error TS2322' },
  { index: 13, label: 'Pricing reader', phaseIndex: 1, phaseTitle: 'Verify', agentId: 'a-web', state: 'running', startedAt: NOW - 90_000 },
  { index: 14, label: 'Rates search', phaseIndex: 1, phaseTitle: 'Verify', agentId: 'a-ws', state: 'running', startedAt: NOW - 90_000 },
];

const LIVE_ACTIVITY: AgentActivity[] = [
  tool('a-edit', {
    state: 'tool',
    current: {
      toolUseId: 't-edit', tool: 'Edit', target: 'src/berths/schedule.ts', status: 'running', at: NOW - 1_000, text: 'edit src/berths/schedule.ts',
      preview: { kind: 'edit', path: 'src/berths/schedule.ts', additions: 1, deletions: 1, hunks: [{ oldStart: 3, oldLines: 1, newStart: 3, newLines: 1, lines: [' keep', '-old', '+new'] }] },
    },
  }),
  tool('a-bash', {
    state: 'tool',
    current: {
      toolUseId: 't-bash', tool: 'Bash', target: 'npm test', status: 'ok', at: NOW - 20_000, endedAt: NOW - 2_000, text: 'bash npm test',
      preview: { kind: 'bash', command: 'npm test', output: 'Tests  1 failed | 14 passed (15)', outputLines: 1, test: { framework: 'vitest', passed: 14, failed: 1 } },
    },
    testSummary: { framework: 'vitest', passed: 14, failed: 1, at: NOW - 2_000 },
  }),
  tool('a-read', {
    state: 'tool',
    current: { toolUseId: 't-read', tool: 'Read', target: 'src/berths/dues.ts', status: 'running', at: NOW - 1_000, text: 'read src/berths/dues.ts', preview: { kind: 'read', path: 'src/berths/dues.ts', startLine: 40, endLine: 70, totalLines: 212 } },
  }),
  tool('a-grep', {
    state: 'tool',
    current: { toolUseId: 't-grep', tool: 'Grep', target: 'draft', status: 'ok', at: NOW - 1_000, endedAt: NOW - 500, text: 'grep draft', preview: { kind: 'search', tool: 'Grep', pattern: 'draft', meta: '2 matches', lines: ['src/berths/a.ts', 'src/berths/b.ts'] } },
  }),
  tool('a-mcp', { state: 'tool', current: { toolUseId: 't-mcp', tool: 'mcp__tracker__get_issue', target: 'HAR-12', status: 'running', at: NOW - 1_000, text: 'tracker get_issue HAR-12' } }),
  tool('a-web', {
    state: 'tool',
    current: {
      toolUseId: 't-web', tool: 'WebFetch', target: 'https://docs.example.com/berths', status: 'running', at: NOW - 3_000, text: 'fetch docs.example.com',
      preview: { kind: 'web', url: 'https://docs.example.com/berths', domain: 'docs.example.com', secure: true, prompt: 'What does a 12 m berth cost?', snapshot: { state: 'loading', id: 'e'.repeat(32) } },
    },
  }),
  tool('a-ws', {
    state: 'tool',
    current: {
      toolUseId: 't-ws', tool: 'WebSearch', target: 'harbor berth pricing', status: 'running', at: NOW - 3_000, text: 'search harbor berth pricing',
      preview: { kind: 'websearch', query: 'harbor berth pricing' },
    },
  }),
  tool('a-think', { state: 'thinking' }),
  tool('a-idle', { state: 'idle', updatedAt: NOW - 400_000 }),
  tool('a-wrap', { state: 'done' }),
  // An agent the task list does not know (a transcript from another run): it must not appear anywhere.
  tool('agent-unknown', { state: 'tool', current: { toolUseId: 't-x', tool: 'Bash', target: 'rm -rf build', status: 'running', at: NOW, text: 'bash rm -rf build' } }),
];

function scopeFor(agents: WorkflowAgentView[], activity: AgentActivity[] = [], p: Partial<BackgroundTask> = {}): AgentsScope {
  const scope = buildAgentsView({ tasks: [workflowTask(agents, p)], activity, now: NOW }).scope;
  if (!scope) throw new Error('no scope');
  return scope;
}

const ALL_KINDS: ScreenModel['kind'][] = [
  'queued', 'starting', 'edit', 'bash', 'read', 'search', 'web', 'websearch', 'tool', 'prose', 'thinking', 'quiet', 'wrapping', 'paused', 'done',
  'failed', 'halted',
];

describe('desk screens', () => {
  const live = scopeFor(LIVE, LIVE_ACTIVITY);
  const paused = scopeFor(LIVE.slice(1, 3), [], { status: 'paused' });
  const stopped = scopeFor(LIVE.slice(1, 3), [], { status: 'stopped' });
  const nodes = [...live.nodes, ...paused.nodes, ...stopped.nodes];

  it('paints every kind of screen, with no made-up value', () => {
    expect(new Set(nodes.map((n) => n.screen.kind))).toEqual(new Set(ALL_KINDS));
    for (const n of nodes) {
      const texts = paint(n);
      expect(texts.length, n.screen.kind).toBeGreaterThan(0);
      expect(texts.filter((t) => /undefined|NaN|\[object/.test(t)), n.screen.kind).toEqual([]);
      expect(texts.join('\n'), n.screen.kind).toContain(n.name);
    }
  });

  it('shows a read as its path and range, the edit\'s own rows, and test counts only from the run on screen', () => {
    const byName = (name: string) => paint(nodes.find((n) => n.name === name)!).join('\n');
    expect(byName('Dues reader')).toContain('Lines 40–70 of 212');
    expect(byName('Schedule writer')).toMatch(/old[\s\S]*new/);
    expect(byName('Test runner')).toContain('14 passed, 1 failed');
    for (const name of ['Schedule writer', 'Dues reader', 'Berth search', 'Planner', 'Tracker sync']) expect(byName(name)).not.toMatch(/passed|failed/);
    expect(byName('Type checker')).toContain('Typecheck failed');
  });

  it('never paints an agent the task list does not know', () => {
    expect(nodes.flatMap((n) => paint(n)).join('\n')).not.toContain('rm -rf build');
  });

  it('the close-up\'s crisp monitor shows the rows the texture paints: a long output\'s same tail, and its test line (L1)', () => {
    // A command whose output is longer than any screen, with the run's test counts under it.
    const output = Array.from({ length: 40 }, (_, i) => `berths ${String(i + 1).padStart(2, '0')} ok`).join('\n');
    const long = scopeFor(
      [{ index: 0, label: 'Long runner', phaseIndex: 1, phaseTitle: 'Verify', agentId: 'a-long', state: 'running', startedAt: NOW - 90_000 }],
      [tool('a-long', {
        state: 'tool',
        current: {
          toolUseId: 't-long', tool: 'Bash', target: 'npm test', status: 'running', at: NOW - 5_000, text: 'bash npm test',
          preview: { kind: 'bash', command: 'npm test', output, outputLines: 40, test: { framework: 'vitest', passed: 14, failed: 1 } },
        },
      })],
    );
    const node = long.nodes[0]!;
    expect(node.screen.kind).toBe('bash');

    // One row count for both painters, and it fits the DOM body: 640 − 64 bar − 44 footer − 12 gap.
    expect(SCREEN_ROWS).toBe(18);
    expect(SCREEN_ROWS * SCREEN_ROW_H).toBeLessThanOrEqual(SCREEN_H - SCREEN_BAR_H - SCREEN_FOOT_H - SCREEN_ROWS_GAP);

    const expected = screenLines(node.screen, SCREEN_ROWS, NOW).rows.map((r) => r.text);
    expect(expected).toHaveLength(SCREEN_ROWS);
    expect(expected[0]).toBe('$ npm test');
    expect(expected.at(-1)).toMatch(/^✗ 14 passed, 1 failed/);

    // The texture paints exactly these rows (in order, the test line last).
    const painted = paint(node, NOW);
    const paintedRows = painted.filter((t) => expected.includes(t));
    expect(paintedRows).toEqual(expected);
    expect(painted).not.toContain('berths 24 ok');   // the line before the shared 16-line tail

    // The DOM overlay lays out the same rows: same count, same first output line, and the test line as its last row.
    render(
      <div className="mux-stage relative">
        <OfficeCloseup
          node={node} scope={long} quad={[[300, 120], [890, 170], [860, 560], [310, 470]]} settled now={NOW}
          onBack={() => undefined} onOpenTranscript={() => undefined} onStop={async () => undefined}
        />
      </div>,
    );
    const monitor = screen.getByTestId('office-closeup-monitor');
    const domRows = [...monitor.querySelectorAll('[data-row]')].map((e) => e.textContent);
    expect(domRows).toEqual(expected);
    expect(monitor.textContent).not.toContain('berths 24 ok');
  });

  it('asks for a repaint only when what the screen shows changes', () => {
    const at = (name: string, now: number) => screenSignature(nodes.find((n) => n.name === name)!, now);
    // A finished agent's screen is still: its texture is uploaded once.
    expect(at('Berth types', NOW)).toBe(at('Berth types', NOW + 5_000));
    expect(at('Type checker', NOW)).toBe(at('Type checker', NOW + 5_000));
    // A queued agent's wait and a live agent's clock move.
    expect(at('Queued sweep', NOW)).not.toBe(at('Queued sweep', NOW + 5_000));
    const writer = nodes.find((n) => n.name === 'Schedule writer')!;
    expect(screenSignature(writer, NOW)).toBe(screenSignature(writer, NOW));
  });
});

describe('desk screens: the monitor enrichments (§5.8f)', () => {
  const SRC = `muxcode-image://snapshot/${'e'.repeat(32)}.jpg`;
  const one = (agentId: string, current: NonNullable<AgentActivity['current']>, state: AgentActivity['state'] = 'tool'): AgentNode =>
    scopeFor([{ index: 0, label: 'Pricing reader', phaseIndex: 1, phaseTitle: 'Verify', agentId, state: 'running', startedAt: NOW - 90_000 }], [tool(agentId, { state, current })]).nodes[0]!;
  const webNode = (p: Record<string, unknown> = {}, status: 'running' | 'ok' | 'error' = 'running') => one('a-web', {
    toolUseId: 't-web', tool: 'WebFetch', target: 'https://docs.example.com/berths', status, at: NOW - 3_000, text: 'fetch docs.example.com',
    ...(status !== 'running' ? { endedAt: NOW - 1_000 } : {}),
    preview: { kind: 'web', url: 'https://docs.example.com/berths', domain: 'docs.example.com', secure: true, prompt: 'What does a 12 m berth cost?', ...p },
  }, status === 'running' ? 'tool' : 'thinking');
  const picture = { naturalWidth: 1024, naturalHeight: 640 } as unknown as NonNullable<ScreenImage['image']>;

  it('draws the page picture with the cover-top crop, only once it is ready', () => {
    const node = webNode({ snapshot: { state: 'ready', id: 'e'.repeat(32), src: SRC, width: 1024, height: 640 } });
    const drawn = paintWith(node, { status: 'ready', image: picture });
    // Scaled to the page's width, anchored at the top, the bottom cropped: 1024 × 484 of the 1024 × 640 capture.
    expect(drawn.images).toEqual([[picture, 0, 0, 1024, WEB_PAGE_H, 0, SCREEN_BAR_H + WEB_CHROME_H, SCREEN_W, WEB_PAGE_H]]);
    // A taller or wider picture keeps the same top-anchored cover.
    const tall = { naturalWidth: 2048, naturalHeight: 4000 } as unknown as NonNullable<ScreenImage['image']>;
    expect(paintWith(node, { status: 'ready', image: tall }).images[0]!.slice(1, 5)).toEqual([0, 0, 2048, 968]);
    for (const img of [undefined, { status: 'loading' as const }, { status: 'error' as const }, { status: 'none' as const }]) {
      expect(paintWith(node, img).images, img?.status ?? 'no image').toEqual([]);
    }
    // A picture that failed to load says so; one still decoding shows the frame without it.
    expect(paintWith(node, { status: 'error' }).texts).toContain("Couldn't show the picture");
    expect(paintWith(node, { status: 'loading' }).texts).not.toContain("Couldn't show the picture");
    // A src that is not MuxCode's own is never drawn, whatever the image says.
    const unsafe = webNode({ snapshot: { state: 'ready', src: 'https://evil.example/p.jpg' } });
    const u = paintWith(unsafe, { status: 'ready', image: picture });
    expect(u.images).toEqual([]);
    expect(u.texts).toContain("Couldn't show the picture");
  });

  it('paints the chrome, the notice and the sheet, with no made-up value', () => {
    const loading = paintWith(webNode({ snapshot: { state: 'loading', id: 'e'.repeat(32) } })).texts;
    expect(loading).toEqual(expect.arrayContaining(['Pricing reader', 'docs.example.com', '/berths', 'Loading the page…', 'Asked of the page', 'What does a 12 m berth cost?']));
    const found = paintWith(webNode({ snapshot: { state: 'ready', src: SRC }, result: 'A 12 m berth costs 42 per night.' }, 'ok'), { status: 'ready', image: picture }).texts;
    expect(found).toEqual(expect.arrayContaining(['What Claude found', 'A 12 m berth costs 42 per night.', 'fetch docs.example.com · done']));
    const local = paintWith(webNode({ snapshot: { state: 'blocked', reason: 'local' }, result: 'Could not fetch' }, 'error')).texts;
    expect(local).toEqual(expect.arrayContaining(['Local address: not loaded', 'The fetch failed', 'Could not fetch']));
    for (const t of [loading, found, local]) expect(t.filter((x) => /undefined|NaN|\[object/.test(x))).toEqual([]);
  });

  it('with no picture the page is a placard, and a hidden read keeps its tab over one: nothing made up, nothing of the file', () => {
    // A LAN address: the host as the title, why, and the rule; the sheet under it.
    const local = paintWith(webNode({ url: 'http://192.168.1.1/admin', domain: '192.168.1.1', secure: false, snapshot: { state: 'blocked', reason: 'local' }, result: 'Could not fetch' }, 'error')).texts;
    expect(local).toEqual(expect.arrayContaining([
      '192.168.1.1', 'Local address: not loaded', 'MuxCode never loads pages on this Mac or its network.', 'The fetch failed', 'Could not fetch',
    ]));
    // Loading: how MuxCode loads it; a picture that failed in the renderer: said once, with no rule it cannot know.
    expect(paintWith(webNode({ snapshot: { state: 'loading', id: 'e'.repeat(32) } })).texts).toContain('MuxCode loads it itself, without scripts or cookies.');
    const failed = paintWith(webNode({ snapshot: { state: 'ready', src: SRC } }), { status: 'error' }).texts;
    expect(failed.filter((t) => t === "Couldn't show the picture")).toHaveLength(1);
    // A hidden read: the tab, the reason, the range and the rule — and no row of the file.
    const hidden = one('a-read', {
      toolUseId: 't-read', tool: 'Read', target: '.env', status: 'ok', at: NOW - 3_000, endedAt: NOW - 1_000, text: 'read .env',
      preview: { kind: 'read', path: 'config/.env', startLine: 2, endLine: 3, totalLines: 9, content: { state: 'hidden', reason: 'secret' } },
    }, 'thinking');
    const painted = paint(hidden, NOW);
    expect(painted).toEqual(expect.arrayContaining([
      '.env', 'Contents hidden: this looks like a secrets file', 'Lines 2–3 of 9', 'Files that look like keys, tokens or .env files are never shown.',
    ]));
    for (const t of [...local, ...painted]) expect(t).not.toMatch(/undefined|NaN|\[object/);
  });

  it('asks for a repaint when the picture arrives or fails, and not otherwise', () => {
    const node = webNode({ snapshot: { state: 'ready', src: SRC } });
    const sigs = (['none', 'loading', 'ready', 'error'] as const).map((st) => screenSignature(node, NOW, st));
    expect(new Set(sigs).size).toBe(4);
    expect(screenSignature(node, NOW, 'ready')).toBe(screenSignature(node, NOW, 'ready'));
    // The frame is in the signature: a snapshot turning ready repaints even before the image status moves.
    expect(screenSignature(webNode({ snapshot: { state: 'loading' } }), NOW)).not.toBe(screenSignature(node, NOW));
  });

  it('the stage WebScreen\'s chrome, page and sheet are the texture\'s heights', () => {
    const node = webNode({ snapshot: { state: 'ready', src: SRC }, result: 'Found' }, 'ok');
    render(
      <div className="mux-stage relative">
        <OfficeCloseup node={node} scope={scopeFor([])} quad={[[300, 120], [890, 170], [860, 560], [310, 470]]} settled now={NOW} onBack={() => undefined} onOpenTranscript={() => undefined} onStop={async () => undefined} />
      </div>,
    );
    const monitor = screen.getByTestId('office-closeup-monitor');
    expect(WEB_PAGE_H).toBe(484);
    expect(WEB_CHROME_H + WEB_PAGE_H).toBe(SCREEN_H - SCREEN_BAR_H - SCREEN_FOOT_H);
    expect(monitor.querySelector<HTMLElement>('[data-part="chrome"]')!.style.height).toBe(`${WEB_CHROME_H}px`);
    expect(monitor.querySelector<HTMLElement>('[data-part="page"]')!.style.height).toBe(`${WEB_PAGE_H}px`);
    expect(monitor.querySelector<HTMLElement>('[data-part="sheet"]')!.style.height).toBe(`${WEB_SHEET_H}px`);
    expect(within(monitor).getByTestId('web-snapshot').getAttribute('src')).toBe(SRC);
    // The close-up's title bar names the domain, as the texture's does.
    expect(monitor.textContent).toContain('docs.example.com');
  });

  it('the close-up\'s crisp monitor shows the rows the texture paints: a read\'s lines, a hidden read, a search, a web search', () => {
    const reads = (content: NonNullable<Extract<NonNullable<AgentActivity['current']>['preview'], { kind: 'read' }>['content']>) => one('a-read', {
      toolUseId: 't-read', tool: 'Read', target: 'src/reports/dues.ts', status: 'ok', at: NOW - 3_000, endedAt: NOW - 1_000, text: 'read src/reports/dues.ts',
      preview: { kind: 'read', path: 'src/reports/dues.ts', startLine: 10, endLine: 15, totalLines: 60, content },
    }, 'thinking');
    const nodes = [
      reads({ state: 'lines', firstLine: 7, lines: Array.from({ length: 40 }, (_, i) => `const line${7 + i} = ${i};`), totalLines: 60 }),
      reads({ state: 'hidden', reason: 'secret' }),
      one('a-grep', {
        toolUseId: 't-grep', tool: 'Grep', target: 'duesFor', status: 'ok', at: NOW - 3_000, endedAt: NOW - 1_000, text: 'grep duesFor',
        preview: { kind: 'search', tool: 'Grep', pattern: 'duesFor', path: 'src', meta: '30 matches', truncated: true, lines: Array.from({ length: 16 }, (_, i) => `src/f${i % 3}.ts:${i + 1}:duesFor(${i})`) },
      }, 'thinking'),
      one('a-ws', {
        toolUseId: 't-ws', tool: 'WebSearch', target: 'harbor berth pricing', status: 'ok', at: NOW - 3_000, endedAt: NOW - 1_000, text: 'search harbor berth pricing',
        preview: { kind: 'websearch', query: 'harbor berth pricing', count: 10, results: Array.from({ length: 10 }, (_, i) => ({ title: `Result ${i}`, url: `https://r${i}.example.com/p${i}`, domain: `r${i}.example.com` })) },
      }, 'thinking'),
    ];
    for (const node of nodes) {
      const expected = screenLines(node.screen, SCREEN_ROWS, NOW).rows;
      expect(expected.length, node.screen.kind).toBeLessThanOrEqual(SCREEN_ROWS);
      // The texture paints each row's text, in order.
      const painted = paint(node, NOW);
      expect(painted.filter((t) => expected.some((r) => r.text === t || r.text.replace(/\t/g, '  ') === t)), node.screen.kind)
        .toEqual(expected.map((r) => r.text).filter((t) => painted.includes(t)));
      for (const r of expected) expect(painted, `${node.screen.kind} ${r.kind}`).toContain(r.text);
      // The DOM overlay lays out the same rows, kind for kind and number for number.
      render(
        <div className="mux-stage relative">
          <OfficeCloseup node={node} scope={scopeFor([])} quad={[[300, 120], [890, 170], [860, 560], [310, 470]]} settled now={NOW} onBack={() => undefined} onOpenTranscript={() => undefined} onStop={async () => undefined} />
        </div>,
      );
      const monitor = screen.getByTestId('office-closeup-monitor');
      const dom = [...monitor.querySelectorAll<HTMLElement>('[data-row]')];
      expect(dom.map((e) => e.getAttribute('data-row')), node.screen.kind).toEqual(expected.map((r) => r.kind));
      expect(dom.map((e) => e.getAttribute('data-no') ?? undefined)).toEqual(expected.map((r) => (r.no != null ? String(r.no) : undefined)));
      expect(dom.filter((e) => e.getAttribute('data-hl') === 'true').length).toBe(expected.filter((r) => r.hl).length);
      cleanup();
    }
  });
});

describe('the room at its edges', () => {
  const unknownOnly: AgentActivity[] = [tool('agent-unknown', { state: 'thinking' })];
  const cases: [string, AgentsScope][] = [
    ['a workflow with no agents yet', scopeFor([])],
    ['one agent with no activity yet', scopeFor([{ index: 0, label: 'Berth types', agentId: 'a-0', state: 'running', startedAt: NOW - 1_000 }], unknownOnly)],
    ['a workflow with no phases', scopeFor([], [], { workflow: { runId: RUN, phases: [], agents: manyAgents(3).map(({ phaseIndex: _p, phaseTitle: _t, ...a }) => a) } })],
    ['forty agents', scopeFor(manyAgents(40), unknownOnly)],
  ];

  it.each(cases)('%s: seats, desks and the summary hold together at every stage width', (_, scope) => {
    for (const width of [0, 520, 990, 1600]) {
      const cap = deskCapacity(width);
      const seats = assignSeats(scope.nodes, undefined, cap);
      expect(seats.deskCount).toBe(Math.min(cap, OFFICE_MAX_DESKS, scope.nodes.length));
      expect(seats.hidden.length).toBe(scope.nodes.length - seats.deskCount);
      expect(new Set(seats.order).size).toBe(seats.deskCount);
      expect([...seats.seats.values()].every((s) => s >= 0 && s < seats.deskCount)).toBe(true);
      expect(deskLayout(seats.deskCount)).toHaveLength(seats.deskCount);
      expect(officeSummary(scope, seats.hidden.length)).not.toMatch(/undefined|NaN/);
    }
  });

  it.each(cases)('%s: the HUD has a tag per desk, "+N more" only for the rest, and a phase strip', (_, scope) => {
    const seats = assignSeats(scope.nodes, undefined, 8);
    const anchors: Record<string, DeskAnchor> = {};
    seats.order.forEach((k, i) => {
      anchors[k] = { x: 100 + i * 150, y: 400, depth: 5, visible: true, quad: [[90, 410], [190, 410], [190, 470], [90, 470]] };
    });
    render(
      <div className="mux-stage relative">
        <OfficeHud scope={scope} seats={seats} anchors={anchors} width={1400} height={800} now={NOW} moving={false} onHover={() => undefined} onOpen={() => undefined} onOpenInGraph={() => undefined} />
      </div>,
    );
    expect(within(screen.getByRole('list', { name: 'Agents at their desks' })).queryAllByRole('button')).toHaveLength(seats.deskCount);
    if (seats.hidden.length > 0) expect(screen.getByTestId('office-more').textContent).toContain(`+${seats.hidden.length} more agents`);
    else expect(screen.queryByTestId('office-more')).toBeNull();
    if (scope.nodes.length === 0) expect(screen.getByRole('status').textContent).toMatch(/No agents have started/);
    const strip = screen.getByTestId('office-phase-strip');
    expect(within(strip).getAllByTestId('office-phase').length).toBeGreaterThan(0);
    expect(strip.textContent).not.toMatch(/undefined|NaN/);
    expect(document.body.textContent).not.toContain('agent-unknown');
  });
});
