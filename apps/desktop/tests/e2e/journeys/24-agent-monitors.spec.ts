// Journey 24: agent monitors with real content (DESIGN §6.1 "Monitor screens"; ARCHITECTURE §5.8e, §5.8f; TF 5.16). The fake CLI's
// `monitors` scenario starts one background researcher whose transcript grows one gated step at a time (FAKE_CLAUDE_MONITOR_GATE):
// a WebSearch, a WebFetch of a local page, a Read of src/berths.ts, a Read of .env, a Grep, a Glob, a second WebFetch, a WebFetch of a
// LAN address, and its final answer. The Graph card, the panel and (when this Mac has WebGL 2) the Office close-up show:
//   - the search results page;
//   - MuxCode's OWN picture of the fetched page (a locked-down off-screen window: no scripts, no cookies), loading then ready, through
//     a CORS-clean muxcode-image://snapshot URL a canvas can read; "What Claude found" once the result is in and the agent thinks;
//   - the file's lines from disk, the asked range highlighted, and "contents hidden" for a secrets file (never opened);
//   - the search panel with its file and match rows;
//   - "Snapshots are off" with the setting off (and no request made), "Local address: not loaded" for a LAN host.
// The pages come from a local server on 127.0.0.1 that records every request; loopback is allowed only through the unpackaged-app test
// override (MUXCODE_E2E=1 + MUXCODE_SNAPSHOT_ALLOW_LOCAL=1), which no other journey sets. Placeholder data only (Harbor, 127.0.0.1).
import http from 'node:http';
import { copyFileSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  accountsByAlias, addProjectViaApi, assistantReply, createSessionViaApi, createWorld, disposeWorld, gotoHash, launch, mux, readJsonMaybe,
  sendMessage, setupAccountsViaApi, shoot, type ConversationLite, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

/** Where the journey's screenshots are also copied for design review (untracked). */
const EXPORT_DIR = path.resolve(__dirname, '../../../../../designs/exports/agent-monitors/real');

interface Seen { path: string; cookie?: string; ua: string; connection?: string }

let w: World;
let s: Launched;
let server: http.Server;
let base = '';
let gate = '';
let session: ConversationLite;
const seen: Seen[] = [];
/** /berths waits for this to open (the capture's loading state is asserted meanwhile). */
let holdBerths = true;
const held: (() => void)[] = [];

const STYLE = `
body { margin: 0; font: 22px -apple-system, "Helvetica Neue", sans-serif; color: #1f2933; background: #f7f9fb; }
header { background: #0f5c8c; color: #fff; padding: 28px 48px; font-size: 34px; font-weight: 700; }
nav { background: #e3edf5; padding: 14px 48px; font-size: 18px; color: #0f5c8c; }
main { padding: 32px 48px; }
h1 { font-size: 52px; margin: 0 0 16px; color: #0b3954; }
p { font-size: 24px; line-height: 1.5; max-width: 900px; }
table { border-collapse: collapse; margin-top: 18px; font-size: 22px; }
td, th { border: 1px solid #b8c7d4; padding: 10px 22px; text-align: left; }
th { background: #d6e6f2; }
`;

function page(title: string, heading: string, text: string, rows: [string, string][]): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="/style.css"></head><body>
<header>Harbor Marina</header><nav>Berths · Fees · Moorings · Contact</nav>
<main><h1>${heading}</h1><p>${text}</p>
<table><tr><th>Berth</th><th>Per night</th></tr>${rows.map(([a, b]) => `<tr><td>${a}</td><td>${b}</td></tr>`).join('')}</table>
<img src="http://192.168.1.1/p.png" alt="" width="1" height="1"></main>
<script>fetch('/js-ran'); document.body.style.background = 'red';</script>
</body></html>`;
}

const BERTHS = page('Berth pricing', 'Berth pricing', 'A 12 m berth costs 42 per night in high season.', [['10 m', '36'], ['12 m', '42'], ['15 m', '55']]);
const FEES = page('Harbour fees', 'Harbour fees', 'Harbour dues are 5 per metre per night.', [['Dues', '5 / m'], ['Power', 'included'], ['Water', '2']]);

const requests = (p: string) => seen.filter((r) => r.path === p).length;

/** Opens step n of the researcher's transcript and waits until the fake CLI wrote it. */
async function step(n: number): Promise<void> {
  writeFileSync(path.join(gate, `go-${n}`), '');
  await expect.poll(() => existsSync(path.join(gate, `done-${n}`)), { timeout: 15_000, message: `step ${n} written` }).toBe(true);
}

function panelOf(p: Page): Locator {
  return p.getByTestId('monitor-panel');
}

function card(p: Page): Locator {
  return p.getByTestId('agents-graph').getByTestId('agent-card').filter({ hasText: 'Research berth pricing' });
}

async function openPanel(p: Page): Promise<Locator> {
  const panel = panelOf(p);
  if (await panel.count() === 0) await card(p).click();
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('Research berth pricing');
  return panel;
}

/** A screenshot pair (dark + light) of the window, copied for design review. */
async function snap(name: string): Promise<void> {
  await shoot(s.page, w, name);
  mkdirSync(EXPORT_DIR, { recursive: true });
  for (const f of readdirSync(w.shots).filter((x) => x.startsWith(`${name}-`))) copyFileSync(path.join(w.shots, f), path.join(EXPORT_DIR, f));
}

/**
 * The ACTIVITY rows' tool column, measured in the real layout (the panel's side column or the Office close-up): one left edge and one
 * width for every name, each built-in name whole (WebSearch never runs into its target), the MCP tool's long name cut with an ellipsis,
 * and the target after the same gap in every row.
 */
async function expectToolColumn(list: Locator): Promise<void> {
  const rows = await list.getByTestId('recent-call').evaluateAll((els) => els.map((li) => {
    type Box = { left: number; right: number; width: number };
    type El = { textContent: string | null; scrollWidth: number; clientWidth: number; getBoundingClientRect(): Box; querySelector(q: string): El };
    const g = globalThis as unknown as { getComputedStyle(e: El): { textOverflow: string; whiteSpace: string } };
    const row = li as unknown as El;
    const tool = row.querySelector('[data-testid="recent-call-tool"]');
    const target = row.querySelector('[data-testid="recent-call-target"]');
    const t = tool.getBoundingClientRect();
    const style = g.getComputedStyle(tool);
    return {
      name: tool.textContent ?? '', left: t.left, width: t.width, cut: tool.scrollWidth > tool.clientWidth,
      ellipsis: style.textOverflow === 'ellipsis' && style.whiteSpace === 'nowrap', gap: target.getBoundingClientRect().left - t.right,
    };
  }));
  const names = rows.map((r) => r.name);
  expect(names).toEqual(expect.arrayContaining(['WebSearch', 'WebFetch', 'mcp__harbor_docs__lookup_berth_rates']));
  for (const r of rows) {
    expect(Math.abs(r.left - rows[0]!.left), r.name).toBeLessThan(0.5);
    expect(Math.abs(r.width - rows[0]!.width), r.name).toBeLessThan(0.5);
    expect(Math.abs(r.gap - rows[0]!.gap), r.name).toBeLessThan(0.5);
    expect(r.gap, r.name).toBeGreaterThanOrEqual(6);
    expect(r.ellipsis, r.name).toBe(true);
    expect(r.cut, r.name).toBe(r.name.startsWith('mcp__'));
  }
}

/** The Graph card's mini monitor (the panel closed for the shot, then opened again). */
async function cardSnap(name: string, check: (mini: Locator) => Promise<void>): Promise<void> {
  const { page } = s;
  await page.keyboard.press('Escape');
  await expect(panelOf(page)).toHaveCount(0);
  await check(card(page));
  await snap(name);
  await openPanel(page);
}

/**
 * The agent's Office close-up (only where WebGL 2 runs; annotated and skipped otherwise): `check` its crisp monitor, shoot it, then
 * back to the Graph with the panel open again.
 */
async function officeSnap(name: string, check: (stage: Locator) => Promise<void>): Promise<void> {
  const { page } = s;
  await page.keyboard.press('Escape');
  await expect(panelOf(page)).toHaveCount(0);
  const office = page.getByRole('radiogroup', { name: 'Agents view' }).getByRole('radio', { name: /Office/ });
  if (await office.getAttribute('aria-disabled') === 'true') {
    test.info().annotations.push({ type: 'skip', description: `The Office is not available here: ${await office.textContent()}` });
    await openPanel(page);
    return;
  }
  await office.click();
  await expect(page.getByTestId('agents-tab')).toHaveAttribute('data-view', 'office');
  const view = page.getByTestId('office-view');
  const available = await view.waitFor({ timeout: 30_000 }).then(() => true, () => false);
  if (!available || await page.getByTestId('agents-tab').getAttribute('data-view') !== 'office') {
    test.info().annotations.push({ type: 'skip', description: 'The Office view did not start on this Mac' });
  } else {
    const tag = page.getByTestId('office-tag').getByRole('button', { name: /Research berth pricing/ });
    await expect(tag).toBeVisible({ timeout: 30_000 });
    await tag.click();
    const closeup = page.getByTestId('office-closeup');
    await expect(closeup).toBeVisible({ timeout: 15_000 });
    const stage = closeup.getByTestId('office-closeup-monitor');
    await expect(stage).toBeAttached({ timeout: 15_000 });
    await check(stage);
    await page.waitForTimeout(600);   // the monitor's fade-in
    await snap(name);
    await page.getByTestId('office-back').click();
    await expect(closeup).toHaveCount(0, { timeout: 10_000 });
  }
  await page.getByRole('radiogroup', { name: 'Agents view' }).getByRole('radio', { name: /Graph/ }).click();
  await expect(page.getByTestId('agents-tab')).toHaveAttribute('data-view', 'graph');
  await openPanel(page);
}

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const p = (req.url ?? '/').split('?')[0]!;
    seen.push({ path: p, cookie: req.headers.cookie, ua: String(req.headers['user-agent'] ?? ''), connection: req.headers.connection });
    const html = (body: string) => {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'set-cookie': 'session=placeholder; Path=/' });
      res.end(body);
    };
    if (p === '/berths') {
      if (holdBerths) held.push(() => html(BERTHS));
      else html(BERTHS);
    } else if (p === '/fees') {
      html(FEES);
    } else if (p === '/style.css') {
      res.writeHead(200, { 'content-type': 'text/css' });
      res.end(STYLE);
    } else {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('not here');
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  w = await createWorld('agent-monitors');
  gate = path.join(w.root, 'gate');
  mkdirSync(gate, { recursive: true });
  // A secrets file in the project: the .env Read must say "contents hidden" without MuxCode ever opening it.
  writeFileSync(path.join(w.repo, '.env'), 'HARBOR_MODE=placeholder\n');
  s = await launch(w, {
    MUXCODE_E2E: '1',
    MUXCODE_SNAPSHOT_ALLOW_LOCAL: '1',
    FAKE_CLAUDE_MONITOR_URL: `${base}/berths`,
    FAKE_CLAUDE_MONITOR_URL2: `${base}/fees`,
    FAKE_CLAUDE_MONITOR_GATE: gate,
  });
  await setupAccountsViaApi(s.page);
  const project = await addProjectViaApi(s.page, w.repo);
  const accounts = await accountsByAlias(s.page);
  w.fx.setScenario(w.workProfile, 'monitors');
  session = await createSessionViaApi(s.page, project.id, { accountId: accounts['claude-work']!.id, title: 'Berth research' });
});

test.afterAll(async () => {
  for (const release of held.splice(0)) release();
  await s?.app.close();
  server?.closeAllConnections();
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  disposeWorld(w);
});

test('a researcher starts: the Graph shows its card, and the panel shows its web search as a results page', async () => {
  const { page } = s;
  await sendMessage(page, 'Research berth pricing');
  await expect(assistantReply(page, 'Started a researcher for: Research berth pricing')).toBeVisible({ timeout: 20_000 });
  const pill = page.getByTestId('agents-pill');
  await expect(pill).toBeVisible({ timeout: 15_000 });
  await pill.click();
  await expect(page.getByTestId('agents-tab')).toHaveAttribute('data-view', 'graph');
  await expect(card(page)).toBeVisible({ timeout: 15_000 });
  const panel = await openPanel(page);

  await step(1);
  await step(2);
  const large = panel.getByTestId('monitor-large');
  await expect(large).toHaveAttribute('data-screen', 'websearch', { timeout: 10_000 });
  await expect(large.locator('[data-row="query"]').first()).toContainText('harbor berth pricing');
  await expect(large.locator('[data-row="meta"]').first()).toHaveText('3 results');
  await expect(large.locator('[data-row="result"]')).toHaveCount(3);
  await expect(large.locator('[data-row="result"]').first()).toContainText('Berth pricing guide');
  await expect(large.locator('[data-row="url"]').first()).toContainText('docs.example.com');
  await snap('01-websearch-panel');
  await cardSnap('01b-websearch-card', async (c) => {
    await expect(c.locator('[data-screen="websearch"] [data-row="result"]').first()).toContainText('Berth pricing guide');
  });
  await officeSnap('01c-websearch-office', async (stage) => {
    await expect(stage.locator('[data-row="result"]').first()).toContainText('Berth pricing guide');
  });
});

test('a web fetch: MuxCode loads the page itself (loading, then its picture), CORS-clean, without cookies or scripts', async () => {
  const { page } = s;
  const panel = panelOf(page);
  await step(3);
  const web = panel.getByTestId('monitor-web');
  await expect(web).toBeVisible({ timeout: 10_000 });
  await expect(web.getByTestId('web-address')).toContainText('127.0.0.1');
  await expect(web.getByTestId('web-address')).toContainText('/berths');
  // The call is running: "Asked of the page" while MuxCode's own load waits on the (held) server.
  await expect(web.getByTestId('web-sheet-title')).toHaveText('Asked of the page');
  await expect(web.getByTestId('web-sheet-body')).toContainText('What does a 12 m berth cost per night?');
  await expect.poll(() => requests('/berths'), { timeout: 10_000, message: 'the capture asked for /berths' }).toBe(1);
  await expect(web.getByTestId('web-loading')).toBeVisible();
  await expect(web.getByTestId('web-notice')).toHaveText('Loading the page…');
  await snap('02-web-loading-panel');
  holdBerths = false;
  for (const release of held.splice(0)) release();

  const img = web.getByTestId('web-snapshot');
  await expect(img).toBeVisible({ timeout: 12_000 });
  await expect(img).toHaveAttribute('data-state', 'ready');
  await expect(img).toHaveAttribute('crossorigin', 'anonymous');
  await expect(web.getByTestId('web-loading')).toHaveCount(0);
  await expect(web.getByTestId('web-notice')).toHaveCount(0);
  await expect.poll(() => img.evaluate((el) => (el as unknown as { naturalWidth: number }).naturalWidth)).toBe(1024);
  const src = (await img.getAttribute('src'))!;
  expect(src).toMatch(/^muxcode-image:\/\/snapshot\/[0-9a-f]{32}\.jpg$/);

  // The picture is CORS-readable by the app (the Office draws it into a WebGL texture): a tainted canvas would throw here.
  const cors = await page.evaluate(async (u) => {
    const g = globalThis as unknown as {
      Image: new () => { crossOrigin: string; src: string; naturalWidth: number; decode(): Promise<void> };
      document: { createElement(t: 'canvas'): { width: number; height: number; getContext(k: '2d'): { drawImage(i: unknown, x: number, y: number): void; getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray } }; toDataURL(t: string): string } };
    };
    try {
      const i = new g.Image();
      i.crossOrigin = 'anonymous';
      i.src = u;
      await i.decode();
      const c = g.document.createElement('canvas');
      c.width = i.naturalWidth;
      c.height = 200;
      const ctx = c.getContext('2d');
      ctx.drawImage(i, 0, 0);
      // Left of the text: the page's blue header at the top, its light background below the nav.
      const px = [30, 190].map((y) => [...ctx.getImageData(10, y, 1, 1).data.slice(0, 3)]);
      return { ok: true, length: c.toDataURL('image/png').length, px };
    } catch (e) {
      return { ok: false, error: String(e) };
    }
  }, src);
  expect(cors).toMatchObject({ ok: true });
  expect((cors as { length: number }).length).toBeGreaterThan(1000);
  // The header is the stylesheet's blue (#0f5c8c): the picture is the page as MuxCode loaded it, stylesheet included, scripts off
  // (the script would have turned the body red).
  const [header, below] = (cors as { px: number[][] }).px as [number[], number[]];
  expect(header[2]!, `header pixel ${header}`).toBeGreaterThan(header[0]! + 40);
  expect(header[1]!, `header pixel ${header}`).toBeLessThan(140);
  expect(Math.min(...below), `background pixel ${below}`).toBeGreaterThan(200);   // not the script's red: scripts never ran

  // The image protocol serves /<32 lowercase hex>.jpg of a ready picture and nothing else: traversal, other names and unknown ids fail.
  const id = /snapshot\/([0-9a-f]{32})\.jpg$/.exec(src)![1]!;
  const probes = await page.evaluate(async (urls) => {
    const g = globalThis as unknown as { Image: new () => { crossOrigin: string; src: string; decode(): Promise<void> } };
    const out: Record<string, boolean> = {};
    for (const u of urls) {
      const i = new g.Image();
      i.crossOrigin = 'anonymous';
      i.src = u;
      out[u] = await i.decode().then(() => true, () => false);
    }
    return out;
  }, [
    src,
    'muxcode-image://snapshot/../tool/x.png',
    'muxcode-image://snapshot/%2e%2e%2f%2e%2e%2fetc%2fhosts',
    `muxcode-image://snapshot/..%2f${id}.jpg`,
    `muxcode-image://snapshot/${id.toUpperCase()}.jpg`,
    `muxcode-image://snapshot/${id}.png`,
    `muxcode-image://snapshot/${id}.jpg/x`,
    `muxcode-image://snapshot/${'0'.repeat(32)}.jpg`,
  ]);
  expect(Object.entries(probes).filter(([, ok]) => ok).map(([u]) => u)).toEqual([src]);

  // What reached the server: the page and its stylesheet, no cookie ever (Set-Cookie is dropped), no script ran, a plain Chrome UA.
  expect(requests('/berths')).toBe(1);
  expect(requests('/style.css')).toBeGreaterThanOrEqual(1);
  expect(requests('/js-ran')).toBe(0);
  expect(seen.filter((x) => x.cookie !== undefined)).toEqual([]);
  expect(seen.every((x) => !/Electron\//.test(x.ua) && /Chrome\//.test(x.ua))).toBe(true);
  // Every request came through MuxCode's pinning proxy (snapshotProxy.ts: it resolved and checked the address, then connected there
  // itself, one request per connection) — never straight from Chromium, which keeps its connections alive.
  expect(seen.map((x) => x.connection)).toEqual(seen.map(() => 'close'));
  await snap('03-web-ready-panel');

  // The Graph card's mini monitor shows the same picture.
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  const mini = card(page).getByTestId('web-snapshot');
  await expect(mini).toBeVisible();
  await expect(mini).toHaveAttribute('src', src);
  await snap('04-web-graph-card');
  await openPanel(page);
});

