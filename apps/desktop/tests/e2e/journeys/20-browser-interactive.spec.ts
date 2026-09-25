// Journey 20: the in-app browser, interactive (ARCHITECTURE §5.19a, DESIGN §6.14, TF 5.14) — with the installed Google Chrome, headless, and
// local pages only. The owner and the agent share the session's browser: the owner opens a page from the empty state (B7), types, clicks,
// selects, copies and pastes, scrolls, reloads, goes back and forward, opens and closes tabs with the browser's own keys, answers the page's
// dialogs, file chooser and <select> in MuxCode, and follows Claude to the tab it works in; the toolbar chip shows the session's tabs and
// when Claude is using them (B9). Page state is read from each page's title (every page reports what happened in document.title), which the
// tab chip shows. Skipped when Chrome isn't installed. Nothing leaves the Mac: the pages come from a local server, the clipboard and the open
// panel are the harness's stubs. Every DevTools command main sends is recorded from launch on, and the last step checks that none of them
// could have raised Chrome (B6). While Claude works in the page, leaving the Browser tab and coming back — and handing the page between the
// tab and the dock — lays the page out at the stage's own size at once, every time (the "screenshot look" of a page left at Chrome's own
// size must never stay). A self-signed local https page says "Not secure", and a crashed tab says so, survives a re-watch and comes back
// with Reload. Placeholder data only (Harbor / Tempo, example.com, 127.0.0.1).
import http from 'node:http';
import https from 'node:https';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import {
  accountsByAlias, addProjectViaApi, browserCdpLog, composer, crashBrowserTab, createSessionViaApi, createWorld, disposeWorld, gotoHash,
  lastClipboard, launch, mux, recordBrowserCdp, sendMessage, setClipboard, setPickDirectory, setupAccountsViaApi, shoot, waitIdle,
  type ConversationLite, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });
test.skip(!existsSync('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'), 'Google Chrome is not installed');

let w: World;
let s: Launched;
let server: http.Server;
let base = '';
let session: ConversationLite;
let uploadFile = '';
/** A self-signed https server (a certificate Chrome does not trust), made with openssl for this run; '' when openssl is missing. */
let tlsServer: https.Server | undefined;
let httpsBase = '';

/** The Harbor desk page: every target at a fixed page position, and every event reported in the title. */
const DESK = `<!doctype html><html><head><meta charset="utf-8"><title>Harbor desk</title><style>
body { margin: 0; font: 16px -apple-system, sans-serif; height: 3000px; background: #fff; }
#boat { position: absolute; left: 40px; top: 40px; width: 300px; height: 32px; box-sizing: border-box; }
#book { position: absolute; left: 360px; top: 40px; width: 100px; height: 32px; }
#word { position: absolute; left: 40px; top: 120px; margin: 0; font-size: 24px; line-height: 32px; white-space: nowrap; }
#moor { position: absolute; left: 40px; top: 180px; }
#tides { position: absolute; left: 40px; top: 220px; }
#warn { position: absolute; left: 40px; top: 260px; width: 100px; height: 28px; }
#ask { position: absolute; left: 40px; top: 300px; width: 100px; height: 28px; }
#f { position: absolute; left: 40px; top: 340px; }
#s { position: absolute; left: 40px; top: 380px; width: 120px; height: 24px; }
</style></head><body>
<input id="boat" autocomplete="off"><button id="book">Book</button>
<p id="word">Pontoon harbour berths</p>
<a id="moor" href="/moorings">Moorings</a>
<a id="tides" href="/tides" target="_blank">Tides</a>
<button id="warn">Warn</button>
<button id="ask">Ask</button>
<input type="file" id="f">
<select id="s"><option>One</option><option>Two</option></select>
<script>
const say = (t) => { document.title = t; };
const loads = Number(sessionStorage.getItem('loads') || 0) + 1;
sessionStorage.setItem('loads', String(loads));
if (loads > 1) say('loads:' + loads);
boat.addEventListener('input', () => say('value:' + boat.value));
book.addEventListener('click', () => say('booked:' + boat.value));
document.addEventListener('selectionchange', () => { const t = String(getSelection()).trim(); if (t) say('sel:' + t); });
warn.addEventListener('click', () => { alert('Tide turning'); say('warned'); });
ask.addEventListener('click', () => say('confirm:' + confirm('Release the berth?')));
addEventListener('scroll', () => say('scrolled:' + Math.round(scrollY)));
f.addEventListener('change', () => say('file:' + (f.files[0] ? f.files[0].name : '')));
s.addEventListener('change', () => say('select:' + s.value));
</script></body></html>`;
const PAGES: Record<string, string> = {
  '/': DESK,
  '/moorings': '<!doctype html><title>Moorings</title><h1>Moorings</h1>',
  '/tides': '<!doctype html><title>Tides</title><h1>Tides</h1><p>High water 14:20.</p>',
  // A press flips the whole page, so the time from the owner's press to a changed frame is measurable.
  '/latency': '<!doctype html><title>Latency</title><style>html,body{margin:0;height:100%;background:#fff}</style><script>let dark=false;addEventListener("mousedown",()=>{dark=!dark;document.body.style.background=dark?"#000":"#fff";});</script>',
  '/anim': '<!doctype html><title>Anim</title><style>@keyframes m{to{transform:translateX(600px)}}div{width:80px;height:80px;background:#c26a3d;animation:m 1s linear infinite alternate}</style><div></div>',
  // Step 12c: a long page Claude scrolls, which says its own layout size (innerWidth × innerHeight) in its title on every resize.
  '/pontoons': `<!doctype html><html><head><meta charset="utf-8"><title>Pontoons</title><style>
html, body { margin: 0; } body { height: 4000px; font: 15px -apple-system, sans-serif; color: #1d2a33;
  background: repeating-linear-gradient(#f4f7f9 0 120px, #e6eef3 120px 240px); }
h1 { margin: 28px 32px 6px; font-size: 22px; } p { margin: 0 32px; color: #50616d; }
</style></head><body><h1>Pontoon walk</h1><p id="size"></p><script>
const say = () => { const t = 'size:' + innerWidth + 'x' + innerHeight; document.title = 'Pontoons ' + t; document.getElementById('size').textContent = t; };
say(); addEventListener('resize', say);
</script></body></html>`,
  // Step 15c: the page that crashes (a URL no other tab has).
  '/lighthouse': '<!doctype html><title>Lighthouse</title><body style="margin:0;font:16px -apple-system;background:#fff"><h1 style="margin:24px">Lighthouse log</h1><p style="margin:24px">Lamp checked 06:10.</p></body>',
};

