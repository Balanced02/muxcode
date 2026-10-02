// Google Chrome for the agent browser (ARCHITECTURE §5.19, TF 5.14): finding the installed app and its version, the launch flags MuxCode
// always uses (the same every time: Chrome deletes a profile's saved sign-ins when it is opened with a different keychain mode), and whether a
// profile folder is already open in a Chrome process (its SingletonLock).

import { execFile } from 'node:child_process';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MIN_CHROME_MAJOR, type ChromeInstall } from '@shared/browser';

export const CHROME_BUNDLE_ID = 'com.google.Chrome';

export interface FindChromeOptions {
  home: string;
  /** Info.plist as JSON (default: `plutil -convert json -o - <file>`). */
  readPlist?: (file: string) => Promise<Record<string, unknown> | undefined>;
  /** Apps with the bundle id (default: `mdfind`), searched after /Applications and ~/Applications. */
  findByBundleId?: (bundleId: string) => Promise<string[]>;
  /** Default: fs.access(X_OK). */
  isExecutable?: (file: string) => Promise<boolean>;
}

function run(file: string, args: string[], timeoutMs = 5_000): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(file, args, { encoding: 'utf8', timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => resolve(err ? undefined : stdout));
  });
}

async function plutilJson(file: string): Promise<Record<string, unknown> | undefined> {
  const out = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '--', file]);
  if (!out) return undefined;
  try {
    const v = JSON.parse(out) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

async function mdfindApps(bundleId: string): Promise<string[]> {
  const out = await run('/usr/bin/mdfind', [`kMDItemCFBundleIdentifier == '${bundleId}'`]);
  return (out ?? '').split('\n').map((l) => l.trim()).filter((l) => l.endsWith('.app'));
}

/** The installed Google Chrome: /Applications, ~/Applications, then Spotlight; the first app with Chrome's bundle id and an executable. */
export async function findChrome(o: FindChromeOptions): Promise<ChromeInstall> {
  const readPlistRaw = o.readPlist ?? plutilJson;
  const readPlist = async (file: string) => readPlistRaw(file);   // a synchronous throw becomes a rejection
  const isExecutableRaw = o.isExecutable ?? ((file: string) => fsp.access(file, 1 /* X_OK */).then(() => true, () => false));
  const isExecutable = async (file: string) => isExecutableRaw(file).catch(() => false);
  const seen = new Set<string>();
  const tryApp = async (app: string): Promise<ChromeInstall | undefined> => {
    if (seen.has(app)) return undefined;
    seen.add(app);
    const plist = await readPlist(path.join(app, 'Contents', 'Info.plist')).catch(() => undefined);
    if (!plist || plist.CFBundleIdentifier !== CHROME_BUNDLE_ID) return undefined;
    // A plain file name only: the executable must be inside the app's Contents/MacOS.
    const named = typeof plist.CFBundleExecutable === 'string' ? plist.CFBundleExecutable : '';
    if (named.includes('/') || named.includes('\\') || named === '.' || named === '..') return undefined;
    const exe = named || 'Google Chrome';
    const executablePath = path.join(app, 'Contents', 'MacOS', exe);
    if (!(await isExecutable(executablePath))) return undefined;
    const version = typeof plist.CFBundleShortVersionString === 'string' ? plist.CFBundleShortVersionString : undefined;
    const major = version ? Number.parseInt(version, 10) : Number.NaN;
    return {
      found: true, appPath: app, executablePath, ...(version ? { version } : {}),
      ...(Number.isFinite(major) && major < MIN_CHROME_MAJOR ? { tooOld: true } : {}),
    };
  };
  for (const app of [path.join('/Applications', 'Google Chrome.app'), path.join(o.home, 'Applications', 'Google Chrome.app')]) {
    const hit = await tryApp(app);
    if (hit) return hit;
  }
  const spotlight = await (async () => (o.findByBundleId ?? mdfindApps)(CHROME_BUNDLE_ID))().catch(() => [] as string[]);
  for (const app of Array.isArray(spotlight) ? spotlight : []) {
    const hit = await tryApp(app);
    if (hit) return hit;
  }
  return { found: false };
}

/**
 * A headless Chrome sizes its pages from `--window-size`, and its default is 800x600 — which left an agent reading pages through a 756x469
 * viewport, narrow enough to put real sites into their mobile layout. Only passed when headless: a visible window keeps whatever size the
 * owner last gave it.
 */
const HEADLESS_WINDOW = '--window-size=1280,900';

/**
 * Chrome's flags for an agent profile, owned entirely by MuxCode (Playwright's defaults are not used): its own folder, the DevTools pipe (no
 * TCP port another process could use), no first-run or default-browser prompts. Never `--use-mock-keychain` or `--password-store`, which
 * change how cookies are encrypted (a profile opened both ways loses its sign-ins), never `--disable-extensions` (extensions the user adds
 * stay on), never `--no-sandbox` or `--enable-automation`.
 *
 * `--no-startup-window` and the absent start URL are what stop a launch taking the owner's focus: macOS activates an app when it opens its
 * first window, so a Chrome that opens none never comes forward. It costs nothing — `AgentBrowser` creates every tab itself, in the
 * background (§5.19). Playwright only tolerates a context with no pages because `ignoreDefaultArgs` keeps it from waiting for one.
 */
export function agentChromeArgs(profileDir: string, o: { headless: boolean; mockKeychain?: boolean; deviceScale?: number; version?: string }): string[] {
  const ua = o.headless ? chromeUserAgent(o.version) : undefined;
  return [
    `--user-data-dir=${profileDir}`,
    '--remote-debugging-pipe',
    '--no-first-run',
    '--no-default-browser-check',
    '--no-startup-window',
    ...(o.headless ? ['--headless=new', HEADLESS_WINDOW] : []),
    ...(o.headless ? deviceScaleArg(o.deviceScale) : []),
    ...(ua ? [`--user-agent=${ua}`] : []),
    ...mockKeychainArg(o.mockKeychain),
  ];
}

/**
 * The User-Agent this Chrome sends with a window, for the same Chrome without one. A headless Chrome says `HeadlessChrome/154.0.0.0` where
 * the windowed one says `Chrome/154.0.0.0`, and CloudFront's bot rules refuse that word: figma.com/design and /board answered its "403
 * ERROR … Request blocked" page to every headless launch and Figma's own page to every launch with this flag (TF 5.14 [E], Chrome 154).
 * The rest already matches a windowed Chrome: the sec-ch-ua brands name Chromium and Google Chrome, never HeadlessChrome. The flag reaches
 * the request header, navigator.userAgent and workers alike; its cost is that getHighEntropyValues' fullVersionList comes back empty.
 * Chrome reduces its User-Agent to the major version and a frozen macOS token, so the major from Info.plist is all it takes. Nothing else
 * of the agent is hidden: navigator.webdriver stays true, as it should for a browser an agent drives.
 */
export function chromeUserAgent(version: string | undefined): string | undefined {
  const major = version && /^\d+(\.|$)/.test(version) ? Number.parseInt(version, 10) : Number.NaN;
  if (!Number.isFinite(major) || major <= 0) return undefined;
  return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`;
}

/**
 * A headless Chrome renders at scale 1 unless told otherwise, and the in-app browser's frames would then be upscaled on every Retina panel.
 * An emulated scale (Emulation.setDeviceMetricsOverride's deviceScaleFactor) does not help: the screencast ignores it and sends frames at
 * the compositor's real scale, and Playwright's screenshots reset it (TF 5.14 [E]). So the Mac's display scale is a launch flag: pages see
 * devicePixelRatio 2 like in the owner's own Chrome, and agent screenshots ask for CSS pixels (browserTools.ts). A visible window renders
 * at its display's scale by itself. Only 2 is passed; 1 is Chrome's default.
 */
function deviceScaleArg(scale: number | undefined): string[] {
  const n = Math.round(scale ?? 1);
  return n > 1 ? [`--force-device-scale-factor=${Math.min(n, 2)}`] : [];
}

/** The same profile opened for signing in: no DevTools pipe (sites see a normal browser), the same keychain mode. */
export function signInChromeArgs(profileDir: string, url?: string, o: { mockKeychain?: boolean } = {}): string[] {
  return [`--user-data-dir=${profileDir}`, '--no-first-run', '--no-default-browser-check', ...mockKeychainArg(o.mockKeychain), ...(url ? [url] : [])];
}

/**
 * Tests only: with a HOME that isn't the real account's (an E2E world, a temp home) there is no login keychain, so Chrome asks macOS where to
 * store its "Chrome Safe Storage" key — a modal whose "Reset To Defaults" rewrites the user's keychain list. A real profile never passes
 * this: a profile opened once with each keychain mode loses its sign-ins (TF 5.14).
 */
function mockKeychainArg(mockKeychain: boolean | undefined): string[] {
  return mockKeychain ? ['--use-mock-keychain'] : [];
}

/**
 * Whether a Chrome process already has the profile folder open: `SingletonLock` is a symlink to `<hostname>-<pid>` while it runs (a crash
 * can leave it behind, so the process must be alive on this host).
 */
export async function profileInUse(profileDir: string, o: { hostname?: string; alive?: (pid: number) => boolean } = {}): Promise<boolean> {
  let target: string;
  try {
    target = await fsp.readlink(path.join(profileDir, 'SingletonLock'));
  } catch {
    return false;
  }
  const m = /^(.*)-(\d+)$/.exec(target);
  if (!m || m[1] !== (o.hostname ?? os.hostname())) return false;
  const pid = Number(m[2]);
  const alive = o.alive ?? ((p: number) => {
    try {
      process.kill(p, 0);
      return true;
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'EPERM';
    }
  });
  return pid > 0 && alive(pid);
}