test('the result lands: the thinking agent keeps the page on screen with "What Claude found"; the Office close-up shows it too', async () => {
  const { page } = s;
  const panel = panelOf(page);
  await step(4);
  await expect(panel.getByText('Thinking', { exact: true }).first()).toBeVisible({ timeout: 10_000 });
  const web = panel.getByTestId('monitor-web');
  await expect(web.getByTestId('web-sheet-title')).toHaveText('What Claude found', { timeout: 10_000 });
  await expect(web.getByTestId('web-sheet-body')).toContainText('A 12 m berth costs 42 per night in high season.');
  await expect(web.getByTestId('web-sheet-body')).not.toContainText('**');
  await expect(web.getByTestId('web-snapshot')).toHaveAttribute('data-state', 'ready');
  expect(requests('/berths')).toBe(1);   // the cached picture: no second load
  await snap('05-web-found-panel');
  await cardSnap('05b-web-found-card', async (c) => {
    await expect(c.getByTestId('web-snapshot')).toHaveAttribute('data-state', 'ready');
    await expect(c.getByTestId('web-strip')).toContainText('A 12 m berth costs 42 per night in high season.');
  });

  // The Office (only where WebGL 2 runs): the agent's close-up shows the same picture on its monitor.
  await officeSnap('06-web-office-closeup', async (stage) => {
    await expect(stage.getByTestId('web-snapshot')).toHaveAttribute('data-state', 'ready');
    await expect(stage.getByTestId('web-sheet-title')).toHaveText('What Claude found');
  });
});