/** Claude walks the pontoons for about 45 s: a scroll, a second's wait and a screenshot, over and over, all in the tab it opened. */
const walk = (origin: string) => [
  { tool: 'open_tab', args: { url: `${origin}/pontoons` } },
  ...Array.from({ length: 36 }, (_, i) => [
    { tool: 'scroll', args: { direction: i % 2 ? 'up' : 'down', amount: 400 } },
    { tool: 'wait_for', args: { seconds: 1 } },
    { tool: 'screenshot' },
  ]).flat(),
];

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const body = PAGES[(req.url ?? '/').split('?')[0]!];
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.statusCode = body ? 200 : 404;
    res.end(body ?? '<!doctype html><title>Not found</title>');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  w = await createWorld('browser-interactive');
  uploadFile = path.join(w.root, 'uploads', 'berths.csv');
  mkdirSync(path.dirname(uploadFile), { recursive: true });
  writeFileSync(uploadFile, 'berth,boat\n12,Nautilus\n');
  // Step 15b: a certificate Chrome does not trust, made for this run only (openssl ships with macOS; without it that step is skipped).
  try {
    const key = path.join(w.root, 'tls-key.pem');
    const cert = path.join(w.root, 'tls-cert.pem');
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore', timeout: 20_000 });
    const tls = https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (_req, res) => {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.end('<!doctype html><title>Tempo portal</title><h1>Tempo portal</h1>');
    });
    await new Promise<void>((resolve) => tls.listen(0, '127.0.0.1', resolve));
    tlsServer = tls;
    httpsBase = `https://127.0.0.1:${(tls.address() as AddressInfo).port}`;
  } catch {
    httpsBase = '';
  }
  s = await launch(w, {
    FAKE_CLAUDE_BROWSER_CALLS: JSON.stringify({
      // Step 12: Claude opens the tides page, waits (so its activity can be seen), and reads it.
      'Check the tides': [{ tool: 'open_tab', args: { url: `${base}/tides` } }, { tool: 'wait_for', args: { seconds: 8 } }, { tool: 'snapshot' }],
      // Step 12b: Claude opens the moorings (the view follows it there), waits while the owner takes over, then opens the latency page.
      'Moor the tender': [
        { tool: 'open_tab', args: { url: `${base}/moorings` } }, { tool: 'wait_for', args: { seconds: 6 } },
        { tool: 'open_tab', args: { url: `${base}/latency` } }, { tool: 'wait_for', args: { seconds: 4 } },
      ],
      // Step 12c: Claude keeps working in one tab while the owner leaves the Browser tab and comes back, and hands it to the dock.
      'Walk the pontoons': walk(base),
    }),
  });
  await recordBrowserCdp(s.app);   // before any Chrome starts: step 1 starts it
  await s.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.setSize(1440, 900));
  await setupAccountsViaApi(s.page);
  const project = await addProjectViaApi(s.page, w.repo);
  const accounts = await accountsByAlias(s.page);
  const profile = await mux<{ id: string }>(s.page, 'browser.createProfile', { name: 'Harbor tools', showWindow: false });
  w.fx.setScenario(w.defaultProfile, 'browser');
  session = await createSessionViaApi(s.page, project.id, { accountId: accounts.claude!.id, title: 'Berth desk check' });
  await mux(s.page, 'conversations.setBrowserProfile', session.id, profile.id);
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
  await new Promise<void>((resolve) => server?.close(() => resolve()));
  tlsServer?.closeAllConnections();
  await new Promise<void>((resolve) => (tlsServer ? tlsServer.close(() => resolve()) : resolve()));
});

const tabView = (page: Page) => page.getByTestId('browser-tab');
const canvasOf = (root: Locator) => root.getByTestId('browser-canvas');
const viewedChip = (page: Page) => tabView(page).locator('[data-testid="browser-tab-chip"][data-selected="true"]');

/** A click (or press) at page CSS px (x, y): mapped through the canvas box and the drawn frame's viewport. */
async function pagePoint(page: Page, x: number, y: number, root: Locator = tabView(page)): Promise<{ x: number; y: number }> {
  const canvas = canvasOf(root);
  const box = await canvas.boundingBox();
  const vw = Number(await canvas.getAttribute('data-viewport-width'));
  if (!box || !vw) throw new Error('no frame drawn yet');
  const k = box.width / vw;
  return { x: box.x + x * k, y: box.y + y * k };
}
async function pageClick(page: Page, x: number, y: number, o: { clickCount?: number; root?: Locator } = {}) {
  const p = await pagePoint(page, x, y, o.root);
  await page.mouse.click(p.x, p.y, { clickCount: o.clickCount ?? 1 });
}
/** Waits until the canvas has a drawn frame of the viewed tab. */
async function painted(root: Locator) {
  await expect.poll(async () => Number(await canvasOf(root).getAttribute('data-frames-drawn') ?? 0), { timeout: 30_000 }).toBeGreaterThan(0);
}

test('1 · B7: with no page yet the address bar opens one, starting the profile\'s Chrome; the chip counts the session\'s tab', async () => {
  const { page } = s;
  await gotoHash(page, `#/s/${session.id}/browser`);
  await expect(tabView(page)).toContainText('No page open');
  await shoot(page, w, '01-no-page-open');
  const address = tabView(page).getByTestId('browser-address');
  await address.click();
  await address.fill(`${base}/`);
  await address.press('Enter');
  await expect(viewedChip(page)).toContainText('Harbor desk', { timeout: 60_000 });
  await painted(tabView(page));
  await expect(page.getByTestId('browser-indicator').getByTestId('browser-indicator-tabs')).toHaveText('1', { timeout: 15_000 });
  await shoot(page, w, '02-page-open');
});

test('2 · crisp: the frame is never upscaled, and the page lays out at the stage\'s own size', async () => {
  const { page } = s;
  const canvas = canvasOf(tabView(page));
  const { cssWidth, backing, dpr } = await canvas.evaluate((el) => {
    const c = el as unknown as { width: number; getBoundingClientRect(): { width: number } };
    return { cssWidth: c.getBoundingClientRect().width, backing: c.width, dpr: (globalThis as unknown as { devicePixelRatio: number }).devicePixelRatio };
  });
  expect(backing).toBeGreaterThanOrEqual(Math.round(cssWidth * dpr) - 2);
  const stage = await tabView(page).getByTestId('browser-stage').evaluate((el) => (el as unknown as { clientWidth: number }).clientWidth);
  const vw = Number(await canvas.getAttribute('data-viewport-width'));
  const zoom = 1;   // the world runs at the default UI scale
  // The page fills the stage edge to edge: only the surface's 1 px border slot on each side is not page.
  if ((stage - 2) * zoom >= 800) expect(Math.abs(vw - (stage - 2) * zoom)).toBeLessThanOrEqual(2);
  const line = `stage ${stage} CSS px, devicePixelRatio ${dpr}, page viewport ${vw}×${await canvas.getAttribute('data-viewport-height')} CSS px, `
    + `frame ${backing} px wide drawn in ${cssWidth.toFixed(0)} CSS px`;
  test.info().annotations.push({ type: 'size', description: line });
  console.log(`[journey 20] ${line}`);
});

