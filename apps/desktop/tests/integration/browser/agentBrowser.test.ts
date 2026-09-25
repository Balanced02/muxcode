// The agent browser against the installed Google Chrome (ARCHITECTURE §5.19, TF 5.14), headless, on a throwaway profile folder and a local
// page. Covers: launching over the pipe with MuxCode's flags, a session's own tabs (a popup joins them, another session doesn't see them), the
// AI snapshot's refs driving click / type / select_option, screenshots, console, dialogs, URL checks, per-site names, and stopping; then the
// guards: page tools only on a web page, uploads only from the session's folders, dialogs that open while a page loads or that navigation
// closed, host:port URLs, a new tab a click opens, the console of the current document only, and evaluate calling a function. Skipped when
// Chrome isn't installed. Nothing here touches a Claude profile or the user's Chrome profiles.
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { BrowserFrame, BrowserView, ChromeInstall } from '@shared/browser';
import { AgentBrowser } from '../../../src/main/browser/AgentBrowser';
import { BrowserProfiles, type BrowserProfilesFile } from '../../../src/main/browser/BrowserProfiles';
import { BROWSER_TOOLS, browserToolSite, runBrowserTool, type BrowserToolContext } from '../../../src/main/browser/browserTools';
import { findChrome } from '../../../src/main/browser/chrome';
import { JsonStore } from '../../../src/main/store/jsonStore';
import { makeTempDir } from '../../fixtures/home.mjs';

let chrome: ChromeInstall = { found: false };
let root: string;
let server: http.Server;
let base = '';
let browser: AgentBrowser | undefined;
let profiles: BrowserProfiles;

const PAGE = `<!doctype html><html><head><title>Berth desk</title></head><body>
<h1>Berth desk</h1>
<label>Boat name <input id="name" name="name"></label>
<button onclick="document.getElementById('out').textContent = 'Booked ' + document.getElementById('name').value">Book berth</button>
<p id="out"></p>
<label>Size <select id="size"><option value="s">Small</option><option value="l">Large</option></select></label>
<button onclick="document.getElementById('picked').textContent = document.getElementById('size').value">Show size</button>
<p id="picked"></p>
<a href="/moorings" target="_blank">Open moorings</a>
<button onclick="document.getElementById('answer').textContent = confirm('Release the berth?') ? 'released' : 'kept'">Release</button>
<p id="answer"></p>
<script>console.log('desk ready'); console.error('tide feed offline');</script>
</body></html>`;

beforeAll(async () => {
  chrome = await findChrome({ home: os.homedir() });
  root = makeTempDir('muxcode-agent-browser-');
  server = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/moorings') res.end('<!doctype html><title>Moorings</title><h1>Moorings</h1>');
    else if (req.url === '/tide-alert') res.end("<!doctype html><title>Tide alert</title><h1>Tide alert</h1><script>alert('The tide is turning')</script>");
    else if (req.url === '/manifest') res.end('<!doctype html><title>Manifest</title><input type="file" id="f" aria-label="Crew manifest">');
    else if (req.url === '/harbor-map') res.end('<!doctype html><title>Harbor map</title><a href="/slow-chart" target="_blank">Open the chart</a>');
    else if (req.url === '/slow-chart') setTimeout(() => res.end('<!doctype html><title>Chart</title><h1>Chart</h1>'), 1_500);
    else res.end(PAGE);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  profiles = new BrowserProfiles({
    store: new JsonStore<BrowserProfilesFile>({ path: path.join(root, 'browser-profiles.json'), defaults: () => ({ version: 1, profiles: [] }), debounceMs: 5 }),
    root: path.join(root, 'browser-profiles'), home: root,
  });
  await profiles.load();
}, 30_000);

afterAll(async () => {
  await browser?.dispose();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  fs.rmSync(root, { recursive: true, force: true });
}, 60_000);

