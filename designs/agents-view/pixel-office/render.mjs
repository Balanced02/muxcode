// Renders page.html (the pixel office) to overview.png and closeup.png in designs/exports/agents-view/pixel-office/
// (gitignored).
//
//   node render.mjs                      -> overview.png + closeup.png
//   node render.mjs overview             -> just one view
//   node render.mjs crop overview x y w h  -> a debug crop, written to the OS temp dir (not the repo)
//
// Serves the repo root on 127.0.0.1 (so the Geist TTFs under node_modules load without file:// CORS
// trouble) and drives the installed Chrome headless with a throwaway profile dir. CHROME overrides the Chrome path.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const outDir = path.join(repo, 'designs/exports/agents-view', path.basename(here));
const { chromium } = await import(pathToFileURL(path.join(repo, 'node_modules/playwright-core/index.mjs')).href);

const types = { '.html': 'text/html; charset=utf-8', '.ttf': 'font/ttf', '.js': 'text/javascript', '.mjs': 'text/javascript' };
const server = http.createServer((req, res) => {
  const url = decodeURIComponent(new URL(req.url, 'http://local').pathname);
  const file = path.normalize(path.join(repo, url));
  if (!file.startsWith(repo)) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': types[path.extname(file)] || 'application/octet-stream' });
    res.end(buf);
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;

const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pixel-office-chrome-'));
const ctx = await chromium.launchPersistentContext(userDataDir, {
  executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  viewport: { width: 1600, height: 1000 },
  deviceScaleFactor: 1,
});
const page = await ctx.newPage();
page.on('console', (m) => console.log('[page]', m.text()));
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
const rel = path.relative(repo, path.join(here, 'page.html')).split(path.sep).join('/');

async function load(view) {
  await page.goto(`http://127.0.0.1:${port}/${rel}?view=${view}`);
  await page.waitForFunction(() => window.__ready === true, null, { timeout: 30000 });
}

try {
  const args = process.argv.slice(2);
  if (args[0] === 'crop') {
    const [, view, x, y, w, h] = args;
    await load(view);
    const out = path.join(os.tmpdir(), `pixel-office-crop-${view}-${x}-${y}.png`);
    await page.screenshot({ path: out, clip: { x: +x, y: +y, width: +w, height: +h } });
    console.log(out);
  } else {
    const views = args.length ? args : ['overview', 'closeup'];
    fs.mkdirSync(outDir, { recursive: true });
    for (const v of views) {
      await load(v);
      await page.screenshot({ path: path.join(outDir, `${v}.png`) });
      console.log('wrote', path.join(outDir, `${v}.png`));
    }
  }
} finally {
  await ctx.close();
  server.close();
  fs.rmSync(userDataDir, { recursive: true, force: true });
}
