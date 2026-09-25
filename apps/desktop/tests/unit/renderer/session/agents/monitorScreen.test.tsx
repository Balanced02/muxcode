// @vitest-environment jsdom
// The monitor's DOM (DESIGN §6.1 "Monitor screens"; ARCHITECTURE §5.8f): a web fetch's browser frame at each size and in each state
// (MuxCode's picture as a CORS image, the loading bar only while loading, the honest notices, the sheet per call status, a picture
// that fails to load), a read as an editor (numbered rows, the range highlighted, hidden contents), the search panel and the results
// page. Tokens only: no hex colour in a class name. Placeholder data only (Harbor, example.com).
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AgentToolPreview } from '@shared/transcript/agentActivity';
import { buildAgentsView, type ScreenModel } from '@shared/agents/viewModel';
import { AgentMonitorPanel } from '../../../../../src/renderer/src/components/session/agents/monitor/AgentMonitorPanel';
import { MonitorScreen, type MonitorSize } from '../../../../../src/renderer/src/components/session/agents/monitor/MonitorScreen';
import { TOOL_COLUMN_PX } from '../../../../../src/renderer/src/components/session/agents/monitor/RecentCalls';
import { OfficeCloseup } from '../../../../../src/renderer/src/components/session/agents/office/hud/OfficeCloseup';
import {
  PLACARD_DISC, READ_PLACARD_H, READ_PLACARD_TOP, WEB_BARE_SHEET_H, WEB_CHROME_H, WEB_PAGE_H, WEB_SHEET_H, placardLayout,
} from '../../../../../src/renderer/src/components/session/agents/monitor/screenGeometry';
import { resetSnapshotImages } from '../../../../../src/renderer/src/lib/snapshotImages';
import { installDomShims } from '../fixtures';

const NOW = 1_800_000_000_000;
const SRC = `muxcode-image://snapshot/${'d'.repeat(32)}.jpg`;
const SIZES: MonitorSize[] = ['mini', 'large', 'stage'];

type Web = Extract<ScreenModel, { kind: 'web' }>;
const web = (p: Partial<Web> = {}): Web => ({
  kind: 'web', url: 'https://docs.example.com/berths', domain: 'docs.example.com', secure: true, prompt: 'What does a 12 m berth cost per night?',
  callStatus: 'running', at: NOW - 4_000, ...p,
});
const ready = { state: 'ready' as const, id: 'd'.repeat(32), src: SRC, width: 1024, height: 640 };

beforeAll(installDomShims);
beforeEach(resetSnapshotImages);
afterEach(cleanup);

function mount(s: ScreenModel, size: MonitorSize, rows?: number) {
  const { container } = render(<div className={size === 'stage' ? 'mux-stage' : undefined}><MonitorScreen screen={s} size={size} now={NOW} rows={rows} bar={size !== 'stage'} /></div>);
  return container.firstElementChild!.firstElementChild as HTMLElement;
}

