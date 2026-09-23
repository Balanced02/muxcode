// Which controls a given capability set enables, and what the rest say instead (docs/REMOTE.md §3, §9).
//
// These are the assertions behind "never a dead button": every control that is off has a sentence, that sentence is the Mac's
// own, and the two capability failures a phone can hit — not armed, and armed-but-lapsed — are both closed.

import { describe, expect, it } from 'vitest';

import { buildPolicyView, capMessage, noCaps, type PolicyView, type RemoteCaps } from '@protocol/policy';
import { BYPASS_OFF_MESSAGE } from '@protocol/guards';

import { capNote, controlFor, hasCap, permissionModeControl, sessionControls, type ControlContext } from '@mobile/session/controls';

const NOW = 1_700_000_000_000;
const LATER = NOW + 60 * 60 * 1000;

const caps = (on: Partial<RemoteCaps> = {}): RemoteCaps => ({ ...noCaps(), ...on });
const ctx = (o: Partial<ControlContext> = {}): ControlContext => ({ connected: true, caps: noCaps(), now: NOW, ...o });

describe('a device paired into read-and-prompt', () => {
  const controls = sessionControls(ctx());

  it('may drive a session: send, interrupt, dequeue, the three settings, rename, archive and the way back out of it, create, switch', () => {
    for (const key of ['send', 'interrupt', 'dequeue', 'model', 'effort', 'ultracode', 'permissionMode', 'rename', 'archive', 'unarchive', 'archivedList', 'create', 'switchAccount', 'respondPermission', 'history', 'mentions', 'slashCommands'] as const) {
      expect(controls[key], key).toEqual({ enabled: true });
    }
  });

  // The one-way door of REMOTE.md §3.3, closed: a device that may archive a session may also list the archived ones and put one
  // back, without a capability, because the phone would otherwise offer an action it cannot undo.
  it('may undo an archive it made, and read the only list the archived session is in', () => {
    expect(controls.unarchive).toEqual({ enabled: true });
    expect(controls.archivedList).toEqual({ enabled: true });
  });

  it('may not write, and is told which switch at the Mac would change that', () => {
    expect(controls.remove).toEqual({ enabled: false, reason: capMessage('write'), cap: 'write' });
    expect(controls.worktree).toEqual({ enabled: false, reason: capMessage('write'), cap: 'write' });
  });

  it('may answer a permission card but not write a lasting rule: "Always allow" is the `rules` capability', () => {
    expect(controls.respondPermission.enabled).toBe(true);
    expect(controls.alwaysAllow).toEqual({ enabled: false, reason: capMessage('rules'), cap: 'rules' });
  });
});

describe('an armed capability', () => {
  it('enables its channel while it is unexpired', () => {
    const armed = ctx({ caps: caps({ write: true }), capsUntil: LATER });
    expect(hasCap('write', armed)).toBe(true);
    expect(sessionControls(armed).remove).toEqual({ enabled: true });
  });

  it('is closed again the moment it lapses, without a round trip to find out', () => {
    const lapsed = ctx({ caps: caps({ write: true }), capsUntil: NOW - 1 });
    expect(sessionControls(lapsed).remove).toEqual({ enabled: false, reason: capMessage('write'), cap: 'write' });
  });

  it('fails closed on a record with no expiry at all — an armed capability always carries one', () => {
    expect(hasCap('write', ctx({ caps: caps({ write: true }) }))).toBe(false);
  });

  it('counts down, so a control does not simply stop working', () => {
    expect(capNote('write', ctx({ caps: caps({ write: true }), capsUntil: LATER }))).toMatch(/^Files and Git is on until /);
    expect(capNote('write', ctx({ caps: caps({ write: true }) }))).toBeUndefined();
    expect(capNote('write', ctx())).toBeUndefined();
  });
});

describe('with no connection', () => {
  const offline = sessionControls(ctx({ connected: false, caps: caps({ write: true, rules: true }), capsUntil: LATER }));

  it('every control is off, and says so in one sentence rather than a capability lecture', () => {
    expect(offline.send).toEqual({ enabled: false, reason: 'Not connected to your Mac.' });
    expect(offline.remove).toEqual({ enabled: false, reason: 'Not connected to your Mac.' });
    expect(offline.alwaysAllow).toEqual({ enabled: false, reason: 'Not connected to your Mac.' });
  });
});

describe("the Mac's own policy wins over this build's copy", () => {
  const base = buildPolicyView(1);

  it('greys a channel the Mac has moved behind a capability this build thinks is free', () => {
    const policy: PolicyView = { ...base, caps: { ...base.caps, 'conversations:send': 'write' } };
    expect(controlFor('conversations:send', ctx({ policy }))).toEqual({ enabled: false, reason: capMessage('write'), cap: 'write' });
    expect(controlFor('conversations:send', ctx({ policy, caps: caps({ write: true }), capsUntil: LATER }))).toEqual({ enabled: true });
  });

  it("refuses with the Mac's reason for a channel it has made unreachable", () => {
    const policy: PolicyView = { ...base, never: { ...base.never, 'conversations:archive': 'Archiving is done at your Mac in this build.' } };
    expect(controlFor('conversations:archive', ctx({ policy }))).toEqual({
      enabled: false,
      reason: 'Archiving is done at your Mac in this build.',
    });
  });

  it('carries the never-reachable group through untouched: a phone can never reach remote:*', () => {
    expect(controlFor('remote:setCapabilities', ctx()).enabled).toBe(false);
    expect(controlFor('remote:setCapabilities', ctx()).reason).toContain('only ever changed at your Mac');
  });
});

describe('permission mode', () => {
  it('is free for the five modes that do not skip the question', () => {
    for (const mode of ['default', 'acceptEdits', 'plan', 'auto', 'dontAsk'] as const) {
      expect(permissionModeControl(mode, ctx()), mode).toEqual({ enabled: true });
    }
  });

  it('needs the capability first, and names the devices list', () => {
    expect(permissionModeControl('bypassPermissions', ctx(), { allowBypassPermissions: true })).toEqual({
      enabled: false,
      reason: capMessage('bypass'),
      cap: 'bypass',
    });
  });

  it("then needs the Mac's own opt-in, and names Settings instead", () => {
    const armed = ctx({ caps: caps({ bypass: true }), capsUntil: LATER });
    expect(permissionModeControl('bypassPermissions', armed, { allowBypassPermissions: false })).toEqual({
      enabled: false,
      reason: BYPASS_OFF_MESSAGE,
    });
    expect(permissionModeControl('bypassPermissions', armed, {})).toEqual({ enabled: false, reason: BYPASS_OFF_MESSAGE });
    expect(permissionModeControl('bypassPermissions', armed, { allowBypassPermissions: true })).toEqual({ enabled: true });
  });
});
