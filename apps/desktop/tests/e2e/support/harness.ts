// E2E journey harness: builds an isolated "world" per journey (temp HOME with two Claude profiles, a temp git repo, userData,
// a file keychain, the fake CLIs and their logs) and launches the BUILT app (out/) on the real backend with Playwright
// _electron (ARCHITECTURE §0 rule 8, §5.10, §7). Nothing here touches a real profile, the real keychain, the clipboard, Finder or
// a browser: those Electron entry points are stubbed in the main process right after launch, and the Dock's before main runs at all
// (dock-stub.cjs). MuxCode has more than one window (session windows, §5.10): the helpers under "windows" find each one's live page and
// act on a window natively.
//
// Placeholder data only (ARCHITECTURE §0 rule 9): alex@example.com (personal Max, default profile), work@example.com
// (Team, Acme Ltd, ~/.claude-work with a `claude-work` alias line in ~/.zshrc), project Harbor.

import { _electron as electron, expect } from '@playwright/test';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { execFile, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { credentialsServiceName } from '../../../src/main/claude/keychain';

// tests/fixtures/home.mjs is ESM: Playwright's CommonJS test loader can only reach it through a dynamic import.
export type HomeFixtures = typeof import('../../fixtures/home.mjs');

export const ROOT = path.resolve(__dirname, '../../..');
export const MAIN_ENTRY = path.join(ROOT, 'out/main/index.js');
/** Preloaded into main before any of its own code (Electron's `-r`): the Dock's menu, badge and bounce are the test's (dock-stub.cjs). */
export const DOCK_STUB = path.join(__dirname, 'dock-stub.cjs');
/** The OS user the app sees (keychain account attribute, shell USER): a placeholder, never the machine's real user. */
export const E2E_USER = 'alex';
export const DEFAULT_EMAIL = 'alex@example.com';
export const WORK_EMAIL = 'work@example.com';
export const WORK_ORG = 'Acme Ltd';

/**
 * What a Team seat lists on CLI 2.1.284, as `tests/live/realSetup.test.ts` recorded it on 2026-09-30, run on its own under MUXCODE_LIVE=1
 * (TF header, TF 5.6): the same 12 rows as a Max account —
 * Opus 5.5 on `default` and `opus`, Fable as `claude-fable-5-1`, Sonnet 5.5 on `sonnet`, Haiku, then seven rows whose value is the id they
 * run — and no `[1m]` row. The values and `resolvedModel`s are the recorded ones; the live diagnostics keep no names or descriptions, so
 * the seven older rows' are placeholders. No effort fields, as before: the claude-work journeys never read them.
 */
const olderRow = (id: string, name: string) => ({ value: id, resolvedModel: id, displayName: name, description: `${name} · Earlier model` });
export const TEAM_MODELS = [
  { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Opus 5.5 · Best for everyday, complex tasks' },
  { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', description: 'Opus 5.5 · Best for everyday, complex tasks' },
  { value: 'claude-fable-5-1', resolvedModel: 'claude-fable-5-1', displayName: 'Fable', description: 'Fable 5.1 · Most capable for your hardest and longest-running tasks' },
  { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet', description: 'Sonnet 5.5 · Efficient for routine tasks' },
  { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku', description: 'Haiku 4.5 · Fastest for quick answers' },
  olderRow('claude-sonnet-5', 'Sonnet 5'),
  olderRow('claude-opus-5', 'Opus 5'),
  olderRow('claude-fable-5', 'Fable 5'),
  olderRow('claude-opus-4-8', 'Opus 4.8'),
  olderRow('claude-opus-4-7', 'Opus 4.7'),
  olderRow('claude-opus-4-6', 'Opus 4.6'),
  olderRow('claude-sonnet-4-6', 'Sonnet 4.6'),
];

export interface World {
  journey: string;
  fx: HomeFixtures;
  /** Temp root holding everything below (removed by dispose). */
  root: string;
  home: string;
  userData: string;
  /** FAKE_CLAUDE_LOG: one JSON line per CLI invocation. */
  logFile: string;
  fakeBin: string;
  keychainFile: string;
  gitconfig: string;
  /** <home>/.claude (default profile, CLAUDE_CONFIG_DIR unset). */
  defaultProfile: string;
  /** <home>/.claude-work (the exact CLAUDE_CONFIG_DIR string of the work account). */
  workProfile: string;
  /** <home>/Projects/harbor: a git repo with a few commits and uncommitted changes. */
  repo: string;
  /** test-results/e2e/<journey> */
  shots: string;
  /**
   * Computer control's fake helper (ARCHITECTURE §5.21, tests/fixtures/fake-computer-helper.mjs), copied into the world: its world file
   * (re-read on every request, so a journey changes the Mac mid-run), its request log, and its socket (short: sun_path is 104 bytes).
   * `payload`: where makeComputerPayload() writes the fake helper payload (a real zip and its manifest); a journey that launches with
   * `MUXCODE_COMPUTER_PAYLOAD` pointing there gets the release helper's install step — into <home>/Applications of THIS world, never
   * the owner's (main honours it only with MUXCODE_HOME set). `installed`: that destination.
   */
  computer: { helper: string; world: string; log: string; socket: string; payload: string; installed: string };
  /**
   * The fake Grok CLI (ARCHITECTURE §7b, tests/fixtures/fake-grok.mjs), copied into the world: every launch points MUXCODE_GROK_BIN at it,
   * so no journey can reach a real grok on the login-shell PATH (§0 rule 8).
   */
  grokBin: string;
  /** <home>/.grok: the default Grok home (GROK_HOME unset, `configDir: null`). Nothing is in it until a journey seeds it (addGrokHome). */
  grokHome: string;
  /** FAKE_GROK_LOG: one JSON line per grok invocation (argv, cwd, the leaked keys; names only). */
  grokLog: string;
  /** FAKE_GROK_WIRE_LOG: every line MuxCode wrote to a grok's stdin, verbatim. */
  grokWire: string;
}

export interface Launched {
  app: ElectronApplication;
  page: Page;
}

/** process.env minus anything that could select or talk to a real Claude or Grok profile, or switch MuxCode into another mode. */
export function scrubbedEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (/^(CLAUDE|ANTHROPIC_|GROK_|XAI_|GROVE_|COPILOT_|MUXCODE_|FAKE_CLAUDE_|FAKE_GROK_|FAKE_COPILOT_|FAKE_LOGIN_|FAKE_HELPER_|GIT_)/.test(k)) continue;
    if (['AI_AGENT', 'NODE_OPTIONS', 'DEBUG', 'CODEX_HOME', 'ELECTRON_RUN_AS_NODE', 'ELECTRON_RENDERER_URL', 'XDG_CONFIG_HOME', 'ZDOTDIR', 'BROWSER'].includes(k)) continue;
    env[k] = v;
  }
  return env;
}

/** git in the world: temp HOME, the world's global config only, no system config, fixed dates. */
export function git(w: Pick<World, 'home' | 'gitconfig'>, cwd: string, args: string[], extraEnv: Record<string, string> = {}): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      HOME: w.home,
      GIT_CONFIG_GLOBAL: w.gitconfig,
      GIT_CONFIG_NOSYSTEM: '1',
      LANG: 'en_US.UTF-8',
      ...extraEnv,
    },
  });
}

