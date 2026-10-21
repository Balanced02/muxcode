// Session windows' shared rules (ARCHITECTURE §2d, §4 `windows`): the routes a session window may show, and the carry's guard and bounds.
// That the routes are the router's own is tests/unit/renderer/sessionRoutes.test.ts.
import { describe, expect, it } from 'vitest';
import {
  parseProjectCarries, PROJECT_CARRIES_MAX, projectRouteHash, routeSessionId, parseSessionCarry, sessionRoute, sessionRouteHash, SESSION_CARRY_ATTACHMENTS_MAX, SESSION_CARRY_DRAFT_MAX_CHARS, SESSION_CARRY_HANDOFF_MAX_CHARS,
  SESSION_CARRY_MAX_CHARS, SESSION_CARRY_OPEN_PATHS_MAX, SESSION_CARRY_TABS_MAX, SESSION_TABS, type HandoffDraftCarry, type SessionCarry,
} from '@shared/sessionWindows';

const handoff = (over: Partial<HandoffDraftCarry> = {}): HandoffDraftCarry => ({
  toAccountId: 'acc-tempo', status: 'ready', mode: 'summary', modeTouched: true,
  included: { objective: true, conversation: true, files: false, working_tree: true, decisions: true, tasks: true },
  sections: { project: 'Harbor', objective: 'Fix the flaky login test', decisions: 'Wait for the form', next: 'Run it 50 times' },
  sectionsEdited: true, generatedBy: 'local', generatedAt: 1_700_000_000_000, acknowledgeCrossOrg: false, contextOpen: false, ...over,
});

const full = (): SessionCarry => ({
  v: 1, hash: '#/s/conv-1/handoff/acc-tempo', draft: 'If it still fails, look at the token refresh',
  attachments: [{ path: 'src/auth/session.ts', kind: 'file' }, { path: '/Users/alex/Desktop/shot.png', kind: 'image' }],
  commitMessage: 'Wait for the login form before signing in', handoff: handoff({ undoSections: { project: '', objective: '', decisions: '', next: '' }, undoGeneratedBy: 'claude', undoGeneratedAt: 1 }),
  terminal: {
    tabs: [{ ref: { terminalId: 'term-1' }, label: 'zsh' }, { ref: { local: { label: 'claude', error: 'Sign in again' } } }, { ref: { terminalId: 'term-2' }, limitDismissed: true }],
    active: 0, split: 2, dockOpen: true,
  },
  browserDockOpen: false, editor: { openPaths: ['src/auth/session.ts', 'README.md'], active: 'README.md' },
});

describe('the routes a session window shows', () => {
  it("is that session's tabs and its handoff route", () => {
    for (const tab of SESSION_TABS) {
      expect(sessionRoute('conv-1', `#/s/conv-1/${tab}`), tab).toBe(tab === 'chat' ? '#/s/conv-1' : `#/s/conv-1/${tab}`);
    }
    expect(sessionRoute('conv-1', '#/s/conv-1')).toBe('#/s/conv-1');
    expect(sessionRoute('conv-1', '#/s/conv-1/handoff/acc%20tempo')).toBe('#/s/conv-1/handoff/acc%20tempo');
    expect(sessionRoute('conv-1', '/s/conv-1/git?mock=running')).toBe('#/s/conv-1/git');   // no '#', and the query dropped
    expect(sessionRoute('conv/1 ?#', '#/s/conv%2F1%20%3F%23/files')).toBe('#/s/conv%2F1%20%3F%23/files');
    expect(sessionRouteHash('conv-1', '#/s/conv-1/terminal')).toBe('#/s/conv-1/terminal');
  });

  it('is nothing else: another session, an app page, an unknown tab, junk — the session opens on its chat', () => {
    for (const hash of ['#/s/conv-2/git', '#/settings', '#/mission', '#/home', '#/s/conv-1/nope', '#/s/conv-1/git/extra', '#/s/conv-1/handoff',
      '#/s/conv-1/handoff/a/b', '', 'javascript:alert(1)', `#/s/conv-1/${'x'.repeat(3000)}`, 42, null, undefined, { hash: '#/s/conv-1' }]) {
      expect(sessionRoute('conv-1', hash), String(hash)).toBeUndefined();
      expect(sessionRouteHash('conv-1', hash), String(hash)).toBe('#/s/conv-1');
    }
    expect(sessionRoute('', '#/s//chat')).toBeUndefined();
  });
});

