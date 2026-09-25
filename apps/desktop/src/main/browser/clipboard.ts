// ⌘C / ⌘X / ⌘V in the in-app browser (ARCHITECTURE §5.19a, TF 5.14). The clipboard is the Mac's, never the agent Chrome's: a headless
// Chrome's clipboard is its own, and tests must stay hermetic. So:
//
// - copy / cut: the ⌘-key goes down (raw, no editing command) so the page's keydown handlers see it; a synthetic copy / cut event carries
//   MuxCode's own DataTransfer into the focused frame (main world — the page's handlers live there); what it yields goes to the Mac's
//   clipboard; a cut in an editable field then deletes the selection with Backspace; the key goes up.
// - paste: the Mac's clipboard goes into a synthetic paste event; unless the page takes it over, Input.insertText types it.
//
// Text and HTML only. A tab showing a dialog is left alone (its renderer is blocked). Page content is never logged.

import type { Frame, Page } from 'playwright-core';
import type { BrowserClipboardAction } from '@shared/browser';
import type { CdpKeyParams } from './keys';
import { ACTIVE_IS_FRAME, CLIPBOARD_MAX_CHARS, COPY_EVENT, IS_ACTIVE_ELEMENT, PASTE_EVENT, type CopyResult } from './pageScripts';
import type { TabDriver } from './TabDriver';

export interface ClipboardAccess {
  read(): Promise<{ text: string; html: string }>;
  write(c: { text: string; html?: string }): Promise<void>;
}

const FRAME_PROBE_MS = 300;
/** How deep focusedFrame follows frames inside frames. */
const FRAME_DEPTH_MAX = 8;
const META = 4;

const LETTER: Record<'copy' | 'cut' | 'paste', { key: string; code: string; keyCode: number }> = {
  copy: { key: 'c', code: 'KeyC', keyCode: 67 },
  cut: { key: 'x', code: 'KeyX', keyCode: 88 },
  paste: { key: 'v', code: 'KeyV', keyCode: 86 },
};

function metaKey(action: BrowserClipboardAction, type: 'rawKeyDown' | 'keyUp'): CdpKeyParams {
  const k = LETTER[action];
  return { type, key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, modifiers: META, location: 0, isKeypad: false, autoRepeat: false };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(undefined), ms);
    p.then((v) => {
      clearTimeout(t);
      resolve(v);
    }, () => {
      clearTimeout(t);
      resolve(undefined);
    });
  });
}

/**
 * The frame holding the focus (out-of-process iframes included), or the main frame. Found from the top down: a document is asked only
 * whether its OWN focused element is a frame element, and a child frame is entered only when its parent says that element is the
 * child's. A child frame is never asked whether it has the focus: its scripts could simply say yes (document.hasFocus is theirs to
 * redefine) and so receive a paste — the Mac's clipboard — meant for another frame, or answer a copy with text of their choosing.
 */
export async function focusedFrame(page: Page): Promise<Frame> {
  let frame = page.mainFrame();
  for (let depth = 0; depth < FRAME_DEPTH_MAX; depth += 1) {
    const children = frame.childFrames();
    if (!children.length || (await withTimeout(frame.evaluate(ACTIVE_IS_FRAME), FRAME_PROBE_MS)) !== true) return frame;
    const hits = await Promise.all(children.map(async (child) => {
      const element = await withTimeout(child.frameElement(), FRAME_PROBE_MS);
      if (!element) return false;
      try {
        return (await withTimeout(element.evaluate(IS_ACTIVE_ELEMENT), FRAME_PROBE_MS)) === true;
      } finally {
        void element.dispose().catch(() => undefined);
      }
    }));
    const next = children[hits.indexOf(true)];
    if (!next) return frame;
    frame = next;
  }
  return frame;
}

/** Runs one clipboard action on a tab. Resolves in every ordinary case (nothing selected, a page error); never logs page content. */
export async function runClipboard(page: Page, driver: TabDriver, action: BrowserClipboardAction, clipboard: ClipboardAccess): Promise<void> {
  // The owner's clicks and keys before ⌘C / ⌘X / ⌘V land first: what they selected is what is copied, where they typed is where it pastes.
  await driver.idle();
  if (action === 'paste') {
    const { text, html } = await clipboard.read();
    void driver.sendRawKey(metaKey('paste', 'rawKeyDown'));
    const frame = await focusedFrame(page);
    const prevented = await frame.evaluate(PASTE_EVENT, { text, html }).catch(() => true);
    if (!prevented && text) await driver.insertText(text);
    await driver.sendRawKey(metaKey('paste', 'keyUp'));
    return;
  }
  void driver.sendRawKey(metaKey(action, 'rawKeyDown'));
  try {
    const frame = await focusedFrame(page);
    const r: CopyResult | undefined = await frame.evaluate(COPY_EVENT, { kind: action, max: CLIPBOARD_MAX_CHARS }).catch(() => undefined);
    if (!r || (!r.text && !r.html)) return;
    await clipboard.write(r.html ? { text: r.text, html: r.html } : { text: r.text });
    if (action === 'cut' && r.text && r.editable && !r.prevented) {
      await driver.sendRawKey({
        type: 'rawKeyDown', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, modifiers: 0, location: 0, isKeypad: false, autoRepeat: false,
        commands: ['deleteBackward'],
      });
      await driver.sendRawKey({ type: 'keyUp', key: 'Backspace', code: 'Backspace', windowsVirtualKeyCode: 8, modifiers: 0, location: 0, isKeypad: false, autoRepeat: false });
    }
  } finally {
    await driver.sendRawKey(metaKey(action, 'keyUp'));
  }
}