function writeHarborRepo(w: World): void {
  const repo = w.repo;
  mkdirSync(path.join(repo, 'src'), { recursive: true });
  git(w, repo, ['init', '-q', '-b', 'main']);
  const commit = (message: string, day: number) =>
    git(w, repo, ['commit', '-q', '-m', message], { GIT_AUTHOR_DATE: `2026-09-${String(day).padStart(2, '0')}T10:00:00Z`, GIT_COMMITTER_DATE: `2026-09-${String(day).padStart(2, '0')}T10:00:00Z` });

  writeFileSync(path.join(repo, 'README.md'), '# Harbor\n\nBerth scheduling for small marinas.\n');
  writeFileSync(path.join(repo, 'package.json'), `${JSON.stringify({ name: 'harbor', version: '0.1.0', private: true }, null, 2)}\n`);
  git(w, repo, ['add', '-A']);
  commit('Initial commit', 10);

  writeFileSync(path.join(repo, 'src', 'berths.ts'), [
    'export interface Berth {',
    '  id: string;',
    '  length: number;',
    '}',
    '',
    'export function freeBerths(berths: Berth[], taken: Set<string>): Berth[] {',
    '  return berths.filter((b) => !taken.has(b.id));',
    '}',
    '',
  ].join('\n'));
  git(w, repo, ['add', '-A']);
  commit('Add berth helpers', 11);

  writeFileSync(path.join(repo, 'src', 'schedule.ts'), 'export const SLOT_MINUTES = 30;\n');
  git(w, repo, ['add', '-A']);
  commit('Add the schedule slot size', 12);

  // Uncommitted: one modified file (+2 −1), one modified source file, one new untracked file.
  writeFileSync(path.join(repo, 'README.md'), '# Harbor\n\nBerth scheduling for small marinas and harbour masters.\n\n## Development\n\nRun `npm test`.\n');
  writeFileSync(path.join(repo, 'src', 'schedule.ts'), 'export const SLOT_MINUTES = 15;\nexport const DAY_START_HOUR = 6;\n');
  writeFileSync(path.join(repo, 'src', 'availability.ts'), 'export function isAvailable(slot: number): boolean {\n  return slot >= 0;\n}\n');
}

/**
 * A fresh world for one journey: temp HOME (default profile alex@example.com Max; ~/.claude-work work@example.com Team at
 * Acme Ltd with the `claude-work` alias in ~/.zshrc; .fake-usage.json per profile), a harbor repo under ~/Projects, userData,
 * a file keychain with both credential items, a gitconfig for Alex, and the fake CLIs (claude, grok) copied into the temp dir
 * (screenshots never show the checkout path). No Grok home: a journey that wants one seeds it (`fx.addGrokHome(w.home, null)`).
 */
export async function createWorld(journey: string): Promise<World> {
  expect(existsSync(MAIN_ENTRY), 'run `npm run build` first').toBe(true);
  const fx: HomeFixtures = await import('../../fixtures/home.mjs');
  const root = fx.makeTempDir(`muxcode-e2e-${journey}-`);
  const home = path.join(root, 'home');
  const w: World = {
    journey,
    fx,
    root,
    home,
    userData: path.join(root, 'userData'),
    logFile: path.join(root, 'fake-claude.log'),
    fakeBin: path.join(root, 'bin', 'fake-claude.mjs'),
    keychainFile: path.join(root, 'keychain.json'),
    gitconfig: path.join(root, 'gitconfig'),
    defaultProfile: path.join(home, '.claude'),
    workProfile: path.join(home, '.claude-work'),
    repo: path.join(home, 'Projects', 'harbor'),
    shots: path.join(ROOT, 'test-results', 'e2e', journey),
    computer: {
      helper: path.join(root, 'bin', 'fake-computer-helper.mjs'),
      world: path.join(root, 'computer-world.json'),
      log: path.join(root, 'computer-helper.jsonl'),
      socket: path.join(os.tmpdir(), `mcc-${randomBytes(4).toString('hex')}.sock`),
      payload: path.join(root, 'MuxCode.app', 'Contents', 'Resources', 'computer-helper'),
      installed: path.join(home, 'Applications', 'MuxCode Computer Helper.app'),
    },
    grokBin: path.join(root, 'bin', 'fake-grok.mjs'),
    grokHome: fx.grokHomeOf(home, null),
    grokLog: path.join(root, 'fake-grok.log'),
    grokWire: path.join(root, 'fake-grok-wire.log'),
  };
  mkdirSync(home, { recursive: true });
  mkdirSync(w.userData, { recursive: true });
  mkdirSync(path.dirname(w.fakeBin), { recursive: true });
  for (const f of ['fake-claude.mjs', 'fake-claude-interactive.mjs', 'fake-computer-helper.mjs', 'fake-grok.mjs']) {
    copyFileSync(path.join(path.dirname(fx.FAKE_CLAUDE_BIN), f), path.join(path.dirname(w.fakeBin), f));
  }
  chmodSync(w.fakeBin, 0o755);
  chmodSync(w.computer.helper, 0o755);
  chmodSync(w.grokBin, 0o755);
  // Computer control's fake Mac: nothing granted yet, the sealed never list, a Preview and a Notes window (journeys change it).
  writeFileSync(w.computer.world, `${JSON.stringify({ tcc: { screenRecording: 'denied', accessibility: 'denied' } })}\n`);
  rmSync(w.shots, { recursive: true, force: true });
  mkdirSync(w.shots, { recursive: true });

  fx.writeDefaultProfile(home, {
    account: { email: DEFAULT_EMAIL, orgType: 'claude_max', displayName: 'Alex' },
    usage: fx.makeUsage({ fiveHour: 12, sevenDay: 40, subscriptionType: 'max' }),
  });
  fx.addProfile(home, 'work', {
    account: { email: WORK_EMAIL, orgType: 'claude_team', orgName: WORK_ORG, displayName: 'Alex' },
    usage: fx.makeUsage({ fiveHour: 35, sevenDay: 22, subscriptionType: 'team' }),
    models: TEAM_MODELS,
  });
  // A neutral prompt: the system zshrc's default shows the machine's user and host name in terminal screenshots.
  fx.writeRcFile(home, '.zshrc', ['# e2e rc', fx.aliasLine('claude-work', '~/.claude-work'), "PROMPT='%1~ %# '", 'unsetopt PROMPT_SP']);
  writeFileSync(w.keychainFile, `${JSON.stringify({
    items: [
      { service: credentialsServiceName(null), account: E2E_USER },
      { service: credentialsServiceName(w.workProfile), account: E2E_USER },
    ],
  }, null, 2)}\n`);
  writeFileSync(w.gitconfig, '[user]\n\tname = Alex\n\temail = alex@example.com\n[init]\n\tdefaultBranch = main\n[commit]\n\tgpgsign = false\n');
  writeHarborRepo(w);
  return w;
}

