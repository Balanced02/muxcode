// E2E smoke: launches the built app (out/) on the REAL backend (src/main/services.ts behind IPC) with a temp HOME holding a default
// profile and one shell-alias profile (tests/fixtures/home.mjs), a temp userData dir, the fake CLI and a file keychain
// (ARCHITECTURE §0 rule 8, §5.10). `npm run test:e2e` builds first (pretest:e2e). No mock: first launch shows onboarding with the
// two detected accounts, and importing them writes accounts.json through the services.
import { _electron as electron, expect, test } from '@playwright/test';
import type { ElectronApplication, Page } from '@playwright/test';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { IPC_CHANNELS } from '@shared/ipc';
import { DOCK_STUB, mainPage } from './support/harness';

// tests/fixtures/home.mjs is ESM: Playwright's CommonJS test loader can only reach it through a dynamic import.
type HomeFixtures = typeof import('../fixtures/home.mjs');
let fx: HomeFixtures;

const root = path.resolve(__dirname, '../..');
const mainEntry = path.join(root, 'out/main/index.js');

let app: ElectronApplication;
let page: Page;
let tmp: string;
let home: string;
let userData: string;
let logFile: string;
let fakeBin: string;

/** process.env minus anything that could select or talk to a real Claude or Grok profile, or switch MuxCode into another mode. */
function scrubbedEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (/^(CLAUDE|ANTHROPIC_|GROK_|XAI_|GROVE_|COPILOT_|MUXCODE_|FAKE_CLAUDE_|FAKE_GROK_|FAKE_COPILOT_|GIT_)/.test(k)) continue;
    if (['AI_AGENT', 'NODE_OPTIONS', 'DEBUG', 'CODEX_HOME', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'XDG_CONFIG_HOME'].includes(k)) continue;
    env[k] = v;
  }
  return env;
}

test.beforeAll(async () => {
  expect(existsSync(mainEntry), 'run `npm run build` first').toBe(true);
  fx = await import('../fixtures/home.mjs');
  const { addProfile, aliasLine, FAKE_CLAUDE_BIN, makeTempDir, writeDefaultProfile, writeRcFile } = fx;
  tmp = makeTempDir('muxcode-e2e-');
  // The fake CLI runs from the temp dir, so screenshots never show this machine's checkout path (ARCHITECTURE §0 rule 9).
  fakeBin = path.join(tmp, 'bin', 'fake-claude.mjs');
  mkdirSync(path.dirname(fakeBin), { recursive: true });
  for (const f of ['fake-claude.mjs', 'fake-claude-interactive.mjs']) copyFileSync(path.join(path.dirname(FAKE_CLAUDE_BIN), f), path.join(path.dirname(fakeBin), f));
  chmodSync(fakeBin, 0o755);
  home = path.join(tmp, 'home');
  userData = path.join(tmp, 'userData');
  mkdirSync(home, { recursive: true });
  mkdirSync(userData, { recursive: true });
  logFile = path.join(tmp, 'fake-claude.log');

  writeDefaultProfile(home, { account: { email: 'alex@example.com', orgType: 'claude_max' } });
  addProfile(home, 'work', { account: { email: 'alex@acme.example', orgType: 'claude_team', orgName: 'Acme Ltd' } });
  writeRcFile(home, '.zshrc', ['# e2e rc', aliasLine('claude-work', '~/.claude-work')]);
  const keychainFile = path.join(tmp, 'keychain.json');
  writeFileSync(keychainFile, JSON.stringify({ items: [] }));
  const gitconfig = path.join(tmp, 'gitconfig');
  writeFileSync(gitconfig, '[user]\n\tname = Alex\n\temail = alex@example.com\n');

  app = await electron.launch({
    args: ['-r', DOCK_STUB, mainEntry],   // the Dock's menu, badge and bounce are the test's (harness.ts)
    cwd: root,
    env: {
      ...scrubbedEnv(),
      MUXCODE_HOME: home,
      MUXCODE_USER_DATA: userData,
      MUXCODE_CLAUDE_BIN: fakeBin,
      MUXCODE_KEYCHAIN_FILE: keychainFile,
      MUXCODE_MDNS: 'off',   // remote control's DNS-SD announcement: a test run never announces anything on the network it runs on
      FAKE_CLAUDE_LOG: logFile,
      GIT_CONFIG_GLOBAL: gitconfig,
      GIT_CONFIG_NOSYSTEM: '1',
    },
  });
  page = await mainPage(app);
});

