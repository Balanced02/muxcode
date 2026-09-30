// @vitest-environment jsdom
// A drop outside a drop zone must not navigate the window (installDropGuard, installed by startApp). Drop zones handle their events first.
import { afterEach, describe, expect, it } from 'vitest';
import { installDropGuard } from '../../../../src/renderer/src/lib/dropGuard';
import { INTERNAL_DRAG_TYPE, SESSION_DRAG_TYPE } from '../../../../src/renderer/src/lib/fileDrop';

function dragEvent(type: 'dragover' | 'drop', types: string[] = []): Event {
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, 'dataTransfer', { value: { types, dropEffect: 'none' } });
  return e;
}

let uninstall: (() => void) | undefined;
afterEach(() => {
  uninstall?.();
  uninstall = undefined;
  document.body.innerHTML = '';
});

describe('installDropGuard', () => {
  it('cancels file and link drops anywhere (no navigation), and uninstalls', () => {
    uninstall = installDropGuard();
    const transcript = document.body.appendChild(document.createElement('div'));
    for (const type of ['dragover', 'drop'] as const) {
      const files = dragEvent(type, ['Files']);
      transcript.dispatchEvent(files);
      expect(files.defaultPrevented, type).toBe(true);
      const link = dragEvent(type, ['text/uri-list']);
      transcript.dispatchEvent(link);
      expect(link.defaultPrevented, type).toBe(true);
    }
    uninstall();
    uninstall = undefined;
    const after = dragEvent('drop', ['Files']);
    transcript.dispatchEvent(after);
    expect(after.defaultPrevented).toBe(false);
  });

  it('text dragged into a text field keeps its default (inserted); a file dropped on it is still cancelled', () => {
    uninstall = installDropGuard();
    const composer = document.body.appendChild(document.createElement('textarea'));
    const text = dragEvent('drop', ['text/plain']);
    composer.dispatchEvent(text);
    expect(text.defaultPrevented).toBe(false);
    const file = dragEvent('drop', ['Files']);
    composer.dispatchEvent(file);
    expect(file.defaultPrevented).toBe(true);
  });

  it('a session being torn off is taken everywhere, a text field included, so it never reads as let go outside (DESIGN §6.20)', () => {
    uninstall = installDropGuard();
    const composer = document.body.appendChild(document.createElement('textarea'));
    const sidebar = document.body.appendChild(document.createElement('nav'));
    for (const target of [composer, sidebar]) {
      for (const type of ['dragover', 'drop'] as const) {
        const e = dragEvent(type, [SESSION_DRAG_TYPE, INTERNAL_DRAG_TYPE]);
        target.dispatchEvent(e);
        expect(e.defaultPrevented, `${type} on ${target.tagName}`).toBe(true);
      }
    }
    const over = dragEvent('dragover', [SESSION_DRAG_TYPE]);
    composer.dispatchEvent(over);
    expect((over as DragEvent).dataTransfer!.dropEffect).toBe('move');
    // Text into a text field is still inserted (its default), and a file is still cancelled there.
    const text = dragEvent('drop', ['text/plain']);
    composer.dispatchEvent(text);
    expect(text.defaultPrevented).toBe(false);
    const file = dragEvent('drop', ['Files']);
    composer.dispatchEvent(file);
    expect(file.defaultPrevented).toBe(true);
  });

  it('a drop zone that stops propagation still handles its own drop', () => {
    uninstall = installDropGuard();
    const zone = document.body.appendChild(document.createElement('div'));
    let handled = false;
    zone.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      handled = true;
    });
    const e = dragEvent('drop', ['Files']);
    zone.dispatchEvent(e);
    expect(handled).toBe(true);
    expect(e.defaultPrevented).toBe(true);
  });
});
