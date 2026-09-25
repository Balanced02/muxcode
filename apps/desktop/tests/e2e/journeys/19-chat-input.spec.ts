// Journey 19: the chat input. On a session's Chat tab a printable key typed anywhere goes to the composer (from the page body or a
// transcript element; "/" opens the slash menu from there too), but never while a dialog is open. And the whole chat column is the drop
// zone for files: a PNG with no path on disk (built in the page, like an image dragged out of a web page) dropped on the TRANSCRIPT
// shows one overlay, is saved into MuxCode's own attachments folder under MUXCODE_HOME and becomes a chip; the overlay never sticks.
// The inline permission card above the composer is part of the column, not a layer: typing still goes to the composer while it waits.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import {
  accountsByAlias, addProjectViaApi, assistantReply, clickMenu, composer, createSessionViaApi, createWorld, disposeWorld, launch, sendMessage,
  setupAccountsViaApi, shoot, waitIdle, type ConversationLite, type Launched, type World,
} from '../support/harness';

test.describe.configure({ mode: 'serial' });

let w: World;
let s: Launched;
let session: ConversationLite;

/** A 1×1 PNG. */
const PIXEL = [
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0xf8, 0xcf, 0xc0, 0xf0,
  0x1f, 0x00, 0x05, 0x00, 0x01, 0xff, 0x89, 0x99, 0x3d, 0x1d, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
];

/** Nothing focused: the keys go to the page body. */
async function blur(page: Page) {
  await page.evaluate(() => {
    const d = (globalThis as any).document;
    d.activeElement?.blur?.();
  });
  expect(await page.evaluate(() => (globalThis as any).document.activeElement?.tagName)).toBe('BODY');
}

/**
 * Dispatches synthetic drag events on the element matching `selector`, carrying a DataTransfer built in the page with a PNG File that
 * has no path on disk. `steps` are event types in order ('dragenter', 'dragover', 'dragleave', 'drop').
 */
async function drag(page: Page, selector: string, steps: string[], o: { name?: string } = {}) {
  await page.evaluate(([sel, types, bytes, name]) => {
    const g = globalThis as any;
    const dt = new g.DataTransfer();
    dt.items.add(new g.File([new Uint8Array(bytes as number[])], name, { type: 'image/png' }));
    const target = g.document.querySelector(sel);
    if (!target) throw new Error(`no ${sel}`);
    for (const type of types as string[]) target.dispatchEvent(new g.DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
  }, [selector, steps, PIXEL, o.name ?? 'pixel.png'] as const);
}

/** Keeps a drag "hovering" over `selector` (a dragover every 200 ms, as Chromium repeats them) while `fn` runs: screenshots take a while. */
async function hovering<T>(page: Page, selector: string, fn: () => Promise<T>): Promise<T> {
  await page.evaluate(([sel, bytes]) => {
    const g = globalThis as any;
    const dt = new g.DataTransfer();
    dt.items.add(new g.File([new Uint8Array(bytes as number[])], 'pixel.png', { type: 'image/png' }));
    const target = g.document.querySelector(sel);
    g.__hover = g.setInterval(() => target.dispatchEvent(new g.DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt })), 200);
  }, [selector, PIXEL] as const);
  try {
    return await fn();
  } finally {
    await page.evaluate(() => {
      const g = globalThis as any;
      g.clearInterval(g.__hover);
    });
  }
}

test.beforeAll(async () => {
  w = await createWorld('chat-input');
  s = await launch(w);
  await setupAccountsViaApi(s.page);
  const project = await addProjectViaApi(s.page, w.repo);
  const accounts = await accountsByAlias(s.page);
  session = await createSessionViaApi(s.page, project.id, { accountId: accounts.claude!.id, title: 'Berth layout' });
  await sendMessage(s.page, 'Plan the berth layout');
  await expect(assistantReply(s.page, 'Echo: Plan the berth layout')).toBeVisible({ timeout: 20_000 });
  await waitIdle(s.page);
});

test.afterAll(async () => {
  await s?.app.close();
  disposeWorld(w);
});

test('typing with the composer unfocused puts the text in the composer, from the page body or a transcript element', async () => {
  const { page } = s;
  const box = composer(page);
  await expect(box).toHaveValue('');

  await blur(page);
  await page.keyboard.type('hello');
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('hello');

  // From the transcript (focusable, tabindex -1): the next key is appended after the draft, nothing selected or replaced.
  await page.getByTestId('transcript-scroll').focus();
  await expect(page.getByTestId('transcript-scroll')).toBeFocused();
  await page.keyboard.type('!');
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('hello!');
  const caret = await box.evaluate((el: any) => [el.selectionStart, el.selectionEnd]);
  expect(caret).toEqual([6, 6]);
  await shoot(page, w, '01-typed-into-composer');
  await box.fill('');
});

test('"/" typed from the page opens the slash menu', async () => {
  const { page } = s;
  const box = composer(page);
  await blur(page);
  await page.keyboard.press('/');
  await expect(box).toHaveValue('/');
  await expect(page.getByTestId('slash-popover')).toBeVisible();
  await expect(page.getByTestId('slash-popover').getByRole('option').filter({ hasText: '/compact' })).toBeVisible();
  await shoot(page, w, '02-slash-from-page');
  await box.press('Escape');
  await expect(page.getByTestId('slash-popover')).toHaveCount(0);
  await box.fill('');
});