test('3 · typing, clicking, ⌘A and Backspace go to the page', async () => {
  const { page } = s;
  await pageClick(page, 60, 56);
  await page.keyboard.type('Nautilus');
  await expect(viewedChip(page)).toContainText('value:Nautilus');
  await pageClick(page, 400, 56);
  await expect(viewedChip(page)).toContainText('booked:Nautilus');
  await pageClick(page, 60, 56);
  await page.keyboard.press('Meta+A');
  await page.keyboard.press('Backspace');
  await expect(viewedChip(page)).toContainText('value:');
  await expect(viewedChip(page)).not.toContainText('Nautilus');
  await shoot(page, w, '03-typed');
});

test('4 · double-click selects a word; ⌘C copies it; ⌘V pastes the system clipboard; a drag selects', async () => {
  const { page, app } = s;
  await pageClick(page, 60, 136, { clickCount: 2 });
  await expect(viewedChip(page)).toContainText('sel:Pontoon');
  await page.keyboard.press('Meta+C');
  await expect.poll(() => lastClipboard(app)).toBe('Pontoon');
  await setClipboard(app, 'Tempo');
  await pageClick(page, 60, 56);
  await page.keyboard.press('Meta+V');
  await expect(viewedChip(page)).toContainText('value:Tempo');
  const from = await pagePoint(page, 44, 136);
  const to = await pagePoint(page, 200, 136);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps: 8 });
  await page.mouse.up();
  await expect(viewedChip(page)).toContainText(/sel:Pontoon \S/);
});

test('5 · the wheel scrolls the page, not MuxCode', async () => {
  const { page } = s;
  const p = await pagePoint(page, 500, 500);
  await page.mouse.move(p.x, p.y);
  await page.mouse.wheel(0, 600);
  // 600 MuxCode px of wheel scroll the page by as much on screen: page px are a little larger or smaller with the stage's scale.
  await expect(viewedChip(page)).toContainText(/scrolled:\d{3}/);
  await page.mouse.wheel(0, -2000);
  await expect(viewedChip(page)).toContainText('scrolled:0');
});

test('6 · ⌘R reloads; a link navigates; Back and Forward (button and keys); ⌘[ never goes back in MuxCode', async () => {
  const { page } = s;
  await pageClick(page, 600, 600);   // the page has the keyboard
  await page.keyboard.press('Meta+R');
  await expect(viewedChip(page)).toContainText('loads:2', { timeout: 20_000 });
  await pageClick(page, 50, 186);
  await expect(viewedChip(page)).toContainText('Moorings', { timeout: 20_000 });
  await tabView(page).getByTestId('browser-back').click();
  await expect(viewedChip(page)).toContainText(/loads:\d|Harbor desk/, { timeout: 20_000 });
  await pageClick(page, 600, 600);
  await page.keyboard.press('Meta+BracketRight');
  await expect(viewedChip(page)).toContainText('Moorings', { timeout: 20_000 });
  await page.keyboard.press('Meta+BracketLeft');
  await expect(viewedChip(page)).not.toContainText('Moorings', { timeout: 20_000 });
  expect(await page.evaluate(() => (globalThis as unknown as { location: { hash: string } }).location.hash)).toContain(`#/s/${session.id}/browser`);
});

test('7 · ⌘T opens a tab with the address bar focused; ⌘W closes the viewed tab, never the window', async () => {
  const { page, app } = s;
  await pageClick(page, 600, 600);
  const before = await tabView(page).getByTestId('browser-tab-chip').count();
  await page.keyboard.press('Meta+T');
  await expect(tabView(page).getByTestId('browser-tab-chip')).toHaveCount(before + 1, { timeout: 20_000 });
  const address = tabView(page).getByTestId('browser-address');
  await expect(address).toBeFocused();
  await page.keyboard.type(`${base}/moorings`);
  await page.keyboard.press('Enter');
  await expect(viewedChip(page)).toContainText('Moorings', { timeout: 20_000 });
  // Pick the first tab (the desk) and at once click its page and ⌘W: the click may land before the desk's first frame is drawn, on the
  // dimmed picture of Moorings — it must not switch the view back, so ⌘W closes the desk, the tab the owner picked.
  const first = tabView(page).getByTestId('browser-tab-chip').first();
  const picked = (await first.getAttribute('data-tab-id'))!;
  await first.getByRole('tab').click();
  await pageClick(page, 600, 600);
  await page.keyboard.press('Meta+W');
  await expect(tabView(page).getByTestId('browser-tab-chip')).toHaveCount(before, { timeout: 20_000 });
  await expect(tabView(page).locator(`[data-testid="browser-tab-chip"][data-tab-id="${picked}"]`)).toHaveCount(0);
  await expect(viewedChip(page)).toContainText('Moorings');
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)).toBe(1);
  expect(await page.evaluate(() => (globalThis as unknown as { location: { hash: string } }).location.hash)).toContain(`#/s/${session.id}/browser`);
});

