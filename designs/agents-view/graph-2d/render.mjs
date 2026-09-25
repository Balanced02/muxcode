// Renders page.html to overview.png and closeup.png (1600x1000) with headless Chrome.
// Usage (from anywhere): node designs/agents-view/graph-2d/render.mjs [overview|closeup]
// Writes to designs/exports/agents-view/graph-2d/ (gitignored). DSF=2 renders at 2x; CHROME overrides the Chrome path.
// Uses the repo's playwright-core and a throwaway user-data-dir, never a real Chrome profile.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const outDir = join(repo, 'designs/exports/agents-view', basename(here));
mkdirSync(outDir, { recursive: true });
const { chromium } = await import(pathToFileURL(join(repo, 'node_modules/playwright-core/index.mjs')).href);

const profile = mkdtempSync(join(tmpdir(), 'graph2d-'));
const ctx = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  viewport: { width: 1600, height: 1000 },
  deviceScaleFactor: Number(process.env.DSF ?? 1),
  args: ['--allow-file-access-from-files', '--disable-extensions', '--no-first-run', '--no-default-browser-check'],
});

try {
  const page = await ctx.newPage();
  page.on('console', (m) => console.log('[page]', m.text()));
  page.on('pageerror', (e) => console.error('[pageerror]', e.message));
  const only = process.argv[2];
  for (const view of ['overview', 'closeup']) {
    if (only && only !== view) continue;
    await page.goto(pathToFileURL(join(here, 'page.html')).href + '?view=' + view);
    await page.waitForFunction(() => window.__ready === true, null, { timeout: 15000 });
    const out = join(outDir, `${view}.png`);
    await page.screenshot({ path: out, clip: { x: 0, y: 0, width: 1600, height: 1000 } });
    console.log('wrote', out);
  }
} finally {
  await ctx.close();
  rmSync(profile, { recursive: true, force: true });
}
