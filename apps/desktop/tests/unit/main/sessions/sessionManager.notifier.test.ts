// The notifications service (ARCHITECTURE §5.8b): what is shown, what it says, which sound it makes, and the dock badge.
// Everything here runs in plain node — the Electron side is three injected functions.
import { describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '@shared/models';
import { NOTIFICATION_DEFAULTS, SYSTEM_SOUNDS } from '@shared/notifications';
import {
  approvalBody, createNotificationService, electronNotificationHost, limitBody, notificationTitle, shouldNotify, soundFor,
  TEST_NOTIFICATION, TURN_DONE_BODY, type ElectronNotificationApi, type NotificationService, type SessionNotification,
  type ShownNotification,
} from '../../../../src/main/sessions/notifier';

function settingsWith(notifications?: AppSettings['notifications']): AppSettings {
  return { theme: 'system', ...(notifications ? { notifications } : {}) } as AppSettings;
}

function makeService(o: { settings?: AppSettings; focused?: boolean } = {}) {
  const shown: ShownNotification[] = [];
  const badges: string[] = [];
  const state = { settings: o.settings ?? settingsWith(NOTIFICATION_DEFAULTS), focused: o.focused ?? false, bounces: 0 };
  const service: NotificationService = createNotificationService({
    settings: () => state.settings,
    focused: () => state.focused,
    show: (n) => void shown.push(n),
    badge: (text) => void badges.push(text),
    bounce: () => { state.bounces += 1; },
  });
  return { service, shown, badges, state };
}

const approval = (o: Partial<SessionNotification> = {}): SessionNotification => ({
  kind: 'approval', conversationId: 'conv-1', project: 'Harbor', session: 'Berth desk check', body: 'Needs your approval — Bash', ...o,
});

describe('the copy', () => {
  it('is "<project> · <session>" over one clause, and falls back when a name is missing', () => {
    expect(notificationTitle(approval())).toBe('Harbor · Berth desk check');
    expect(notificationTitle(approval({ project: undefined }))).toBe('Berth desk check');
    expect(notificationTitle(approval({ project: undefined, session: undefined }))).toBe('MuxCode');
    expect(notificationTitle(approval({ project: '  ', session: '' }))).toBe('MuxCode');
    expect(notificationTitle(approval({ title: 'Routine “Morning triage” skipped' }))).toBe('Routine “Morning triage” skipped');
  });

  it('names the tool on a card, says so for a question and a plan, and never shows an empty clause', () => {
    expect(approvalBody({ toolName: 'Bash' })).toBe('Needs your approval — Bash');
    expect(approvalBody({ toolName: 'mcp__muxcode-browser__click', displayName: 'Browser' })).toBe('Needs your approval — Browser');
    expect(approvalBody({ toolName: 'AskUserQuestion' })).toBe('Claude has a question');
    expect(approvalBody({ toolName: 'ExitPlanMode' })).toBe('Needs your approval — the plan');
    expect(approvalBody({ toolName: '', displayName: '  ' })).toBe('Needs your approval — a tool');
  });

  it('says which account hit which limit, and what to do when it never resets', () => {
    expect(limitBody('claude-work', 'session limit', 'resets in 1h 12m · 3:45 PM')).toBe('claude-work reached its session limit · resets in 1h 12m · 3:45 PM');
    expect(limitBody('claude-work', 'weekly limit', undefined)).toBe('claude-work reached its weekly limit · continue with another account');
  });

  it('tells a finished turn apart from a card waiting', () => {
    expect(TURN_DONE_BODY).toBe('Claude finished this turn');
    expect(TURN_DONE_BODY).not.toContain('approval');
  });
});

describe('whether an event is shown', () => {
  const on = settingsWith(NOTIFICATION_DEFAULTS);

  it('waits for the window to lose focus, except an approval', () => {
    expect(shouldNotify('approval', on, true)).toBe(true);     // a card is easy to miss in a long transcript
    expect(shouldNotify('approval', on, false)).toBe(true);
    expect(shouldNotify('turn', on, true)).toBe(false);        // the owner is looking at the app: nothing else fires
    expect(shouldNotify('turn', on, false)).toBe(true);
    expect(shouldNotify('alert', on, true)).toBe(false);
    expect(shouldNotify('alert', on, false)).toBe(true);
  });

  it('obeys each switch on its own, and defaults to on for a settings file that predates them', () => {
    expect(shouldNotify('approval', settingsWith({ approvals: false }), false)).toBe(false);
    expect(shouldNotify('turn', settingsWith({ approvals: false }), false)).toBe(true);
    expect(shouldNotify('turn', settingsWith({ turns: false }), false)).toBe(false);
    expect(shouldNotify('alert', settingsWith({ limits: false }), false)).toBe(false);
    for (const kind of ['approval', 'turn', 'alert'] as const) expect(shouldNotify(kind, settingsWith(), false)).toBe(true);
  });
});

describe('which sound', () => {
  it('shares "needs you" between an approval and an alert, and gives a finished turn its own', () => {
    const s = settingsWith(NOTIFICATION_DEFAULTS);
    expect(soundFor('approval', s)).toBe('Glass');
    expect(soundFor('alert', s)).toBe('Glass');
    expect(soundFor('turn', s)).toBe('Tink');
  });

  it('is silent for null, and falls back to the default for a name this macOS does not have', () => {
    expect(soundFor('approval', settingsWith({ needsYouSound: null }))).toBeNull();
    expect(soundFor('turn', settingsWith({ doneSound: null }))).toBeNull();
    expect(soundFor('approval', settingsWith({ needsYouSound: 'Nonesuch' }))).toBe('Glass');
    expect(soundFor('turn', settingsWith({ doneSound: 'Nonesuch' }))).toBe('Tink');
    for (const name of SYSTEM_SOUNDS) expect(soundFor('turn', settingsWith({ doneSound: name }))).toBe(name);
  });
});

describe('the service', () => {
  it('composes the notification it shows and carries the session for the click', () => {
    const { service, shown } = makeService();
    service.notify(approval());
    expect(shown).toEqual([{
      kind: 'approval', conversationId: 'conv-1', title: 'Harbor · Berth desk check', body: 'Needs your approval — Bash', sound: 'Glass',
    }]);
  });

  it('shows nothing the settings or the focus rule out', () => {
    const { service, shown, state } = makeService();
    state.focused = true;
    service.notify({ kind: 'turn', conversationId: 'conv-1', session: 'Berth desk check', body: TURN_DONE_BODY });
    expect(shown).toEqual([]);
    state.focused = false;
    state.settings = settingsWith({ ...NOTIFICATION_DEFAULTS, turns: false });
    service.notify({ kind: 'turn', conversationId: 'conv-1', session: 'Berth desk check', body: TURN_DONE_BODY });
    expect(shown).toEqual([]);
  });

  it('never throws, whatever the host does', () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    const service = createNotificationService({
      settings: () => settingsWith(NOTIFICATION_DEFAULTS),
      focused: () => { throw new Error('gone'); },
      show: () => { throw new Error('gone'); },
      badge: () => { throw new Error('gone'); },
      bounce: () => { throw new Error('gone'); },
    });
    expect(() => service.notify(approval())).not.toThrow();
    expect(() => service.waiting('conv-1', 1)).not.toThrow();
    expect(() => service.dispose()).not.toThrow();
    err.mockRestore();
  });

  it('fires the Settings test even with approvals switched off: the owner just asked for it', () => {
    const { service, shown, state } = makeService();
    state.focused = true;
    state.settings = settingsWith({ ...NOTIFICATION_DEFAULTS, approvals: false });
    service.test();
    expect(shown).toHaveLength(1);
    expect(shown[0]).toMatchObject({ title: 'Harbor · Berth desk check', body: TEST_NOTIFICATION.body, sound: 'Glass' });
    // It still uses the sound the owner picked, which is the whole point of the button.
    state.settings = settingsWith({ ...NOTIFICATION_DEFAULTS, needsYouSound: 'Submarine' });
    service.test();
    expect(shown[1]!.sound).toBe('Submarine');
  });
});