test('7b · + opens a tab with the address bar focused and a typed URL loads there; a chip switches the view; × closes a tab', async () => {
  const { page } = s;
  const chips = tabView(page).getByTestId('browser-tab-chip');
  const canvas = canvasOf(tabView(page));
  const address = tabView(page).getByTestId('browser-address');
  const before = await chips.count();
  await tabView(page).getByTestId('browser-new-tab').click();
  await expect(chips).toHaveCount(before + 1, { timeout: 20_000 });
  await expect(address).toBeFocused();
  await page.keyboard.type(`${base}/tides`);
  await page.keyboard.press('Enter');
  await expect(viewedChip(page)).toContainText('Tides', { timeout: 20_000 });
  const tidesId = (await viewedChip(page).getAttribute('data-tab-id'))!;
  // The frames drawn are the new tab's, and main counts it as the session's (the chip's badge).
  await expect(canvas).toHaveAttribute('data-tab-id', tidesId, { timeout: 15_000 });
  await expect(page.getByTestId('browser-indicator').getByTestId('browser-indicator-tabs')).toHaveText(String(before + 1), { timeout: 15_000 });

  // Picking the other chip: its frames, its URL.
  const ids = await chips.evaluateAll((els) => els.map((el) => (el as unknown as { getAttribute(n: string): string | null }).getAttribute('data-tab-id') ?? ''));
  const otherId = ids.find((id) => id !== tidesId)!;
  await tabView(page).locator(`[data-testid="browser-tab-chip"][data-tab-id="${otherId}"]`).getByRole('tab').click();
  await expect(viewedChip(page)).toHaveAttribute('data-tab-id', otherId);
  await expect(viewedChip(page)).toContainText('Moorings');
  await expect(canvas).toHaveAttribute('data-tab-id', otherId, { timeout: 15_000 });
  await expect(address).toHaveValue(`${base}/moorings`);

  // × on the Tides chip closes that tab in Chrome; the view stays where it is.
  const tides = tabView(page).locator(`[data-testid="browser-tab-chip"][data-tab-id="${tidesId}"]`);
  await tides.hover();
  await tides.getByTestId('browser-tab-close').click();
  await expect(chips).toHaveCount(before, { timeout: 20_000 });
  await expect(viewedChip(page)).toHaveAttribute('data-tab-id', otherId);
  await expect(page.getByTestId('browser-indicator').getByTestId('browser-indicator-tabs')).toHaveText(String(before), { timeout: 15_000 });
});

test('8 · a target=_blank link opens the owner\'s tab and shows it', async () => {
  const { page } = s;
  await address(page, `${base}/`);
  await pageClick(page, 50, 226);
  await expect(viewedChip(page)).toContainText('Tides', { timeout: 20_000 });
  await shoot(page, w, '04-owner-popup');
});

/** Types `url` into the address bar and waits for the viewed tab's title to match `title` (the desk page reports its loads). */
async function address(page: Page, url: string, title: RegExp = /Harbor desk|loads:/) {
  const input = tabView(page).getByTestId('browser-address');
  await input.click();
  await input.fill(url);
  await input.press('Enter');
  await expect(viewedChip(page)).toContainText(title, { timeout: 20_000 });
  await painted(tabView(page));
}

test('9 · the page\'s alert and confirm are answered in MuxCode', async () => {
  const { page } = s;
  await address(page, `${base}/`);
  await pageClick(page, 60, 272);
  const dialog = tabView(page).getByTestId('browser-dialog');
  await expect(dialog).toContainText('Tide turning', { timeout: 15_000 });
  await shoot(page, w, '05-alert');
  await dialog.getByTestId('browser-dialog-ok').click();
  await expect(viewedChip(page)).toContainText('warned');
  await pageClick(page, 60, 312);
  await expect(dialog).toContainText('Release the berth?', { timeout: 15_000 });
  await dialog.getByTestId('browser-dialog-cancel').click();
  await expect(viewedChip(page)).toContainText('confirm:false');
});

test('10 · the owner\'s file chooser goes through MuxCode\'s open panel', async () => {
  const { page, app } = s;
  await setPickDirectory(app, uploadFile);
  await pageClick(page, 60, 350);
  const chooser = tabView(page).getByTestId('browser-file-chooser');
  await expect(chooser).toBeVisible({ timeout: 15_000 });
  await chooser.getByTestId('browser-file-choose').click();
  await expect(viewedChip(page)).toContainText('file:berths.csv', { timeout: 15_000 });
  await setPickDirectory(app, null);
});

test('11 · a <select> opens MuxCode\'s menu (the page\'s own popup is invisible in a screencast)', async () => {
  const { page } = s;
  await pageClick(page, 80, 392);
  const menu = page.getByTestId('browser-select');
  await expect(menu).toBeVisible({ timeout: 15_000 });
  await expect(viewedChip(page)).not.toContainText('select:');
  await shoot(page, w, '06-select');
  await menu.getByRole('menuitem', { name: 'Two' }).click();
  await expect(viewedChip(page)).toContainText('select:Two');
});

test('12 · Follow Claude, and B9: the chip and the Browser tab show Claude using the browser', async () => {
  const { page } = s;
  await gotoHash(page, `#/s/${session.id}/chat`);
  await sendMessage(page, 'Check the tides');
  const prompt = page.getByTestId('permission-prompt');
  await expect(prompt).toBeVisible({ timeout: 30_000 });
  await prompt.getByRole('button', { name: 'Allow on 127.0.0.1 for this session' }).click();
  // While the agent waits on the page: the chip is live, and so is the Browser tab's dot.
  const chip = page.getByTestId('browser-indicator');
  await expect(chip).toHaveAttribute('data-agent-active', 'true', { timeout: 30_000 });
  await expect(chip).toHaveAttribute('aria-label', /Claude is using it/);
  await expect(page.getByTestId('session-tab-browser-dot')).toHaveAttribute('data-state', 'live');
  await shoot(page, w, '07-chat-claude-using-browser');

  await gotoHash(page, `#/s/${session.id}/browser`);
  await expect(page.getByTestId('session-tab-browser-dot')).toHaveCount(0);   // no dot on the tab being looked at
  // The owner used the page earlier, so the view stayed where it was; Claude's tab carries the marker.
  const marked = tabView(page).locator('[data-testid="browser-tab-chip"]').filter({ has: page.getByTestId('browser-agent-marker') });
  await expect(marked).toHaveCount(1);
  const follow = tabView(page).getByTestId('browser-follow');
  await expect(follow).toHaveAttribute('aria-pressed', 'false');
  await follow.click();
  await expect(follow).toHaveAttribute('aria-pressed', 'true');
  await expect(viewedChip(page)).toContainText('Tides', { timeout: 15_000 });
  await expect(viewedChip(page)).toHaveAttribute('data-tab-id', await marked.getAttribute('data-tab-id') ?? '');
  await shoot(page, w, '08-following-claude');
  await painted(tabView(page));
  await pageClick(page, 300, 300);
  await expect(follow).toHaveAttribute('aria-pressed', 'false');
  // The turn is over once the composer has no Stop button (the Browser tab has no composer: look on the Chat tab).
  await gotoHash(page, `#/s/${session.id}/chat`);
  await waitIdle(page, 60_000);
  await expect(page.getByTestId('browser-indicator')).not.toHaveAttribute('data-agent-active', 'true', { timeout: 10_000 });
  await gotoHash(page, `#/s/${session.id}/browser`);
});