/** The computer control fake helper's world, merged over what is there (the file is re-read on every request). */
export function setComputerWorld(w: World, patch: Record<string, unknown>): void {
  const current = JSON.parse(readFileSync(w.computer.world, 'utf8')) as Record<string, unknown>;
  writeFileSync(w.computer.world, `${JSON.stringify({ ...current, ...patch })}\n`);
}

/**
 * Writes the fake helper payload into the world (tests/fixtures/fake-helper-payload.mjs: a real zip made by ditto, whose bundle's
 * "signature" the test double of codesign reads). Launch with `{ MUXCODE_COMPUTER_PAYLOAD: w.computer.payload }` to use it.
 */
export async function makeComputerPayload(w: World): Promise<void> {
  const fixture: typeof import('../../fixtures/fake-helper-payload.mjs') = await import('../../fixtures/fake-helper-payload.mjs');
  fixture.makeFakePayload(w.computer.payload);
}

/** A fake app bundle at `bundlePath` with the given test-double signature (e.g. another team's app squatting the helper's path). */
export async function writeFakeApp(bundlePath: string, code: { identifier?: string; team?: string | null; version?: string }): Promise<void> {
  const fixture: typeof import('../../fixtures/fake-helper-payload.mjs') = await import('../../fixtures/fake-helper-payload.mjs');
  fixture.writeFakeBundle(bundlePath, code);
}

/** Lifecycle lines of the fake's log that main wrote itself: `tccutil` (Remove the helper's reset, recorded — never run in a test). */
export function computerEvents(w: World, event: string): Record<string, unknown>[] {
  if (!existsSync(w.computer.log)) return [];
  return readFileSync(w.computer.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>)
    .filter((l) => l.event === event);
}

/** The fake helper's requests so far (method and params), oldest first. */
export function computerRequests(w: World, method?: string): { m: string; p: Record<string, unknown>; pid: number }[] {
  if (!existsSync(w.computer.log)) return [];
  return readFileSync(w.computer.log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l) as { m?: string; p?: Record<string, unknown>; pid: number; event?: string })
    .filter((l): l is { m: string; p: Record<string, unknown>; pid: number } => typeof l.m === 'string' && l.event === undefined && (method === undefined || l.m === method));
}

/** The overlay pages (one window per display; a hidden panel's page still paints). */
function overlayPages(app: ElectronApplication): Page[] {
  return app.windows().filter((p) => p.url().endsWith('/overlay.html'));
}

/**
 * The first overlay window Playwright lists, once main has created one. Main sends every overlay the same model, so its phase reads the
 * same in each; but it lists the windows in the order their pages attached, which with several displays need not be the main
 * display's. What only one display's window draws is found with overlayPageWith (the Stop pill above all) or mainDisplayOverlayPage
 * (the fake helper's windows' outlines, a held click's marker).
 */
export async function overlayPage(app: ElectronApplication): Promise<Page> {
  let found: Page | undefined;
  await expect.poll(() => {
    found = overlayPages(app)[0];
    return !!found;
  }, { timeout: 15_000 }).toBe(true);
  return found!;
}

/**
 * The overlay window whose page draws `testId`, once exactly one does. The Stop pill ('overlay-stop', 'overlay-stop-bar') is drawn in
 * one window only, its display's — the latest target's display, else the main display (ARCHITECTURE §5.21 `stopPillRect`) —, and on a
 * Mac with several displays that is any of the windows overlayPage may take; while the pill moves to another display, two pages may
 * draw it for a moment, so this waits for one.
 */
export async function overlayPageWith(app: ElectronApplication, testId: string, timeout = 15_000): Promise<Page> {
  let found: Page | undefined;
  await expect.poll(async () => {
    const drawing: Page[] = [];
    for (const p of overlayPages(app)) if (await p.getByTestId(testId).count().catch(() => 0)) drawing.push(p);
    found = drawing.length === 1 ? drawing[0] : undefined;
    return drawing.length;
  }, { timeout, message: `one overlay window draws ${testId}` }).toBe(1);
  return found!;
}

/**
 * The main display's overlay window: the one whose window lies on Electron's primary display (main puts one at each display's bounds).
 * The fake helper's windows are there — its display 1, at 0,0 —, and a page draws only the outlines and the held marker that fall on its
 * own display (OverlayPage's `onDisplay`), so they are read here and not in overlayPage's first window, which on a Mac with several
 * displays is whichever page attached first (ARCHITECTURE §9.55).
 */
export async function mainDisplayOverlayPage(app: ElectronApplication, timeout = 15_000): Promise<Page> {
  const main = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().bounds);
  let found: Page | undefined;
  await expect.poll(async () => {
    const onMain: Page[] = [];
    for (const p of overlayPages(app)) {
      const b = await app.browserWindow(p).then((win) => win.evaluate((x) => (x as { getBounds(): typeof main }).getBounds())).catch(() => undefined);
      if (!b) continue;
      const cx = b.x + b.width / 2;
      const cy = b.y + b.height / 2;
      if (cx >= main.x && cx < main.x + main.width && cy >= main.y && cy < main.y + main.height) onMain.push(p);
    }
    found = onMain.length === 1 ? onMain[0] : undefined;
    return onMain.length;
  }, { timeout, message: 'one overlay window on the main display' }).toBe(1);
  return found!;
}

/** Removes the world's temp dir (kept with E2E_KEEP=1 for debugging). */
export function disposeWorld(w: World | undefined): void {
  if (!w) return;
  rmSync(w.computer.socket, { force: true });
  if (process.env.E2E_KEEP === '1') {
    console.log(`[e2e] kept ${w.root}`);
    return;
  }
  rmSync(w.root, { recursive: true, force: true });
}

/**
 * Launches the built app for the world. `env` adds fake CLI switches (FAKE_CLAUDE_DELAY_MS, FAKE_LOGIN_AUTO_COMPLETE_MS, FAKE_GROK_DELAY_MS, …).
 * The main process gets stubs for the folder picker (see setPickDirectory), openExternal, showItemInFolder, the clipboard, the Trash
 * (trashItem deletes inside the world) and desktop notifications (each one kept, never shown: see notifications), so a journey never
 * opens a browser, Finder or a notification, and never changes the real clipboard or Trash. The Dock's menu, badge and bounce are
 * stubbed before main runs at all (dock-stub.cjs, preloaded with Electron's `-r`): main sets the Dock menu once, at `ready`.
 * `page` is the main window's (mainPage): with session windows (§5.10) MuxCode has more than one.
 */
