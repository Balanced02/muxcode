// @vitest-environment jsdom
// Esc closes an expanded Agents monitor (the Graph's panel, the Office close-up) and never reaches the session (DESIGN §6.1 "Agents
// view styles"). It listens on the window in the capture phase — ahead of Radix's own Esc listener on the document — so it has to
// stand aside by hand for every open layer that owns Esc: a dialog, an alert dialog, a menu, and an open select (the header's
// "Show agents of" picker, whose Esc used to close the monitor and leave the picker open). The Graph rail's always-present
// listbox is not a layer and does not block it.
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useEscapeToClose } from '../../../../../src/renderer/src/components/session/agents/useEscapeToClose';

afterEach(() => {
  cleanup();
  document.body.innerHTML = '';
});

function press(): { event: KeyboardEvent; bubbled: boolean } {
  let bubbled = false;
  const onBubble = () => {
    bubbled = true;
  };
  window.addEventListener('keydown', onBubble);
  const event = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  window.removeEventListener('keydown', onBubble);
  return { event, bubbled };
}

function layer(html: string): void {
  const el = document.createElement('div');
  el.innerHTML = html;
  document.body.appendChild(el);
}

describe('useEscapeToClose', () => {
  it('closes on Esc, and the session never sees it', () => {
    const onClose = vi.fn();
    renderHook(() => useEscapeToClose(true, onClose));
    const { event, bubbled } = press();
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
    expect(bubbled).toBe(false);
  });

  it('does nothing while inactive', () => {
    const onClose = vi.fn();
    renderHook(() => useEscapeToClose(false, onClose));
    expect(press().event.defaultPrevented).toBe(false);
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    ['an open dialog', '<div role="dialog" data-state="open"></div>'],
    ['an alert dialog', '<div role="alertdialog"></div>'],
    ['a menu', '<div role="menu"></div>'],
    ['an open select', '<div role="listbox" data-state="open"></div>'],
  ])('stands aside for %s, which closes itself', (_, html) => {
    const onClose = vi.fn();
    renderHook(() => useEscapeToClose(true, onClose));
    layer(html);
    const { event, bubbled } = press();
    expect(onClose).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
    expect(bubbled).toBe(true);
  });

  it('is not blocked by a listbox that is part of the page (the Graph rail beside the panel)', () => {
    const onClose = vi.fn();
    renderHook(() => useEscapeToClose(true, onClose));
    layer('<div role="listbox" aria-label="Agents"></div><div role="dialog" data-state="closed"></div>');
    press();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