describe('the dock badge', () => {
  it('counts sessions waiting, not cards, and bounces once per session that starts waiting', () => {
    const { service, badges, state } = makeService();
    service.waiting('conv-1', 1);
    service.waiting('conv-1', 3);            // a burst of cards in the same session
    expect(badges).toEqual(['1']);
    expect(state.bounces).toBe(1);
    service.waiting('conv-2', 1);
    expect(badges).toEqual(['1', '2']);
    expect(state.bounces).toBe(2);
    expect(service.waitingCount()).toBe(2);
  });

  it('clears as the cards are answered, and when a session goes away', () => {
    const { service, badges } = makeService();
    service.waiting('conv-1', 2);
    service.waiting('conv-2', 1);
    service.waiting('conv-1', 0);
    expect(badges.at(-1)).toBe('1');
    service.forget('conv-2');
    expect(badges.at(-1)).toBe('');
    expect(service.waitingCount()).toBe(0);
    service.forget('conv-2');                // idempotent: no second clear
    expect(badges.filter((b) => b === '').length).toBe(1);
  });

  it('stays empty while the badge is switched off, and refresh() clears it the moment it is', () => {
    const { service, badges, state } = makeService({ settings: settingsWith({ ...NOTIFICATION_DEFAULTS, badge: false }) });
    service.waiting('conv-1', 1);
    expect(badges).toEqual([]);
    expect(state.bounces).toBe(0);           // the bounce belongs to the badge switch
    state.settings = settingsWith(NOTIFICATION_DEFAULTS);
    service.refresh();
    expect(badges).toEqual(['1']);
    state.settings = settingsWith({ ...NOTIFICATION_DEFAULTS, badge: false });
    service.refresh();
    expect(badges).toEqual(['1', '']);
  });

  it('dispose clears the badge', () => {
    const { service, badges } = makeService();
    service.waiting('conv-1', 1);
    service.dispose();
    expect(badges).toEqual(['1', '']);
    expect(service.waitingCount()).toBe(0);
  });
});