describe('the carry', () => {
  it('round-trips every field it knows, and drops the ones it does not', () => {
    const carry = full();
    expect(parseSessionCarry(carry)).toEqual(carry);
    expect(parseSessionCarry({ ...carry, extra: 1, handoff: { ...carry.handoff, regenerating: true, submit: 'submitting' } })).toEqual(carry);
    expect(parseSessionCarry({ v: 1, draft: '', attachments: [] })).toEqual({ v: 1, draft: '', attachments: [] });
  });

  it('is a copy: changing what was parsed never reaches what main holds', () => {
    const input = full();
    const parsed = parseSessionCarry(input)!;
    input.attachments[0]!.path = 'changed';
    input.editor!.openPaths.push('added');
    expect(parsed.attachments[0]!.path).toBe('src/auth/session.ts');
    expect(parsed.editor!.openPaths).toEqual(['src/auth/session.ts', 'README.md']);
  });

  it('rejects a known field of the wrong shape: half a draft is worse than none', () => {
    const bad: unknown[] = [
      null, 'carry', [], { ...full(), v: 2 }, { ...full(), draft: 7 }, { ...full(), attachments: 'x' },
      { ...full(), attachments: [{ path: '', kind: 'file' }] }, { ...full(), attachments: [{ path: 'a', kind: 'video' }] },
      { ...full(), hash: 5 }, { ...full(), commitMessage: ['x'] }, { ...full(), browserDockOpen: 'yes' },
      { ...full(), terminal: { tabs: [{ ref: {} }] } },
      { ...full(), terminal: { tabs: [{ ref: { terminalId: 't', local: { label: 'x' } } }] } },
      { ...full(), terminal: { tabs: [{ ref: { terminalId: '' } }] } },
      { ...full(), terminal: { tabs: [{ ref: { terminalId: 't' } }], active: 1 } },
      { ...full(), terminal: { tabs: [{ ref: { terminalId: 't' } }], split: -1 } },
      { ...full(), terminal: { tabs: [{ ref: { terminalId: 't' } }], active: 0.5 } },
      { ...full(), editor: { openPaths: [''] } }, { ...full(), editor: { openPaths: 'README.md' } },
      { ...full(), handoff: { ...handoff(), mode: 'teleport' } }, { ...full(), handoff: { ...handoff(), sections: { project: 'x' } } },
      { ...full(), handoff: { ...handoff(), included: { objective: true } } }, { ...full(), handoff: { ...handoff(), generatedAt: Number.NaN } },
      { ...full(), handoff: { ...handoff(), toAccountId: '' } }, { ...full(), handoff: { ...handoff(), preview: 'x' } },
      { ...full(), handoff: { ...handoff(), undoSections: { project: 1 } } },
    ];
    for (const v of bad) expect(parseSessionCarry(v), JSON.stringify(v)?.slice(0, 120)).toBeNull();
    const cyclic: Record<string, unknown> = { ...full() };
    cyclic.self = cyclic;
    expect(parseSessionCarry(cyclic)).toBeNull();
  });

  it('holds every bound: the whole, the draft, the chips, the tabs, the open files, a handoff draft', () => {
    const at = <T>(n: number, make: (i: number) => T) => Array.from({ length: n }, (_, i) => make(i));
    const base = { v: 1 as const, draft: '', attachments: [] };
    expect(parseSessionCarry({ ...base, draft: 'x'.repeat(SESSION_CARRY_DRAFT_MAX_CHARS) })).not.toBeNull();
    expect(parseSessionCarry({ ...base, draft: 'x'.repeat(SESSION_CARRY_DRAFT_MAX_CHARS + 1) })).toBeNull();
    expect(parseSessionCarry({ ...base, attachments: at(SESSION_CARRY_ATTACHMENTS_MAX, (i) => ({ path: `f${i}`, kind: 'file' })) })).not.toBeNull();
    expect(parseSessionCarry({ ...base, attachments: at(SESSION_CARRY_ATTACHMENTS_MAX + 1, (i) => ({ path: `f${i}`, kind: 'file' })) })).toBeNull();
    expect(parseSessionCarry({ ...base, terminal: { tabs: at(SESSION_CARRY_TABS_MAX, (i) => ({ ref: { terminalId: `t${i}` } })) } })).not.toBeNull();
    expect(parseSessionCarry({ ...base, terminal: { tabs: at(SESSION_CARRY_TABS_MAX + 1, (i) => ({ ref: { terminalId: `t${i}` } })) } })).toBeNull();
    expect(parseSessionCarry({ ...base, editor: { openPaths: at(SESSION_CARRY_OPEN_PATHS_MAX, (i) => `f${i}`) } })).not.toBeNull();
    expect(parseSessionCarry({ ...base, editor: { openPaths: at(SESSION_CARRY_OPEN_PATHS_MAX + 1, (i) => `f${i}`) } })).toBeNull();
    // A handoff draft over its own bound, though the whole carry is under the whole's.
    const long = 'w'.repeat(SESSION_CARRY_HANDOFF_MAX_CHARS / 2);
    expect(parseSessionCarry({ ...base, handoff: handoff({ sections: { project: long, objective: long, decisions: '', next: '' } }) })).toBeNull();
    expect(parseSessionCarry({ ...base, handoff: handoff({ sections: { project: long, objective: '', decisions: '', next: '' } }) })).not.toBeNull();
    // The whole: every part within its own bound, together over the carry's.
    const commit = 'c'.repeat(60_000);
    const whole = { ...base, draft: 'x'.repeat(SESSION_CARRY_DRAFT_MAX_CHARS), commitMessage: commit,
      handoff: handoff({ sections: { project: long, objective: 'o'.repeat(250_000), decisions: '', next: '' } }),
      attachments: at(SESSION_CARRY_ATTACHMENTS_MAX, (i) => ({ path: `${'p'.repeat(4000)}${i}`, kind: 'file' as const })),
      editor: { openPaths: at(SESSION_CARRY_OPEN_PATHS_MAX, (i) => `${'e'.repeat(4000)}${i}`) } };
    for (const part of ['draft', 'commitMessage', 'handoff', 'attachments', 'editor'] as const) {
      expect(parseSessionCarry({ ...base, [part]: whole[part] }), part).not.toBeNull();
    }
    expect(JSON.stringify(whole).length).toBeGreaterThan(SESSION_CARRY_MAX_CHARS);
    expect(parseSessionCarry(whole)).toBeNull();
  });
});