test('a Read shows the file\'s lines from disk with the range highlighted; a .env Read shows "contents hidden"', async () => {
  const { page } = s;
  const panel = panelOf(page);
  await step(5);
  const large = panel.getByTestId('monitor-large');
  await expect(large).toHaveAttribute('data-screen', 'read', { timeout: 10_000 });
  const editor = large.locator('[data-read="lines"]');
  await expect(editor).toBeVisible({ timeout: 10_000 });
  await expect(editor.locator('[data-row="tab"]')).toHaveText('berths.ts');
  const hl = editor.locator('[data-row="code"][data-hl="true"]');
  await expect(hl).toHaveCount(3);
  await expect(hl.nth(0)).toHaveAttribute('data-no', '6');
  await expect(hl.nth(2)).toHaveAttribute('data-no', '8');
  await expect(editor.locator('[data-row="code"][data-no="6"]')).toContainText('export function freeBerths');
  // Lines outside the range are there too (the file as it is on disk), not highlighted.
  await expect(editor.locator('[data-row="code"][data-no="3"]')).toContainText('length: number;');
  await expect(editor.locator('[data-row="code"][data-no="3"]')).not.toHaveAttribute('data-hl', 'true');
  await expect(large).toContainText('Lines 6–8 of 8');
  await snap('07-read-panel');
  await cardSnap('07b-read-card', async (c) => {
    await expect(c.locator('[data-read="lines"] [data-row="code"][data-hl="true"]').first()).toBeVisible();
  });
  await officeSnap('07c-read-office', async (stage) => {
    await expect(stage.locator('[data-read="lines"] [data-row="code"][data-hl="true"]')).toHaveCount(3);
  });

  await step(6);
  const hidden = panel.getByTestId('read-hidden');
  await expect(hidden).toBeVisible({ timeout: 10_000 });
  await expect(hidden).toHaveAttribute('data-reason', 'secret');
  await expect(hidden).toHaveText('Contents hidden: this looks like a secrets file');
  await expect(large).toHaveAttribute('data-read', 'hidden:secret');
  await expect(page.locator('body')).not.toContainText('HARBOR_MODE');
  // ACTIVITY: WebSearch, WebFetch and the MCP tool's long name in one column, each target after the same gap.
  await expect(panel.getByTestId('monitor-recent')).toContainText('mcp__harbor_docs__lookup_berth_rates');
  await expectToolColumn(panel.getByTestId('monitor-recent'));
  await snap('08-read-secret-panel');
  await cardSnap('08b-read-secret-card', async (c) => {
    await expect(c.locator('[data-read="hidden:secret"]')).toContainText('Contents hidden: this looks like a secrets file');
  });
  // On the desk: its tab, then the placard (the reason, the range, the rule) — never a line of the file.
  await officeSnap('08c-read-secret-office', async (stage) => {
    await expect(stage.locator('[data-read="hidden:secret"] [data-part="placard-disc"]')).toBeVisible();
    await expect(stage).toContainText('Files that look like keys, tokens or .env files are never shown.');
    await expect(stage).not.toContainText('HARBOR_MODE');
    await expectToolColumn(page.getByTestId('office-closeup-recent'));
  });
});