export async function launch(w: World, env: Record<string, string> = {}): Promise<Launched> {
  const app = await electron.launch({
    args: ['-r', DOCK_STUB, MAIN_ENTRY],
    cwd: ROOT,
    env: {
      ...scrubbedEnv(),
      USER: E2E_USER,
      LOGNAME: E2E_USER,
      SHELL: '/bin/zsh',
      MUXCODE_HOME: w.home,
      MUXCODE_USER_DATA: w.userData,
      MUXCODE_CLAUDE_BIN: w.fakeBin,
      MUXCODE_KEYCHAIN_FILE: w.keychainFile,
      MUXCODE_MDNS: 'off',   // remote control's DNS-SD announcement: a test run never announces anything on the network it runs on
      MUXCODE_BROWSER_MOCK_KEYCHAIN: '1',   // the world's HOME has no login keychain: the agent browser's Chrome must not ask for one
      FAKE_CLAUDE_LOG: w.logFile,
      GIT_CONFIG_GLOBAL: w.gitconfig,
      GIT_CONFIG_NOSYSTEM: '1',
      // Computer control (§5.21): the fake helper (unpackaged builds only honour it), spawned by main on its own socket, and the
      // overlays kept off screen so a journey never covers the owner's display (their pages still paint; journeys read the DOM).
      MUXCODE_COMPUTER_HELPER: `fake:${w.computer.helper}`,
      MUXCODE_COMPUTER_SOCKET: w.computer.socket,
      FAKE_HELPER_WORLD: w.computer.world,
      FAKE_HELPER_LOG: w.computer.log,
      MUXCODE_COMPUTER_OVERLAY: 'hidden',
      // Grok (§5.3b, §7b): the world's fake, whatever grok the login shell's PATH has (an env binary never falls back to the PATH), and
      // its logs.
      MUXCODE_GROK_BIN: w.grokBin,
      FAKE_GROK_LOG: w.grokLog,
      FAKE_GROK_WIRE_LOG: w.grokWire,
      ...env,
    },
  });
  await app.evaluate(({ app: electronApp, clipboard, dialog, Notification, shell }) => {
    const g = globalThis as unknown as {
      __e2e: { pickDirectory: string | null; opened: string[]; revealed: string[]; clipboard: string[]; trashed: string[]; notifications: unknown[] };
    };
    g.__e2e = { pickDirectory: null, opened: [], revealed: [], clipboard: [], trashed: [], notifications: [] };
    // dock-stub.cjs ran before main: each Dock call it stubs carries its mark (a stub that did not take would leave the Dock to main).
    const dock = electronApp.dock as unknown as Record<'setMenu' | 'setBadge' | 'bounce', { e2eStub?: boolean }> | undefined;
    if (dock && !(dock.setMenu.e2eStub && dock.setBadge.e2eStub && dock.bounce.e2eStub)) throw new Error('the Dock stub (dock-stub.cjs) is not in place');
    dialog.showOpenDialog = (async () => ({ canceled: g.__e2e.pickDirectory === null, filePaths: g.__e2e.pickDirectory ? [g.__e2e.pickDirectory] : [] })) as typeof dialog.showOpenDialog;
    shell.openExternal = (async (url: string) => {
      g.__e2e.opened.push(url);
    }) as typeof shell.openExternal;
    shell.showItemInFolder = ((p: string) => {
      g.__e2e.revealed.push(p);
    }) as typeof shell.showItemInFolder;
    clipboard.writeText = ((text: string) => {
      g.__e2e.clipboard.push(text);
    }) as typeof clipboard.writeText;
    // The in-app browser's clipboard (§5.19a, ElectronBindings readClipboard / writeClipboard): the same stub list, newest last. Electron
    // 44's clipboard is the W3C-shaped async one (write of ClipboardItems, readText, read), so the stubs are too.
    type Item = { types: readonly string[]; getType(type: string): Promise<{ text(): Promise<string> }> };
    const cb = clipboard as unknown as { write(items: Item[]): Promise<void>; readText(): Promise<string>; read(): Promise<Item[]> };
    cb.write = async (items) => {
      for (const item of items ?? []) {
        if (item.types.includes('text/plain')) g.__e2e.clipboard.push(await (await item.getType('text/plain')).text());
      }
    };
    cb.readText = async () => g.__e2e.clipboard.at(-1) ?? '';
    cb.read = async () => [];
    shell.trashItem = (async (p: string) => {
      g.__e2e.trashed.push(p);
      const proc = process as unknown as { getBuiltinModule(id: 'node:fs'): typeof import('node:fs') };
      proc.getBuiltinModule('node:fs').rmSync(p, { recursive: true, force: true });
    }) as typeof shell.trashItem;
    // Never shown: kept (newest last) so a journey can read what would have been said and click one (clickNotification, §5.8b).
    Notification.prototype.show = function show(this: unknown) {
      g.__e2e.notifications.push(this);
    };
  });
  const page = await mainPage(app);
  return { app, page };
}

// ---- windows (§5.10: the main window, and a window per session taken out of it) ----------------------------------------------

