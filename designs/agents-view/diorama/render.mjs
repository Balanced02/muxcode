// Renders the diorama sample with headless Chrome (playwright-core from the repo root) and headless Blender.
// Everything is written to designs/exports/agents-view/diorama/ (gitignored); nothing lands next to this file.
//   node render.mjs           screens -> blender -> compose (the default)
//   node render.mjs screens   -> build/tex/A.png..E.png (monitor textures that scene.py maps onto the screens)
//   node render.mjs blender   -> build/overview_raw.png, build/closeup_raw.png, build/labels.json (scene.py)
//   node render.mjs compose   -> overview.png, closeup.png (Blender renders + crisp in-app labels from compose.html)
// Headless only, with a throwaway user-data-dir; never the owner's Chrome profile.
// CHROME and BLENDER override the default macOS app locations.
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../..");
const { chromium } = await import(pathToFileURL(join(root, "node_modules/playwright-core/index.mjs")).href);
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BLENDER = process.env.BLENDER || "/Applications/Blender.app/Contents/MacOS/Blender";
const out = join(root, "designs/exports/agents-view", basename(here));
const build = join(out, "build");
mkdirSync(join(build, "tex"), { recursive: true });

const mode = process.argv[2] ?? "all";

async function withContext(fn) {
  const profile = mkdtempSync(join(tmpdir(), "diorama-chrome-"));
  const ctx = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME,
    headless: true,
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    args: ["--allow-file-access-from-files", "--hide-scrollbars"],
  });
  try { await fn(ctx); } finally { await ctx.close(); rmSync(profile, { recursive: true, force: true }); }
}

async function screens() {
  await withContext(async (ctx) => {
    // A is the one the closeup reads, so it gets a 2x texture.
    for (const [id, scale] of [["A", 2], ["B", 1.25], ["C", 1.25], ["D", 1], ["E", 1]]) {
      const page = await ctx.newPage();
      await page.setViewportSize({ width: 1280, height: 800 });
      const cdp = await ctx.newCDPSession(page);
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: scale, mobile: false });
      await page.goto(pathToFileURL(join(here, "screens.html")).href + "#" + id);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(150);
      await page.screenshot({ path: join(build, "tex", `${id}.png`) });
      await page.close();
      console.log("tex", id);
    }
  });
}

function blender() {
  const r = spawnSync(BLENDER, ["--background", "--factory-startup", "--python", join(here, "scene.py")], {
    stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
  });
  const tail = (r.stdout + r.stderr).split("\n").filter((l) => /Error|error|Traceback|Saved|^rendered/.test(l)).slice(-12).join("\n");
  console.log(`blender: exit ${r.status}\n${tail}`);
  if (r.status !== 0) process.exit(1);
}

async function compose() {
  const labels = JSON.parse(readFileSync(join(build, "labels.json"), "utf8"));
  await withContext(async (ctx) => {
    for (const shot of ["overview", "closeup"]) {
      if (!existsSync(join(build, `${shot}_raw.png`))) throw new Error(`missing ${join(build, `${shot}_raw.png`)}`);
      const page = await ctx.newPage();
      await page.setViewportSize({ width: 1600, height: 1000 });
      await page.goto(pathToFileURL(join(here, "compose.html")).href + "#" + shot);
      await page.evaluate((l) => window.draw(l), labels);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(250);
      await page.screenshot({ path: join(out, `${shot}.png`) });
      await page.close();
      console.log("composed", join(out, `${shot}.png`));
    }
  });
}

if (!["all", "screens", "blender", "compose"].includes(mode)) {
  console.error(`unknown step "${mode}": use screens, blender, compose or nothing for all three`);
  process.exit(2);
}
if (mode === "all" || mode === "screens") await screens();
if (mode === "all" || mode === "blender") blender();
if (mode === "all" || mode === "compose") await compose();