let closed = false;

test.afterAll(async () => {
  if (!closed) await app?.close();
  if (tmp) rmSync(tmp, { recursive: true, force: true });
});

test('window opens with the MuxCode title, the title bar, the size limits and the application menu', async () => {
  await expect(page).toHaveTitle(/MuxCode/);
  await expect(page.getByRole('banner')).toBeVisible();

  const win = await app.evaluate(({ app: electronApp, BrowserWindow, Menu }) => {
    const w = BrowserWindow.getAllWindows()[0]!;
    const menu = Menu.getApplicationMenu();
    return {
      name: electronApp.getName(),
      userData: electronApp.getPath('userData'),
      minSize: w.getMinimumSize(),
      visible: w.isVisible(),
      menus: menu?.items.map((i) => i.label) ?? [],
      edit: menu?.items.find((i) => i.label === 'Edit')?.submenu?.items.map((i) => String(i.role ?? '').toLowerCase()).filter(Boolean) ?? [],
    };
  });
  expect(win.name).toBe('MuxCode');
  expect(win.userData).toBe(userData);
  expect(win.minSize).toEqual([1002, 640]);
  expect(win.visible).toBe(true);
  expect(win.menus.slice(0, 5)).toEqual(['MuxCode', 'File', 'Edit', 'View', 'Session']);
  expect(win.edit).toEqual(expect.arrayContaining(['undo', 'redo', 'cut', 'copy', 'paste', 'selectall']));
});

test('preload exposes window.mux with every IPC group', async () => {
  const shape = await page.evaluate(() => {
    // Runs in the renderer; globalThis is window there (the node tsconfig has no DOM lib).
    const mux = (globalThis as unknown as { mux?: Record<string, unknown> }).mux;
    if (!mux) return null;
    return Object.fromEntries(
      Object.entries(mux).map(([k, v]) => [k, typeof v === 'function' ? 'function' : Object.keys(v as object).sort()]),
    );
  });
  expect(shape).not.toBeNull();
  expect(Object.keys(shape!).sort()).toEqual(
    ['accounts', 'activity', 'app', 'browser', 'computer', 'conversations', 'files', 'git', 'onEvent', 'pathForFile', 'projects', 'prompts', 'remote', 'routines', 'setup', 'storage', 'terminal', 'usage', 'windows']);
  expect(shape!.onEvent).toBe('function');
  expect(shape!.pathForFile).toBe('function');
  // Every MuxApi method (IPC_CHANNELS) and nothing else is exposed by the preload (besides the preload-local members).
  const exposed = Object.entries(shape!)
    .filter(([k]) => k !== 'onEvent' && k !== 'pathForFile')
    .flatMap(([group, methods]) => (methods as string[]).map((m) => `${group}:${m}`))
    .sort();
  expect(exposed).toEqual([...IPC_CHANNELS].sort());
});

test('the real backend answers: app.getInfo reports the temp HOME, the fake CLI and first-run settings', async () => {
  const info = await page.evaluate(() => (globalThis as unknown as { mux: { app: { getInfo(): Promise<unknown> } } }).mux.app.getInfo());
  expect(info).toMatchObject({
    name: 'MuxCode', home, userDataDir: userData,
    binary: { path: fakeBin, source: 'env', version: '2.1.322' },
    settings: { onboardingComplete: false },
    git: { installed: true, userName: 'Alex' },
  });
});

