// Renders the "Command deck" sample with headless Chrome and headless Blender.
// Everything is written to designs/exports/agents-view/control-room/ (gitignored); nothing lands next to this file.
//   node render.mjs           screens -> blender -> compose (the default)
//   node render.mjs screens   -> build/tex/A.png .. build/tex/E.png, build/tex/W.png (monitor textures for scene.py)
//   node render.mjs blender   -> build/render_overview.png, build/render_closeup.png, build/anchors.json (scene.py)
//   node render.mjs compose   -> overview.png, closeup.png (Blender renders + app-styled HUD overlay)
// Uses a throwaway user-data-dir; never a real Chrome profile. CHROME and BLENDER override the default macOS app
// locations; CR_ONLY and CR_SAMPLES are passed through to scene.py.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const { chromium } = await import(pathToFileURL(join(root, 'node_modules/playwright-core/index.mjs')).href);
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BLENDER = process.env.BLENDER || '/Applications/Blender.app/Contents/MacOS/Blender';
const out = join(root, 'designs/exports/agents-view', basename(here));
const build = join(out, 'build');
mkdirSync(join(build, 'tex'), { recursive: true });

const mode = process.argv[2] || 'all';

async function withPage(opts, fn) {
  const userDataDir = mkdtempSync(join(tmpdir(), 'cr-sample-'));
  const ctx = await chromium.launchPersistentContext(userDataDir, {
    executablePath: CHROME,
    headless: true,
    args: ['--allow-file-access-from-files', '--disable-extensions'],
    ...opts,
  });
  try { await fn(await ctx.newPage()); } finally { await ctx.close(); rmSync(userDataDir, { recursive: true, force: true }); }
}

async function screens() {
  await withPage({ viewport: { width: 1600, height: 800 }, deviceScaleFactor: 2 }, async (page) => {
    for (const id of ['A', 'B', 'C', 'D', 'E', 'W']) {
      await page.goto(pathToFileURL(join(here, 'screens.html')).href + `?s=${id}`);
      await page.evaluate(() => document.fonts.ready);
      await page.locator(`#${id}`).screenshot({ path: join(build, 'tex', `${id}.png`) });
      console.log('wrote build/tex/' + id + '.png');
    }
  });
}

function blender() {
  const r = spawnSync(BLENDER, ['--background', '--factory-startup', '--python', join(here, 'scene.py')], {
    stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  const tail = (r.stdout + r.stderr).split('\n').filter((l) => /Error|error|Traceback|Saved|^rendered/.test(l)).slice(-12).join('\n');
  console.log(`blender: exit ${r.status}\n${tail}`);
  if (r.status !== 0) process.exit(1);
}

async function compose() {
  // projected 3D anchors written by scene.py, so DOM labels land on the right monitors
  const anchors = readFileSync(join(build, 'anchors.json'), 'utf8');
  await withPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 }, async (page) => {
    await page.addInitScript(`window.ANCHORS = ${anchors};`);
    for (const name of ['overview', 'closeup']) {
      await page.goto(pathToFileURL(join(here, `${name}.html`)).href);
      await page.evaluate(() => document.fonts.ready);
      await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode().catch(() => {}))));
      await page.waitForTimeout(150);
      await page.screenshot({ path: join(out, `${name}.png`) });
      console.log('wrote ' + join(out, `${name}.png`));
    }
  });
}

if (!['all', 'screens', 'blender', 'compose'].includes(mode)) {
  console.error(`unknown step "${mode}": use screens, blender, compose or nothing for all three`);
  process.exit(2);
}
if (mode === 'all' || mode === 'screens') await screens();
if (mode === 'all' || mode === 'blender') blender();
if (mode === 'all' || mode === 'compose') await compose();
