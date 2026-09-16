#!/usr/bin/env node
// Screenshot a renderer page (plain browser + mock backend) with Playwright Chromium, for visual QA against designs/exports.
//
// Usage:
//   node tests/ui/shoot.mjs --url <url> --out <file.png> [--theme dark|light] [--width 1440] [--height 900]
//                           [--wait-for <css selector>] [--actions '<json>'] [--full-page] [--timeout 20000] [--delay 250]
//
//   --url        page to load, e.g. http://localhost:5301/#/gallery (a `theme=` query is added to the hash when --theme is set)
//   --out        PNG path; parent dirs are created (use test-results/ui/<area>/…, gitignored)
//   --theme      dark (default) | light. Sets prefers-color-scheme and the `?theme=` hash param the renderer honours.
//   --width/--height  viewport, default 1440×900 (the design size)
//   --wait-for   CSS selector to wait for before acting/shooting (default: #root > *)
//   --actions    JSON array run in order before the screenshot:
//                  {"click": "<selector>"}               click an element
//                  {"type": "<text>", "into": "<sel>"}   fill an input (or type into the focused element without "into")
//                  {"press": "Meta+K"}                   keyboard press (Playwright key syntax)
//                  {"hover": "<selector>"}               hover an element
//                  {"mousedown": [x, y]}                 move there and press the left button (drag start)
//                  {"mousemove": [x, y], "steps": 8}     move the mouse (while pressed: a drag)
//                  {"mouseup": true}                     release the button
//                  {"wait": 300}                         wait N ms, or {"wait": "<selector>"} for an element
//                  {"scroll": 900, "in": "<selector>"}   set scrollTop of an element (default: the first Radix scroll viewport, else the window)
//   --full-page  capture the full scrollable page
//   --delay      ms to wait after actions before the screenshot (animations), default 250
//
// Examples:
//   node tests/ui/shoot.mjs --url 'http://localhost:5301/#/gallery' --out test-results/ui/foundation/gallery-dark.png
//   node tests/ui/shoot.mjs --url 'http://localhost:5301/#/s/conv-carer-home' --theme light --out test-results/ui/foundation/shell-light.png
//   node tests/ui/shoot.mjs --url 'http://localhost:5301/#/home' --actions '[{"press":"Meta+K"},{"wait":200}]' --out test-results/ui/palette.png
//
// Browser: SHOOT_CHROMIUM_PATH when set; else Playwright's bundled Chromium (`npx playwright install chromium`), falling back to
// the newest cached Chromium / headless shell under ~/Library/Caches/ms-playwright when that is missing.

import { chromium } from 'playwright';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

function parseArgs(argv) {
  const out = { theme: 'dark', width: 1440, height: 900, timeout: 20_000, delay: 250, fullPage: false, actions: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`missing value for ${a}`);
      return v;
    };
    switch (a) {
      case '--url': out.url = next(); break;
      case '--out': out.out = next(); break;
      case '--theme': out.theme = next(); break;
      case '--width': out.width = Number(next()); break;
      case '--height': out.height = Number(next()); break;
      case '--wait-for': out.waitFor = next(); break;
      case '--actions': out.actions = JSON.parse(next()); break;
      case '--timeout': out.timeout = Number(next()); break;
      case '--delay': out.delay = Number(next()); break;
      case '--full-page': out.fullPage = true; break;
      case '-h': case '--help': out.help = true; break;
      default: throw new Error(`unknown argument ${a}`);
    }
  }
  return out;
}