test('first launch shows onboarding with the two detected accounts; importing them uses the services', async () => {
  const onboarding = page.getByTestId('onboarding');
  await expect(onboarding).toBeVisible();
  await expect(onboarding).toContainText("Let's set up MuxCode");
  await expect(onboarding).toContainText('alex@example.com', { timeout: 20_000 });
  await expect(onboarding).toContainText('alex@acme.example');
  await page.screenshot({ path: path.join(root, 'test-results/smoke-onboarding.png') });

  const continueButton = page.getByRole('button', { name: /^Continue/ });
  await expect(continueButton).toBeEnabled({ timeout: 10_000 });
  await continueButton.click();
  await expect(page.getByText('2 accounts detected')).toBeVisible();
  const cards = page.getByTestId('import-card');
  await expect(cards).toHaveCount(2);
  await expect(cards.nth(0)).toContainText('alex@example.com');
  await expect(cards.nth(1)).toContainText('alex@acme.example');

  await page.getByRole('button', { name: /^Use these accounts/ }).click();
  await expect.poll(() => {
    const file = path.join(userData, 'accounts.json');
    if (!existsSync(file)) return [];
    return (JSON.parse(readFileSync(file, 'utf8')) as { accounts: { alias: string }[] }).accounts.map((a) => a.alias).sort();
  }, { timeout: 15_000 }).toEqual(['claude', 'claude-work']);
  await page.screenshot({ path: path.join(root, 'test-results/smoke.png') });

  // Every CLI run went through buildChildEnv: no inherited CLAUDE*/ANTHROPIC_* keys, the SDK entrypoint, the temp HOME only.
  const runs = fx.readInvocationLog(logFile);
  expect(runs.length).toBeGreaterThan(0);
  expect(runs.every((r) => r.leakedKeys.length === 0 && r.hasHome)).toBe(true);
  expect(new Set(runs.filter((r) => r.argv.includes('auth')).map((r) => r.CLAUDE_CONFIG_DIR))).toEqual(new Set([null, path.join(home, '.claude-work')]));
});