test('Grep and Glob show a search panel: the pattern, the files and the numbered matches', async () => {
  const { page } = s;
  const panel = panelOf(page);
  await step(7);
  const large = panel.getByTestId('monitor-large');
  await expect(large).toHaveAttribute('data-screen', 'search', { timeout: 10_000 });
  await expect(large.locator('[data-row="query"]')).toContainText('freeBerths');
  await expect(large.locator('[data-row="query"]')).toContainText('in src');
  await expect(large.locator('[data-row="file"]').filter({ hasText: 'src/berths.ts' })).toHaveCount(1);
  const match = large.locator('[data-row="match"][data-no="6"]');
  await expect(match).toContainText('export function freeBerths');
  await snap('09-grep-panel');
  await cardSnap('09b-grep-card', async (c) => {
    await expect(c.locator('[data-screen="search"] [data-row="query"]')).toContainText('freeBerths');
  });
  await officeSnap('09c-grep-office', async (stage) => {
    await expect(stage.locator('[data-row="match"][data-no="6"]')).toContainText('export function freeBerths');
  });

  await step(8);
  await expect(large.locator('[data-row="query"]')).toContainText('src/**/*.ts', { timeout: 10_000 });
  const files = large.locator('[data-row="file"]');
  await expect(files).toHaveCount(3);
  await expect(files.nth(0)).toContainText('src/availability.ts');
  await expect(files.nth(1)).toContainText('src/berths.ts');
  await expect(files.nth(2)).toContainText('src/schedule.ts');
  await expect(large.locator('[data-row="match"]')).toHaveCount(0);
  await snap('10-glob-panel');
});