/** The app's own pages (the renderer's index.html): never a page-snapshot window or a computer-control overlay. */
const isAppPage = (p: Page) => /\/index\.html(?:[?#]|$)/.test(p.url());
/**
 * Which window a page's URL is: 'main', the conversation id of a session window (`popout=<id>`), or `project:<id>` for a project window
 * (`project=<id>`, DESIGN §6.21). The functions run in main below repeat it inline (they are serialised, and close over nothing).
 */
const windowKeyOf = (url: string): string => (/[?&]popout=([^&#]+)/.exec(url)?.[1] ?? (/[?&]project=([^&#]+)/.exec(url)?.[1] !== undefined ? `project:${/[?&]project=([^&#]+)/.exec(url)![1]}` : 'main'));

/**
 * The page of the live window showing `key` ('main', or a session window's conversation id), once it has loaded. A window that was just
 * closed or crashed can still be listed by Playwright for a moment after main has made its successor (the same URL), so the page is the
 * one whose load is the live window's: the same `performance.timeOrigin`, read in the page and, through main, in the window.
 */
async function livePage(app: ElectronApplication, key: string, timeout: number): Promise<Page> {
  let found: Page | undefined;
  await expect.poll(async () => {
    found = undefined;
    const origin = await app.evaluate(async ({ BrowserWindow }, k) => {
      const win = BrowserWindow.getAllWindows().find((x) => {
        if (x.isDestroyed() || x.webContents.isDestroyed()) return false;
        const url = x.webContents.getURL();
        return /\/index\.html(?:[?#]|$)/.test(url) && (/[?&]popout=([^&#]+)/.exec(url)?.[1] ?? (/[?&]project=([^&#]+)/.exec(url)?.[1] !== undefined ? `project:${/[?&]project=([^&#]+)/.exec(url)![1]}` : 'main')) === k;
      });
      if (!win || win.webContents.isLoading()) return null;
      return (await win.webContents.executeJavaScript('performance.timeOrigin')) as number;
    }, key).catch(() => null);
    if (origin === null) return false;
    for (const p of app.windows()) {
      if (p.isClosed() || !isAppPage(p) || windowKeyOf(p.url()) !== key) continue;
      const mine = await p.evaluate(() => (globalThis as unknown as { performance: { timeOrigin: number } }).performance.timeOrigin).catch(() => undefined);
      if (mine === origin) {
        found = p;
        return true;
      }
    }
    return false;
  }, { timeout }).toBe(true);
  return found!;
}

/** The main window's page, once it exists and has loaded: the app's page with no `popout=` in its URL (a re-made main window's own). */
export async function mainPage(app: ElectronApplication, timeout = 20_000): Promise<Page> {
  return livePage(app, 'main', timeout);
}

/**
 * The session window of `conversationId` (its URL carries `popout=<id>`), once it exists and has loaded, whenever it opened: never a
 * page-snapshot window or a hidden overlay, which `app.waitForEvent('window')` would also see, and never the page of a window of that
 * session that has just gone. Its page answers dialogs itself (a MuxCode dialog is in the page; Playwright must never accept a browser
 * one on the app's behalf).
 */
export async function sessionWindow(app: ElectronApplication, conversationId: string, timeout = 20_000): Promise<Page> {
  const page = await livePage(app, conversationId, timeout);
  page.on('dialog', () => undefined);
  return page;
}

/** The project window of `projectId` (its URL carries `project=<id>`, DESIGN §6.21), as sessionWindow finds a session's. */
export async function projectWindow(app: ElectronApplication, projectId: string, timeout = 20_000): Promise<Page> {
  const page = await livePage(app, `project:${projectId}`, timeout);
  page.on('dialog', () => undefined);
  return page;
}

/**
 * Which windows are open, by what they show: 'main', the id of a session window's session, or `project:<id>` for a project window.
 * Visible, focused, edited dot.
 */
export async function windowsOpen(app: ElectronApplication): Promise<{ key: string; visible: boolean; focused: boolean; edited: boolean }[]> {
  return app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()
    .filter((x) => !x.isDestroyed() && !x.webContents.isDestroyed() && /\/index\.html(?:[?#]|$)/.test(x.webContents.getURL()))
    .map((x) => ({
      key: (/[?&]popout=([^&#]+)/.exec(x.webContents.getURL())?.[1] ?? (/[?&]project=([^&#]+)/.exec(x.webContents.getURL())?.[1] !== undefined ? `project:${/[?&]project=([^&#]+)/.exec(x.webContents.getURL())![1]}` : 'main')),
      visible: x.isVisible(), focused: x.isFocused(), edited: x.isDocumentEdited(),
    }))
    .sort((a, b) => (a.key === 'main' ? -1 : b.key === 'main' ? 1 : a.key.localeCompare(b.key))));
}

/**
 * Runs `fn` in main against the BrowserWindow that shows `key` ('main', or a session window's conversation id): the harness's way to act
 * on a window natively (close, crash, hide).
 */
async function onWindow(app: ElectronApplication, key: string, action: 'close' | 'crash' | 'hide'): Promise<void> {
  const found = await app.evaluate(({ BrowserWindow }, [k, a]) => {
    const win = BrowserWindow.getAllWindows().find((x) => {
      if (x.isDestroyed() || x.webContents.isDestroyed()) return false;
      const url = x.webContents.getURL();
      if (!/\/index\.html(?:[?#]|$)/.test(url)) return false;
      return (/[?&]popout=([^&#]+)/.exec(url)?.[1] ?? (/[?&]project=([^&#]+)/.exec(url)?.[1] !== undefined ? `project:${/[?&]project=([^&#]+)/.exec(url)![1]}` : 'main')) === k;
    });
    if (!win) return false;
    if (a === 'close') win.close();
    else if (a === 'crash') win.webContents.forcefullyCrashRenderer();
    else win.hide();
    return true;
  }, [key, action] as const);
  if (!found) throw new Error(`no window shows ${key}`);
}

/**
 * Closes a window natively — `BrowserWindow.close()`, the red button's path (`close`, then the page's `beforeunload`, which may refuse)
 * — never `window.close()` from inside the page. `key`: 'main', or a session window's conversation id.
 */
export async function closeWindow(app: ElectronApplication, key: string): Promise<void> {
  await onWindow(app, key, 'close');
}

/** Crashes a window's renderer (`forcefullyCrashRenderer`). `key` as closeWindow. */
export async function crashWindow(app: ElectronApplication, key: string): Promise<void> {
  await onWindow(app, key, 'crash');
}

/** Hides a window (orderOut, no focus change): a later raise shows it again. `key` as closeWindow. */
export async function hideWindow(app: ElectronApplication, key: string): Promise<void> {
  await onWindow(app, key, 'hide');
}

/**
 * A native menu action as the window showing `key` gets it when it is focused: the `menu` event main sends that window's page (the
 * renderer's runMenuAction). Under NEVER_ACTIVATE no window is ever focused, so a clicked menu item (clickMenu) always goes to the main
 * window; this is how a journey runs one in a session window. `key` as closeWindow.
 */
export async function menuIn(app: ElectronApplication, key: string, action: string): Promise<void> {
  const sent = await app.evaluate(({ BrowserWindow }, [k, a]) => {
    const win = BrowserWindow.getAllWindows().find((x) => {
      if (x.isDestroyed() || x.webContents.isDestroyed()) return false;
      const url = x.webContents.getURL();
      if (!/\/index\.html(?:[?#]|$)/.test(url)) return false;
      return (/[?&]popout=([^&#]+)/.exec(url)?.[1] ?? (/[?&]project=([^&#]+)/.exec(url)?.[1] !== undefined ? `project:${/[?&]project=([^&#]+)/.exec(url)![1]}` : 'main')) === k;
    });
    win?.webContents.send('mux:event', { type: 'menu', action: a });
    return !!win;
  }, [key, action] as const);
  if (!sent) throw new Error(`no window shows ${key}`);
}

/**
 * Lets every page go without asking: its unsaved edits' "Save your changes before closing?" would keep a window (and a quit) open. For
 * every window open now and every window made later (a session window opened after this call too). For afterAll, and for a step that
 * reloads a page on purpose.
 */
export async function allowUnload(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app: electronApp, BrowserWindow }) => {
    const pass = (win: InstanceType<typeof BrowserWindow>) => win.webContents.on('will-prevent-unload', (e) => e.preventDefault());
    for (const win of BrowserWindow.getAllWindows()) if (!win.isDestroyed()) pass(win);
    electronApp.on('browser-window-created', (_e, win) => pass(win));
  });
}

/** The Dock icon's menu main set (dock-stub.cjs keeps it): its items' labels, separators as '-'. */
export async function dockMenu(app: ElectronApplication): Promise<string[]> {
  return app.evaluate(() => {
    const menu = (globalThis as unknown as { __e2eDock?: { menus: { items: { label: string; type: string }[] }[] } }).__e2eDock?.menus.at(-1);
    if (!menu) throw new Error('main set no Dock menu');
    return menu.items.map((i) => (i.type === 'separator' ? '-' : i.label));
  });
}

/** Clicks an item of the Dock icon's menu, as a right-click on the icon would. */
export async function clickDockMenu(app: ElectronApplication, label: string): Promise<void> {
  await app.evaluate((_electron, l) => {
    const menu = (globalThis as unknown as { __e2eDock?: { menus: { items: { label: string; click(): void }[] }[] } }).__e2eDock?.menus.at(-1);
    const item = menu?.items.find((i) => i.label === l);
    if (!item) throw new Error(`No Dock menu item ${l}`);
    item.click();
  }, label);
}

/** The notifications main would have shown so far (the stub keeps them, never shows them), oldest first. */
export async function notifications(app: ElectronApplication): Promise<{ title: string; body: string }[]> {
  return app.evaluate(() => ((globalThis as unknown as { __e2e: { notifications: { title: string; body: string }[] } }).__e2e.notifications)
    .map((n) => ({ title: n.title, body: n.body })));
}

/** Clicks the newest notification whose title or body contains `text`, as a click on it in Notification Center would (§5.8b). */
export async function clickNotification(app: ElectronApplication, text: string): Promise<void> {
  const clicked = await app.evaluate((_electron, t) => {
    const list = (globalThis as unknown as { __e2e: { notifications: { title: string; body: string; emit(e: string, ...a: unknown[]): boolean }[] } }).__e2e.notifications;
    const n = [...list].reverse().find((x) => x.title.includes(t) || x.body.includes(t));
    if (!n) return false;
    n.emit('click', {});
    return true;
  }, text);
  if (!clicked) throw new Error(`no notification says ${text}`);
}

/** macOS's application serial number (`ASN:0x0-0x…`) in a line of `lsappinfo`, or ''. */
const asnIn = (text: string): string => /ASN:0x[0-9a-f]+-0x[0-9a-f]+/i.exec(text)?.[0] ?? '';

/**
 * Samples the frontmost app (`lsappinfo front`, every `everyMs`) from now until `stop()`. An isolated instance never activates MuxCode
 * (ARCHITECTURE §5.10), so an app under test must never be in front: `track(app)` learns its ASN (from its pid) while it runs, and
 * `stop()` counts the samples that were one of them (`appInFront`). Other apps may come and go in front meanwhile — the owner switching
 * apps is theirs to do — and `fronts` lists every app seen there.
 */
export function watchFront(everyMs = 100): {
  track(app: ElectronApplication): Promise<string>;
  stop(): Promise<{ samples: number; fronts: string[]; appInFront: number }>;
} {
  const samples: string[] = [];
  const mine = new Set<string>();
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    execFile('lsappinfo', ['front'], { encoding: 'utf8', timeout: 2_000 }, (err, out) => {
      busy = false;
      if (!err) samples.push(asnIn(out));
    });
  }, everyMs);
  return {
    async track(app) {
      const pid = app.process().pid;
      for (let i = 0; i < 50 && pid; i++) {
        const asn = asnIn(execFileSync('lsappinfo', ['find', `pid=${pid}`], { encoding: 'utf8' }));
        if (asn) {
          mine.add(asn);
          return asn;
        }
        await new Promise((r) => setTimeout(r, 100));
      }
      throw new Error('lsappinfo does not know the app under test');
    },
    async stop() {
      clearInterval(timer);
      while (busy) await new Promise((r) => setTimeout(r, 20));
      return { samples: samples.length, fronts: [...new Set(samples)], appInFront: samples.filter((x) => mine.has(x)).length };
    },
  };
}

/** Closes the app (runs the quit sequence) and launches it again on the same world (userData, HOME, keychain). */
export async function relaunch(w: World, current: Launched, env: Record<string, string> = {}): Promise<Launched> {
  await current.app.close();
  return launch(w, env);
}

/** The next folder (or file: the in-app browser's file chooser uses the same stubbed open panel) the stubbed dialog returns (null = cancelled). */
export async function setPickDirectory(app: ElectronApplication, dir: string | null): Promise<void> {
  await app.evaluate((_electron, d) => {
    (globalThis as unknown as { __e2e: { pickDirectory: string | null } }).__e2e.pickDirectory = d;
  }, dir);
}

export async function stubbedCalls(app: ElectronApplication): Promise<{ opened: string[]; revealed: string[]; clipboard: string[] }> {
  return app.evaluate(() => {
    const e = (globalThis as unknown as { __e2e: { opened: string[]; revealed: string[]; clipboard: string[] } }).__e2e;
    return { opened: [...e.opened], revealed: [...e.revealed], clipboard: [...e.clipboard] };
  });
}

/** Puts `text` on the stubbed clipboard (what ⌘V in the in-app browser pastes). Never the real clipboard. */
export async function setClipboard(app: ElectronApplication, text: string): Promise<void> {
  await app.evaluate((_electron, t) => {
    (globalThis as unknown as { __e2e: { clipboard: string[] } }).__e2e.clipboard.push(t);
  }, text);
}

/** The last text written to the stubbed clipboard, if any. */
export async function lastClipboard(app: ElectronApplication): Promise<string | undefined> {
  return app.evaluate(() => (globalThis as unknown as { __e2e: { clipboard: string[] } }).__e2e.clipboard.at(-1));
}

/** What recordBrowserCdp saw: DevTools method → times sent, plus the calls that could raise or activate a Chrome tab or window. */
export interface BrowserCdpLog {
  methods: Record<string, number>;
  /** One entry per Target.createTarget: whether it asked for a background tab (§5.19: always, so Chrome never comes to the front). */
  createTarget: { background: boolean }[];
  /** Target.activateTarget / Page.bringToFront sent, page.bringToFront() or context.newPage() called (a foreground tab). Must stay empty. */
  activations: string[];
}

/**
 * Records every DevTools command the main process sends to an agent browser's Chrome (the in-app browser's drivers and the agent's tools
 * alike), for the no-focus-theft rule (§5.19, B6). Call right after launch, before any Chrome starts: playwright-core's
 * `chromium.launchPersistentContext` is wrapped in the app's own module instance (the same one its `import('playwright-core')` gets), so
 * every context's page- and browser-level CDP sessions are seen, and so are Playwright's `page.bringToFront()` and `context.newPage()`.
 * Playwright's server-side internals are not seen; of them only its recorder / inspector ever bring a page to front. Method names and
 * counts only: never parameters, URLs or page content.
 */
export async function recordBrowserCdp(app: ElectronApplication): Promise<void> {
  await app.evaluate((_electron, entry) => {
    type Session = { send(method: string, params?: Record<string, unknown>): Promise<unknown> };
    type PageLike = { bringToFront(): Promise<void> };
    type Ctx = {
      newCDPSession(page: unknown): Promise<Session>; newPage(...a: unknown[]): Promise<unknown>; pages(): PageLike[];
      browser(): { newBrowserCDPSession(): Promise<Session> } | null; on(event: 'page', fn: (p: PageLike) => void): void;
    };
    const proc = process as unknown as { getBuiltinModule(id: 'node:module'): typeof import('node:module') };
    const pw = proc.getBuiltinModule('node:module').createRequire(entry)('playwright-core') as {
      chromium: { launchPersistentContext(...a: unknown[]): Promise<Ctx> };
    };
    const g = globalThis as unknown as {
      __e2e: {
        cdp?: { methods: Record<string, number>; createTarget: { background: boolean }[]; activations: string[] };
        browserContexts?: { ctx: Ctx; rawSession(page: unknown): Promise<Session> }[];
      };
    };
    const log = { methods: {} as Record<string, number>, createTarget: [] as { background: boolean }[], activations: [] as string[] };
    g.__e2e.cdp = log;
    g.__e2e.browserContexts = [];
    const patched = new WeakSet<object>();
    const watchSession = (s: Session): Session => {
      const proto = Object.getPrototypeOf(s) as Session;
      if (!patched.has(proto)) {
        patched.add(proto);
        const send = proto.send;
        proto.send = function (this: Session, method: string, params?: Record<string, unknown>) {
          log.methods[method] = (log.methods[method] ?? 0) + 1;
          if (method === 'Target.createTarget') log.createTarget.push({ background: params?.background === true });
          if (method === 'Target.activateTarget' || method === 'Page.bringToFront') log.activations.push(method);
          return send.call(this, method, params);
        };
      }
      return s;
    };
    const watchPage = (p: PageLike) => {
      const proto = Object.getPrototypeOf(p) as PageLike;
      if (patched.has(proto)) return;
      patched.add(proto);
      const bringToFront = proto.bringToFront;
      proto.bringToFront = function (this: PageLike) {
        log.activations.push('page.bringToFront()');
        return bringToFront.call(this);
      };
    };
    const launchPersistentContext = pw.chromium.launchPersistentContext.bind(pw.chromium);
    pw.chromium.launchPersistentContext = async (...a: unknown[]) => {
      const ctx = await launchPersistentContext(...a);
      const newCDPSession = ctx.newCDPSession.bind(ctx);
      // Kept for crashBrowserTab: a session of the test's own, never recorded (it is not main's traffic).
      g.__e2e.browserContexts!.push({ ctx, rawSession: newCDPSession });
      ctx.newCDPSession = async (page: unknown) => watchSession(await newCDPSession(page));
      const newPage = ctx.newPage.bind(ctx);
      ctx.newPage = async (...x: unknown[]) => {
        log.activations.push('context.newPage()');
        return newPage(...x);
      };
      const browser = ctx.browser();
      if (browser) {
        const newBrowserCDPSession = browser.newBrowserCDPSession.bind(browser);
        browser.newBrowserCDPSession = async () => watchSession(await newBrowserCDPSession());
      }
      ctx.pages().forEach(watchPage);
      ctx.on('page', watchPage);
      return ctx;
    };
  }, MAIN_ENTRY);
}

/**
 * Crashes the agent-browser tab whose page is at `url` — Chrome's "Aw, Snap!" — with Page.crash from a DevTools session of the test's own
 * (not recorded by recordBrowserCdp; Page.crash never answers, TF 5.14 [E]). Needs recordBrowserCdp, which keeps the Chromes' contexts.
 */
export async function crashBrowserTab(app: ElectronApplication, url: string): Promise<void> {
  await app.evaluate(async (_electron, u) => {
    type PageLike = { url(): string; isClosed(): boolean };
    type Ctx = { pages(): PageLike[] };
    const g = globalThis as unknown as { __e2e: { browserContexts?: { ctx: Ctx; rawSession(page: unknown): Promise<{ send(m: string): Promise<unknown> }> }[] } };
    const found = (g.__e2e.browserContexts ?? []).flatMap((c) => c.ctx.pages().filter((p) => !p.isClosed() && p.url() === u).map((page) => ({ c, page })));
    if (found.length !== 1) throw new Error(`crashBrowserTab: ${found.length} open tabs at that URL (want exactly 1; recordBrowserCdp called?)`);
    const { c, page } = found[0]!;
    const session = await c.rawSession(page);
    void session.send('Page.crash').catch(() => undefined);
  }, url);
}

/** What recordBrowserCdp has seen so far. */
export async function browserCdpLog(app: ElectronApplication): Promise<BrowserCdpLog> {
  return app.evaluate(() => {
    const log = (globalThis as unknown as { __e2e: { cdp?: BrowserCdpLog } }).__e2e.cdp;
    if (!log) throw new Error('recordBrowserCdp was not called');
    return { methods: { ...log.methods }, createTarget: [...log.createTarget], activations: [...log.activations] };
  });
}

/** Clicks a native application menu item (the path a ⌘ accelerator takes: CDP key events never reach NSMenu, BUILD-NOTES). */
export async function clickMenu(app: ElectronApplication, top: string, label: string): Promise<void> {
  await app.evaluate(({ Menu }, [t, l]) => {
    const menu = Menu.getApplicationMenu()?.items.find((i) => i.label === t);
    const item = menu?.submenu?.items.find((i) => i.label === l);
    if (!item) throw new Error(`No menu item ${t} › ${l}`);
    item.click();
  }, [top, label] as const);
}

/** window.mux from the renderer (typed loosely: the e2e tsconfig has no DOM lib). */
export async function mux<T>(page: Page, fn: string, ...args: unknown[]): Promise<T> {
  return page.evaluate(async ([name, a]) => {
    const api = (globalThis as unknown as { mux: Record<string, Record<string, (...x: unknown[]) => Promise<unknown>>> }).mux;
    const [group, method] = (name as string).split('.');
    return api[group!]![method!]!(...(a as unknown[]));
  }, [fn, args] as const) as Promise<T>;
}

// ---- common flows -------------------------------------------------------------------------------------------------------------

export interface AccountLite { id: string; alias: string; configDir: string | null; monogram: string; status: string; identity: { email?: string }; provider?: 'grok' }
export interface ProjectLite { id: string; name: string; path: string }
export interface ConversationLite {
  id: string; title: string; cwd: string; projectId: string;
  /** A Grok segment (§2e) has `provider: 'grok'` and the exact cwd string its session was opened in (`grokCwd`). */
  segments: { accountId: string; claudeSessionId: string; transcriptPath: string; handoffMode?: string; provider?: 'grok'; grokCwd?: string }[];
  worktree?: { path: string; branch: string };
}

/**
 * First-launch setup through the real services (setup.scan → importCandidates with the proposed aliases → completeOnboarding),
 * then the app page on #/home. Journeys other than onboarding start here.
 */
export async function setupAccountsViaApi(page: Page): Promise<AccountLite[]> {
  const accounts = await page.evaluate(async () => {
    const api = (globalThis as unknown as { mux: any }).mux;
    const scan = await api.setup.scan();
    const imported = await api.setup.importCandidates(scan.candidates.map((c: { key: string; proposedAlias: string }) => ({ key: c.key, alias: c.proposedAlias })));
    await api.setup.completeOnboarding();
    return imported as AccountLite[];
  });
  await gotoHash(page, '#/home', { reload: true });
  await expect(page.getByTestId('home-view')).toBeVisible({ timeout: 20_000 });
  return accounts;
}

/** Sets the hash (replace, no history entry) and optionally reloads the renderer. */
export async function gotoHash(page: Page, hash: string, o: { reload?: boolean } = {}): Promise<void> {
  await page.evaluate(([h, reload]) => {
    const g = globalThis as unknown as { history: { replaceState(a: unknown, b: string, c: string): void; state: unknown }; location: { reload(): void }; dispatchEvent(e: unknown): void; HashChangeEvent: new (t: string) => unknown };
    g.history.replaceState(g.history.state, '', h as string);
    if (reload) g.location.reload();
    else g.dispatchEvent(new g.HashChangeEvent('hashchange'));
  }, [hash, !!o.reload] as const);
  if (o.reload) await page.waitForLoadState('domcontentloaded');
}

export async function accountsByAlias(page: Page): Promise<Record<string, AccountLite>> {
  const list = await mux<AccountLite[]>(page, 'accounts.list');
  return Object.fromEntries(list.map((a) => [a.alias, a]));
}

/** projects.add through the API (the UI path is covered by the project + session journey). */
export async function addProjectViaApi(page: Page, dir: string): Promise<ProjectLite> {
  const p = await mux<ProjectLite>(page, 'projects.add', dir);
  await expect(page.getByTestId('sidebar').locator(`[data-project-group="${p.id}"]`)).toBeVisible({ timeout: 15_000 });
  return p;
}

/** conversations.create through the API, then opens the session route. */
export async function createSessionViaApi(page: Page, projectId: string, opts: { accountId: string; title?: string; worktree?: { branch: string } }): Promise<ConversationLite> {
  const c = await mux<ConversationLite>(page, 'conversations.create', projectId, opts);
  await gotoHash(page, `#/s/${c.id}/chat`);
  await expect(page.getByTestId('session-view')).toBeVisible();
  await expect(composer(page)).toBeEnabled({ timeout: 15_000 });
  return c;
}

/** The session's composer: "Message Claude", or "Message Grok" on a Grok session (`agent`, PROVIDER_CAPS name). */
export function composer(page: Page, agent: 'Claude' | 'Grok' = 'Claude'): Locator {
  return page.getByRole('textbox', { name: `Message ${agent}` });
}

/** Types into the composer and sends with ↵. `agent` as composer. */
export async function sendMessage(page: Page, text: string, agent: 'Claude' | 'Grok' = 'Claude'): Promise<void> {
  const box = composer(page, agent);
  await expect(box).toBeEnabled({ timeout: 15_000 });
  await box.fill(text);
  await box.press('Enter');
  await expect(box).toHaveValue('', { timeout: 10_000 });
}

/** The newest assistant turn that contains `text`. */
export function assistantReply(page: Page, text: string | RegExp): Locator {
  return page.getByTestId('assistant-turn').filter({ hasText: text });
}

/**
 * Waits until the session is idle again: the composer shows no Stop button, and still shows none twice more over the next 300 ms. One
 * look is not enough: every agent browser call MuxCode allows by itself goes through `requires_action` and back to `running` (the CLI
 * reports `requires_action` when it asks), which hides the Stop button for a moment mid-turn — a single look could land in that gap and
 * take a running turn for an idle one (journey 20 step 12c then saw "Claude is using it" 10 s after "idle", the turn still running).
 */
export async function waitIdle(page: Page, timeout = 20_000): Promise<void> {
  const stop = page.getByTestId('composer').getByRole('button', { name: 'Stop' });
  await expect(async () => {
    for (let i = 0; i < 3; i++) {
      if (i) await page.waitForTimeout(150);
      expect(await stop.count()).toBe(0);
    }
  }).toPass({ timeout, intervals: [50, 100, 250] });
}

export function sidebarRow(page: Page, title: string | RegExp): Locator {
  return page.getByTestId('sidebar').locator('[data-session-row]').filter({ has: page.locator('[data-session-title]', { hasText: title }) });
}

export async function conversation(page: Page, id: string): Promise<ConversationLite> {
  const r = await mux<{ conversation: ConversationLite }>(page, 'conversations.open', id);
  return r.conversation;
}

// ---- screenshots ----------------------------------------------------------------------------------------------------------------

/**
 * Screenshots the window in dark AND light to test-results/e2e/<journey>/<name>-{dark,light}.png. The theme is switched through
 * the renderer's `?theme=` hash override (history.replaceState + hashchange: no history or back-stack entry, no settings change),
 * then the original hash is restored. `o.ready` runs after each switch, before its screenshot: to put back what is on screen for the
 * picture (a menu or a drag the switch may have ended). `o.of`: only that element (a crop of the window).
 */
export async function shoot(page: Page, w: World, name: string, o: { ready?: () => Promise<void>; of?: Locator } = {}): Promise<void> {
  const original = await page.evaluate(() => {
    const g = globalThis as unknown as { location: { hash: string }; document: { documentElement: { dataset: { theme?: string } } } };
    return { hash: g.location.hash, theme: g.document.documentElement.dataset.theme ?? 'dark' };
  });
  const withTheme = (hash: string, theme: string | null) => {
    const [p, q = ''] = hash.split('?');
    const params = new URLSearchParams(q);
    if (theme) params.set('theme', theme);
    else params.delete('theme');
    const s = params.toString();
    return `${p || '#/'}${s ? `?${s}` : ''}`;
  };
  for (const theme of ['dark', 'light'] as const) {
    await gotoHash(page, withTheme(original.hash, theme));
    await expect(page.locator(`html[data-theme="${theme}"]`)).toHaveCount(1);
    await o.ready?.();
    await page.waitForTimeout(250);   // colour transitions (120–160 ms)
    await (o.of ?? page).screenshot({ path: path.join(w.shots, `${name}-${theme}.png`) });
  }
  await gotoHash(page, original.hash);
  await expect(page.locator(`html[data-theme="${original.theme}"]`)).toHaveCount(1);
}

// ---- files --------------------------------------------------------------------------------------------------------------------

export function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T;
}

/** A JSON file the app writes through a debounced store: undefined until it exists and parses. */
export function readJsonMaybe<T>(file: string): T | undefined {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return undefined;
  }
}

export function listJsonl(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(dir, f));
}

/** User records' text of a transcript, in order. */
export function userTexts(w: World, transcript: string): string[] {
  return w.fx.readJsonl(transcript)
    .filter((r) => r.type === 'user' && !r.isMeta && !r.toolUseResult)
    .map((r) => (typeof r.message?.content === 'string' ? r.message.content : (r.message?.content ?? []).filter((b: { type: string }) => b.type === 'text').map((b: { text: string }) => b.text).join('\n')));
}