test('Finish setup routes home; the native menu opens the palette exactly once', async () => {
  await page.getByRole('button', { name: /^Finish setup/ }).click();
  await expect(page.getByTestId('onboarding')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  // ⌘K is a menu accelerator. The renderer registry lets the combo through to the native menu (Electron hands unhandled key events
  // with a native NSEvent to NSMenu; keys injected over CDP carry none, so here nothing opens), and the menu item itself opens the
  // palette exactly once through a `menu` event.
  await page.keyboard.press('Meta+K');
  await page.waitForTimeout(300);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await app.evaluate(({ Menu }) => {
    const view = Menu.getApplicationMenu()!.items.find((i) => i.label === 'View')!;
    view.submenu!.items.find((i) => i.label === 'Command Palette…')!.click();
  });
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.waitForTimeout(300);
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('the built page has the strict CSP (connect-src self) and renderer permission requests are denied', async () => {
  const content = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(content).toContain("connect-src 'self';");
  expect(content).not.toContain('localhost');
  expect(/script-src ([^;]*)/.exec(content ?? '')?.[1]).toBe("'self' 'wasm-unsafe-eval'");
  const notifications = await page.evaluate(() => (globalThis as unknown as { Notification: { requestPermission(): Promise<string> } }).Notification.requestPermission());
  expect(notifications).toBe('denied');
});

test('a navigation the window cancels (a file dropped outside a drop zone) keeps the page, its terminals and native menu actions', async () => {
  type Mux = {
    projects: { add(p: string): Promise<{ id: string }> };
    accounts: { list(): Promise<{ id: string; configDir: string | null }[]> };
    conversations: { create(projectId: string, o: { accountId: string }): Promise<{ id: string }> };
    terminal: { open(id: string, o: { cols: number; rows: number; kind: 'shell' }): Promise<{ terminalId: string }>; write(id: string, d: string): Promise<void>; close(id: string): Promise<void> };
    onEvent(cb: (e: { type: string; terminalId?: string; data?: string }) => void): () => void;
  };
  const folder = path.join(home, 'Projects', 'harbor');
  mkdirSync(folder, { recursive: true });
  const terminalId = await page.evaluate(async (dir) => {
    const g = globalThis as unknown as { mux: Mux; e2eTerminal: { data: string; exited: boolean } };
    const project = await g.mux.projects.add(dir);
    const account = (await g.mux.accounts.list()).find((a) => a.configDir === null)!;
    const conversation = await g.mux.conversations.create(project.id, { accountId: account.id });
    const { terminalId: id } = await g.mux.terminal.open(conversation.id, { cols: 80, rows: 24, kind: 'shell' });
    g.e2eTerminal = { data: '', exited: false };
    g.mux.onEvent((e) => {
      if (e.terminalId !== id) return;
      if (e.type === 'terminal.data') g.e2eTerminal.data += e.data ?? '';
      if (e.type === 'terminal.exit') g.e2eTerminal.exited = true;
    });
    return id;
  }, folder);
  const urlBefore = page.url();

  // What Chromium does for an unhandled file drop, done directly: main's will-navigate cancels it.
  await page.evaluate(() => {
    (globalThis as unknown as { location: { href: string } }).location.href = 'file:///etc/hosts';
  });
  await page.waitForTimeout(800);
  // Playwright keeps waiting for the cancelled navigation to "finish" (Electron itself reports isLoading false), so from here on the
  // page is read with evaluate() instead of locators.
  type Doc = { document: { querySelector(sel: string): { textContent: string | null } | null } };
  const query = (selector: string) => page.evaluate((sel) => (globalThis as unknown as Doc).document.querySelector(sel)?.textContent ?? null, selector);
  expect(page.url()).toBe(urlBefore);
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.isLoading())).toBe(false);
  expect(await query('h1')).toBeTruthy();

  await page.evaluate((id) => (globalThis as unknown as { mux: Mux }).mux.terminal.write(id, 'echo muxcode-still-$((20+22))\n'), terminalId);
  await expect.poll(() => page.evaluate(() => (globalThis as unknown as { e2eTerminal: { data: string } }).e2eTerminal.data), { timeout: 15_000 })
    .toContain('muxcode-still-42');
  expect(await page.evaluate(() => (globalThis as unknown as { e2eTerminal: { exited: boolean } }).e2eTerminal.exited)).toBe(false);

  await app.evaluate(({ Menu }) => {
    const view = Menu.getApplicationMenu()!.items.find((i) => i.label === 'View')!;
    view.submenu!.items.find((i) => i.label === 'Command Palette…')!.click();
  });
  await expect.poll(() => query('[role="dialog"]'), { timeout: 10_000 }).not.toBeNull();   // the menu action was delivered
  await page.keyboard.press('Escape');
  await expect.poll(() => query('[role="dialog"]'), { timeout: 10_000 }).toBeNull();
  await page.evaluate((id) => (globalThis as unknown as { mux: Mux }).mux.terminal.close(id), terminalId);
});

test('quitting runs the quit sequence, which flushes the debounced settings store', async () => {
  await page.evaluate(() => (globalThis as unknown as { mux: { app: { updateSettings(p: object): Promise<unknown> } } }).mux.app.updateSettings({ idlePollMinutes: 17 }));
  closed = true;
  await app.close();                                                     // well inside the store's 250 ms debounce
  const settings = JSON.parse(readFileSync(path.join(userData, 'settings.json'), 'utf8')) as { onboardingComplete: boolean; idlePollMinutes: number };
  expect(settings).toMatchObject({ onboardingComplete: true, idlePollMinutes: 17 });
  expect(existsSync(path.join(userData, 'window-state.json'))).toBe(true);
});
