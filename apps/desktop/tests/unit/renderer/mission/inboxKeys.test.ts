// @vitest-environment jsdom
// Mission Control inbox keys (DESIGN §6.8 Inbox, §7): the per-kind key map, key resolution across layouts, the legend and the guard
// that keeps single keys away from text fields, menus and dialogs.
import { afterEach, describe, expect, it } from 'vitest';
import {
  inboxKeyTarget, keyMapFor, legendFor, nativeEnterTarget, normalizeKey, resolveKey, rowKeysFor, type KeyMapContext,
} from '../../../../src/renderer/src/components/mission/inbox/inboxKeys';
import { buildInbox } from '@shared/inbox/model';
import { ACCOUNTS, NOW, USAGE, request, sampleSummaries, summary } from '../../shared/inbox/builders';

const model = buildInbox({ summaries: sampleSummaries(), liveOverrides: {}, usage: USAGE, accounts: ACCOUNTS, dismissedErrors: new Set(), now: NOW });
const item = (id: string) => model.byId.get(id)!;
const ctx = (o: Partial<KeyMapContext> = {}): KeyMapContext => ({
  alwaysLabel: 'Always allow', canResume: true, resumeLabel: '3:40 PM', answered: false, optionCount: 3, accountDisconnected: false, pane: 'two', ...o,
});
const key = (k: string, o: Partial<{ code: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean }> = {}) =>
  ({ key: k, code: o.code ?? '', shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, ...o });
const legend = (id: string, c: Partial<KeyMapContext> = {}) => legendFor(keyMapFor(item(id), ctx(c))).map((e) => `${e.glyph} ${e.label}`);