describe('web: the browser frame', () => {
  it('shows MuxCode\'s picture as a CORS image at every size, with no loading bar and no notice', () => {
    for (const size of SIZES) {
      const root = mount(web({ snapshot: ready }), size);
      expect(root.getAttribute('data-testid')).toBe('monitor-web');
      expect(root.getAttribute('data-screen')).toBe('web');
      const img = within(root).getByTestId('web-snapshot') as HTMLImageElement;
      expect(img.getAttribute('src')).toBe(SRC);
      expect(img.getAttribute('crossorigin')).toBe('anonymous');
      expect(img.getAttribute('data-state')).toBe('ready');
      expect(img.getAttribute('alt')).toBe('');
      expect(img.className).toContain('object-cover');
      expect(img.className).toContain('object-top');
      expect(within(root).queryByTestId('web-loading')).toBeNull();
      expect(within(root).queryByTestId('web-notice')).toBeNull();
      cleanup();
    }
  });

  it('the address bar says host and path (large and stage), with a lock for https', () => {
    for (const size of ['large', 'stage'] as const) {
      const root = mount(web({ url: 'https://www.example.com:8443/berths?len=12' }), size);
      expect(within(root).getByTestId('web-address').textContent).toBe('www.example.com:8443/berths?len=12');
      expect(root.querySelector('.lucide-lock')).not.toBeNull();
      cleanup();
      const plain = mount(web({ url: 'http://example.org/', secure: false }), size);
      expect(within(plain).getByTestId('web-address').textContent).toBe('example.org');
      expect(plain.querySelector('.lucide-lock')).toBeNull();
      cleanup();
    }
  });

  it('a loading bar only while loading, with "Loading the page…"', () => {
    for (const size of SIZES) {
      const root = mount(web({ snapshot: { state: 'loading', id: 'd'.repeat(32) } }), size);
      expect(within(root).getByTestId('web-loading')).toBeTruthy();
      expect(within(root).getByTestId('web-notice').textContent).toBe('Loading the page…');
      expect(within(root).queryByTestId('web-snapshot')).toBeNull();
      cleanup();
    }
    expect(within(mount(web({ snapshot: { state: 'blocked', reason: 'off' } }), 'large')).queryByTestId('web-loading')).toBeNull();
  });

  it('says honestly why there is no picture (PART 4.2), at every size', () => {
    const cases: [NonNullable<Web['snapshot']>, string][] = [
      [{ state: 'blocked', reason: 'off' }, 'Snapshots are off'],
      [{ state: 'blocked', reason: 'local' }, 'Local address: not loaded'],
      [{ state: 'blocked', reason: 'scheme' }, 'Not a web address: not loaded'],
      [{ state: 'blocked', reason: 'approval' }, 'Waiting until the fetch is allowed'],
      [{ state: 'failed', reason: 'timeout' }, "Couldn't load: timeout"],
      [{ state: 'failed', reason: 'not-page' }, 'Not a web page: nothing to show'],
      [{ state: 'failed', reason: 'blank' }, 'Blank without scripts: nothing to show'],
      [{ state: 'failed', reason: 'crashed' }, "Couldn't load: the page crashed"],
      [{ state: 'failed', reason: 'skipped' }, 'Not loaded: too many pages at once'],
      [{ state: 'failed', reason: 'error' }, "Couldn't load the page"],
    ];
    for (const size of SIZES) {
      for (const [snapshot, text] of cases) {
        const root = mount(web({ snapshot }), size);
        expect(within(root).getByTestId('web-notice').textContent, `${size} ${snapshot.reason}`).toBe(text);
        expect(within(root).queryByTestId('web-snapshot')).toBeNull();
        cleanup();
      }
    }
    // No snapshot at all: no notice; the mini shows what Claude asked instead.
    const mini = mount(web(), 'mini');
    expect(within(mini).queryByTestId('web-notice')).toBeNull();
    expect(mini.textContent).toContain('What does a 12 m berth cost per night?');
  });

  it('without a picture the page is a placard, not one line on a blank screen: an icon, the host, why, and the rule', () => {
    const local = web({ url: 'http://192.168.1.1/admin', domain: '192.168.1.1', secure: false, callStatus: 'error', result: 'Could not fetch', snapshot: { state: 'blocked', reason: 'local' } });
    // The panel: the disc, the host as the title, the notice, the detail, and the sheet under them.
    const large = mount(local, 'large');
    const placard = large.querySelector('[data-part="placard"]')!;
    expect(placard.querySelector('[data-part="placard-disc"] svg')).not.toBeNull();
    expect(placard.textContent).toContain('192.168.1.1');
    expect(within(large).getByTestId('web-notice').textContent).toBe('Local address: not loaded');
    expect(placard.textContent).toContain('MuxCode never loads pages on this Mac or its network.');
    expect(within(large).getByTestId('web-sheet-title').textContent).toBe('The fetch failed');
    cleanup();
    // The card: the notice under its icon.
    const card = mount(local, 'mini');
    expect(within(card).getByTestId('web-notice').parentElement!.querySelector('svg')).not.toBeNull();
    cleanup();
    // The stage: every box where drawScreen paints it (screenGeometry's placardLayout), above the taller bare sheet.
    const stage = mount(local, 'stage');
    const l = placardLayout(0, WEB_PAGE_H - WEB_BARE_SHEET_H, { text: true, detail: true });
    const disc = stage.querySelector<HTMLElement>('[data-part="placard-disc"]')!;
    expect(disc.style.top).toBe(`${l.discCy - PLACARD_DISC / 2}px`);
    expect(disc.style.width).toBe(`${PLACARD_DISC}px`);
    expect(within(stage).getByTestId('web-notice').style.top).toBe(`${l.textTop}px`);
    expect(stage.querySelector<HTMLElement>('[data-part="sheet"]')!.style.height).toBe(`${WEB_BARE_SHEET_H}px`);
    cleanup();
    // Loading: the globe (a gentle pulse), the host, "Loading the page…" and how MuxCode loads it.
    const loading = mount(web({ snapshot: { state: 'loading', id: 'd'.repeat(32) } }), 'large');
    expect(loading.querySelector('[data-part="placard-disc"] svg')!.getAttribute('class')).toContain('motion-safe:animate-pulse');
    expect(loading.textContent).toContain('MuxCode loads it itself, without scripts or cookies.');
    cleanup();
    // No sheet (a running call with no prompt): the placard takes the whole page.
    const bare = mount(web({ prompt: undefined, snapshot: { state: 'blocked', reason: 'approval' } }), 'stage');
    const full = placardLayout(0, WEB_PAGE_H, { text: true, detail: true });
    expect(bare.querySelector<HTMLElement>('[data-part="placard-disc"]')!.style.top).toBe(`${full.discCy - PLACARD_DISC / 2}px`);
    expect(bare.querySelector('[data-part="sheet"]')).toBeNull();
  });

  it('a picture that fails to load says "Couldn\'t show the picture"', () => {
    for (const size of SIZES) {
      const root = mount(web({ snapshot: ready }), size);
      fireEvent.error(within(root).getByTestId('web-snapshot'));
      expect(within(root).queryByTestId('web-snapshot')).toBeNull();
      expect(within(root).getByTestId('web-notice').textContent).toBe("Couldn't show the picture");
      cleanup();
    }
    // A src that is not MuxCode's own is never loaded.
    const root = mount(web({ snapshot: { state: 'ready', src: 'https://evil.example/p.jpg' } }), 'large');
    expect(root.querySelector('img')).toBeNull();
    expect(within(root).getByTestId('web-notice').textContent).toBe("Couldn't show the picture");
  });

  it('the sheet per call status (PART 4.3), large and stage, over the picture or in its place', () => {
    const cases: [Partial<Web>, string, string][] = [
      [{}, 'Asked of the page', 'What does a 12 m berth cost per night?'],
      [{ callStatus: 'ok', result: 'A 12 m berth costs 42 per night in high season.\n\n• Low season: 30 per night' }, 'What Claude found', 'A 12 m berth costs 42 per night in high season.\n• Low season: 30 per night'],
      [{ callStatus: 'ok', result: '' }, 'What Claude found', 'Nothing came back.'],
      [{ callStatus: 'ok', status: 404, result: 'The server returned HTTP 404 Not Found.' }, 'The server answered 404', 'The server returned HTTP 404 Not Found.'],
      [{ callStatus: 'ok', status: 301, redirect: 'example.org', result: 'REDIRECT DETECTED' }, 'Redirected to example.org, not followed', 'REDIRECT DETECTED'],
      [{ callStatus: 'error', result: 'Could not fetch' }, 'The fetch failed', 'Could not fetch'],
    ];
    for (const size of ['large', 'stage'] as const) {
      for (const snapshot of [ready, undefined]) {
        for (const [p, title, body] of cases) {
          const root = mount(web({ ...p, snapshot }), size);
          expect(within(root).getByTestId('web-sheet-title').textContent).toBe(title);
          expect(within(root).getByTestId('web-sheet-body').textContent).toBe(body);
          cleanup();
        }
      }
      const denied = mount(web({ callStatus: 'denied' }), size);
      expect(within(denied).getByTestId('web-sheet-title').textContent).toBe('Denied');
      expect(within(denied).queryByTestId('web-sheet-body')).toBeNull();
      cleanup();
    }
  });

  it('the mini: the picture and the domain, and a one-line strip once the call ended', () => {
    const running = mount(web({ snapshot: ready }), 'mini');
    expect(within(running).queryByTestId('web-strip')).toBeNull();
    expect(within(running).queryByTestId('web-sheet')).toBeNull();
    expect(running.textContent).toContain('docs.example.com');
    cleanup();
    const strips: [Partial<Web>, string][] = [
      [{ callStatus: 'ok', result: 'A 12 m berth costs 42.\nMore.' }, '✓ A 12 m berth costs 42.'],
      [{ callStatus: 'ok', status: 503, result: 'The server returned HTTP 503' }, '✗ HTTP 503'],
      [{ callStatus: 'error', result: 'x' }, '✗ The fetch failed'],
    ];
    for (const [p, text] of strips) {
      for (const rows of [7, 4]) {
        const root = mount(web({ ...p, snapshot: ready }), 'mini', rows);
        const strip = within(root).getByTestId('web-strip');
        expect(strip.textContent).toBe(text);
        expect(strip.className).toContain(rows === 4 ? 'h-[13px]' : 'h-[15px]');
        cleanup();
      }
    }
  });

  it('the stage lays out with the texture\'s numbers: chrome, page and sheet heights', () => {
    const root = mount(web({ snapshot: ready, callStatus: 'ok', result: 'Found' }), 'stage');
    const part = (p: string) => root.querySelector<HTMLElement>(`[data-part="${p}"]`)!;
    expect(WEB_PAGE_H).toBe(484);
    expect(part('chrome').style.height).toBe(`${WEB_CHROME_H}px`);
    expect(part('page').style.height).toBe(`${WEB_PAGE_H}px`);
    expect(part('sheet').style.height).toBe(`${WEB_SHEET_H}px`);
  });
});

