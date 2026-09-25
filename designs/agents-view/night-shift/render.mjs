// Night shift: regenerate the sample. Everything is written to designs/exports/agents-view/night-shift/ (gitignored).
//   node render.mjs            textures -> Blender -> compose (overview.png, closeup.png)
//   node render.mjs textures   only the monitor faces and skyline (build/*.png)
//   node render.mjs blender    only the Blender renders (build/*_raw.png, build/anchors.json)
//   node render.mjs compose    only the post pass and HUD (overview.png, closeup.png)
// Chrome runs headless with a throwaway profile; it never touches the owner's own profile.
// CHROME and BLENDER override the default macOS app locations.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, "../../..");
const { chromium } = await import(pathToFileURL(path.join(repo, "node_modules/playwright-core/index.mjs")).href);
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const BLENDER = process.env.BLENDER || "/Applications/Blender.app/Contents/MacOS/Blender";
const out = path.join(repo, "designs/exports/agents-view", path.basename(here));
const build = path.join(out, "build");
fs.mkdirSync(build, { recursive: true });

const stage = process.argv[2] || "all";

async function withBrowser(fn) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "nightshift-chrome-"));
  const ctx = await chromium.launchPersistentContext(profile, {
    executablePath: CHROME, headless: true, deviceScaleFactor: 2, args: ["--allow-file-access-from-files"],
  });
  try { await fn(ctx); } finally { await ctx.close(); fs.rmSync(profile, { recursive: true, force: true }); }
}

async function textures() {
  await withBrowser(async (ctx) => {
    for (const s of ["A", "B", "C", "D", "E", "sky"]) {
      const page = await ctx.newPage();
      const sky = s === "sky";
      await page.setViewportSize(sky ? { width: 2048, height: 768 } : { width: 1600, height: 1000 });
      await page.goto(pathToFileURL(path.join(here, "screens.html")).href + `?s=${s}`);
      await page.evaluate(() => document.fonts.ready);
      await page.waitForTimeout(150);
      await page.screenshot({ path: path.join(build, `screen_${s}.png`), scale: "device" });
      await page.close();
    }
  });
  console.log("textures ok");
}

function blender() {
  for (const view of ["overview", "closeup"]) {
    const r = spawnSync(BLENDER, ["--background", "--factory-startup", "--python", path.join(here, "scene.py"), "--", view], {
      stdio: ["ignore", "pipe", "pipe"], encoding: "utf8", maxBuffer: 64 * 1024 * 1024,
    });
    const tail = (r.stdout + r.stderr).split("\n").filter((l) => /Error|error|Traceback|NS:|Saved/.test(l)).slice(-12).join("\n");
    console.log(`blender ${view}: exit ${r.status}\n${tail}`);
    if (r.status !== 0) process.exit(1);
  }
}

async function compose() {
  const anchors = JSON.parse(fs.readFileSync(path.join(build, "anchors.json"), "utf8"));
  await withBrowser(async (ctx) => {
    for (const view of ["overview", "closeup"]) {
      const raw = "data:image/png;base64," + fs.readFileSync(path.join(build, `${view}_raw.png`)).toString("base64");
      const page = await ctx.newPage();
      await page.setViewportSize({ width: 1600, height: 1000 });
      await page.addInitScript(({ raw, anchors, view }) => { window.__RAW = raw; window.__ANCHORS = anchors; window.__VIEW = view; },
        { raw, anchors, view });
      await page.goto(pathToFileURL(path.join(here, "compose.html")).href);
      await page.waitForFunction(() => window.__READY === true, null, { timeout: 30000 });
      await page.screenshot({ path: path.join(out, `${view}.png`), scale: "css" });
      await page.close();
    }
  });
  console.log("compose ok ->", out);
}

if (stage === "all" || stage === "textures") await textures();
if (stage === "all" || stage === "blender") blender();
if (stage === "all" || stage === "compose") await compose();