describe('the Electron host', () => {
  function fakeElectron(o: { focused?: boolean; supported?: boolean; dock?: boolean } = {}) {
    const made: { title: string; body: string; silent?: boolean; sound?: string }[] = [];
    const clicks: (() => void)[] = [];
    const badges: string[] = [];
    const bounces: string[] = [];
    const win = { isDestroyed: () => false, show: vi.fn(), focus: vi.fn() };
    const api: ElectronNotificationApi = {
      Notification: Object.assign(function Notification(this: any, opts: { title: string; body: string; silent?: boolean; sound?: string }) {
        this.show = () => made.push(opts);
        this.on = (_: 'click', cb: () => void) => clicks.push(cb);
      } as any, { isSupported: () => o.supported !== false }),
      BrowserWindow: { getFocusedWindow: () => (o.focused ? win : null), getAllWindows: () => [win] },
      ...(o.dock === false ? {} : { dock: { setBadge: (t: string) => void badges.push(t), bounce: (t?: string) => (bounces.push(t ?? ''), 1) } }),
    };
    return { api, made, clicks, badges, bounces, win };
  }

  it('reports focus, passes the sound through and silences a null one', () => {
    const e = fakeElectron();
    const host = electronNotificationHost(e.api);
    expect(host.focused()).toBe(false);
    host.show({ kind: 'approval', conversationId: 'conv-1', title: 'Harbor · Berth desk check', body: 'Needs your approval — Bash', sound: 'Glass' });
    host.show({ kind: 'turn', conversationId: 'conv-1', title: 'Harbor · Berth desk check', body: TURN_DONE_BODY, sound: null });
    expect(e.made).toEqual([
      { title: 'Harbor · Berth desk check', body: 'Needs your approval — Bash', silent: false, sound: 'Glass' },
      { title: 'Harbor · Berth desk check', body: TURN_DONE_BODY, silent: true },
    ]);
    expect(electronNotificationHost(fakeElectron({ focused: true }).api).focused()).toBe(true);
  });

  it('focuses the window on click and asks for that session', () => {
    const e = fakeElectron();
    const onClick = vi.fn();
    electronNotificationHost(e.api, onClick).show({ kind: 'approval', conversationId: 'conv-1', title: 't', body: 'b', sound: null });
    e.clicks[0]!();
    expect(e.win.show).toHaveBeenCalled();
    expect(e.win.focus).toHaveBeenCalled();
    expect(onClick).toHaveBeenCalledWith('conv-1');
  });

  it('shows nothing when the OS does not support notifications, and works on a Mac-less dock', () => {
    const unsupported = fakeElectron({ supported: false });
    electronNotificationHost(unsupported.api).show({ kind: 'turn', conversationId: '', title: 't', body: 'b', sound: null });
    expect(unsupported.made).toEqual([]);
    const e = fakeElectron();
    const host = electronNotificationHost(e.api);
    host.badge?.('2');
    host.bounce?.();
    expect(e.badges).toEqual(['2']);
    expect(e.bounces).toEqual(['informational']);
    const noDock = electronNotificationHost(fakeElectron({ dock: false }).api);
    expect(() => { noDock.badge?.('2'); noDock.bounce?.(); }).not.toThrow();
  });
});
