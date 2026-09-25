// iso-studio sample pipeline (design concept, not product code). Everything is written to
// designs/exports/agents-view/iso-studio/ (gitignored); nothing lands next to this file.
//   node render.mjs           screens -> blender -> compose (the default)
//   node render.mjs screens   -> build/tex/screen_A..F.png   (monitor textures, from screens.html)
//   node render.mjs blender   -> build/base_overview.png, build/base_closeup.png, build/anchors.json   (scene.py, headless)
//   node render.mjs compose   -> overview.png, closeup.png  (Blender renders + app-chrome overlay, from page.html)
// Headless Chrome with a throwaway profile dir; it never uses the owner's Chrome profile and never takes focus.
// CHROME and BLENDER override the default macOS app locations.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const { chromium } = await import(pathToFileURL(path.join(root, "node_modules/playwright-core/index.mjs")).href);
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BLENDER = process.env.BLENDER || "/Applications/Blender.app/Contents/MacOS/Blender";
const out = path.join(root, "designs/exports/agents-view", path.basename(here));
const build = path.join(out, "build");
fs.mkdirSync(path.join(build, "tex"), { recursive: true });

const mode = process.argv[2] || "all";

async function withPage(fn) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iso-studio-chrome-"));
  const ctx = await chromium.launchPersistentContext(tmp, {
    executablePath: CHROME,
    headless: true,
    viewport: { width: 1600, height: 1000 },
    deviceScaleFactor: 1,
    args: ["--allow-file-access-from-files"],
  });
  try { await fn(await ctx.newPage()); } finally { await ctx.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
}

async function screens() {
  await withPage(async (page) => {
    for (const s of ["A", "B", "C", "D", "E", "F"]) {
      await page.goto(pathToFileURL(path.join(here, "screens.html")).href + `?s=${s}`);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(build, "tex", `screen_${s}.png`) });
      console.log("screen", s);
    }
  });
}

function blender() {
  const r = spawnSync(BLENDER, ["--background", "--factory-startup", "--python", path.join(here, "scene.py")], {
    stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
  });
  const tail = (r.stdout + r.stderr).split("\n").filter((l) => /Error|error|Traceback|Saved|^done/.test(l)).slice(-12).join("\n");
  console.log(`blender: exit ${r.status}\n${tail}`);
  if (r.status !== 0) process.exit(1);
}

async function compose() {
  const anchors = JSON.parse(fs.readFileSync(path.join(build, "anchors.json"), "utf8"));
  await withPage(async (page) => {
    await page.addInitScript((a) => { window.__anchors = a; }, anchors);
    for (const view of ["overview", "closeup"]) {
      await page.goto(pathToFileURL(path.join(here, "page.html")).href + `?view=${view}`);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForFunction(() => window.__ready === true, null, { timeout: 10000 });
      await page.evaluate(() => Promise.all([...document.images].map((img) => img.decode().catch(() => {}))));
      await page.screenshot({ path: path.join(out, `${view}.png`) });
      console.log("wrote", path.join(out, `${view}.png`));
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
