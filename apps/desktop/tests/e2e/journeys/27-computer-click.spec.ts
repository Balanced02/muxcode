// Journey 27: Claude clicks in an app on the Mac (ARCHITECTURE §5.21 "Clicking: main's side", plan §8.3), with the fake helper and hidden
// overlays: nothing here posts a real event — the fake only logs, with its exact global points, what the helper would have posted.
// Settings and setup offer "Grant Accessibility to the helper" while the helper lacks it (setup never needs it); Claude asks to click in
// Preview and the card offers Click, preselected, with the same button — it asks for the HELPER's Accessibility, never MuxCode's; the
// grant, given while the helper runs, reaches clicking at once: the running helper's posting reading is its launch's (TF 5.17,
// 2026-09-29), so it asks to be relaunched and main relaunches it, no button pressed and nothing asked of macOS. Allow clicking: click, double_click, scroll and drag land on the exact global points of the screenshot's pixels; the rows say what was done;
// the overlay says the session controls the Mac. The refusals, each with nothing posted and a plain row: another app on top, MuxCode's own
// window, a window that moved since the screenshot, the Stop pill. While the owner uses the Mac an action is held — the session and the
// overlay show paused, with the held target — and goes when the owner stops; if the screen changed meanwhile it is not done, with a new
// screenshot. Esc twice and the overlay's Stop pill end a hold, nothing posted. Placeholder apps only.
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { computerPolicyDocument } from '@shared/computer';
import {
  accountsByAlias, addProjectViaApi, computerEvents, computerRequests, createSessionViaApi, createWorld, disposeWorld, gotoHash, launch,
  mainDisplayOverlayPage, mux, overlayPage, overlayPageWith, sendMessage, setComputerWorld, setupAccountsViaApi, shoot, waitIdle,
  type ConversationLite, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched;
let session: ConversationLite;

const PREVIEW = { id: 201, bundleId: 'com.apple.Preview', frame: { x: 120, y: 90, w: 900, h: 640 }, displayId: 1, title: 'Report.pdf' };
const NOTES = { id: 202, bundleId: 'com.apple.Notes', frame: { x: 700, y: 200, w: 600, h: 500 }, displayId: 1, title: 'Groceries' };
const PREVIEW_APP = { bundleId: 'com.apple.Preview', name: 'Preview', teamId: null, pid: 4102, category: null, signed: true, platform: true, active: true };
const NOTES_APP = { bundleId: 'com.apple.Notes', name: 'Notes', teamId: null, pid: 4103, category: null, signed: true, platform: true };
/** The fake's screenshot of Preview alone: its window ± 8 pt, fitted into the model's image budget: 1290 × 924 px (916 pt wide; 1568 visual tokens at most), as main maps it back (geometry.ts). */
const SHOT = { origin: { x: 112, y: 82 }, scale: 1290 / 916 };
const round2 = (v: number) => Math.round(v * 100) / 100;
const at = (px: number, py: number) => ({ x: round2(SHOT.origin.x + px / SHOT.scale), y: round2(SHOT.origin.y + py / SHOT.scale) });
const CONTINUE = at(686, 491);   // (599.11, 430.65): the element labelled "Continue"
/** The small window the Stop pill test puts over the pill: 120 × 40 pt, so its shot is 272 × 112 px at scale 2 and pixel (136, 56) is the
 *  window's centre — the pill's centre. */
const PILL_WINDOW = { w: 120, h: 40 };

const CALLS = {
  'Press Continue': [
    { tool: 'request_access', args: { app: 'com.apple.Preview', level: 'click', reason: 'To press Continue in the export dialog of the report.' } },
    { tool: 'screenshot', args: { app: 'com.apple.Preview' } },
    { tool: 'click', args: { x: 686, y: 491 } },
    { tool: 'double_click', args: { x: 300, y: 200 } },
    { tool: 'scroll', args: { x: 686, y: 491, direction: 'down' } },
    { tool: 'drag', args: { from_x: 300, from_y: 600, to_x: 900, to_y: 600 } },
    { tool: 'wait', args: { seconds: 5 } },
  ],
  'Click where the note is': [{ tool: 'click', args: { x: 686, y: 491 } }],
  'Click the moved window': [{ tool: 'click', args: { x: 686, y: 491 } }],
  'Click in the corner': [
    { tool: 'screenshot', args: { app: 'com.apple.Preview' } },
    { tool: 'wait', args: { seconds: 1 } },
    { tool: 'click', args: { x: 136, y: 56 } },
  ],
  'Click while I work': [
    { tool: 'screenshot', args: { app: 'com.apple.Preview' } },
    { tool: 'click', args: { x: 686, y: 491 } },
    { tool: 'wait', args: { seconds: 1 } },
  ],
  'Ask again and click': [
    { tool: 'request_access', args: { app: 'com.apple.Preview', level: 'click', reason: 'To press Continue again.' } },
    { tool: 'screenshot', args: { app: 'com.apple.Preview' } },
    { tool: 'click', args: { x: 686, y: 491 } },
  ],
  '*': [],
};

interface LiveComputer { phase: string; grants: { app: { bundleId: string }; level: string; by: string }[]; holdsLock: boolean; action?: string }
const liveComputer = async (page: Page) => (await mux<{ live: { computer?: LiveComputer } }>(page, 'conversations.open', session.id, { limit: 1 })).live.computer;
type Posted = { m: string; at?: { x: number; y: number }; from?: { x: number; y: number }; to?: { x: number; y: number }; button?: string; count?: number; mods?: string[]; dx?: number; dy?: number; expect: { pid: number; bundleId: string } };
/** What the fake would have posted: one line per action that went through. */
const posted = (): Posted[] => (existsSync(w.computer.log) ? readFileSync(w.computer.log, 'utf8') : '').split('\n').filter(Boolean)
  .map((l) => JSON.parse(l) as Posted & { event?: string }).filter((l) => l.event === 'posted');
const row = (page: Page, tool: string) => page.locator(`[data-tool="mcp__muxcode-computer__${tool}"]`);
const toolResults = async (page: Page, tool: string) =>
  (await mux<{ items: { kind: string; name?: string; result?: { text?: string; images?: unknown[] } }[] }>(page, 'conversations.open', session.id)).items
    .filter((i) => i.kind === 'tool_use' && i.name === `mcp__muxcode-computer__${tool}`);

/**
 * `MUXCODE_E2E_SAMPLES=<dir>`: the named shots are also copied there (the samples a reviewer shows the owner). Unset, nothing is: every
 * shot stays in the journey's own test-results folder.
 */
function sample(name: string, themes: readonly string[] = ['dark', 'light']): void {
  const dir = process.env.MUXCODE_E2E_SAMPLES;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  for (const t of themes) copyFileSync(path.join(w.shots, `${name}-${t}.png`), path.join(dir, `${name}-${t}.png`));
}

/**
 * The overlay window's page as the owner would see it over their desktop: the overlay is a transparent, hidden window here, so for the
 * picture only, a stand-in desktop (a plain backdrop and the world's windows at their frames) is put behind its DOM, then taken away.
 */
async function shootOverlay(overlay: Page, name: string, windows: { frame: { x: number; y: number; w: number; h: number }; title: string; tint: string }[]): Promise<void> {
  await overlay.evaluate((wins) => {
    // The page's DOM, in a Node-typed test (journey 22 reaches it the same way).
    const document = (globalThis as any).document;
    const back = document.createElement('div');
    back.id = 'e2e-backdrop';
    back.style.cssText = 'position:fixed;inset:0;z-index:-1;background:radial-gradient(900px 600px at 80% 0%,#3a3242 0%,transparent 60%),radial-gradient(800px 600px at 0% 100%,#1f3440 0%,transparent 65%),#15171c;';
    for (const win of wins) {
      const el = document.createElement('div');
      el.style.cssText = `position:absolute;left:${win.frame.x}px;top:${win.frame.y}px;width:${win.frame.w}px;height:${win.frame.h}px;border-radius:10px;background:#1e1f23;box-shadow:0 20px 50px rgb(0 0 0/.45);overflow:hidden;font:500 12.5px -apple-system,system-ui,sans-serif;color:#e3e3e2;`;
      // Built with the CSSOM, never style attributes: the overlay page's CSP refuses those.
      const bar = document.createElement('div');
      bar.style.cssText = 'height:34px;display:flex;align-items:center;gap:8px;padding:0 12px;background:#26272c;border-bottom:1px solid #2c2e33;';
      for (const c of ['#ff5f57', '#febc2e', '#28c840', win.tint]) {
        const dot = document.createElement('i');
        dot.style.cssText = `width:12px;height:12px;border-radius:${c === win.tint ? 4 : 6}px;background:${c};${c === win.tint ? 'margin-left:6px;' : ''}`;
        bar.appendChild(dot);
      }
      const title = document.createElement('span');
      title.textContent = win.title;
      bar.appendChild(title);
      el.appendChild(bar);
      back.appendChild(el);
    }
    document.body.prepend(back);
  }, windows);
  await overlay.waitForTimeout(150);
  await overlay.screenshot({ path: path.join(w.shots, `${name}-dark.png`) });
  await overlay.evaluate(() => (globalThis as any).document.getElementById('e2e-backdrop')?.remove());
}
const DESKTOP = [
  { frame: NOTES.frame, title: 'Groceries', tint: '#e0b030' },
  { frame: PREVIEW.frame, title: 'Report.pdf', tint: '#3b82f6' },
];

/** Sends a prompt and waits for the session to hold an action for the owner (paused). */
async function heldClick(page: Page, prompt: string): Promise<void> {
  await sendMessage(page, prompt);
  await expect(page.getByTestId('computer-chip')).toHaveAttribute('data-phase', 'paused', { timeout: 20_000 });
}

test.beforeAll(async () => {
  w = await createWorld('computer-click');
  setComputerWorld(w, {
    tcc: { screenRecording: 'granted', accessibility: 'denied' },
    // As the real helper holds its grants: posting as the process read it at its launch (TF 5.17, the owner's Mac, 2026-09-29).
    grantsAtLaunch: true,
    policy: computerPolicyDocument(),
    apps: [PREVIEW_APP, NOTES_APP],
    // Front to back: Preview is in front of Notes where they overlap.
    windows: [PREVIEW, NOTES],
    elementLabels: { [`${CONTINUE.x},${CONTINUE.y}`]: 'Continue' },
  });
  s = await launch(w, { FAKE_CLAUDE_COMPUTER_CALLS: JSON.stringify(CALLS) });
  // The fake's one display is this Mac's main display (so the Stop pill main places on it is on the fake's display too), at scale 2.
  const primary = await s.app.evaluate(({ screen }) => {
    const d = screen.getPrimaryDisplay();
    return { bounds: d.bounds, workArea: d.workArea };
  });
  const r = (b: { x: number; y: number; width: number; height: number }) => ({ x: b.x, y: b.y, w: b.width, h: b.height });
  setComputerWorld(w, { displays: [{ id: 1, frame: r(primary.bounds), visibleFrame: r(primary.workArea), scale: 2, main: true }] });
  // Set up already (journey 25 covers setup): Screen Recording is the helper's; Accessibility is not yet.
  await mux(s.page, 'app.updateSettings', { computerControl: true, computerSetupDone: true });
  await setupAccountsViaApi(s.page);
  const project = await addProjectViaApi(s.page, w.repo);
  const accounts = await accountsByAlias(s.page);
  w.fx.setScenario(w.defaultProfile, 'computer');
  session = await createSessionViaApi(s.page, project.id, { accountId: accounts.claude!.id, title: 'Harbor report' });
  await mux(s.page, 'conversations.setComputer', session.id, true);
  await mux(s.page, 'computer.startHelper');
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

test('Settings and setup offer "Grant Accessibility to the helper" while the helper lacks it; setup is done without it', async () => {
  const { page } = s;
  await expect.poll(async () => (await mux<{ click?: string; accessibility: string }>(page, 'computer.getState')).click, { timeout: 15_000 }).toBe('accessibility');
  await gotoHash(page, '#/settings/computer-control');
  const cell = page.getByTestId('computer-status-accessibility');
  await expect(cell).toContainText('Not granted: Claude can look but not click');
  const action = page.getByTestId('computer-accessibility-action');
  await expect(action).toContainText('Grant it to MuxCode Computer Helper — never to MuxCode.');
  await expect(page.getByTestId('computer-grant-accessibility')).toHaveText('Grant Accessibility to the helper');
  await expect(page.getByTestId('computer-status-holds')).toContainText('MuxCode holds neither');
  await action.scrollIntoViewIfNeeded();
  await shoot(page, w, '01-settings-accessibility');
  sample('01-settings-accessibility');

  await gotoHash(page, '#/computer/setup');
  const setup = page.getByTestId('computer-setup');
  await expect(setup).toHaveAttribute('data-step', '2', { timeout: 10_000 });
  const card = page.getByTestId('computer-perm-accessibility');
  await expect(card).toHaveAttribute('data-state', 'optional');
  await expect(card.getByTestId('computer-setup-accessibility')).toHaveText('Grant Accessibility to the helper');
  // Accessibility is never what setup waits for.
  await expect(page.getByTestId('computer-setup-finish')).toBeEnabled();
  await shoot(page, w, '02-setup-accessibility-optional');
  sample('02-setup-accessibility-optional');
  // Nothing was asked of macOS: only the owner's click on one of these buttons asks.
  expect(computerRequests(w, 'requestPermission')).toHaveLength(0);
});

test('the card offers Click, and its button asks for the helper’s Accessibility; Allow clicking; each action lands on the exact point; the rows say what was done', async () => {
  test.setTimeout(120_000);
  const { page, app } = s;
  await gotoHash(page, `#/s/${session.id}/chat`);
  await sendMessage(page, 'Press Continue');
  const card = page.getByTestId('computer-card');
  await expect(card).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText('Let Claude click in Preview?');
  await expect(page.getByTestId('computer-option-click')).toBeChecked();
  await expect(page.getByTestId('computer-option-click')).toBeEnabled();
  await expect(page.getByTestId('computer-row-click').getByTestId('computer-card-asked')).toBeVisible();
  await expect(page.getByTestId('computer-card-allow')).toContainText('Allow clicking');
  const blocked = page.getByTestId('computer-card-click-blocked');
  await expect(blocked).toContainText('Clicking needs Accessibility, which MuxCode Computer Helper doesn’t have yet. Grant it to the helper — never to MuxCode.');
  await shoot(page, w, '03-card-click-needs-accessibility');
  sample('03-card-click-needs-accessibility');

  // The owner's click asks the helper (its prompt names the helper); the owner switches the helper on in System Settings: the fake's world.
  await blocked.getByTestId('computer-card-click-blocked-grant').click();
  await expect.poll(() => computerRequests(w, 'requestPermission').map((r) => r.p), { timeout: 10_000 }).toEqual([{ kind: 'accessibility' }]);
  const before = computerEvents(w, 'start').map((e) => e.pid);
  setComputerWorld(w, { tcc: { screenRecording: 'granted', accessibility: 'granted' } });
  // Ready on the new helper's own status (the reading kept through the relaunch reads ready a moment before it).
  await expect.poll(async () => {
    const st = await mux<{ click?: string; postEvents?: string }>(page, 'computer.getState');
    return `${st.click} ${st.postEvents}`;
  }, { timeout: 15_000 }).toBe('ready granted');
  await expect(blocked).toHaveCount(0, { timeout: 15_000 });
  expect(await mux<{ click?: string; postEvents?: string; muxcodeHolds: { accessibility: boolean } }>(page, 'computer.getState'))
    .toMatchObject({ click: 'ready', postEvents: 'granted', muxcodeHolds: { accessibility: false } });
  // The helper that was running couldn't post (its reading was its launch's): main relaunched it, and asked macOS for nothing more.
  const after = computerEvents(w, 'start').map((e) => e.pid);
  expect(after.slice(0, before.length)).toEqual(before);
  expect(after).toHaveLength(before.length + 1);
  expect(computerRequests(w, 'quit').map((r) => r.pid)).toEqual([before.at(-1)]);
  expect(computerRequests(w, 'requestPermission')).toHaveLength(1);
  await shoot(page, w, '04-card-allow-click');
  sample('04-card-allow-click');
  await page.getByTestId('computer-card-allow').click();

  // While the turn waits after its actions, the session controls the Mac: the chip, the overlay (solid, "Claude can click here").
  await expect(page.getByTestId('computer-chip')).toHaveAttribute('data-phase', 'controlling', { timeout: 20_000 });
  // The outlines are drawn only by the overlay window of the display the windows are on (the main display), and pictured there.
  const overlay = await mainDisplayOverlayPage(app);
  await expect(overlay.getByTestId('overlay-root')).toHaveAttribute('data-phase', 'controlling');
  await expect(overlay.getByTestId('overlay-tab')).toHaveText('Claude is controlling your Mac');
  await expect(overlay.getByTestId('overlay-outline').first()).toHaveAttribute('data-level', 'click');
  expect((await mux<{ lock?: { conversationId: string } }>(page, 'computer.getState')).lock?.conversationId).toBe(session.id);
  await shootOverlay(overlay, '05-overlay-controlling', DESKTOP);
  sample('05-overlay-controlling', ['dark']);
  await shoot(page, w, '06-chip-controlling');
  sample('06-chip-controlling');

  await waitIdle(page, 30_000);
  const expectPreview = { pid: 4102, bundleId: 'com.apple.Preview' };
  expect(posted().map(({ m, at: a, from, to, button, count, mods, dx, dy, expect: e }) => ({ m, at: a, from, to, button, count, mods, dx, dy, pid: e.pid, bundleId: e.bundleId }))).toEqual([
    { m: 'click', at: CONTINUE, button: 'left', count: 1, mods: [], ...expectPreview },
    { m: 'click', at: at(300, 200), button: 'left', count: 2, mods: [], ...expectPreview },
    { m: 'scroll', at: CONTINUE, dx: 0, dy: 3, ...expectPreview },
    { m: 'drag', from: at(300, 600), to: at(900, 600), ...expectPreview },
  ].map((p) => ({ from: undefined, to: undefined, at: undefined, button: undefined, count: undefined, mods: undefined, dx: undefined, dy: undefined, ...p })));
  expect(CONTINUE).toEqual({ x: 599.11, y: 430.65 });

  await expect(row(page, 'click').first()).toContainText('Clicked “Continue” in Preview');
  await expect(row(page, 'click').first()).toContainText('(686, 491)');
  await expect(row(page, 'double_click')).toContainText('Double-clicked in Preview');
  await expect(row(page, 'scroll')).toContainText('Scrolled in Preview');
  await expect(row(page, 'scroll')).toContainText('down 3 lines');
  await expect(row(page, 'drag')).toContainText('Dragged in Preview');
  await expect(row(page, 'drag')).toContainText('(300, 600) → (900, 600)');
  await expect(page.getByTestId('computer-chip')).toHaveAttribute('data-phase', 'idle', { timeout: 15_000 });
  await shoot(page, w, '07-tool-rows');
  sample('07-tool-rows');
});

test('refusals, each with nothing posted and a plain row: another app on top, MuxCode’s window, a moved window, the Stop pill', async () => {
  test.setTimeout(120_000);
  const { page } = s;
  const before = posted().length;

  // Notes on top at the point.
  setComputerWorld(w, { covered: { bundleId: 'com.apple.Notes', name: 'Notes', pid: 4103 } });
  await sendMessage(page, 'Click where the note is');
  await waitIdle(page, 30_000);
  expect((await toolResults(page, 'click')).at(-1)?.result?.text).toBe(
    'Not done: at that point Notes is on top of Preview. Pick a point you can see, or ask the user to bring Preview forward.');
  await expect(row(page, 'click').last()).toContainText('not done');
  await expect(row(page, 'click').last().getByTestId('tool-error-line')).toHaveText('Not done: Notes was on top of Preview');

  // MuxCode's own window on top.
  setComputerWorld(w, { covered: { bundleId: 'app.muxcode', name: 'MuxCode', pid: 4999 } });
  await sendMessage(page, 'Click where the note is');
  await waitIdle(page, 30_000);
  await expect(row(page, 'click').last().getByTestId('tool-error-line')).toHaveText('Not done: MuxCode was on top of Preview');

  // Preview moved since the screenshot.
  setComputerWorld(w, { covered: false, windows: [{ ...PREVIEW, frame: { ...PREVIEW.frame, x: 160 } }, NOTES] });
  await sendMessage(page, 'Click the moved window');
  await waitIdle(page, 30_000);
  // Which window, and how, is said (TF 5.17, 2026-09-29): its app, never its title.
  expect((await toolResults(page, 'click')).at(-1)?.result?.text).toBe(
    'Not done: a window of Preview in your latest screenshot has moved since. Take a new screenshot and use its coordinates.');
  await expect(row(page, 'click').last().getByTestId('tool-error-line')).toHaveText('Not done: a window of Preview moved after Claude’s screenshot');

  // The Stop pill: a small Preview window right over it, a screenshot of it, and a click at its centre — the pill's (main's rect, which
  // the helper got in setOverlays).
  const pill = computerRequests(w, 'setOverlays').map((r) => r.p.stopBar as { x: number; y: number; w: number; h: number } | null).filter((b) => !!b).at(-1)!;
  const centre = { x: pill.x + pill.w / 2, y: pill.y + pill.h / 2 };
  setComputerWorld(w, { windows: [{ ...PREVIEW, frame: { x: centre.x - PILL_WINDOW.w / 2, y: centre.y - PILL_WINDOW.h / 2, ...PILL_WINDOW } }, NOTES] });
  await sendMessage(page, 'Click in the corner');
  await waitIdle(page, 30_000);
  expect((await toolResults(page, 'click')).at(-1)?.result?.text).toBe(
    "Not done: that point is under MuxCode's Stop button in the corner of the screen. Scroll or pick another point, then take a new screenshot.");
  await expect(row(page, 'click').last().getByTestId('tool-error-line')).toHaveText('Not done: that point is under the Stop button');

  expect(posted()).toHaveLength(before);
  setComputerWorld(w, { windows: [PREVIEW, NOTES] });
  await shoot(page, w, '08-refusal-rows');
  sample('08-refusal-rows');
});

test('while the owner uses the Mac a click is held — paused, with its target — and goes when they stop; if the screen changed, not done with a new screenshot', async () => {
  test.setTimeout(120_000);
  const { page, app } = s;
  const before = posted().length;
  setComputerWorld(w, { owner: { active: true, front: { bundleId: 'com.apple.Notes', name: 'Notes' } } });
  await heldClick(page, 'Click while I work');
  await expect.poll(async () => (await liveComputer(page))?.phase).toBe('paused');
  // The held marker is drawn only by the overlay window of the display its point is on (“Continue”, on the main display).
  const overlay = await mainDisplayOverlayPage(app);
  await expect(overlay.getByTestId('overlay-root')).toHaveAttribute('data-phase', 'paused');
  await expect(overlay.getByTestId('overlay-tab')).toHaveText('Paused — you’re using the Mac');
  await expect(overlay.getByTestId('overlay-held')).toHaveText('Held: click “Continue”');
  // The pill is drawn by its display's window only: the latest picture's display, else the main display (§5.21 `stopPillRect`).
  await expect((await overlayPageWith(app, 'overlay-stop')).getByTestId('overlay-stop-mark')).toHaveAttribute('data-mark', 'pause');
  // The held target is small, at the exact point, and takes no clicks.
  const ring = await overlay.getByTestId('overlay-held-ring').boundingBox();
  expect(ring!.width).toBeLessThanOrEqual(24);
  expect(ring!.height).toBeLessThanOrEqual(24);
  const bounds = await app.evaluate(({ screen }) => screen.getPrimaryDisplay().bounds);
  expect(ring!.x + ring!.width / 2 + bounds.x).toBeCloseTo(CONTINUE.x, 0);
  expect(ring!.y + ring!.height / 2 + bounds.y).toBeCloseTo(CONTINUE.y, 0);
  expect((await overlay.getByTestId('overlay-held-label').boundingBox())!.height).toBeLessThanOrEqual(24);
  expect(await overlay.locator('[data-testid="overlay-held"] .pointer-events-auto, [data-testid="overlay-held"][class*="pointer-events-auto"]').count()).toBe(0);
  await shootOverlay(overlay, '09-overlay-paused', [{ frame: NOTES.frame, title: 'Groceries', tint: '#e0b030' }, ...DESKTOP.slice(1), { frame: { x: 300, y: 260, w: 560, h: 380 }, title: 'Harbour office call', tint: '#e0b030' }]);
  sample('09-overlay-paused', ['dark']);
  await shoot(page, w, '10-chip-paused');
  sample('10-chip-paused');
  expect(posted()).toHaveLength(before);

  // The owner stops: the click goes (nothing changed), and the session controls the Mac again.
  setComputerWorld(w, { owner: { active: false, front: { bundleId: 'com.apple.Notes', name: 'Notes' } } });
  await expect.poll(() => posted().length, { timeout: 10_000 }).toBe(before + 1);
  expect(posted().at(-1)).toMatchObject({ m: 'click', at: CONTINUE, count: 1 });
  await waitIdle(page, 30_000);
  expect((await toolResults(page, 'click')).at(-1)?.result?.text).toBe('Clicked “Continue” in Preview. Take a screenshot to see the result.');

  // Held again; the owner's typing changed the pixels around the target meanwhile: not done, a new screenshot, nothing posted.
  setComputerWorld(w, { owner: { active: true, front: { bundleId: 'com.apple.Notes', name: 'Notes' } }, patchChanges: true });
  await heldClick(page, 'Click while I work');
  setComputerWorld(w, { owner: { active: false, front: { bundleId: 'com.apple.Notes', name: 'Notes' } } });
  await waitIdle(page, 30_000);
  const changed = (await toolResults(page, 'click')).at(-1)!;
  expect(changed.result?.text).toMatch(/^Not done: the user was using the Mac, so the click waited, and the screen changed meanwhile\. Here is a new screenshot;/);
  expect(changed.result?.images?.length).toBe(1);
  await expect(row(page, 'click').last().getByTestId('tool-error-line')).toHaveText('Not done: you were using the Mac, and the screen changed while the click waited');
  expect(posted()).toHaveLength(before + 1);
  setComputerWorld(w, { patchChanges: false });
  await shoot(page, w, '11-held-rows');
  sample('11-held-rows');
});

test('Esc twice and the overlay’s Stop pill end a held click: stopped, nothing posted, the app taken back', async () => {
  test.setTimeout(120_000);
  const { page, app } = s;
  const before = posted().length;
  setComputerWorld(w, { owner: { active: true, front: { bundleId: 'com.apple.Notes', name: 'Notes' } } });

  // Esc twice (the helper's keyboard watch, which it has with Accessibility: the fake sends two presses at once).
  await heldClick(page, 'Click while I work');
  await expect.poll(() => computerRequests(w, 'keyWatch').map((r) => r.p.escape).at(-1)).toBe(true);
  setComputerWorld(w, { emitNow: [{ id: 'esc-1', ev: 'escape', d: {} }, { id: 'esc-2', ev: 'escape', d: {} }] });
  await waitIdle(page, 30_000);
  expect((await toolResults(page, 'click')).at(-1)?.result?.text).toBe("Stopped: the user stopped computer control (Esc). Don't use the computer again unless they ask.");
  await expect(row(page, 'click').last().getByTestId('tool-error-line')).toHaveText('Stopped by you (Esc)');
  await expect.poll(async () => (await liveComputer(page))?.grants.length, { timeout: 10_000 }).toBe(0);

  // Allowed again; held again; the Stop pill, clicked through the overlay window's own page.
  await sendMessage(page, 'Ask again and click');
  await expect(page.getByTestId('computer-card')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('computer-card-click-blocked')).toHaveCount(0);
  await page.getByTestId('computer-card-allow').click();
  await expect(page.getByTestId('computer-chip')).toHaveAttribute('data-phase', 'paused', { timeout: 20_000 });
  const overlay = await overlayPage(app);
  await expect(overlay.getByTestId('overlay-root')).toHaveAttribute('data-phase', 'paused');
  await (await overlayPageWith(app, 'overlay-stop')).getByTestId('overlay-stop').evaluate((el) => (el as unknown as { click(): void }).click());
  await waitIdle(page, 30_000);
  expect((await toolResults(page, 'click')).at(-1)?.result?.text).toBe("Stopped: the user stopped computer control (the Stop button). Don't use the computer again unless they ask.");
  await expect(overlay.getByTestId('overlay-root')).toHaveAttribute('data-phase', 'off', { timeout: 10_000 });
  await expect(page.getByTestId('computer-chip')).toHaveAttribute('data-phase', 'idle', { timeout: 10_000 });
  expect(posted()).toHaveLength(before);

  const log = await mux<{ outcome: string; detail: string; tool?: string }[]>(page, 'computer.auditLog', 200);
  expect(log.some((e) => e.outcome === 'stopped' && e.detail === 'stopped by esc')).toBe(true);
  expect(log.some((e) => e.outcome === 'stopped' && e.detail === 'stopped by bar')).toBe(true);
  expect(log.some((e) => e.outcome === 'held' && e.tool === 'click')).toBe(true);
  expect(log.some((e) => e.outcome === 'done' && e.tool === 'click' && e.detail.includes('“Continue”'))).toBe(true);
  setComputerWorld(w, { owner: { active: false } });

  await gotoHash(page, '#/settings/computer-control');
  await expect(page.getByTestId('computer-status-accessibility')).toContainText('Granted to the helper');
  await expect(page.getByTestId('computer-accessibility-action')).toHaveCount(0);
  await expect(page.getByTestId('computer-status-holds')).toContainText('MuxCode holds neither');
  await shoot(page, w, '12-settings-granted');
  sample('12-settings-granted');
});
