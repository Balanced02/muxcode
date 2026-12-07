// The notifications service (ARCHITECTURE §5.8b): what is shown, what it says, which sound it makes, and the dock badge.
// Everything here runs in plain node — the Electron side is three injected functions.
import { describe, expect, it, vi } from 'vitest';
import type { AppSettings } from '@shared/models';
import { NOTIFICATION_DEFAULTS, SYSTEM_SOUNDS } from '@shared/notifications';
import {
  approvalBody, createNotificationService, electronNotificationHost, launchNotificationTarget, limitBody, notificationGroup, notificationId,
  notificationTarget, notificationTitle, shouldNotify, soundFor, targetFromNotificationId, TEST_NOTIFICATION, TURN_DONE_BODY,
  type ElectronNotificationApi, type NotificationService, type SessionNotification, type ShownNotification,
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
    expect(approvalBody({ toolName: 'mcp__claude-in-chrome__navigate', displayName: 'Chrome' })).toBe('Needs your approval — Chrome');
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
    // A routine that never started has no session: which routine it was travels with it, for the click.
    service.notify({ kind: 'alert', conversationId: '', routineId: 'routine-pr', title: 'Routine “Morning PR summary” skipped', body: 'claude-work is limited' });
    expect(shown[1]).toMatchObject({ conversationId: '', routineId: 'routine-pr', title: 'Routine “Morning PR summary” skipped' });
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
  type Made = { title: string; body: string; silent?: boolean; sound?: string; id?: string; groupId?: string };
  type Handlers = Partial<Record<'click' | 'close' | 'failed', () => void>>;
  function fakeElectron(o: {
    focused?: boolean; supported?: boolean; dock?: boolean; removeGroup?: (groupId: string) => void;
    history?: () => Promise<{ id: string; on(event: string, cb: () => void): unknown }[]>;
    focusedHolds?: (conversationId: string) => boolean;
    focusApp?: () => void;
  } = {}) {
    const made: Made[] = [];
    const notes: Handlers[] = [];   // one per notification shown, in order: its listeners by event
    const badges: string[] = [];
    const bounces: string[] = [];
    const win = { isDestroyed: () => false, show: vi.fn(), focus: vi.fn() };
    const api: ElectronNotificationApi = {
      Notification: Object.assign(function Notification(this: any, opts: Made) {
        const handlers: Handlers = {};
        this.show = () => {
          made.push(opts);
          notes.push(handlers);
        };
        this.on = (event: keyof Handlers, cb: () => void) => void (handlers[event] = cb);
      } as any, { isSupported: () => o.supported !== false, ...(o.history ? { getHistory: o.history } : {}), ...(o.removeGroup ? { removeGroup: o.removeGroup } : {}) }),
      BrowserWindow: { getFocusedWindow: () => (o.focused ? win : null), getAllWindows: () => [win] },
      ...(o.dock === false ? {} : { dock: { setBadge: (t: string) => void badges.push(t), bounce: (t?: string) => (bounces.push(t ?? ''), 1) } }),
      ...(o.focusedHolds ? { focusedHolds: o.focusedHolds } : {}),
      ...(o.focusApp ? { focusApp: o.focusApp } : {}),
    };
    return { api, made, notes, badges, bounces, win };
  }
  const shown = (o: Partial<ShownNotification> = {}): ShownNotification => ({ kind: 'approval', conversationId: 'conv-1', title: 't', body: 'b', sound: null, ...o });
  const ids = () => {
    let n = 0;
    return () => `n${++n}`;
  };

  it('reports focus, passes the sound through and silences a null one', () => {
    const e = fakeElectron();
    const host = electronNotificationHost(e.api, undefined, ids());
    expect(host.focused()).toBe(false);
    host.show({ kind: 'approval', conversationId: 'conv-1', title: 'Harbor · Berth desk check', body: 'Needs your approval — Bash', sound: 'Glass' });
    host.show({ kind: 'turn', conversationId: 'conv-1', title: 'Harbor · Berth desk check', body: TURN_DONE_BODY, sound: null });
    expect(e.made).toEqual([
      { title: 'Harbor · Berth desk check', body: 'Needs your approval — Bash', silent: false, sound: 'Glass', id: 'muxcode:session:conv-1:n1', groupId: 'session:conv-1' },
      { title: 'Harbor · Berth desk check', body: TURN_DONE_BODY, silent: true, id: 'muxcode:session:conv-1:n2', groupId: 'session:conv-1' },
    ]);
    expect(electronNotificationHost(fakeElectron({ focused: true }).api).focused()).toBe(true);
  });

  it('asks for that session on click, and leaves raising a window to whoever holds it (§5.10: never an arbitrary first window)', () => {
    const e = fakeElectron();
    const onClick = vi.fn();
    electronNotificationHost(e.api, onClick).show(shown());
    e.notes[0]!.click!();
    expect(onClick).toHaveBeenCalledWith({ kind: 'session', conversationId: 'conv-1' });
    expect(e.win.show).not.toHaveBeenCalled();
    expect(e.win.focus).not.toHaveBeenCalled();
  });

  it('is quiet about a session only while the window that holds it is focused (§5.10 session windows)', () => {
    const holds = new Set(['conv-main']);   // the focused window holds conv-main; conv-out is out in a window of its own
    const e = fakeElectron({ focused: true, focusedHolds: (id) => holds.has(id) });
    const host = electronNotificationHost(e.api);
    expect(host.focused('conv-main')).toBe(true);
    expect(host.focused('conv-out')).toBe(false);
    expect(host.focused()).toBe(true);   // no session: any focused window
    // Without the registry's answer (a host built before session windows): any focused window, as before.
    expect(electronNotificationHost(fakeElectron({ focused: true }).api).focused('conv-out')).toBe(true);
    // The service asks about the event's own session.
    const asked: (string | undefined)[] = [];
    const service = createNotificationService({
      settings: () => settingsWith(NOTIFICATION_DEFAULTS), focused: (id) => (asked.push(id), holds.has(id ?? '')), show: () => true,
    });
    const shownNow: string[] = [];
    const counting = createNotificationService({
      settings: () => settingsWith(NOTIFICATION_DEFAULTS), focused: (id) => holds.has(id ?? ''), show: (n) => void shownNow.push(n.conversationId),
    });
    service.notify({ kind: 'turn', conversationId: 'conv-out', body: TURN_DONE_BODY });
    service.notify({ kind: 'turn', conversationId: '', body: TURN_DONE_BODY });
    expect(asked).toEqual(['conv-out', undefined]);
    counting.notify({ kind: 'turn', conversationId: 'conv-main', body: TURN_DONE_BODY });
    counting.notify({ kind: 'turn', conversationId: 'conv-out', body: TURN_DONE_BODY });
    expect(shownNow).toEqual(['conv-out']);
  });

  it("a routine's notice with no session opens Routines › Runs for that routine; one with nowhere to go only focuses the app", () => {
    const e = fakeElectron();
    const onClick = vi.fn();
    const host = electronNotificationHost(e.api, onClick, ids());
    host.show(shown({ kind: 'alert', conversationId: '', routineId: 'routine-pr' }));
    host.show(shown({ kind: 'alert', conversationId: '' }));   // the Settings "Test" sample
    expect(e.made.map((m) => [m.id, m.groupId])).toEqual([['muxcode:routines:routine-pr:n1', 'routine:routine-pr'], ['muxcode:app:n2', undefined]]);
    e.notes[0]!.click!();
    expect(onClick).toHaveBeenCalledWith({ kind: 'routines', routineId: 'routine-pr' });
    expect(e.win.focus).not.toHaveBeenCalled();   // the target decides which window comes forward
    onClick.mockClear();
    e.notes[1]!.click!();
    expect(e.win.show).toHaveBeenCalledTimes(1);
    expect(e.win.focus).toHaveBeenCalledTimes(1);
    expect(onClick).not.toHaveBeenCalled();
  });

  it('the Test sample, clicked, brings the main window forward (focusApp), never the first window, which may be a session window', () => {
    const focusApp = vi.fn();
    const e = fakeElectron({ focusApp });
    const onClick = vi.fn();
    const host = electronNotificationHost(e.api, onClick, ids());
    host.show(shown({ kind: 'alert', conversationId: '' }));
    e.notes[0]!.click!();
    expect(focusApp).toHaveBeenCalledTimes(1);
    expect(e.win.show).not.toHaveBeenCalled();
    expect(e.win.focus).not.toHaveBeenCalled();
    expect(onClick).not.toHaveBeenCalled();
    // A notification with a target still goes to its target, never to focusApp.
    host.show(shown());
    e.notes[1]!.click!();
    expect(onClick).toHaveBeenCalledWith({ kind: 'session', conversationId: 'conv-1' });
    expect(focusApp).toHaveBeenCalledTimes(1);
  });

  it('holds every notification until it is clicked or fails, however many (on macOS `close` never comes for a banner that times out)', () => {
    const e = fakeElectron();
    const host = electronNotificationHost(e.api, vi.fn());
    for (let i = 0; i < 3; i++) host.show(shown({ conversationId: `conv-${i}` }));
    expect(host.retained()).toBe(3);
    e.notes[0]!.click!();
    e.notes[1]!.close!();
    e.notes[2]!.failed!();
    expect(host.retained()).toBe(0);
    for (let i = 0; i < 250; i++) host.show(shown({ conversationId: `conv-${i}` }));
    expect(host.retained()).toBe(250);   // no cap: an evicted one would stay in Notification Center and do nothing when clicked
  });

  it("clear (the session was archived or removed) takes its notifications out of Notification Center and lets them go", () => {
    const removeGroup = vi.fn();
    const e = fakeElectron({ removeGroup });
    const host = electronNotificationHost(e.api, vi.fn());
    host.show(shown({ conversationId: 'conv-1' }));
    host.show(shown({ conversationId: 'conv-1', kind: 'turn' }));
    host.show(shown({ conversationId: 'conv-2' }));
    host.clear!('conv-1');
    expect(removeGroup).toHaveBeenCalledWith('session:conv-1');
    expect(host.retained()).toBe(1);
    // …and the service's forget is what calls it: archive and remove both forget (handlers.ts, SessionManager.remove).
    const cleared: string[] = [];
    const service = createNotificationService({ settings: () => ({}) as never, focused: () => false, show: () => true, clear: (id) => void cleared.push(id) });
    service.forget('conv-7');
    expect(cleared).toEqual(['conv-7']);
    const throwing = createNotificationService({ settings: () => ({}) as never, focused: () => false, show: () => true, clear: () => { throw new Error('gone'); } });
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() => throwing.forget('conv-7')).not.toThrow();
  });

  it("restore() wires up MuxCode's notifications still in Notification Center from before a restart, from their ids alone — only when asked", async () => {
    const delivered = (id: string) => {
      const handlers: Handlers = {};
      return { id, handlers, on: (event: string, cb: () => void) => void (handlers[event as keyof Handlers] = cb) };
    };
    const session = delivered('muxcode:session:conv-9:4f1c2a');
    const routine = delivered('muxcode:routines:routine-pr:77aa');
    const sample = delivered('muxcode:app:1234');
    const foreign = delivered('com.example.other-app.42');
    const history = vi.fn(async () => [session, routine, sample, foreign]);
    const e = fakeElectron({ history });
    const onClick = vi.fn();
    const host = electronNotificationHost(e.api, onClick);
    await Promise.resolve();
    expect(history).not.toHaveBeenCalled();   // reading it asks macOS for permission: index.ts waits until onboarding is done
    host.restore();
    host.restore();
    expect(history).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(host.retained()).toBe(2));
    session.handlers.click!();
    routine.handlers.click!();
    expect(onClick.mock.calls).toEqual([[{ kind: 'session', conversationId: 'conv-9' }], [{ kind: 'routines', routineId: 'routine-pr' }]]);
    expect(sample.handlers.click).toBeUndefined();
    expect(foreign.handlers.click).toBeUndefined();

    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const failing = electronNotificationHost(fakeElectron({ history: () => Promise.reject(new Error('unsigned')) }).api);
    failing.restore();
    await vi.waitFor(() => expect(error).toHaveBeenCalled());
    expect(failing.retained()).toBe(0);
  });

  it('an id names what a click opens and reads back the same; anything else opens nothing', () => {
    expect(notificationId({ kind: 'session', conversationId: 'conv-1' }, 'u1')).toBe('muxcode:session:conv-1:u1');
    expect(notificationId({ kind: 'routines', routineId: 'routine-pr' }, 'u1')).toBe('muxcode:routines:routine-pr:u1');
    expect(notificationId({ kind: 'routines' }, 'u1')).toBe('muxcode:routines:u1');
    expect(notificationId(undefined, 'u1')).toBe('muxcode:app:u1');
    for (const target of [
      { kind: 'session', conversationId: 'conv-1' }, { kind: 'session', conversationId: 'a:b' }, { kind: 'routines', routineId: 'routine-pr' }, { kind: 'routines' },
    ] as const) {
      expect(targetFromNotificationId(notificationId(target, 'u-1'))).toEqual(target);
    }
    for (const id of ['muxcode:app:u1', 'muxcode:session:u1', 'muxcode:session::u1', 'muxcode:routines:', 'other:session:conv-1:u1', '']) {
      expect(targetFromNotificationId(id)).toBeUndefined();
    }
    expect(notificationGroup({ kind: 'session', conversationId: 'conv-1' })).toBe('session:conv-1');
    expect(notificationGroup({ kind: 'routines', routineId: 'routine-pr' })).toBe('routine:routine-pr');
    expect(notificationTarget({ conversationId: 'conv-1', routineId: 'routine-pr' })).toEqual({ kind: 'session', conversationId: 'conv-1' });
    expect(notificationTarget({ conversationId: '', routineId: 'routine-pr' })).toEqual({ kind: 'routines', routineId: 'routine-pr' });
    expect(notificationTarget({ conversationId: '' })).toBeUndefined();
  });

  it("follows the notification whose click launched the app (app 'ready' launchInfo), and only a plain click on one of MuxCode's", () => {
    const click = 'com.apple.UNNotificationDefaultActionIdentifier';
    expect(launchNotificationTarget({ identifier: 'muxcode:session:conv-3:u1', actionIdentifier: click, date: 0, userInfo: {} }))
      .toEqual({ kind: 'session', conversationId: 'conv-3' });
    expect(launchNotificationTarget({ identifier: 'muxcode:routines:routine-pr:u1', actionIdentifier: click })).toEqual({ kind: 'routines', routineId: 'routine-pr' });
    expect(launchNotificationTarget({ identifier: 'muxcode:session:conv-3:u1', actionIdentifier: 'com.apple.UNNotificationDismissActionIdentifier' })).toBeUndefined();
    expect(launchNotificationTarget({ identifier: 'com.example.other-app.42', actionIdentifier: click })).toBeUndefined();
    expect(launchNotificationTarget({})).toBeUndefined();   // an ordinary launch
    expect(launchNotificationTarget(undefined)).toBeUndefined();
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
