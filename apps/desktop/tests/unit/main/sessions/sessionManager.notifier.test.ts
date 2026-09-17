// Limit notifications only when no window is focused (ARCHITECTURE §5.8 limit handling).
import { describe, expect, it, vi } from 'vitest';
import { createElectronNotifier, type ElectronNotificationApi } from '../../../../src/main/sessions/notifier';

function fakeElectron(focused: boolean, supported = true) {
  const shown: { title: string; body: string }[] = [];
  const clicks: (() => void)[] = [];
  const win = { isDestroyed: () => false, show: vi.fn(), focus: vi.fn() };
  const api: ElectronNotificationApi = {
    Notification: Object.assign(function Notification(this: any, o: { title: string; body: string }) {
      this.show = () => shown.push({ title: o.title, body: o.body });
      this.on = (_: 'click', cb: () => void) => clicks.push(cb);
    } as any, { isSupported: () => supported }),
    BrowserWindow: { getFocusedWindow: () => (focused ? win : null), getAllWindows: () => [win] },
  };
  return { api, shown, clicks, win };
}

describe('createElectronNotifier', () => {
  const n = { conversationId: 'conv-1', title: 'claude-work reached its session limit', body: 'Carer home layout pass · resets in 1h 12m · 3:45 PM' };

  it('shows a notification while unfocused and focuses the window on click', () => {
    const e = fakeElectron(false);
    const onClick = vi.fn();
    createElectronNotifier(e.api, onClick)(n);
    expect(e.shown).toEqual([{ title: n.title, body: n.body }]);
    e.clicks[0]!();
    expect(e.win.show).toHaveBeenCalled();
    expect(e.win.focus).toHaveBeenCalled();
    expect(onClick).toHaveBeenCalledWith('conv-1');
  });

  it('stays quiet while a window is focused or notifications are unsupported, and never throws', () => {
    const focused = fakeElectron(true);
    createElectronNotifier(focused.api)(n);
    expect(focused.shown).toEqual([]);
    const unsupported = fakeElectron(false, false);
    createElectronNotifier(unsupported.api)(n);
    expect(unsupported.shown).toEqual([]);
    const broken = fakeElectron(false);
    broken.api.BrowserWindow.getFocusedWindow = () => { throw new Error('gone'); };
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => createElectronNotifier(broken.api)(n)).not.toThrow();
    err.mockRestore();
  });
});