test('12b · following: the view jumps by itself to the tab Claude opens; the owner\'s click stops it, and Claude\'s next tab stays behind', async () => {
  const { page } = s;
  const follow = tabView(page).getByTestId('browser-follow');
  const chips = tabView(page).getByTestId('browser-tab-chip');
  const marker = (chip: Locator) => chip.getByTestId('browser-agent-marker');
  await painted(tabView(page));
  await follow.click();
  await expect(follow).toHaveAttribute('aria-pressed', 'true');
  await expect(viewedChip(page)).toContainText('Tides', { timeout: 15_000 });   // Claude's tab from step 12
  const before = await chips.count();

  // Sent without leaving the Browser tab, so the jump is watched live (the site was allowed for the session in step 12: no prompt).
  await mux(page, 'conversations.send', session.id, 'Moor the tender');
  await expect(chips).toHaveCount(before + 1, { timeout: 30_000 });
  await expect(viewedChip(page)).toContainText('Moorings', { timeout: 15_000 });
  await expect(marker(viewedChip(page))).toHaveCount(1);
  await expect(follow).toHaveAttribute('aria-pressed', 'true');
  const jumpedTo = (await viewedChip(page).getAttribute('data-tab-id'))!;
  await expect(canvasOf(tabView(page))).toHaveAttribute('data-tab-id', jumpedTo, { timeout: 15_000 });

  // The owner uses the page while Claude waits: following stops at once.
  await pageClick(page, 300, 300);
  await expect(follow).toHaveAttribute('aria-pressed', 'false');
  // Claude opens its next tab: it joins the strip with the marker, and the view stays on the owner's page.
  await expect(chips).toHaveCount(before + 2, { timeout: 30_000 });
  const latest = chips.filter({ hasText: 'Latency' });
  await expect(latest).toHaveCount(1, { timeout: 15_000 });
  await expect(marker(latest)).toHaveCount(1);
  await expect(viewedChip(page)).toHaveAttribute('data-tab-id', jumpedTo);
  await expect(canvasOf(tabView(page))).toHaveAttribute('data-tab-id', jumpedTo);
  await expect(tabView(page).getByTestId('browser-agent-pill')).toBeVisible({ timeout: 10_000 });   // "Claude is working in …" while it waits
  await shoot(page, w, '08b-not-following');
  await gotoHash(page, `#/s/${session.id}/chat`);
  await waitIdle(page, 60_000);
  await gotoHash(page, `#/s/${session.id}/browser`);
  await expect(viewedChip(page)).toHaveAttribute('data-tab-id', jumpedTo);   // still the owner's pick after a remount
});

/** What a surface showed from the moment it was asked for until its page was drawn at the stage's own size. */
interface Arrival {
  /** ms from the route change to the first drawn frame at the stage's size; -1: not within the limit. */
  ms: number;
  /** The stage's size as the page must be laid out at (clampViewport of the stage box minus the surface's border, at zoom 1). */
  expected: string;
  /** Every page size drawn meanwhile, in order (a size other than `expected` first is a picture of the page at another size). */
  drawn: string[];
  /** The tab the frames were of. */
  tabId?: string;
}

/**
 * Goes to `hash` and measures, in the renderer, how long until the surface `root` ('browser-tab' or 'browser-dock') draws a frame whose
 * page viewport (the frame's own CSS size, from Chrome's screencast metadata) is the stage's size. Polled on every animation frame and
 * a timer (the canvas is drawn on animation frames), up to `limitMs`.
 */
async function arrive(page: Page, hash: string, root: 'browser-tab' | 'browser-dock', limitMs = 3_000): Promise<Arrival> {
  return page.evaluate(async ({ hash: h, root: r, limit }) => {
    type El = { dataset: Record<string, string | undefined>; querySelector(q: string): El | null };
    const g = globalThis as unknown as {
      performance: { now(): number }; history: { replaceState(a: unknown, b: string, c: string): void; state: unknown };
      dispatchEvent(e: unknown): void; HashChangeEvent: new (t: string) => unknown; requestAnimationFrame(cb: () => void): void;
      setTimeout(cb: () => void, ms: number): unknown; document: { querySelector(q: string): El | null };
      getComputedStyle(el: El): { width: string; height: string };
    };
    const t0 = g.performance.now();
    g.history.replaceState(g.history.state, '', h);
    g.dispatchEvent(new g.HashChangeEvent('hashchange'));
    const drawn: string[] = [];
    return new Promise<{ ms: number; expected: string; drawn: string[]; tabId?: string }>((resolve) => {
      let done = false;
      let expected = '';
      const check = () => {
        if (done) return;
        const ms = g.performance.now() - t0;
        const el = g.document.querySelector(`[data-testid="${r}"]`);
        const stage = el?.querySelector('[data-testid="browser-stage"]');
        const canvas = el?.querySelector('[data-testid="browser-canvas"]');
        if (stage) {
          // As useSurfaceSize measures it: the content box minus the surface's 1 px border, whole px; then clampViewport at zoom 1.
          const cs = g.getComputedStyle(stage);
          const w = Math.floor(parseFloat(cs.width) - 2);
          const hh = Math.floor(parseFloat(cs.height) - 2);
          const k = Math.max(1, 800 / w);
          expected = `${Math.min(3840, Math.round(w * k))}x${Math.min(2400, Math.max(400, Math.round(hh * k)))}`;
        }
        if (canvas && Number(canvas.dataset.framesDrawn ?? 0) > 0) {
          const got = `${canvas.dataset.viewportWidth}x${canvas.dataset.viewportHeight}`;
          if (drawn[drawn.length - 1] !== got) drawn.push(got);
          if (got === expected) {
            done = true;
            resolve({ ms, expected, drawn, tabId: canvas.dataset.tabId });
            return;
          }
        }
        if (ms > limit) {
          done = true;
          resolve({ ms: -1, expected, drawn, tabId: canvas?.dataset.tabId });
          return;
        }
        g.requestAnimationFrame(check);
        g.setTimeout(check, 8);
      };
      check();
    });
  }, { hash, root, limit: limitMs });
}