function withTheme(url, theme) {
  const u = new URL(url);
  const hash = u.hash.replace(/^#/, '');
  const [path, query = ''] = hash.split('?');
  const params = new URLSearchParams(query);
  params.set('theme', theme);
  u.hash = `${path || '/'}?${params.toString()}`;
  return u.toString();
}

function cachedChromium() {
  if (process.env.SHOOT_CHROMIUM_PATH) return process.env.SHOOT_CHROMIUM_PATH;
  const root = join(homedir(), 'Library/Caches/ms-playwright');
  if (!existsSync(root)) return undefined;
  const dirs = readdirSync(root).sort((a, b) => Number(b.split('-').at(-1)) - Number(a.split('-').at(-1)));
  const candidates = [];
  for (const d of dirs) {
    if (d.startsWith('chromium_headless_shell-')) candidates.push(join(root, d, 'chrome-headless-shell-mac-arm64/chrome-headless-shell'), join(root, d, 'chrome-headless-shell-mac-x64/chrome-headless-shell'));
    if (d.startsWith('chromium-')) candidates.push(join(root, d, 'chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing'), join(root, d, 'chrome-mac/Chromium.app/Contents/MacOS/Chromium'));
  }
  return candidates.find((p) => existsSync(p));
}

async function launch() {
  // An explicit override wins (no failed launch attempt first).
  if (process.env.SHOOT_CHROMIUM_PATH) return chromium.launch({ headless: true, executablePath: process.env.SHOOT_CHROMIUM_PATH });
  try {
    return await chromium.launch({ headless: true });
  } catch (err) {
    const executablePath = cachedChromium();
    if (!executablePath) throw err;
    console.error(`[shoot] bundled Chromium unavailable, using ${executablePath}`);
    return chromium.launch({ headless: true, executablePath });
  }
}

async function runAction(page, action, timeout) {
  if ('click' in action) return page.click(action.click, { timeout });
  if ('hover' in action) return page.hover(action.hover, { timeout });
  if ('press' in action) return page.keyboard.press(action.press);
  // Mouse steps for drag states (resize handles): coordinates are viewport pixels.
  if ('mousemove' in action) return page.mouse.move(action.mousemove[0], action.mousemove[1], { steps: action.steps ?? 1 });
  if ('mousedown' in action) {
    await page.mouse.move(action.mousedown[0], action.mousedown[1]);
    return page.mouse.down();
  }
  if ('mouseup' in action) return page.mouse.up();
  if ('type' in action) {
    if (action.into) return page.fill(action.into, action.type, { timeout });
    return page.keyboard.type(action.type);
  }
  if ('scroll' in action) {
    return page.evaluate(({ y, sel }) => {
      const el = sel ? document.querySelector(sel) : document.querySelector('[data-radix-scroll-area-viewport]');
      if (el) el.scrollTop = y;
      else window.scrollTo(0, y);
    }, { y: action.scroll, sel: action.in });
  }
  if ('wait' in action) {
    if (typeof action.wait === 'number') return page.waitForTimeout(action.wait);
    return page.waitForSelector(action.wait, { timeout });
  }
  throw new Error(`unknown action ${JSON.stringify(action)}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help || !args.url || !args.out) {
    console.log('usage: node tests/ui/shoot.mjs --url <url> --out <file.png> [--theme dark|light] [--width 1440] [--height 900] [--wait-for <sel>] [--actions <json>] [--full-page]');
    process.exit(args.help ? 0 : 2);
  }
  if (args.theme !== 'dark' && args.theme !== 'light') throw new Error('--theme must be dark or light');

  const browser = await launch();
  const errors = [];
  try {
    const context = await browser.newContext({
      viewport: { width: args.width, height: args.height },
      deviceScaleFactor: 1,
      colorScheme: args.theme,
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) errors.push(`console: ${m.text()}`);
    });
    page.on('response', (r) => {
      if (r.status() >= 400 && !r.url().endsWith('/favicon.ico')) errors.push(`http ${r.status()}: ${r.url()}`);
    });
    await page.goto(withTheme(args.url, args.theme), { waitUntil: 'networkidle', timeout: args.timeout });
    await page.waitForSelector(args.waitFor ?? '#root > *', { timeout: args.timeout });
    await page.evaluate(() => document.fonts?.ready);
    for (const action of args.actions) await runAction(page, action, args.timeout);
    if (args.delay > 0) await page.waitForTimeout(args.delay);
    const out = resolve(args.out);
    mkdirSync(dirname(out), { recursive: true });
    await page.screenshot({ path: out, fullPage: args.fullPage });
    console.log(`[shoot] ${out} (${args.width}×${args.height}, ${args.theme})`);
    for (const e of errors) console.error(`[shoot] ${e}`);
  } finally {
    await browser.close();
  }
}

main().catch((err) => {
  console.error(`[shoot] ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
