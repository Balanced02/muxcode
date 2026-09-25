// Screenshots of the session Agents tab's views (DESIGN §6.1 "Agents view styles") against the mock, for comparing by eye with the
// drawn samples (designs/exports/agents-office-samples/{graph-2d,night-shift}/{overview,closeup}.png).
//
// Usage: start the renderer on the mock first (`npm run dev:web`, or any port), then
//   node apps/desktop/tools/agents-shots.mjs [baseUrl]            (default http://localhost:5174/)
// Env: THEMES=dark,light (default both) · CROWD=1 also shoots `&agents=crowd` · CHROME=<path> overrides the Chrome binary ·
//      ONLY=graph,panel,office,edit,subagents,list shoots only those groups · DSF=2 for retina shots.
// Writes designs/exports/agents-view/app/*.png (gitignored). Uses the repo's playwright-core and a throwaway user-data-dir, never a
// real Chrome profile, and only the mock (`?mock=default`): no real account or session is touched.
//
// What it covers: the Graph at each density (rail at 520, standard at the mock's default 990 px column and at 1352, compact or
// standard at 832; each shot logs the density it got), the big monitor panel, the Sub-agents scope in Graph and Office, the
// Office overview and close-up, the close-up on an Edit (the sample's close-up: a mock agent's Edit lasts about 2 s of its
// loop, so it waits for one), and the List.
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const repo = resolve(here, '../../..');
const outDir = join(repo, 'designs/exports/agents-view/app');
mkdirSync(outDir, { recursive: true });
const { chromium } = await import(pathToFileURL(join(repo, 'node_modules/playwright-core/index.mjs')).href);

const base = (process.argv[2] || 'http://localhost:5174/').replace(/\/?$/, '/');
const themes = (process.env.THEMES || 'dark,light').split(',').map((t) => t.trim()).filter(Boolean);
const only = (process.env.ONLY || '').split(',').map((t) => t.trim()).filter(Boolean);
const want = (group) => only.length === 0 || only.includes(group);
/** Main-column widths the Graph is laid out for (plan §2.3): the rail, compact or standard, the mock's default column, and wide. */
const WIDTHS = [520, 832, 990, 1352];
const HEIGHT = 1000;

const profile = mkdtempSync(join(tmpdir(), 'agents-shots-'));
const ctx = await chromium.launchPersistentContext(profile, {
  executablePath: process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
  viewport: { width: 1600, height: HEIGHT },
  deviceScaleFactor: Number(process.env.DSF ?? 1),
  // Office needs WebGL 2 on the GPU (a software rasteriser fails its probe): headless Chrome on a Mac gets it through ANGLE/Metal.
  args: ['--disable-extensions', '--no-first-run', '--no-default-browser-check', '--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'],
});

/** Polls for `selector` until it appears or `ms` passes (the mock's agents change state on their own loop). */
async function waitFor(page, selector, ms) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    const el = await page.$(selector);
    if (el) return el;
    await page.waitForTimeout(250);
  }
  return null;
}

async function pickScope(page, name) {
  const picker = await page.$('[aria-label="Show agents of"]');
  if (!picker) return false;
  await picker.click();
  const option = page.getByRole('option', { name });
  if (!(await option.count())) {
    await page.keyboard.press('Escape');
    return false;
  }
  await option.first().click();
  await page.waitForTimeout(600);
  return true;
}

async function open(page, { theme, crowd, width, scope }) {
  const url = `${base}#/s/conv-carer-home/agents?mock=default&theme=${theme}${crowd ? '&agents=crowd' : ''}`;
  await page.setViewportSize({ width: 1600, height: HEIGHT });
  // A fresh document every time: a hash-only navigation would keep the mock (and `?agents=`) and the tab's in-memory view choice.
  await page.goto('about:blank');
  await page.goto(url);
  await page.waitForSelector('[data-testid="agents-tab"]', { timeout: 15_000 });
  // Size the window so the tab's main column is `width` wide (the sidebar and panels take the rest).
  for (let i = 0; i < 3; i++) {
    const w = await page.$eval('[data-testid="agents-tab"]', (el) => el.getBoundingClientRect().width);
    const vp = page.viewportSize();
    if (Math.abs(w - width) < 2) break;
    await page.setViewportSize({ width: Math.max(360, Math.round(vp.width + (width - w))), height: HEIGHT });
    await page.waitForTimeout(150);
  }
  // The crowd workflow ties the verify workflow on live agents and is older, so it is not the default scope: pick it.
  if (crowd) await pickScope(page, /Sweep the berth fixtures/);
  if (scope && !(await pickScope(page, scope))) console.error(`[shots] no scope ${scope} to pick`);
  await page.waitForTimeout(600);
}