test('12c · M1, M2: while Claude works in the page, leaving the Browser tab and coming back 10 times, and handing the page to the dock and back, lays it out at the stage\'s own size within 500 ms every time', async () => {
  test.setTimeout(180_000);
  const { page } = s;
  const follow = tabView(page).getByTestId('browser-follow');
  const chip = page.getByTestId('browser-indicator');
  const browserHash = `#/s/${session.id}/browser`;
  const chatHash = `#/s/${session.id}/chat`;
  await painted(tabView(page));
  await follow.click();
  await expect(follow).toHaveAttribute('aria-pressed', 'true');
  await mux(page, 'conversations.send', session.id, 'Walk the pontoons');
  // Following: the view goes to the tab Claude opened, and Claude is at work there (the chip is live).
  await expect(viewedChip(page)).toContainText('Pontoons', { timeout: 30_000 });
  await expect(chip).toHaveAttribute('data-agent-active', 'true', { timeout: 15_000 });
  const walkTab = (await viewedChip(page).getAttribute('data-tab-id'))!;
  await expect(canvasOf(tabView(page))).toHaveAttribute('data-tab-id', walkTab, { timeout: 15_000 });

  const lines: string[] = [];
  /** `shown`: the page sizes a frame drawn meanwhile may be at (the stage's own, and on a handover the other surface's). */
  const check = async (label: string, r: Arrival, root: Locator, shown: readonly string[] = [r.expected]) => {
    const line = `${label}: ${r.ms < 0 ? 'NOT within 3000' : r.ms.toFixed(0)} ms to ${r.expected}; drawn ${r.drawn.join(' → ') || 'nothing'}`;
    lines.push(line);
    console.log(`[journey 20] ${line}`);
    expect(r.ms, line).toBeGreaterThanOrEqual(0);
    expect(r.ms, line).toBeLessThanOrEqual(500);
    expect(r.tabId, line).toBe(walkTab);
    // Never a picture of the page at any other size — Chrome's own above all (the "screenshot look"): after a return, the first frame
    // drawn is already at the stage's size.
    expect(r.drawn.filter((d) => !shown.includes(d)), line).toEqual([]);
    // It stays there: nothing lands after it (a late clear put the page back at Chrome's own size, drawn scaled down with bands).
    await page.waitForTimeout(300);
    const canvas = canvasOf(root);
    expect(`${await canvas.getAttribute('data-viewport-width')}x${await canvas.getAttribute('data-viewport-height')}`, `${line} (300 ms later)`).toBe(r.expected);
  };

  // M1: leave (the dock is closed, so nothing shows the page) and come back. Away for less than the renderer's 250 ms grace the watch
  // carries on; longer, main lets go (every tab back at Chrome's own size) and the return watches again — attaching every tab while the
  // surface reports its size: the race that left the page at Chrome's own size.
  const away = [700, 120, 350, 1_000, 260, 700, 150, 450, 900, 300];
  for (const [i, ms] of away.entries()) {
    await gotoHash(page, chatHash);
    await expect(tabView(page)).toHaveCount(0);
    await page.waitForTimeout(ms);
    const r = await arrive(page, browserHash, 'browser-tab');
    await check(`return ${i + 1} (away ${ms} ms)`, r, tabView(page));
    // The page itself is laid out at that size, as it says in its title (the chip; titles are polled once a second).
    const [pw, ph] = r.expected.split('x');
    await expect(viewedChip(page)).toContainText(`size:${pw}x${ph}`, { timeout: 5_000 });
  }
  await expect(chip, 'Claude was still at work in the page for all ten returns').toHaveAttribute('data-agent-active', 'true');

  // M2: the dock opened on the Chat tab, then Browser tab ↔ Chat tab: each is a handover between two surfaces of different sizes (the
  // dock lays the page out at the 800 px minimum). Claude works in the viewed tab all along: the new surface's size applies at once, not
  // after the hold that keeps a relayout out of an agent action.
  await gotoHash(page, chatHash);
  await page.getByTestId('browser-dock-collapsed').click();
  const dock = page.getByTestId('browser-dock');
  await expect(dock).toBeVisible();
  await painted(dock);
  await expect(canvasOf(dock)).toHaveAttribute('data-viewport-width', '800', { timeout: 5_000 });
  const dockSize = `${await canvasOf(dock).getAttribute('data-viewport-width')}x${await canvasOf(dock).getAttribute('data-viewport-height')}`;
  let tabSize = '';
  for (let i = 0; i < 3; i++) {
    const toTab = await arrive(page, browserHash, 'browser-tab');
    tabSize = toTab.expected;
    await check(`handover ${i + 1} to the Browser tab`, toTab, tabView(page), [tabSize, dockSize]);
    await check(`handover ${i + 1} to the dock`, await arrive(page, chatHash, 'browser-dock'), dock, [dockSize, tabSize]);
  }
  await expect(chip, 'Claude was still at work in the page for the handovers').toHaveAttribute('data-agent-active', 'true');
  test.info().annotations.push({ type: 'sizes', description: lines.join('; ') });
  await shoot(page, w, '08c-dock-following-claude');

  await dock.getByRole('button', { name: 'Hide browser' }).click();
  await expect(dock).toHaveCount(0);
  await waitIdle(page, 90_000);
  await expect(chip).not.toHaveAttribute('data-agent-active', 'true', { timeout: 10_000 });
  await gotoHash(page, browserHash);
  await painted(tabView(page));
});

test('13 · the dock on the Chat tab: keys typed in its page stay there; Esc in it never interrupts, goes Back or denies a tool', async () => {
  const { page } = s;
  await address(page, `${base}/`);
  await gotoHash(page, `#/s/${session.id}/chat`);
  await page.getByTestId('browser-dock-collapsed').click();
  const dock = page.getByTestId('browser-dock');
  await expect(dock).toBeVisible();
  await painted(dock);
  // The dock is narrower than 800 px: once its size is applied the page lays out at the 800 px minimum and is drawn scaled down.
  await expect(canvasOf(dock)).toHaveAttribute('data-viewport-width', '800', { timeout: 10_000 });
  await pageClick(page, 60, 56, { root: dock });
  await page.keyboard.type('xyz');
  await expect(composer(page)).toHaveValue('');
  await expect(dock.getByTestId('browser-tabs-menu')).toContainText('xyz', { timeout: 15_000 });
  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => (globalThis as unknown as { location: { hash: string } }).location.hash)).toContain(`#/s/${session.id}/chat`);

  w.fx.setScenario(w.defaultProfile, 'permission');
  await sendMessage(page, 'Write the berth report');
  const prompt = page.getByTestId('permission-prompt');
  await expect(prompt).toBeVisible({ timeout: 30_000 });
  await dock.getByTestId('browser-back').focus();
  await page.keyboard.press('Escape');
  await expect(prompt).toBeVisible();   // still pending: the Esc stayed in the browser
  await shoot(page, w, '09-dock-with-permission');
  await prompt.getByRole('button', { name: /^Deny/ }).click();
  await expect(prompt).toHaveCount(0);
  w.fx.setScenario(w.defaultProfile, 'browser');
  await waitIdle(page, 30_000);
});