test('with the setting off no page is loaded ("Snapshots are off"); back on, the page is loaded once', async () => {
  const { page } = s;
  const panel = panelOf(page);
  await mux(page, 'app.updateSettings', { agentPageSnapshots: false });
  await step(9);
  const web = panel.getByTestId('monitor-web');
  await expect(web.getByTestId('web-address')).toContainText('/fees', { timeout: 10_000 });
  await expect(web.getByTestId('web-notice')).toHaveText('Snapshots are off');
  await expect(web.getByTestId('web-snapshot')).toHaveCount(0);
  expect(requests('/fees')).toBe(0);
  await snap('11-web-snapshots-off');
  await officeSnap('11c-web-snapshots-off-office', async (stage) => {
    await expect(stage.getByTestId('web-notice')).toHaveText('Snapshots are off');
    await expect(stage).toContainText('Turned off in Settings › Appearance.');
  });
  expect(requests('/fees')).toBe(0);

  await step(10);
  await expect(web.getByTestId('web-sheet-title')).toHaveText('What Claude found', { timeout: 10_000 });
  await expect(web.getByTestId('web-sheet-body')).toContainText('Harbour dues are 5 per metre per night.');
  await page.waitForTimeout(3_000);
  await expect(web.getByTestId('web-notice')).toHaveText('Snapshots are off');
  expect(requests('/fees')).toBe(0);

  await mux(page, 'app.updateSettings', { agentPageSnapshots: true });
  const img = web.getByTestId('web-snapshot');
  await expect(img).toHaveAttribute('data-state', 'ready', { timeout: 12_000 });
  await expect.poll(() => img.evaluate((el) => (el as unknown as { naturalWidth: number }).naturalWidth)).toBe(1024);
  await page.waitForTimeout(1_000);
  expect(requests('/fees')).toBe(1);
  expect(seen.filter((x) => x.cookie !== undefined)).toEqual([]);
});