describe('project windows (§2d)', () => {
  it('opens a project window on a route of one of its sessions, else on the project’s page', () => {
    const inHarbor = (id: string) => id === 'conv-1' || id === 'conv 2';
    expect(projectRouteHash('proj-h', '#/s/conv-1/git?mock=x', inHarbor)).toBe('#/s/conv-1/git');
    expect(projectRouteHash('proj-h', '#/s/conv%202', inHarbor)).toBe('#/s/conv%202');
    expect(projectRouteHash('proj-h', '#/s/conv-1/handoff/acc-2', inHarbor)).toBe('#/s/conv-1/handoff/acc-2');
    expect(projectRouteHash('proj-h', '#/s/conv-9', inHarbor)).toBe('#/w/proj-h');
    expect(projectRouteHash('proj-h', '#/s/conv-1/nope', inHarbor)).toBe('#/w/proj-h');
    expect(projectRouteHash('proj h', '#/settings', inHarbor)).toBe('#/w/proj%20h');
    expect(projectRouteHash('proj-h', 42, inHarbor)).toBe('#/w/proj-h');
    expect(routeSessionId('#/s/conv-1/terminal')).toBe('conv-1');
    expect(routeSessionId('#/w/proj-h')).toBeUndefined();
  });

  it('checks a project’s carries as one hand-over: every carry the guard accepts, at most PROJECT_CARRIES_MAX', () => {
    const ok = { v: 1, draft: 'hi', attachments: [] };
    expect(parseProjectCarries({ 'conv-1': ok, 'conv-2': { ...ok, extra: 'dropped' } })).toEqual({ 'conv-1': ok, 'conv-2': ok });
    expect(parseProjectCarries({ 'conv-1': ok, 'conv-2': { v: 2 } })).toBeNull();
    expect(parseProjectCarries({ '': ok })).toBeNull();
    expect(parseProjectCarries([ok])).toBeNull();
    expect(parseProjectCarries(null)).toBeNull();
    const many = Object.fromEntries(Array.from({ length: PROJECT_CARRIES_MAX + 1 }, (_, i) => [`conv-${i}`, ok]));
    expect(parseProjectCarries(many)).toBeNull();
    const cycle: Record<string, unknown> = { v: 1, draft: '', attachments: [] };
    cycle.self = cycle;
    expect(parseProjectCarries({ 'conv-1': cycle })).toBeNull();
  });
});