describe('rows: the editor, the search panel, the results page', () => {
  const read: ScreenModel = {
    kind: 'read', path: 'src/reports/dues.ts', startLine: 10, endLine: 12, totalLines: 27, running: false,
    content: { state: 'lines', firstLine: 7, lines: Array.from({ length: 21 }, (_, i) => `  line ${7 + i}`), totalLines: 27 },
  };

  it('code rows carry their line number and the highlight; the root says the read has lines', () => {
    for (const size of SIZES) {
      const root = mount(read, size);
      expect(root.getAttribute('data-read')).toBe('lines');
      const code = [...root.querySelectorAll<HTMLElement>('[data-row="code"]')];
      // Two lines above the range, unless the screen has room for more than is left below (the panel's 40 rows): then from line 7.
      expect(code[0]!.getAttribute('data-no')).toBe(size === 'large' ? '7' : '8');
      expect(code.filter((r) => r.getAttribute('data-hl') === 'true').map((r) => r.getAttribute('data-no'))).toEqual(['10', '11', '12']);
      expect(code.find((r) => r.getAttribute('data-no') === '9')!.hasAttribute('data-hl')).toBe(false);
      // The indentation stays: a clipped line keeps its whitespace (truncate would collapse it).
      const text = code[0]!.lastElementChild as HTMLElement;
      expect(text.textContent).toBe(`  line ${code[0]!.getAttribute('data-no')}`);
      expect(text.className).toContain('whitespace-pre');
      expect(root.querySelectorAll('[data-row="tab"]').length).toBe(size === 'mini' ? 0 : 1);
      cleanup();
    }
  });

  it('hidden contents: the reason, never a line; the panel shows it as a card', () => {
    const hidden: ScreenModel = { kind: 'read', path: '.env', running: false, content: { state: 'hidden', reason: 'secret' } };
    for (const size of SIZES) {
      const root = mount(hidden, size);
      expect(root.getAttribute('data-read')).toBe('hidden:secret');
      expect(root.textContent).toContain('Contents hidden: this looks like a secrets file');
      expect(root.querySelector('[data-row="code"]')).toBeNull();
      cleanup();
    }
    // On the desk: the editor tab, then the placard at the texture's boxes — the reason and the range keep their rows' attributes,
    // the rule under them, and the meter when the range is known.
    const ranged: ScreenModel = { kind: 'read', path: 'config/.env.local', startLine: 3, endLine: 4, totalLines: 12, running: false, content: { state: 'hidden', reason: 'secret' } };
    const stage = mount(ranged, 'stage');
    expect([...stage.querySelectorAll('[data-row]')].map((e) => [e.getAttribute('data-row'), e.textContent])).toEqual([
      ['tab', '.env.local'], ['meta', 'Contents hidden: this looks like a secrets file'], ['meta', 'Lines 3–4 of 12'],
    ]);
    expect(stage.textContent).toContain('Files that look like keys, tokens or .env files are never shown.');
    const l = placardLayout(READ_PLACARD_TOP, READ_PLACARD_H, { text: true, detail: true, meter: true });
    expect(stage.querySelector<HTMLElement>('[data-part="placard-disc"]')!.style.top).toBe(`${l.discCy - PLACARD_DISC / 2}px`);
    // Every reason has its own icon and rule.
    for (const reason of ['secret', 'outside', 'binary', 'large', 'unreadable'] as const) {
      const r = mount({ kind: 'read', path: 'x', running: false, content: { state: 'hidden', reason } }, 'stage');
      expect(r.querySelector('[data-part="placard-disc"] svg'), reason).not.toBeNull();
      expect(r.textContent!.length, reason).toBeGreaterThan(60);
      cleanup();
    }
  });

  it('the search panel and the results page', () => {
    const grep: ScreenModel = {
      kind: 'search', tool: 'Grep', pattern: 'duesFor', path: 'src', meta: '2 matches', lines: ['src/a.ts:6:export function freeBerths()', 'src/a.ts:9:  x'],
    };
    const root = mount(grep, 'large');
    expect([...root.querySelectorAll('[data-row]')].map((r) => r.getAttribute('data-row'))).toEqual(['query', 'meta', 'file', 'match', 'match']);
    const q = root.querySelector('[data-row="query"]')!;
    expect(q.textContent).toBe('duesForin src');
    expect(root.querySelector('[data-row="match"]')!.getAttribute('data-no')).toBe('6');
    cleanup();
    const ws: ScreenModel = {
      kind: 'websearch', query: 'harbor berth pricing', callStatus: 'ok', at: NOW, count: 2, results: [
        { title: 'Berth pricing guide', url: 'https://docs.example.com/berths', domain: 'docs.example.com' },
        { title: 'Harbor fees', url: 'https://example.org/fees', domain: 'example.org' },
      ],
    };
    const page = mount(ws, 'large');
    expect(page.querySelector('[data-row="query"]')!.textContent).toBe('harbor berth pricing');
    expect([...page.querySelectorAll('[data-row="result"]')].map((r) => r.textContent)).toEqual(['Berth pricing guide', 'Harbor fees']);
    expect([...page.querySelectorAll('[data-row="url"]')].map((r) => r.textContent)).toEqual(['docs.example.com › berths', 'example.org › fees']);
    cleanup();
    const mini = mount(ws, 'mini');
    expect([...mini.querySelectorAll('[data-row="result"]')].map((r) => r.textContent)).toEqual(['Berth pricing guidedocs.example.com', 'Harbor feesexample.org']);
  });

  it('uses tokens only: no hex colour in any class name, in either state of any new screen', () => {
    const screens: ScreenModel[] = [
      read, { kind: 'read', path: '.env', content: { state: 'hidden', reason: 'secret' } },
      { kind: 'search', tool: 'Grep', pattern: 'x', lines: ['a.ts:1:y'], meta: '1 match' },
      { kind: 'websearch', query: 'q', callStatus: 'ok', at: NOW, count: 1, results: [{ title: 't', url: 'https://example.com/a', domain: 'example.com' }] },
      web({ snapshot: ready }), web({ snapshot: { state: 'loading' } }), web({ callStatus: 'error', snapshot: { state: 'failed', reason: 'crashed' } }),
    ];
    for (const size of SIZES) {
      for (const s of screens) {
        const root = mount(s, size);
        const classes = [root, ...root.querySelectorAll('*')].map((e) => e.getAttribute('class') ?? '').join(' ');
        expect(classes, `${size} ${s.kind}`).not.toMatch(/#[0-9a-f]{3,8}\b/i);
        cleanup();
      }
    }
  });
});

describe('the panel\'s large monitor for reads', () => {
  const task = { id: 'ag', kind: 'agent' as const, status: 'running' as const, background: true, title: 'Research berth pricing', source: 'live' as const, startedAt: NOW - 60_000 };
  const panelFor = (preview: Extract<AgentToolPreview, { kind: 'read' }>, status: 'running' | 'ok' = 'ok') => {
    const node = buildAgentsView({
      tasks: [task], now: NOW,
      activity: [{ agentId: 'ag', state: 'tool', recent: [], updatedAt: NOW - 1_000, current: { toolUseId: 't', tool: 'Read', target: 'x', status, at: NOW - 2_000, text: 'read x', preview } }],
    }).scope!.byKey.ag!;
    render(<AgentMonitorPanel conversationId="conv-1" node={node} now={NOW} width={1400} onClose={() => undefined} onStop={async () => undefined} />);
    return screen.getByTestId('monitor-large');
  };

  it('lines: the editor (the MonitorScreen); hidden: a card with the reason; no lines yet: "Reading…"', () => {
    const lines = panelFor({ kind: 'read', path: 'src/berths.ts', startLine: 6, endLine: 8, totalLines: 20, content: { state: 'lines', firstLine: 3, lines: ['a', 'b', 'c', 'd', 'e', 'f'], totalLines: 20 } });
    expect(lines.querySelector('[data-read="lines"]')).not.toBeNull();
    expect([...lines.querySelectorAll('[data-hl="true"]')].map((r) => r.getAttribute('data-no'))).toEqual(['6', '7', '8']);
    cleanup();
    const hidden = panelFor({ kind: 'read', path: '.env', startLine: 1, endLine: 1, content: { state: 'hidden', reason: 'secret' } });
    const card = within(hidden).getByTestId('read-hidden');
    expect(card.getAttribute('data-reason')).toBe('secret');
    expect(card.textContent).toBe('Contents hidden: this looks like a secrets file');
    expect(hidden.getAttribute('data-read')).toBe('hidden:secret');
    expect(hidden.querySelector('[data-part="placard-disc"] svg')).not.toBeNull();
    expect(hidden.textContent).toContain('Files that look like keys, tokens or .env files are never shown.');
    expect(hidden.textContent).toContain('Line 1');
    expect(hidden.textContent).not.toContain('HARBOR_MODE');
    cleanup();
    const reading = panelFor({ kind: 'read', path: 'src/berths.ts', startLine: 6, endLine: 8 }, 'running');
    expect(reading.textContent).toContain('Reading…');
    expect(within(reading).queryByTestId('read-hidden')).toBeNull();
  });
});

describe('ACTIVITY rows: one tool-name column in the panel and the Office close-up', () => {
  const task = { id: 'ag', kind: 'agent' as const, status: 'running' as const, background: true, title: 'Research berth pricing', source: 'live' as const, startedAt: NOW - 60_000 };
  const tools = ['WebSearch', 'NotebookEdit', 'mcp__harbor_docs__lookup_berth_rates', 'Read'];
  const scope = buildAgentsView({
    tasks: [task], now: NOW,
    activity: [{
      agentId: 'ag', state: 'thinking', updatedAt: NOW - 1_000,
      recent: tools.map((tool, i) => ({ toolUseId: `t${i}`, tool, target: 'harbor berth pricing', status: 'ok' as const, at: NOW - 9_000 + i })),
    }],
  }).scope!;
  const node = scope.byKey.ag!;

  const rowsOf = (root: HTMLElement) => [...root.querySelectorAll<HTMLElement>('[data-testid="recent-call-tool"]')];
  const expectColumn = (names: HTMLElement[]) => {
    // Newest first; every name in the same fixed column, cut with an ellipsis when longer, whole on hover.
    expect(names.map((n) => n.textContent)).toEqual([...tools].reverse());
    for (const n of names) {
      expect(n.style.width, n.textContent!).toBe(`${TOOL_COLUMN_PX}px`);
      expect(n.className).toMatch(/\bshrink-0\b/);
      expect(n.className).toMatch(/\btruncate\b/);
      expect(n.title).toBe(n.textContent);
    }
  };

  it('the panel\'s side column and the close-up draw the same rows', () => {
    render(<AgentMonitorPanel conversationId="conv-1" node={node} now={NOW} width={1400} onClose={() => undefined} onStop={async () => undefined} />);
    expectColumn(rowsOf(screen.getByTestId('monitor-recent')));
    cleanup();
    render(
      <div className="mux-stage relative">
        <OfficeCloseup
          node={node} scope={scope} quad={[[300, 120], [890, 170], [860, 560], [310, 470]]} settled now={NOW}
          onBack={() => undefined} onOpenTranscript={() => undefined} onStop={async () => undefined}
        />
      </div>,
    );
    expectColumn(rowsOf(screen.getByTestId('office-closeup-recent')));
  });
});