describe('keyMapFor', () => {
  it('permission: a · ⇧A (only with suggestions, labelled by them) · d · r; the row shows a d', () => {
    expect(legend('berth')).toEqual(['j k move', 'a allow', '⇧A always', 'd deny', 'r reply', 'o open', '? all keys']);
    expect(legend('pontoon', { alwaysLabel: 'Allow for this session' })).toContain('⇧A allow for this session');
    expect(legend('berth', { alwaysLabel: undefined })).not.toContain('⇧A always');
    expect(rowKeysFor(keyMapFor(item('berth'), ctx()))).toEqual(['a', 'd']);
  });

  it('plan labels; question digits up to the option count (max 9), send, skip s, other r', () => {
    const plan = buildInbox({ ...{ liveOverrides: {}, usage: USAGE, accounts: ACCOUNTS, dismissedErrors: new Set<string>(), now: NOW },
      summaries: [summary('plan', 'p', 'awaiting', { live: { phase: 'requires_action', pendingPermissions: [request('plan', { toolName: 'ExitPlanMode', input: {} })] } })] }).flat[0]!;
    expect(legendFor(keyMapFor(plan, ctx())).map((e) => `${e.glyph} ${e.label}`)).toEqual([
      'j k move', 'a approve', '⇧A approve, ask', 'd keep planning', 'r feedback', 'o open', '? all keys',
    ]);
    expect(legend('tide')).toEqual(['j k move', '1–3 choose', '↵ send', 's skip', 'r other answer', 'o open', '? all keys']);
    expect(rowKeysFor(keyMapFor(item('tide'), ctx()))).toEqual(['1', '2', '3']);
    const many = keyMapFor(item('tide'), ctx({ optionCount: 12 })).filter((b) => b.action === 'pick');
    expect(many.map((b) => b.key)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9']);
    expect(many[0]!.glyph).toBe('1–9');
  });

  it('limit: 1 continue, 2 resume only when a reset is known; error: reconnect only when disconnected; review c; running r', () => {
    expect(legend('invoice', { bestAlias: 'claude' })).toEqual(['j k move', '1 continue on claude', '2 resume at 3:40 PM', 'o open', '? all keys']);
    expect(legend('invoice', { canResume: false })).toEqual(['j k move', '1 continue elsewhere', 'o open', '? all keys']);
    expect(legend('schedule')).toEqual(['j k move', 'r reply', 'x dismiss', 'o open', '? all keys']);
    expect(legend('schedule', { accountDisconnected: true })).toContain('1 reconnect');
    // An account at its limit cannot take a reply: continuing on another account replaces r.
    expect(legend('schedule', { accountLimited: true, bestAlias: 'claude' })).toEqual(['j k move', '1 continue on claude', 'x dismiss', 'o open', '? all keys']);
    expect(rowKeysFor(keyMapFor(item('schedule'), ctx()))).toEqual(['r', 'o']);
    expect(legend('onboarding')).toEqual(['j k move', 'c commit', 'r reply', 'o open', '? all keys']);
    expect(legend('rate')).toContain('r queues a reply');
  });

  it('default_to_no (TF 5.5): no a and no ⇧A, for a plan too; the row shows d alone', () => {
    // A rule offered with it (the CLI suppresses one on every default_to_no ask it sends) still gets no key.
    const deliberate = keyMapFor(item('berth'), ctx({ alwaysLabel: 'Always allow', oneKeyApprove: false }));
    expect(legendFor(deliberate).map((e) => `${e.glyph} ${e.label}`)).toEqual(['j k move', 'd deny', 'r reply', 'o open', '? all keys']);
    expect(rowKeysFor(deliberate)).toEqual(['d']);
    expect(deliberate.some((b) => b.action === 'allow' || b.action === 'alwaysAllow')).toBe(false);
    const plan = buildInbox({ ...{ liveOverrides: {}, usage: USAGE, accounts: ACCOUNTS, dismissedErrors: new Set<string>(), now: NOW },
      summaries: [summary('plan', 'p', 'awaiting', { live: { phase: 'requires_action', pendingPermissions: [request('plan', { toolName: 'ExitPlanMode', input: {} })] } })] }).flat[0]!;
    expect(legendFor(keyMapFor(plan, ctx({ oneKeyApprove: false }))).map((e) => `${e.glyph} ${e.label}`)).toEqual([
      'j k move', 'd keep planning', 'r feedback', 'o open', '? all keys',
    ]);
  });

  it('one pane showing the queue: no decision key at all', () => {
    const queue = keyMapFor(item('berth'), ctx({ pane: 'queue' }));
    expect(queue.some((b) => b.decision)).toBe(false);
    expect(legendFor(queue).map((e) => `${e.glyph} ${e.label}`)).toEqual(['j k move', '↵ open', 'o open session', '? all keys']);
    expect(keyMapFor(undefined, ctx()).map((b) => b.key)).toEqual(['j', 'k', 'ArrowDown', 'ArrowUp', 'Home', 'End', '?']);
  });
});

describe('resolveKey', () => {
  const bindings = keyMapFor(item('berth'), ctx());
  it('letters, ⇧ capitals, CapsLock, and no modifier combos', () => {
    expect(resolveKey(key('a'), bindings)?.action).toBe('allow');
    expect(resolveKey(key('A', { shiftKey: true }), bindings)?.action).toBe('alwaysAllow');
    expect(resolveKey(key('A'), bindings)?.action).toBe('allow');                        // CapsLock, no ⇧
    expect(resolveKey(key('a', { metaKey: true, shiftKey: true }), bindings)).toBeUndefined();   // ⌘⇧A is the switcher
    expect(resolveKey(key('a', { ctrlKey: true }), bindings)).toBeUndefined();
    expect(resolveKey(key('a', { altKey: true }), bindings)).toBeUndefined();
    expect(resolveKey(key('?', { shiftKey: true }), bindings)?.action).toBe('help');
  });

  it('falls back to the physical key on other layouts', () => {
    expect(normalizeKey(key('ф', { code: 'KeyA' }))).toBe('a');
    expect(resolveKey(key('ф', { code: 'KeyA' }), bindings)?.action).toBe('allow');
    expect(normalizeKey(key('&', { code: 'Digit1' }))).toBe('1');
    expect(normalizeKey(key('1', { code: 'Numpad1' }))).toBe('1');
    expect(resolveKey(key('&', { code: 'Digit1' }), keyMapFor(item('tide'), ctx()))?.option).toBe(0);
    expect(normalizeKey(key('Enter'))).toBe('Enter');
    expect(normalizeKey(key('Dead', { code: 'Backquote' }))).toBeUndefined();
  });
});

describe('inboxKeyTarget', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });
  const setup = () => {
    const root = document.createElement('div');
    const option = document.createElement('div');
    option.setAttribute('role', 'option');
    root.appendChild(option);
    document.body.appendChild(root);
    return { root, option };
  };
  const ev = (target: EventTarget, o: Partial<KeyboardEvent> = {}) =>
    ({ defaultPrevented: false, isComposing: false, metaKey: false, ctrlKey: false, altKey: false, target, ...o }) as KeyboardEvent;

  it('true on the page and inside the inbox; false outside it', () => {
    const { root, option } = setup();
    expect(inboxKeyTarget(ev(document.body), root)).toBe(true);
    expect(inboxKeyTarget(ev(option), root)).toBe(true);
    const sidebar = document.createElement('button');
    document.body.appendChild(sidebar);
    expect(inboxKeyTarget(ev(sidebar), root)).toBe(false);
  });

  it('false while typing (input, textarea, contenteditable, the terminal), composing, or with a modifier', () => {
    const { root } = setup();
    for (const html of ['<input>', '<textarea></textarea>', '<div contenteditable="true"><span></span></div>', '<div class="xterm"><span></span></div>']) {
      root.insertAdjacentHTML('beforeend', html);
      const el = root.lastElementChild!;
      expect(inboxKeyTarget(ev(el.firstElementChild ?? el), root)).toBe(false);
    }
    expect(inboxKeyTarget(ev(document.body, { isComposing: true }), root)).toBe(false);
    expect(inboxKeyTarget(ev(document.body, { metaKey: true }), root)).toBe(false);
    expect(inboxKeyTarget(ev(document.body, { defaultPrevented: true }), root)).toBe(false);
  });

  it('false under a dialog, a menu, a popup list or an overlay; the inline queue listbox does not count', () => {
    const { root } = setup();
    const queue = document.createElement('div');
    queue.setAttribute('role', 'listbox');
    queue.setAttribute('data-inline-listbox', '');
    root.appendChild(queue);
    expect(inboxKeyTarget(ev(document.body), root)).toBe(true);
    for (const role of ['dialog', 'menu', 'listbox']) {
      const layer = document.createElement('div');
      layer.setAttribute('role', role);
      document.body.appendChild(layer);
      expect(inboxKeyTarget(ev(document.body), root)).toBe(false);
      layer.remove();
    }
    expect(inboxKeyTarget(ev(document.body), root, { overlayOpen: true })).toBe(false);
  });

  it('↵ belongs to a focused button, link, radio or checkbox', () => {
    document.body.innerHTML = '<button id="b"></button><div role="radio" id="r"></div><div role="option" id="o"></div>';
    expect(nativeEnterTarget(document.getElementById('b'))).toBe(true);
    expect(nativeEnterTarget(document.getElementById('r'))).toBe(true);
    expect(nativeEnterTarget(document.getElementById('o'))).toBe(false);
  });
});
