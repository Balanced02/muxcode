// Who hears which event (main/windows/audience.ts, ARCHITECTURE §5.10 session windows).
import { describe, expect, it } from 'vitest';
import type { MuxEvent } from '@shared/ipc';
import { MUX_EVENT_TYPES } from '@protocol/frames';
import { eventAudience, hears, hostOwnerIn, startupAudience, type Audience, type AudienceContext } from '../../../../src/main/windows/audience';

type EventOf<K extends MuxEvent['type']> = Extract<MuxEvent, { type: K }>;
const any = {} as never;

/** One event of every type; the mapped type makes the typecheck fail until a new event type has one here. */
const SAMPLES: { [K in MuxEvent['type']]: EventOf<K> } = {
  'session.items': { type: 'session.items', conversationId: 'conv-out', items: [] },
  'session.state': { type: 'session.state', state: any },
  'session.background': { type: 'session.background', conversationId: 'conv-out', tasks: [] },
  'session.agentActivity': { type: 'session.agentActivity', conversationId: 'conv-out', agents: [] },
  'conversation.updated': { type: 'conversation.updated', conversation: any },
  'usage.changed': { type: 'usage.changed', states: [] },
  'accounts.changed': { type: 'accounts.changed', accounts: [] },
  'login.changed': { type: 'login.changed', attempt: any },
  'terminal.data': { type: 'terminal.data', terminalId: 'term-7', data: 'x', offset: 1 },
  'terminal.exit': { type: 'terminal.exit', terminalId: 'term-7', exitCode: 0 },
  'terminal.limit': { type: 'terminal.limit', terminalId: 'term-7', conversationId: 'conv-out', block: any },
  'terminal.typedIn': { type: 'terminal.typedIn', terminalId: 'term-7', typed: true },
  notice: { type: 'notice', level: 'info', message: 'x' },
  'activity.added': { type: 'activity.added', entry: any },
  'routines.changed': { type: 'routines.changed', routines: [] },
  'browser.profiles': { type: 'browser.profiles', profiles: [] },
  'browser.status': { type: 'browser.status', status: any },
  'browser.view': { type: 'browser.view', view: any },
  'browser.frame': { type: 'browser.frame', frame: { conversationId: 'conv-out' } as never },
  'browser.cursor': { type: 'browser.cursor', conversationId: 'conv-out', tabId: 't', cursor: 'pointer' },
  'browser.favicon': { type: 'browser.favicon', conversationId: 'conv-out', tabId: 't' },
  'browser.activity': { type: 'browser.activity', activity: any },
  'git.changed': { type: 'git.changed', cwd: '/Users/alex/Projects/harbor' },
  'summaries.changed': { type: 'summaries.changed', summaries: [] },
  'projects.changed': { type: 'projects.changed', projects: [] },
  'remote.state': { type: 'remote.state', state: any },
  'computer.state': { type: 'computer.state', state: any },
  'session.open': { type: 'session.open', conversationId: 'conv-out' },
  'routines.open': { type: 'routines.open' },
  menu: { type: 'menu', action: 'settings' },
  'windows.changed': { type: 'windows.changed', popped: ['conv-out'], handover: [], projects: [] },
  'window.navigate': { type: 'window.navigate', hash: '#/settings' },
  'window.quitRefused': { type: 'window.quitRefused', conversationId: 'conv-out' },
  'settings.changed': { type: 'settings.changed', settings: any },
};

// Main is window 1; conv-out is out in window 7; window 8 shows conv-other; term-7 belongs to window 7, term-parked to nobody.
const ctx = (over: Partial<AudienceContext> = {}): AudienceContext => ({
  main: '1',
  focused: '8',
  sessionWindowOf: (id) => ({ 'conv-out': '7', 'conv-other': '8' } as Record<string, string>)[id],
  projectWindowOf: () => undefined,
  terminalOwner: (id) => ({ 'term-7': '7', 'term-main': '1' } as Record<string, string | null>)[id] ?? (id === 'term-parked' ? null : undefined),
  browserWatchers: (id) => (id === 'conv-out' ? ['7'] : []),
  agentWatchers: (id) => (id === 'conv-out' ? ['7', '1'] : []),
  ...over,
});
const set = (a: Audience) => (a === 'all' ? 'all' : [...a].sort());