async function shoot(page, name) {
  const out = join(outDir, `${name}.png`);
  await page.screenshot({ path: out });
  const density = await page.$eval('[data-testid="agents-graph"]', (el) => el.getAttribute('data-density')).catch(() => undefined);
  console.log('wrote', out, density ? `(graph density: ${density})` : '');
}

async function pickView(page, label) {
  const button = page.locator('[aria-label="Agents view"] button:not([aria-disabled="true"])', { hasText: label });
  if (!(await button.count())) return false;
  await button.first().click();
  return true;
}

async function officeReady(page) {
  await page.waitForSelector('[data-office-ready]', { timeout: 30_000 }).catch(() => console.error('[shots] Office never became ready'));
  await page.waitForTimeout(800);
}

try {
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.error('[pageerror]', e.message));
  for (const theme of themes) {
    for (const crowd of process.env.CROWD ? [false, true] : [false]) {
      const tag = `${theme}${crowd ? '-crowd' : ''}`;
      if (want('graph')) {
        for (const width of WIDTHS) {
          await open(page, { theme, crowd, width });
          await shoot(page, `graph-${width}-${tag}`);
        }
      }
      // The big monitor panel, opened from an agent that is editing when there is one (the diff), at the widest layout.
      if (want('panel')) {
        await open(page, { theme, crowd, width: 1352 });
        const card = (await waitFor(page, '[data-testid="agent-card"][aria-label*="Editing"]', 15_000))
          ?? (await page.$('[data-testid="agent-card"][data-state="working"]'))
          ?? (await page.$('[data-testid="agent-card"]'));
        if (card) {
          await card.click();
          await page.waitForSelector('[data-testid="monitor-panel"]', { timeout: 5_000 });
          await page.waitForTimeout(300);
          await shoot(page, `graph-panel-${tag}`);
          await page.keyboard.press('Escape');
        }
      }
      // The standalone sub-agents: one column wrapped into lanes in the Graph, one "Agents" segment in the Office strip.
      if (want('subagents') && !crowd) {
        await open(page, { theme, width: 990, scope: /Sub-agents/ });
        await shoot(page, `graph-subagents-${tag}`);
        if (await pickView(page, 'Office')) {
          await officeReady(page);
          await shoot(page, `office-subagents-${tag}`);
        }
      }
      // Office, when this build offers it (the toggle item is not aria-disabled).
      if (want('office') || want('edit')) {
        await open(page, { theme, crowd, width: 1352 });
        if (await pickView(page, 'Office')) {
          await officeReady(page);
          if (want('office')) await shoot(page, `office-${tag}`);
          // The close-up: a writing agent's tag when there is one, else a working one; the crisp DOM monitor appears once the camera
          // has settled.
          const tagButton = (await waitFor(page, '[data-testid="office-tag"] button[aria-label*="Writing"]', 15_000))
            ?? (await page.$('[data-testid="office-tag"] button[data-state="working"]'))
            ?? (await page.$('[data-testid="office-tag"] button'));
          if (tagButton) {
            await tagButton.click();
            await page.waitForSelector('[data-testid="office-closeup-monitor"]', { timeout: 10_000 }).catch(() => undefined);
            await page.waitForTimeout(400);
            if (want('office')) await shoot(page, `office-closeup-${tag}`);
            // The same desk on an Edit: the mock loops Read → think → Edit → Bash, so wait for the diff on its monitor.
            if (want('edit')) {
              const edit = await waitFor(page, '[data-testid="office-closeup-monitor"] [data-screen="edit"]', 25_000);
              if (edit) {
                await page.waitForTimeout(150);
                await shoot(page, `office-closeup-edit-${tag}`);
              } else console.error('[shots] no Edit on the close-up desk within 25 s');
            }
            await page.keyboard.press('Escape');
          }
        }
      }
      if (want('list')) {
        await open(page, { theme, crowd, width: 1352 });
        if (await pickView(page, 'List')) {
          await page.waitForTimeout(300);
          await shoot(page, `list-${tag}`);
        }
      }
    }
  }
} finally {
  await ctx.close();
  rmSync(profile, { recursive: true, force: true });
}