const textOf = (r: { content: { type: string; text?: string }[] }) => r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
const refFor = (snapshot: string, pattern: RegExp): string => {
  const line = snapshot.split('\n').find((l) => pattern.test(l));
  const ref = line && /\[ref=([^\]]+)\]/.exec(line)?.[1];
  if (!ref) throw new Error(`no ref for ${pattern} in:\n${snapshot}`);
  return ref;
};

describe.skipIf(process.env.MUXCODE_SKIP_CHROME === '1')('agent browser on the installed Chrome (headless)', () => {
  it("drives a session's own tabs through snapshot refs; another session sees none of them; stop closes Chrome", async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    const profile = await profiles.create({ name: 'Harbor tools', showWindow: false });
    const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === 'string' && !/^(CLAUDE|ANTHROPIC)/.test(e[0])));
    browser = new AgentBrowser({ profiles, chrome: async () => chrome, env: () => env, mockKeychain: true });
    const statuses: string[] = [];
    browser.on('status', (s: { state: string }) => statuses.push(s.state));
    const session = browser.session('conv-berths', profile.id);
    const run = (tool: string, args: Record<string, unknown> = {}) => runBrowserTool(session, tool, args);

    expect(textOf(await run('tabs'))).toBe('No tabs are open. Use navigate or open_tab to open a page.');
    expect(browserToolSite('navigate', { url: `${base}/` }, session)).toBe('127.0.0.1');
    const opened = await run('navigate', { url: `${base}/` });
    expect(opened.isError).toBeUndefined();
    expect(textOf(opened)).toBe(`Page: Berth desk — ${base}/`);
    expect(statuses).toContain('starting');
    expect(browser.status(profile.id)).toMatchObject({ state: 'running', tabs: 1 });
    expect(session.currentSite()).toBe('127.0.0.1');
    expect(fs.existsSync(path.join(profiles.dirFor(profile.id), 'Default'))).toBe(true);   // Chrome made the profile folder its own

    const snap = textOf(await run('snapshot'));
    expect(snap).toContain('heading "Berth desk"');
    await run('type', { ref: refFor(snap, /textbox "Boat name"/), text: 'Kestrel', element: 'Boat name' });
    expect(textOf(await run('click', { ref: refFor(snap, /button "Book berth"/), element: 'Book berth' }))).toMatch(/^Clicked Book berth \(e\d+\)\.\nPage: Berth desk/);
    expect(textOf(await run('wait_for', { text: 'Booked Kestrel' }))).toContain('“Booked Kestrel” is on the page.');
    expect(textOf(await run('select_option', { ref: refFor(snap, /combobox "Size"/), values: ['Large'] }))).toMatch(/^Selected l in/);
    await run('click', { ref: refFor(snap, /button "Show size"/) });
    expect(textOf(await run('evaluate', { expression: 'document.getElementById("picked").textContent' }))).toMatch(/^"l"/);

    const shot = await run('screenshot');
    expect(shot.content[1]).toMatchObject({ type: 'image', mimeType: 'image/jpeg' });
    expect(Buffer.from((shot.content[1] as { data: string }).data, 'base64').subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    expect(textOf(await run('console', { onlyErrors: true }))).toMatch(/^\[error\] tide feed offline/);

    // A confirm dialog waits for handle_dialog.
    const release = run('click', { ref: refFor(snap, /button "Release"/) });
    expect(textOf(await release)).toContain('A confirm dialog is open: “Release the berth?”');
    expect(textOf(await run('handle_dialog', { accept: true }))).toMatch(/^Accepted the dialog\./);
    expect(textOf(await run('evaluate', { expression: 'document.getElementById("answer").textContent' }))).toMatch(/^"released"/);

    // A link opening a new tab: the popup joins the session and becomes current.
    await run('click', { ref: refFor(snap, /link "Open moorings"/) });
    await expect.poll(async () => textOf(await run('tabs'))).toMatch(/^ {2}0: Berth desk — .+\n\* 1: Moorings — .+\/moorings$/);

    // Another conversation on the same profile starts with no tabs, and its own tab stays out of the first session's list.
    const other = browser.session('conv-moorings', profile.id);
    expect(textOf(await runBrowserTool(other, 'tabs'))).toBe('No tabs are open. Use navigate or open_tab to open a page.');
    await runBrowserTool(other, 'open_tab', { url: `${base}/moorings` });
    expect((await session.tabs()).length).toBe(2);
    expect(browser.status(profile.id).tabs).toBe(3);

    // URL and ref checks are errors the model reads.
    expect(await run('navigate', { url: 'file:///etc/hosts' })).toMatchObject({ isError: true, content: [{ text: 'Only web pages (http and https) can be opened: file:///etc/hosts' }] });
    expect(() => browserToolSite('navigate', { url: 'javascript:alert(1)' }, session)).toThrow(/Only web pages/);
    expect(await run('click', { ref: 'e99999' })).toMatchObject({ isError: true });
    expect((await run('click', { ref: '"; drop' })).content[0]).toMatchObject({ text: 'A ref from the latest snapshot is required (e.g. "e12").' });

    await browser.releaseConversation('conv-moorings');
    expect(browser.status(profile.id).tabs).toBe(2);
    await run('close_tab');
    expect(textOf(await run('tabs'))).toMatch(/^\* 0: Berth desk/);

    await browser.stop(profile.id);
    expect(browser.status(profile.id)).toEqual({ profileId: profile.id, state: 'stopped', tabs: 0 });
    expect(textOf(await run('tabs'))).toBe('No tabs are open. Use navigate or open_tab to open a page.');
    expect(BROWSER_TOOLS.map((t) => t.name)).toEqual([
      'tabs', 'navigate', 'open_tab', 'select_tab', 'close_tab', 'snapshot', 'click', 'type', 'press_key', 'select_option', 'hover', 'scroll',
      'screenshot', 'wait_for', 'evaluate', 'console', 'upload_file', 'handle_dialog',
    ]);
  }, 120_000);
  it('refuses page tools without a web page, uploads outside the session folders, and handles dialogs, new tabs, host:port URLs, the console and evaluate', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    const profile = await profiles.create({ name: 'Tempo tools', showWindow: false });
    const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === 'string' && !/^(CLAUDE|ANTHROPIC)/.test(e[0])));
    const guarded = new AgentBrowser({ profiles, chrome: async () => chrome, env: () => env, mockKeychain: true });
    const OPEN_A_WEB_PAGE = 'Open a web page first with navigate or open_tab (with a url).';
    try {
      const session = guarded.session('conv-tempo', profile.id);
      const run = (tool: string, args: Record<string, unknown> = {}, toolCtx: BrowserToolContext = {}) => runBrowserTool(session, tool, args, toolCtx);

      // Page tools never open a tab: with none, nothing starts.
      expect(await run('snapshot')).toEqual({ content: [{ type: 'text', text: OPEN_A_WEB_PAGE }], isError: true });
      expect(await run('evaluate', { expression: '1' })).toMatchObject({ isError: true, content: [{ text: OPEN_A_WEB_PAGE }] });
      expect(guarded.status(profile.id)).toMatchObject({ state: 'stopped', tabs: 0 });

      // A blank tab has no site to approve, and page tools refuse it: its content stays untouched.
      expect(textOf(await run('open_tab'))).toBe('Page: about:blank');
      expect(browserToolSite('evaluate', { expression: '1' }, session)).toBeUndefined();
      for (const [tool, args] of [
        ['evaluate', { expression: "document.body.innerHTML = '<iframe src=\"https://mail.example.com/\"></iframe>'" }], ['snapshot', {}],
        ['click', { ref: 'e2' }], ['screenshot', {}], ['console', {}], ['upload_file', { ref: 'e2', paths: [path.join(root, 'x')] }],
        ['handle_dialog', { accept: true }], ['navigate', { action: 'reload' }], ['wait_for', { seconds: 1 }],
      ] as const) {
        expect(await run(tool, args), tool).toMatchObject({ isError: true, content: [{ text: OPEN_A_WEB_PAGE }] });
      }
      expect(await session.currentPage()!.evaluate('document.body.innerHTML')).toBe('');

      // A host and port without a scheme is a URL (loopback gets http://); other schemes stay refused.
      expect(browserToolSite('navigate', { url: 'localhost:3000' }, session)).toBe('localhost');
      expect(() => browserToolSite('navigate', { url: 'mailto:alex@example.com' }, session)).toThrow(/Only web pages/);
      const port = new URL(base).port;
      expect(textOf(await run('navigate', { url: `localhost:${port}/moorings` }))).toBe(`Page: Moorings — http://localhost:${port}/moorings`);

      // A page that alerts while it loads: navigate returns at once with the dialog, and page calls say so rather than time out.
      let started = Date.now();
      expect(textOf(await run('navigate', { url: `${base}/tide-alert` }))).toBe(`Page: ${base}/tide-alert\nA alert dialog is open: “The tide is turning”. Answer it with handle_dialog.`);
      expect(Date.now() - started).toBeLessThan(10_000);
      started = Date.now();
      const waiting = await run('snapshot');
      expect(waiting.isError).toBeUndefined();
      expect(textOf(waiting)).toMatch(/^Not done: answer the page's dialog first\.\nPage: .*\nA alert dialog is open: “The tide is turning”/);
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(textOf(await run('handle_dialog', { accept: true }))).toMatch(/^Accepted the dialog\./);
      expect(textOf(await run('snapshot'))).toContain('heading "Tide alert"');

      // The same in a new tab.
      started = Date.now();
      expect(textOf(await run('open_tab', { url: `${base}/tide-alert` }))).toContain('A alert dialog is open: “The tide is turning”');
      expect(Date.now() - started).toBeLessThan(10_000);
      await run('handle_dialog', { accept: true });
      // A dialog Chrome already closed (here through a second DevTools session, as a user answering it in the window would): handle_dialog
      // says so rather than failing.
      const cdp = await session.currentPage()!.context().newCDPSession(session.currentPage()!);
      await cdp.send('Page.enable');
      expect(textOf(await run('navigate', { action: 'reload' }))).toContain('A alert dialog is open: “The tide is turning”');
      await cdp.send('Page.handleJavaScriptDialog', { accept: true });
      await cdp.detach();
      expect(textOf(await run('handle_dialog', { accept: false }))).toMatch(/^The dialog was already closed\.\nPage: Tide alert/);
      await run('close_tab');

      // A dialog the page's navigation closed is gone from results, and handle_dialog knows there is none.
      await run('navigate', { url: `${base}/` });
      const desk = textOf(await run('snapshot'));
      expect(textOf(await run('click', { ref: refFor(desk, /button "Release"/) }))).toContain('A confirm dialog is open: “Release the berth?”');
      expect(textOf(await run('navigate', { url: `${base}/moorings` }))).toBe(`Page: Moorings — ${base}/moorings`);
      expect(await run('handle_dialog', { accept: true })).toMatchObject({ isError: true, content: [{ text: 'No dialog is open in the current tab.' }] });

      // The console is the current document's: a new page starts over, a #hash change keeps it.
      await run('navigate', { url: `${base}/` });
      expect(textOf(await run('console', { onlyErrors: true }))).toMatch(/^\[error\] tide feed offline/);
      await run('navigate', { url: `${base}/#berths` });
      expect(textOf(await run('console', { onlyErrors: true }))).toMatch(/^\[error\] tide feed offline/);
      expect(textOf(await run('navigate', { url: `${base}/moorings` }))).toBe(`Page: Moorings — ${base}/moorings`);
      expect(textOf(await run('console'))).toBe(`No console messages.\nPage: Moorings — ${base}/moorings`);

      // evaluate calls a function it is given, and still takes an expression or statements.
      await run('navigate', { url: `${base}/` });
      expect(textOf(await run('evaluate', { expression: '() => document.title' }))).toBe(`"Berth desk"\nPage: Berth desk — ${base}/`);
      expect(textOf(await run('evaluate', { expression: 'async () => { await new Promise((r) => setTimeout(r, 10)); return 6 * 7; }' }))).toMatch(/^42\n/);
      expect(textOf(await run('evaluate', { expression: 'const berths = [1, 2, 3]; berths.length' }))).toMatch(/^3\n/);

      // A click that opens a tab reports that tab, which is now current; a slow one is waited for.
      const snap = textOf(await run('snapshot'));
      expect(textOf(await run('click', { ref: refFor(snap, /link "Open moorings"/) }))).toMatch(/^Clicked \w+\.\nOpened a new tab \(now the current tab\)\.\nPage: Moorings — .+\/moorings$/);
      expect(textOf(await run('tabs'))).toMatch(/\n\* \d+: Moorings — .+\/moorings$/);
      await run('navigate', { url: `${base}/harbor-map` });
      const map = textOf(await run('snapshot'));
      expect(textOf(await run('click', { ref: refFor(map, /link "Open the chart"/), element: 'Open the chart' }))).toMatch(/^Clicked Open the chart \(\w+\)\.\nOpened a new tab \(now the current tab\)\.\nPage: Chart — .+\/slow-chart$/);

      // Uploads: absolute paths of regular files inside the session's folders, symlinks resolved.
      const project = path.join(root, 'tempo');
      fs.mkdirSync(path.join(project, 'docs'), { recursive: true });
      fs.writeFileSync(path.join(project, 'crew.txt'), 'Kestrel crew\n');
      fs.writeFileSync(path.join(root, 'secret.txt'), 'not for the page\n');
      fs.symlinkSync(path.join(root, 'secret.txt'), path.join(project, 'escape.txt'));
      fs.symlinkSync(project, path.join(root, 'tempo-link'));
      await run('navigate', { url: `${base}/manifest` });
      const input = refFor(textOf(await run('snapshot')), /button "Crew manifest"/);
      const roots = { uploadRoots: [project] };
      const outside = (p: string) => `${p} is outside the session's project folder. Files to upload must be inside it: ask the user to copy the file there.`;
      const upload = (paths: string[], toolCtx: BrowserToolContext = roots) => run('upload_file', { ref: input, paths }, toolCtx);
      expect(await upload([path.join(root, 'secret.txt')])).toMatchObject({ isError: true, content: [{ text: outside(path.join(root, 'secret.txt')) }] });
      expect(await upload([path.join(project, 'escape.txt')])).toMatchObject({ isError: true, content: [{ text: outside(path.join(project, 'escape.txt')) }] });
      expect(await upload([`${project}/../secret.txt`])).toMatchObject({ isError: true, content: [{ text: outside(`${project}/../secret.txt`) }] });
      expect(await upload([path.join(project, 'docs')])).toMatchObject({ isError: true, content: [{ text: `Not a file: ${path.join(project, 'docs')}` }] });
      expect(await upload(['tempo/crew.txt'])).toMatchObject({ isError: true, content: [{ text: 'Not an absolute path: tempo/crew.txt' }] });
      expect(await upload([path.join(project, 'crew.txt')], {})).toMatchObject({ isError: true, content: [{ text: outside(path.join(project, 'crew.txt')) }] });
      expect(await upload([path.join(project, 'crew.txt'), path.join(root, 'secret.txt')])).toMatchObject({ isError: true });
      // A link to another file inside the project: the card would name the link, so the page must not get what it points at.
      fs.symlinkSync(path.join(project, 'crew.txt'), path.join(project, 'roster.txt'));
      expect(await upload([path.join(project, 'roster.txt')])).toMatchObject({
        isError: true, content: [{ text: `${path.join(project, 'roster.txt')} is a link to another file (crew.txt). Give that file's own path.` }],
      });
      // Paths the permission card could not name one by one are refused before anything is read.
      expect(await upload([path.join(project, 'crew.txt'), [path.join(project, 'secret.txt')] as unknown as string])).toMatchObject({
        isError: true, content: [{ text: 'upload_file needs paths: a list of absolute file paths, one per file.' }],
      });
      expect(await upload([])).toMatchObject({ isError: true, content: [{ text: 'upload_file needs paths: a list of absolute file paths, one per file.' }] });
      const files = () => session.currentPage()!.evaluate("[...document.getElementById('f').files].map((f) => f.name)");
      expect(await files()).toEqual([]);
      expect(textOf(await upload([path.join(project, 'crew.txt')]))).toMatch(/^Chose crew\.txt in \w+\.\nPage: Manifest/);
      expect(await files()).toEqual(['crew.txt']);
      // A root given through a symlink works too.
      expect(textOf(await upload([path.join(root, 'tempo-link', 'crew.txt')], { uploadRoots: [path.join(root, 'tempo-link')] }))).toMatch(/^Chose crew\.txt/);
    } finally {
      await guarded.dispose();
    }
  }, 120_000);

  it('shows the session\'s page in the Browser panel: real frames, following the agent\'s tab, stopping on unwatch (§5.19a)', async (ctx) => {
    if (!chrome.found || chrome.tooOld) ctx.skip();
    const profile = await profiles.create({ name: 'Mirror tools', showWindow: false });
    const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => typeof e[1] === 'string' && !/^(CLAUDE|ANTHROPIC)/.test(e[0])));
    const mirrored = new AgentBrowser({ profiles, chrome: async () => chrome, env: () => env, mockKeychain: true, profileFor: () => profile.id });
    try {
      const frames: BrowserFrame[] = [];
      const views: BrowserView[] = [];
      mirrored.on('frame', (f: BrowserFrame) => frames.push(f));
      mirrored.on('view', (v: BrowserView) => views.push(v));
      const session = mirrored.session('conv-mirror', profile.id);
      const run = (tool: string, args: Record<string, unknown> = {}) => runBrowserTool(session, tool, args);
      const urlOf = (v: BrowserView | undefined) => v?.tabs.find((t) => t.id === v.viewedTabId)?.url;

      // Nothing to show before the session has a page: the panel says so rather than waiting on a frame that never comes.
      expect(await mirrored.watch('conv-mirror')).toMatchObject({ conversationId: 'conv-mirror', profileId: profile.id, streaming: false, tabs: [], follow: true });

      await run('navigate', { url: `${base}/` });
      await vi.waitFor(() => expect(frames.length).toBeGreaterThan(0), { timeout: 15_000 });
      const first = frames[0]!;
      expect(first.conversationId).toBe('conv-mirror');
      expect(Buffer.from(first.data).subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
      expect(first.width).toBeGreaterThan(0);
      expect(first.viewportWidth).toBe(1280);   // nobody sized it: Chrome's own viewport
      await vi.waitFor(() => expect(views.at(-1)).toMatchObject({ streaming: true, agentTabId: first.tabId, viewedTabId: first.tabId }), { timeout: 15_000 });
      await vi.waitFor(() => expect(urlOf(views.at(-1))).toBe(`${base}/`), { timeout: 15_000 });

      // The view follows whatever tab the agent works in, without anyone telling it to.
      await run('open_tab', { url: `${base}/moorings` });
      await vi.waitFor(() => expect(views.at(-1)!.tabs).toHaveLength(2), { timeout: 15_000 });
      await vi.waitFor(() => expect(urlOf(views.at(-1))).toBe(`${base}/moorings`), { timeout: 15_000 });

      // Unwatching really stops the screencast: a closed panel costs nothing on the Chrome side either.
      await mirrored.unwatch('conv-mirror');
      const settled = frames.length;
      await run('navigate', { url: `${base}/`, action: 'reload' });
      await new Promise((resolve) => setTimeout(resolve, 600));
      expect(frames.length).toBe(settled);

      // ...and watching again works: moving the view between the Browser tab and the right-panel dock does exactly this.
      expect(await mirrored.watch('conv-mirror')).toMatchObject({ follow: true });
      await vi.waitFor(() => expect(frames.length).toBeGreaterThan(settled), { timeout: 15_000 });
      expect(frames.at(-1)!.seq).toBeGreaterThan(frames[settled - 1]!.seq);   // seq never resets
    } finally {
      await mirrored.dispose();
    }
  }, 120_000);
});