describe('event audience', () => {
  it('decides for every event type', () => {
    expect(Object.keys(SAMPLES).sort()).toEqual([...MUX_EVENT_TYPES].sort());
    for (const e of Object.values(SAMPLES)) expect(() => eventAudience(e, ctx()), e.type).not.toThrow();
  });

  it("sends a terminal's bytes, exit and limit to the window that holds it, nowhere while parked, and everywhere for an unknown id", () => {
    for (const type of ['terminal.data', 'terminal.exit', 'terminal.limit', 'terminal.typedIn'] as const) {
      const e = SAMPLES[type];
      expect(set(eventAudience(e, ctx())), type).toEqual(['7']);
      expect(set(eventAudience({ ...e, terminalId: 'term-main' }, ctx())), type).toEqual(['1']);
      expect(set(eventAudience({ ...e, terminalId: 'term-parked' }, ctx())), type).toEqual([]);
      expect(eventAudience({ ...e, terminalId: 'term-unknown' }, ctx()), type).toBe('all');
    }
  });

  it("sends a session's transcript to main and to its own window, and never to another session window", () => {
    for (const type of ['session.items', 'session.background'] as const) {
      const e = SAMPLES[type];
      expect(set(eventAudience(e, ctx())), type).toEqual(['1', '7']);
      expect(hears(eventAudience(e, ctx()), '8'), type).toBe(false);
      expect(set(eventAudience({ ...e, conversationId: 'conv-in' }, ctx())), type).toEqual(['1']);
      expect(set(eventAudience(e, ctx({ main: null }))), type).toEqual(['7']);
      expect(set(eventAudience({ ...e, conversationId: 'conv-in' }, ctx({ main: null }))), type).toEqual([]);
    }
  });

  it("sends browser frames and agent activity to the windows watching, and everywhere when none is", () => {
    expect(set(eventAudience(SAMPLES['browser.frame'], ctx()))).toEqual(['7']);
    expect(eventAudience({ type: 'browser.frame', frame: { conversationId: 'conv-in' } as never }, ctx())).toBe('all');
    expect(set(eventAudience(SAMPLES['session.agentActivity'], ctx()))).toEqual(['1', '7']);
    expect(eventAudience({ ...SAMPLES['session.agentActivity'], conversationId: 'conv-in' }, ctx())).toBe('all');
  });

  it('sends a notice about a session to the window that holds it, and any other notice to the focused window, else main', () => {
    const about = (conversationId: string): MuxEvent => ({ type: 'notice', level: 'warn', message: 'dropped to Ask', conversationId });
    expect(set(eventAudience(about('conv-out'), ctx()))).toEqual(['7']);
    expect(set(eventAudience(about('conv-in'), ctx()))).toEqual(['1']);
    expect(set(eventAudience(about('conv-in'), ctx({ main: null })))).toEqual(['8']);           // main closed: the focused window
    expect(eventAudience(about('conv-in'), ctx({ main: null, focused: null }))).toBe('all');   // nobody: never lost
    expect(set(eventAudience(SAMPLES.notice, ctx()))).toEqual(['8']);
    expect(set(eventAudience(SAMPLES.notice, ctx({ focused: null })))).toEqual(['1']);
    expect(eventAudience(SAMPLES.notice, ctx({ focused: null, main: null }))).toBe('all');
  });

  it('targets the navigation events, and broadcasts everything else', () => {
    expect(set(eventAudience(SAMPLES['session.open'], ctx()))).toEqual(['7']);
    expect(set(eventAudience({ type: 'session.open', conversationId: 'conv-in' }, ctx()))).toEqual(['1']);
    expect(set(eventAudience(SAMPLES['routines.open'], ctx()))).toEqual(['1']);
    expect(set(eventAudience(SAMPLES.menu, ctx()))).toEqual(['8']);
    expect(set(eventAudience(SAMPLES.menu, ctx({ focused: null })))).toEqual(['1']);
    expect(set(eventAudience(SAMPLES['window.navigate'], ctx()))).toEqual([]);   // only ever sent to one window, by name
    expect(set(eventAudience(SAMPLES['window.quitRefused'], ctx()))).toEqual([]);   // the same: the manager sends it to main
    const targeted = new Set(['terminal.data', 'terminal.exit', 'terminal.limit', 'terminal.typedIn', 'session.items', 'session.background', 'browser.frame',
      'session.agentActivity', 'notice', 'session.open', 'routines.open', 'menu', 'window.navigate', 'window.quitRefused']);
    for (const e of Object.values(SAMPLES)) {
      if (!targeted.has(e.type)) expect(eventAudience(e, ctx()), e.type).toBe('all');
    }
  });

  it('sends the startup notices to main only, and knows who hosts a session', () => {
    expect(set(startupAudience({ main: '1' }))).toEqual(['1']);
    expect(set(startupAudience({ main: null }))).toEqual([]);
    expect(hostOwnerIn(ctx(), 'conv-out')).toBe('7');
    expect(hostOwnerIn(ctx(), 'conv-in')).toBe('1');
    expect(hostOwnerIn(ctx({ main: null }), 'conv-in')).toBeNull();
    expect(hears('all', 'anyone')).toBe(true);
  });
});

describe('event audience with project windows', () => {
  // Harbor is out in window 20: conv-h is its, conv-hout is its but out in window 7 of its own.
  const pctx = (over: Partial<AudienceContext> = {}): AudienceContext => ctx({
    sessionWindowOf: (id) => (id === 'conv-hout' ? '7' : undefined),
    projectWindowOf: (id) => (id === 'conv-h' || id === 'conv-hout' ? '20' : undefined),
    ...over,
  });
  it('sends a session’s transcript to main, its own window and its project’s window', () => {
    expect(set(eventAudience({ ...SAMPLES['session.items'], conversationId: 'conv-h' } as MuxEvent, pctx()))).toEqual(['1', '20']);
    expect(set(eventAudience({ ...SAMPLES['session.items'], conversationId: 'conv-hout' } as MuxEvent, pctx()))).toEqual(['1', '20', '7']);
    expect(set(eventAudience({ ...SAMPLES['session.items'], conversationId: 'conv-in' } as MuxEvent, pctx()))).toEqual(['1']);
  });

  it('sends a notice and session.open about one of its sessions to the window that holds it', () => {
    expect(set(eventAudience({ type: 'notice', level: 'warn', message: 'x', conversationId: 'conv-h' }, pctx()))).toEqual(['20']);
    expect(set(eventAudience({ type: 'session.open', conversationId: 'conv-h' }, pctx()))).toEqual(['20']);
    expect(set(eventAudience({ type: 'session.open', conversationId: 'conv-hout' }, pctx()))).toEqual(['7']);
    expect(hostOwnerIn(pctx(), 'conv-h')).toBe('20');
    expect(hostOwnerIn(pctx({ main: null }), 'conv-in')).toBeNull();
  });
});