test('14 · latency: a press shows in the frame quickly (median of nine under 150 ms here; the target is 100)', async () => {
  const { page } = s;
  await gotoHash(page, `#/s/${session.id}/browser`);
  await address(page, `${base}/latency`, /Latency/);
  const times: number[] = [];
  for (let i = 0; i < 9; i++) {
    // From the press on the canvas (the renderer's own handlers, as a click would run them) to the first animation frame whose canvas
    // shows the page's flipped colour: renderer → main → Chrome → screencast → main → renderer → decode → draw.
    const ms = await canvasOf(tabView(page)).evaluate(async (el) => {
      type C = { width: number; height: number; getContext(k: '2d'): { getImageData(x: number, y: number, w: number, h: number): { data: ArrayLike<number> } } | null; getBoundingClientRect(): { left: number; top: number; width: number; height: number }; dispatchEvent(e: unknown): boolean };
      const g = globalThis as unknown as { performance: { now(): number }; requestAnimationFrame(cb: () => void): void; MouseEvent: new (t: string, o: object) => unknown };
      const c = el as unknown as C;
      const px = () => c.getContext('2d')!.getImageData(Math.floor(c.width / 2), Math.floor(c.height / 2), 1, 1).data[0];
      const before = px();
      const r = c.getBoundingClientRect();
      const at = { clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true, button: 0, buttons: 1, detail: 1 };
      const t0 = g.performance.now();
      c.dispatchEvent(new g.MouseEvent('mousedown', at));
      c.dispatchEvent(new g.MouseEvent('mouseup', { ...at, buttons: 0 }));
      return new Promise<number>((resolve) => {
        const tick = () => (px() !== before || g.performance.now() - t0 > 3000 ? resolve(g.performance.now() - t0) : g.requestAnimationFrame(tick));
        g.requestAnimationFrame(tick);
      });
    });
    times.push(ms);
    await page.waitForTimeout(150);
  }
  times.sort((a, b) => a - b);
  const median = times[4]!;
  // Measured through animation frames: a window that is not being painted (occluded, hidden) has none to measure with.
  const visible = await page.evaluate(() => (globalThis as unknown as { document: { visibilityState: string } }).document.visibilityState === 'visible');
  const line = `click → changed frame, ms: ${times.map((t) => t.toFixed(0)).join(', ')} (median ${median.toFixed(0)}, p90 ${times[8]!.toFixed(0)}; window ${visible ? 'visible' : 'hidden'})`;
  test.info().annotations.push({ type: 'latency', description: line });
  console.log(`[journey 20] latency ${line}`);
  if (visible) expect(median).toBeLessThan(150);
});

test('15 · frame rate on an animated page and while scrolling (only asserted while the window is visible)', async () => {
  const { page } = s;
  await address(page, `${base}/anim`, /Anim/);
  const visible = await page.evaluate(() => (globalThis as unknown as { document: { visibilityState: string } }).document.visibilityState === 'visible');
  const canvas = canvasOf(tabView(page));
  const counters = async () => ({
    drawn: Number(await canvas.getAttribute('data-frames-drawn')), seq: Number(await canvas.getAttribute('data-frame-seq')),
    dropped: Number(await canvas.getAttribute('data-frames-dropped') ?? 0), at: Date.now(),
  });
  const rate = (a: Awaited<ReturnType<typeof counters>>, b: Awaited<ReturnType<typeof counters>>) => {
    const secs = (b.at - a.at) / 1000;
    return { drawn: (b.drawn - a.drawn) / secs, sent: (b.seq - a.seq) / secs, dropped: b.dropped - a.dropped };
  };
  const a = await counters();
  await page.waitForTimeout(2000);
  const anim = rate(a, await counters());
  const { width, height } = await canvas.evaluate((el) => ({ width: (el as unknown as { width: number }).width, height: (el as unknown as { height: number }).height }));

  // Scrolling the 3000 px desk page with a stream of small wheel steps (a trackpad's), as fast as they can be sent, for 1.5 s.
  await address(page, `${base}/`);
  const p = await pagePoint(page, 500, 400);
  await page.mouse.move(p.x, p.y);
  const c = await counters();
  while (Date.now() - c.at < 1500) {
    await page.mouse.wheel(0, 12);
    await page.waitForTimeout(16);
  }
  const scroll = rate(c, await counters());
  const line = `animation: ${anim.drawn.toFixed(1)} frames drawn/s, ${anim.sent.toFixed(1)} sent/s by main, ${anim.dropped} dropped, ${width}×${height} px frames; `
    + `scrolling: ${scroll.drawn.toFixed(1)} drawn/s, ${scroll.sent.toFixed(1)} sent/s, ${scroll.dropped} dropped (window ${visible ? 'visible' : 'hidden'})`;
  test.info().annotations.push({ type: 'fps', description: line });
  console.log(`[journey 20] fps ${line}`);
  if (visible) expect(anim.drawn).toBeGreaterThanOrEqual(30);
  await expect(viewedChip(page)).toContainText(/scrolled:\d+/);
});

test('15b · M3: a page whose certificate Chrome does not trust says "Not secure" in the tab and the dock, never the lock; plain http has neither', async () => {
  test.skip(!httpsBase, 'openssl is not available to make the self-signed certificate');
  const { page } = s;
  const bar = (root: Locator) => ({ notSecure: root.getByTestId('browser-address-not-secure'), lock: root.getByTestId('browser-address-lock') });
  await gotoHash(page, `#/s/${session.id}/browser`);
  await address(page, `${httpsBase}/`, /Privacy error|Tempo portal/);
  // Chrome's own interstitial; the address stays the https one that failed (Chrome's error page commits as chrome-error://).
  await expect(bar(tabView(page)).notSecure).toBeVisible({ timeout: 15_000 });
  await expect(bar(tabView(page)).notSecure).toContainText('Not secure');
  await expect(bar(tabView(page)).lock).toHaveCount(0);
  await expect(tabView(page).getByTestId('browser-address')).toHaveValue(`${httpsBase}/`);
  await shoot(page, w, '10-not-secure');
  // The dock says it with the icon (its words stay for a screen reader and the tooltip).
  await gotoHash(page, `#/s/${session.id}/chat`);
  const dock = page.getByTestId('browser-dock');
  if (!(await dock.isVisible())) await page.getByTestId('browser-dock-collapsed').click();
  await expect(bar(dock).notSecure).toBeVisible({ timeout: 15_000 });
  await expect(bar(dock).notSecure).toHaveAttribute('title', 'Not secure');
  await expect(bar(dock).lock).toHaveCount(0);
  await shoot(page, w, '10b-not-secure-dock');
  await gotoHash(page, `#/s/${session.id}/browser`);
  // Plain http: its scheme says it; no lock and no "Not secure" chip.
  await address(page, `${base}/`);
  await expect(bar(tabView(page)).notSecure).toHaveCount(0);
  await expect(bar(tabView(page)).lock).toHaveCount(0);
});