test('a LAN address is never loaded ("Local address: not loaded"), and its failed fetch says so', async () => {
  const { page } = s;
  const panel = panelOf(page);
  const before = seen.length;
  await step(11);
  const web = panel.getByTestId('monitor-web');
  await expect(web.getByTestId('web-address')).toContainText('192.168.1.1', { timeout: 10_000 });
  await expect(web.getByTestId('web-notice')).toHaveText('Local address: not loaded');
  await expect(web.getByTestId('web-snapshot')).toHaveCount(0);
  await step(12);
  await expect(web.getByTestId('web-sheet-title')).toHaveText('The fetch failed', { timeout: 10_000 });
  await expect(web.getByTestId('web-sheet-body')).toContainText('Could not fetch http://192.168.1.1/admin');
  await expect(web.getByTestId('web-sheet-body')).not.toContainText('tool_use_error');
  await expect(web.getByTestId('web-notice')).toHaveText('Local address: not loaded');
  expect(seen.length).toBe(before);
  await snap('12-web-local-address');
  await cardSnap('12b-web-local-address-card', async (c) => {
    await expect(c.getByTestId('web-notice')).toHaveText('Local address: not loaded');
    await expect(c.getByTestId('web-strip')).toHaveText('✗ The fetch failed');
  });
  await officeSnap('12c-web-local-address-office', async (stage) => {
    await expect(stage.getByTestId('web-notice')).toHaveText('Local address: not loaded');
    await expect(stage.getByTestId('web-sheet-title')).toHaveText('The fetch failed');
  });
  expect(seen.length).toBe(before);
});