test('a key while a dialog is open does nothing to the composer', async () => {
  const { page, app } = s;
  // A modal hides the rest of the page from the accessibility tree, so the composer is found by its element here, not its role.
  const box = page.locator('textarea[aria-label="Message Claude"]');
  await blur(page);
  await clickMenu(app, 'View', 'Command Palette…');
  const palette = page.getByRole('dialog', { name: 'Command palette' });
  await expect(palette).toBeVisible();
  // Its own search field takes the key…
  await palette.getByRole('combobox', { name: 'Search commands' }).focus();
  await page.keyboard.type('x');
  await expect(palette.getByRole('combobox', { name: 'Search commands' })).toHaveValue('x');
  // …and with the focus on the dialog itself, not in a field, the key still stays out of the composer.
  await palette.evaluate((el: any) => el.focus());
  await page.keyboard.type('y');
  await expect(palette).toBeVisible();
  await expect(box).toHaveValue('');
  await expect(box).not.toBeFocused();
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
  await expect(box).toHaveValue('');
});

test('a PNG with no path dropped on the transcript shows one overlay, is saved under MUXCODE_HOME/.muxcode/attachments and becomes a chip', async () => {
  const { page } = s;
  const box = composer(page);
  await blur(page);

  await drag(page, '[data-testid="transcript-scroll"]', ['dragenter', 'dragover']);
  const overlay = page.getByTestId('chat-dropzone');
  await expect(overlay).toBeVisible();
  await expect(overlay).toHaveText('Drop 1 file to attach');
  await expect(page.getByTestId('composer-dropzone')).toHaveCount(0);   // one zone, not two
  await hovering(page, '[data-testid="transcript-scroll"]', () => shoot(page, w, '03-drop-overlay'));
  await expect(overlay).toBeVisible();

  await drag(page, '[data-testid="transcript-scroll"]', ['dragover', 'drop']);
  await expect(overlay).toHaveCount(0);
  const chip = page.getByTestId('composer-chip');
  await expect(chip).toHaveCount(1, { timeout: 10_000 });
  await expect(chip).toHaveAttribute('data-kind', 'image');
  const saved = (await chip.getAttribute('title'))!;
  const folder = path.join(w.home, '.muxcode', 'attachments', session.id);
  expect(path.dirname(saved)).toBe(folder);
  expect(path.basename(saved)).toMatch(/^[0-9a-f]{16}-pixel\.png$/);
  await expect(chip).toHaveText('pixel.png');   // the chip shows the dropped name, not the saved file's hash prefix
  expect([...readFileSync(saved)]).toEqual(PIXEL);
  await expect(box).toBeFocused();
  await shoot(page, w, '04-dropped-chip');

  // The same content dropped again is the same file: still one chip.
  await drag(page, '[data-testid="transcript-scroll"]', ['dragenter', 'dragover', 'drop'], { name: 'copy.png' });
  await expect(overlay).toHaveCount(0);
  await page.waitForTimeout(300);
  await expect(chip).toHaveCount(1);
});

test('the overlay never sticks: Esc mid-drag, the drag leaving the window, a drop elsewhere', async () => {
  const { page } = s;
  const overlay = page.getByTestId('chat-dropzone');

  await drag(page, '[data-testid="transcript-scroll"]', ['dragenter', 'dragover']);
  await expect(overlay).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(overlay).toHaveCount(0);

  await drag(page, '[data-testid="transcript-scroll"]', ['dragenter', 'dragover', 'dragleave']);
  await expect(overlay).toHaveCount(0);

  await drag(page, '[data-testid="transcript-scroll"]', ['dragenter', 'dragover']);
  await expect(overlay).toBeVisible();
  // The right panel is not part of the column: the drop there is nobody's (dropGuard cancels it), and the overlay goes.
  await drag(page, '[data-testid="changes-panel"]', ['dragover', 'drop']);
  await expect(overlay).toHaveCount(0);
  await page.waitForTimeout(300);
  await expect(page.getByTestId('composer-chip')).toHaveCount(1);   // nothing new from the drop outside the column
});

test('with a permission card waiting above the composer, typing still goes to the composer: the inline card is not a layer', async () => {
  const { page } = s;
  const box = composer(page);
  // The chip from the drop above would ride along with the next message.
  await page.getByTestId('composer-chip').getByRole('button', { name: /^Remove / }).click();
  await expect(page.getByTestId('composer-chip')).toHaveCount(0);

  w.fx.setScenario(w.defaultProfile, 'permission');
  await sendMessage(page, 'Write the berth report');
  const prompt = page.getByTestId('permission-prompt');
  await expect(prompt).toBeVisible({ timeout: 20_000 });

  await blur(page);
  await page.keyboard.type('wait');
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('wait');
  await expect(prompt).toBeVisible();   // the letters answered nothing
  await shoot(page, w, '05-typed-over-permission-card');

  await box.fill('');
  await prompt.getByRole('button', { name: /^Deny/ }).click();
  await expect(prompt).toHaveCount(0);
  w.fx.setScenario(w.defaultProfile, null);
  await waitIdle(page);
});