test('15c · M4: a crashed tab says so (tab and dock), leaving it and coming back keeps Chrome up, and Reload brings the page back at the stage\'s size', async () => {
  test.setTimeout(120_000);
  const { page, app } = s;
  const browserHash = `#/s/${session.id}/browser`;
  const chatHash = `#/s/${session.id}/chat`;
  await gotoHash(page, browserHash);
  await address(page, `${base}/lighthouse`, /Lighthouse/);
  const crashedTab = (await viewedChip(page).getAttribute('data-tab-id'))!;
  const profileState = async () => {
    const statuses = await mux<{ profileId: string; state: string; tabs: number }[]>(page, 'browser.statuses');
    return statuses.map((st) => `${st.state}/${st.tabs}`).join(',');
  };
  const before = await profileState();
  expect(before).toMatch(/^running\/\d+$/);

  await crashBrowserTab(app, `${base}/lighthouse`);
  const crashed = tabView(page).getByTestId('browser-crashed');
  await expect(crashed).toBeVisible({ timeout: 15_000 });
  await expect(crashed).toContainText('This page crashed');
  await expect(canvasOf(tabView(page))).toHaveCount(0);   // its last frame must not pass for the page
  await expect(viewedChip(page)).toHaveAttribute('data-tab-id', crashedTab);
  await shoot(page, w, '11-crashed');

  // Leave long enough for main to let go, then come back: watching the crashed tab again must not lay it out (a size set on a crashed tab
  // takes Chrome's whole browser process down, TF 5.14 [E]). The dock, opened on the Chat tab, watches it too.
  await gotoHash(page, chatHash);
  const dock = page.getByTestId('browser-dock');
  if (await dock.isVisible()) await dock.getByRole('button', { name: 'Hide browser' }).click();
  await page.waitForTimeout(800);
  await gotoHash(page, browserHash);
  await expect(crashed).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(1_500);   // the crash it would cause comes within about 0.5 s
  expect(await profileState(), 'the profile\'s Chrome is still running, with every tab').toBe(before);
  await gotoHash(page, chatHash);
  await page.getByTestId('browser-dock-collapsed').click();
  await expect(dock.getByTestId('browser-crashed')).toBeVisible({ timeout: 15_000 });
  await shoot(page, w, '11b-crashed-dock');
  await page.waitForTimeout(1_000);
  expect(await profileState(), 'the profile\'s Chrome is still running after the dock watched the crashed tab').toBe(before);
  await dock.getByRole('button', { name: 'Hide browser' }).click();

  // Reload: the page is back, drawn again, at the stage's own size.
  await gotoHash(page, browserHash);
  await crashed.getByTestId('browser-crashed-reload').click();
  await expect(crashed).toHaveCount(0, { timeout: 20_000 });
  await painted(tabView(page));
  await expect(viewedChip(page)).toContainText('Lighthouse', { timeout: 15_000 });
  const stage = await tabView(page).getByTestId('browser-stage').evaluate((el) => {
    const cs = (globalThis as unknown as { getComputedStyle(e: unknown): { width: string; height: string } }).getComputedStyle(el);
    return { width: Math.floor(parseFloat(cs.width) - 2), height: Math.floor(parseFloat(cs.height) - 2) };
  });
  const canvas = canvasOf(tabView(page));
  await expect.poll(async () => `${await canvas.getAttribute('data-viewport-width')}x${await canvas.getAttribute('data-viewport-height')}`, { timeout: 5_000 })
    .toBe(`${stage.width}x${stage.height}`);
  await shoot(page, w, '11c-after-crash-reload');
  // Frames keep coming after the reload (the screencast does not start again by itself after a crash, TF 5.14 [E]): an animated page
  // opened in that tab streams.
  await address(page, `${base}/anim`, /Anim/);
  const drawn = Number(await canvas.getAttribute('data-frames-drawn'));
  await expect.poll(async () => Number(await canvas.getAttribute('data-frames-drawn')), { timeout: 10_000 }).toBeGreaterThan(drawn + 10);
  expect(await profileState()).toBe(before);
});

test('16 · Settings › Browser › Close: the page is gone and so is the chip\'s badge', async () => {
  const { page } = s;
  await gotoHash(page, '#/settings');
  const row = page.getByTestId('browser-profiles').getByRole('listitem').filter({ hasText: 'Harbor tools' });
  await row.getByRole('button', { name: 'Close' }).click();
  await expect(row).toContainText('Not open', { timeout: 15_000 });
  await gotoHash(page, `#/s/${session.id}/browser`);
  await expect(tabView(page)).toContainText('No page open', { timeout: 15_000 });
  await expect(page.getByTestId('browser-indicator').getByTestId('browser-indicator-tabs')).toHaveCount(0);
});

test('17 · B6: nothing main sent could raise Chrome — no Target.activateTarget or bringToFront, every new tab a background one', async () => {
  const log = await browserCdpLog(s.app);
  const sent = (m: string) => log.methods[m] ?? 0;
  const line = `CDP commands main sent: ${Object.values(log.methods).reduce((a, b) => a + b, 0)} in all; Target.createTarget ${log.createTarget.length} `
    + `(background ${log.createTarget.filter((c) => c.background).length}); Input.dispatchMouseEvent ${sent('Input.dispatchMouseEvent')}; `
    + `Input.dispatchKeyEvent ${sent('Input.dispatchKeyEvent')}; Page.startScreencast ${sent('Page.startScreencast')}; `
    + `Emulation.setDeviceMetricsOverride ${sent('Emulation.setDeviceMetricsOverride')}; clearDeviceMetricsOverride ${sent('Emulation.clearDeviceMetricsOverride')}; `
    + `activations ${JSON.stringify(log.activations)}`;
  test.info().annotations.push({ type: 'cdp', description: line });
  console.log(`[journey 20] ${line}`);
  // The recorder really saw the in-app browser's traffic (else the checks below would pass for nothing).
  expect(sent('Input.dispatchMouseEvent')).toBeGreaterThan(0);
  expect(sent('Page.startScreencast')).toBeGreaterThan(0);
  expect(log.createTarget.length).toBeGreaterThanOrEqual(5);   // the owner's tabs (B7, ⌘T, +) and the agent's (open_tab ×3)
  expect(log.activations).toEqual([]);
  expect(sent('Target.activateTarget')).toBe(0);
  expect(sent('Page.bringToFront')).toBe(0);
  expect(log.createTarget.every((c) => c.background)).toBe(true);
  // The tabs' layout size was set while watched and cleared again (TF 5.14: a detach alone leaves it behind).
  expect(sent('Emulation.setDeviceMetricsOverride')).toBeGreaterThan(0);
  expect(sent('Emulation.clearDeviceMetricsOverride')).toBeGreaterThan(0);
});