test('the researcher finishes; Settings › "Show fetched pages on agent monitors" switches the setting', async () => {
  const { page } = s;
  await step(13);
  await page.keyboard.press('Escape');
  await expect(panelOf(page)).toHaveCount(0);
  await expect(card(page)).toHaveAttribute('data-state', 'done', { timeout: 15_000 });

  await gotoHash(page, '#/settings');
  await expect(page.getByTestId('settings-view')).toBeVisible();
  const toggle = page.getByRole('switch', { name: 'Show fetched pages on agent monitors' });
  await toggle.scrollIntoViewIfNeeded();
  await expect(toggle).toBeChecked();
  await expect(page.getByTestId('settings-view')).toContainText('MuxCode loads the page itself, without scripts or cookies, public sites only.');
  await snap('13-settings-switch');
  const file = path.join(w.userData, 'settings.json');
  await toggle.click();
  await expect(toggle).not.toBeChecked();
  await expect.poll(() => readJsonMaybe<{ agentPageSnapshots?: boolean }>(file)?.agentPageSnapshots, { timeout: 10_000 }).toBe(false);
  await toggle.click();
  await expect(toggle).toBeChecked();
  await expect.poll(() => readJsonMaybe<{ agentPageSnapshots?: boolean }>(file)?.agentPageSnapshots, { timeout: 10_000 }).toBe(true);
  await gotoHash(page, `#/s/${session.id}/chat`);
});
