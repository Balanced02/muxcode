// The policy is the security boundary, so it is tested the way the desktop's handlers.test.ts tests the API: by walking
// IPC_CHANNELS, not by spot-checking (docs/REMOTE.md §1.4, §3).

import { describe, expect, it } from 'vitest';
import { IPC_CHANNELS } from '@shared/ipc';
import type { IpcChannel } from '@shared/ipc';
import {
  CAP_TTL_MS, DEFAULT_TIMEOUT_MS, GUARD_IDS, REMOTE_CAPS, REMOTE_POLICY, REMOTE_RATE_LIMITS, SLOW_TIMEOUT_MS,
  buildPolicyView, capActive, capFor, capMessage, decodePolicyView, denyReason, guardFor, noCaps, normaliseCaps, ruleFor, timeoutFor,
} from '@protocol/policy';

const NOW = 1_700_000_000_000;

describe('REMOTE_POLICY covers the whole IPC contract', () => {
  it('has exactly one rule per channel, and no rule for anything else', () => {
    const keys = Object.keys(REMOTE_POLICY).sort();
    expect(keys).toEqual([...IPC_CHANNELS].sort());
  });

  it('gives every `never` channel a reason the phone can show', () => {
    for (const ch of IPC_CHANNELS) {
      const rule = ruleFor(ch);
      if (rule.mode !== 'never') continue;
      expect(rule.reason.length, ch).toBeGreaterThan(20);
      expect(rule.reason.endsWith('.'), ch).toBe(true);
    }
  });

  it('names a known capability and guard everywhere', () => {
    for (const ch of IPC_CHANNELS) {
      const cap = capFor(ch);
      if (cap) expect(REMOTE_CAPS).toContain(cap);
      const guard = guardFor(ch);
      if (guard) expect(GUARD_IDS).toContain(guard);
    }
  });
});

describe('what a phone may never reach', () => {
  const never = IPC_CHANNELS.filter((ch) => ruleFor(ch).mode === 'never');

  it('locks out sign-in and account credentials at any capability', () => {
    const signIn: IpcChannel[] = ['accounts:beginLogin', 'accounts:openLoginUrl', 'accounts:submitLoginCode', 'accounts:cancelLogin'];
    const credentials: IpcChannel[] = ['accounts:forget', 'accounts:removeAppOwned'];
    for (const ch of [...signIn, ...credentials]) {
      expect(ruleFor(ch).mode, ch).toBe('never');
      expect(denyReason(ch), ch).toBeTruthy();
    }
  });

  it('locks out onboarding, shell aliases, the attack primitives and a browser window', () => {
    const expected: IpcChannel[] = [
      'setup:scan', 'setup:importCandidates', 'setup:completeOnboarding',
      'accounts:previewShellAlias', 'accounts:installShellAlias',
      'app:openExternal', 'app:copyText', 'app:pickDirectory', 'app:revealPath',
      'browser:openProfile',
    ];
    for (const ch of expected) expect(ruleFor(ch).mode, ch).toBe('never');
  });

  it('keeps every in-app browser channel at the Mac, with one reason a phone can show', () => {
    const control: IpcChannel[] = [
      'browser:setViewport', 'browser:input', 'browser:clipboard', 'browser:navigate', 'browser:openTab', 'browser:closeTab',
      'browser:selectTab', 'browser:setFollow', 'browser:answer', 'browser:activities',
    ];
    for (const ch of control) {
      expect(ruleFor(ch).mode, ch).toBe('never');
      expect(denyReason(ch), ch).toBe('The in-app browser is used at your Mac: its pages are signed in to your sites.');
    }
  });

  it('keeps session windows and the terminals they leave at the Mac, with one reason a phone can show', () => {
    const windows: IpcChannel[] = [
      'windows:popOut', 'windows:dock', 'windows:focus', 'windows:showMain', 'windows:list', 'windows:stash', 'windows:takeCarry',
      'windows:setEdited', 'windows:setInterruptible', 'windows:keepOpen', 'windows:popOutProject', 'windows:dockProject',
      'windows:focusProject', 'terminal:adopt',
    ];
    for (const ch of windows) {
      expect(ruleFor(ch).mode, ch).toBe('never');
      expect(denyReason(ch), ch).toBe('Windows are arranged at your Mac: a phone never opens or moves them.');
    }
    expect(IPC_CHANNELS.filter((ch) => ch.startsWith('windows:'))).toHaveLength(13);
  });

  it('is exactly the list REMOTE.md §1.4 states, so widening it takes a deliberate edit here', () => {
    expect([...never].sort()).toEqual([
      'accounts:beginLogin', 'accounts:cancelLogin', 'accounts:forget', 'accounts:installShellAlias', 'accounts:openLoginUrl',
      'accounts:previewShellAlias', 'accounts:removeAppOwned', 'accounts:submitLoginCode',
      // A test notification rings on the Mac (§5.8b): firing one from a phone would make a room the device is not in chime.
      'app:copyText', 'app:openExternal', 'app:pickDirectory', 'app:revealPath', 'app:testNotification',
      // A profile window, and the in-app browser that shows it as pixels (ARCHITECTURE §5.19a): the owner's input, tabs and prompts on
      // pages signed in to their sites, and B9's activity (which names the site the agent is on). A phone neither drives nor watches it,
      // and its events are dropped in the coalescer too.
      'browser:activities', 'browser:answer', 'browser:clipboard', 'browser:closeTab', 'browser:input', 'browser:navigate', 'browser:openProfile',
      'browser:openTab', 'browser:selectTab', 'browser:setFollow', 'browser:setViewport', 'browser:unwatch', 'browser:watch',
      // Computer control (ARCHITECTURE §5.21): set up, widened and looked at only at the Mac — installing the helper in ~/Applications and
      // removing it (which clears its Screen Recording entry) included; a picture of the screen never goes to a phone. Stop, revoking an
      // app and the state stay reachable.
      'computer:apps', 'computer:auditLog', 'computer:icons', 'computer:installHelper', 'computer:removeHelper', 'computer:requestPermission',
      'computer:restartHelper', 'computer:revealAuditLog', 'computer:rules', 'computer:setRule', 'computer:startHelper', 'computer:testCapture',
      // A dropped or pasted file is written onto the Mac's disk (ARCHITECTURE §4 saveAttachment): a phone must not plant files there.
      'conversations:saveAttachment',
      // A background command's raw output (ARCHITECTURE §5.8 taskOutput) stays at the Mac until the phone draws shells.
      'conversations:taskOutput',
      // The whole `remote` group: a stolen phone must never pair a second device or grant itself a capability (§1.4).
      'remote:beginPairing', 'remote:confirmPairing', 'remote:devices', 'remote:getState', 'remote:revokeDevice',
      'remote:setCapabilities', 'remote:setEnabled', 'remote:setTailscale',
      // A routine is the Mac's own timer: one created from a phone would outlive the device that asked for it (§0, §1.4).
      'routines:create', 'routines:update',
      'setup:completeOnboarding', 'setup:importCandidates', 'setup:scan',
      // The storage review reads EVERY managed profile and then unlinks files no record claims, permanently: both halves stay at the
      // Mac, where every path can be seen first (§3.3, the same argument as `removeOptions`). `storage:archived` is a record read and
      // is `allow`, so a phone that archives a session can still find it again.
      'storage:remove', 'storage:scan',
      // Session and project windows (ARCHITECTURE §5.10): the Mac's own window arrangement, and the terminals a closed window left for
      // the next one. A phone's terminals are its own (`remote:` scope) and are never parked for a window.
      'terminal:adopt',
      'windows:dock', 'windows:dockProject', 'windows:focus', 'windows:focusProject', 'windows:keepOpen', 'windows:list', 'windows:popOut',
      'windows:popOutProject', 'windows:setEdited', 'windows:setInterruptible', 'windows:showMain', 'windows:stash', 'windows:takeCarry',
    ]);
  });
});

describe('capabilities', () => {
  it('gates exactly the write channels REMOTE.md §3.2 lists', () => {
    const write = IPC_CHANNELS.filter((ch) => capFor(ch) === 'write');
    expect([...write].sort()).toEqual([
      'browser:removeProfile', 'conversations:remove', 'files:create', 'files:remove', 'files:rename', 'files:write',
      'git:commit', 'git:removeWorktree', 'projects:add', 'projects:clone', 'projects:remove', 'projects:update',
      'routines:remove', 'routines:runNow',
    ]);
  });

  it('gates every terminal channel behind `shell`, with the owner guard on the three that need it', () => {
    const shell = IPC_CHANNELS.filter((ch) => capFor(ch) === 'shell');
    expect([...shell].sort()).toEqual(['terminal:close', 'terminal:open', 'terminal:resize', 'terminal:write']);
    expect(guardFor('terminal:open')).toBeUndefined();
    for (const ch of ['terminal:write', 'terminal:resize', 'terminal:close'] as IpcChannel[]) {
      expect(guardFor(ch), ch).toBe('terminalOwned');
    }
  });

  it('reaches `bypass` and `rules` only through a guard, never through a channel', () => {
    for (const ch of IPC_CHANNELS) {
      expect(capFor(ch) === 'bypass' || capFor(ch) === 'rules', ch).toBe(false);
    }
    expect(guardFor('conversations:setPermissionMode')).toBe('permissionMode');
    expect(guardFor('conversations:respondPermission')).toBe('permissionAnswer');
    expect(guardFor('app:updateSettings')).toBe('settingsPatch');
  });

  it('is off by default, needs an expiry, and expires', () => {
    const caps = noCaps();
    expect(Object.values(caps).every((v) => v === false)).toBe(true);
    expect(capActive({ caps }, 'write', NOW)).toBe(false);
    // Armed but with no expiry at all: fail closed. An armed capability always carries its countdown.
    expect(capActive({ caps: { ...caps, write: true } }, 'write', NOW)).toBe(false);
    expect(capActive({ caps: { ...caps, write: true }, capsUntil: NOW + 1 }, 'write', NOW)).toBe(true);
    expect(capActive({ caps: { ...caps, write: true }, capsUntil: NOW }, 'write', NOW)).toBe(false);
    expect(capActive({ caps: { ...caps, write: true }, capsUntil: NOW + CAP_TTL_MS, revokedAt: NOW - 1 }, 'write', NOW)).toBe(false);
    expect(capActive({ caps: { ...caps, shell: true }, capsUntil: NOW + 1 }, 'write', NOW)).toBe(false);
  });

  it('normalises caps from the wire, dropping anything unknown', () => {
    expect(normaliseCaps({ write: true, shell: 'yes', root: true })).toEqual({ write: true, shell: false, bypass: false, rules: false });
    expect(normaliseCaps(undefined)).toEqual(noCaps());
    expect(normaliseCaps('caps')).toEqual(noCaps());
  });

  it('has a sentence for each capability that says where to turn it on', () => {
    for (const cap of REMOTE_CAPS) expect(capMessage(cap)).toMatch(/Mac/);
  });
});

describe('timeouts', () => {
  it('gives the known-slow set the long timeout and everything else the default', () => {
    const slow: IpcChannel[] = [
      'accounts:refresh', 'usage:refresh', 'conversations:continueOn', 'conversations:regenerateHandoffSummary',
      'projects:clone', 'conversations:open',
    ];
    for (const ch of slow) expect(timeoutFor(ch), ch).toBe(SLOW_TIMEOUT_MS);
    expect(timeoutFor('accounts:list')).toBe(DEFAULT_TIMEOUT_MS);
    for (const ch of IPC_CHANNELS) expect([DEFAULT_TIMEOUT_MS, SLOW_TIMEOUT_MS], ch).toContain(timeoutFor(ch));
  });
});

describe('PolicyView', () => {
  it('ships every refusal, capability and guard to the phone', () => {
    const view = buildPolicyView(1);
    expect(view.v).toBe(1);
    expect(Object.keys(view.never).sort()).toEqual(IPC_CHANNELS.filter((ch) => ruleFor(ch).mode === 'never').sort());
    expect(view.caps['files:write']).toBe('write');
    expect(view.guards['conversations:open']).toBe('pageLimit');
    expect(view.never['app:copyText']).toBe(denyReason('app:copyText'));
  });

  it('survives the wire, and drops a channel, capability or guard this build does not know', () => {
    const view = buildPolicyView(1);
    expect(decodePolicyView(JSON.parse(JSON.stringify(view)))).toEqual(view);
    const decoded = decodePolicyView({
      v: 2,
      never: { 'future:method': 'not in this build', 'app:copyText': 'no' },
      caps: { 'files:write': 'root', 'files:remove': 'write' },
      guards: { 'conversations:open': 'teleport' },
    });
    expect(decoded).toEqual({ v: 2, never: { 'app:copyText': 'no' }, caps: { 'files:remove': 'write' }, guards: {} });
    expect(decodePolicyView('nonsense', 1)).toEqual({ v: 1, never: {}, caps: {}, guards: {} });
  });
});

describe('computer control (ARCHITECTURE §5.21)', () => {
  it('lets a phone take access away and read the state, at no capability; everything else is the Mac\'s', () => {
    expect(ruleFor('computer:stop')).toEqual({ mode: 'allow' });
    expect(ruleFor('computer:revokeApp')).toEqual({ mode: 'allow' });
    expect(ruleFor('computer:getState')).toEqual({ mode: 'allow' });
    expect(ruleFor('conversations:setComputer')).toEqual({ mode: 'allow', guard: 'computerSwitch' });
    expect(denyReason('computer:testCapture')).toBe("Pictures of your Mac's screen never go to the phone.");
    expect(denyReason('computer:setRule')).toBe('Computer control is set up and changed only at your Mac.');
    expect(REMOTE_RATE_LIMITS['computer:stop']).toEqual({ perSecond: 2, burst: 4 });
    expect(REMOTE_RATE_LIMITS['computer:revokeApp']).toEqual({ perSecond: 2, burst: 4 });
  });
});

describe('stopping a session\'s work', () => {
  // The phone's wall stops background work one task at a time (apps/mobile/src/agents/stop.ts; REMOTE.md §3.3): it ends work and
  // starts nothing, as an interrupt does, so it sits beside interrupt at no capability. Moving it behind one is a deliberate edit here.
  it('lets a paired phone interrupt a turn and stop a background task, at no capability and through no guard', () => {
    expect(ruleFor('conversations:interrupt')).toEqual({ mode: 'allow' });
    expect(ruleFor('conversations:stopBackgroundTask')).toEqual({ mode: 'allow' });
    expect(timeoutFor('conversations:stopBackgroundTask')).toBe(DEFAULT_TIMEOUT_MS);
    // A background command's raw output is still the Mac's: the phone stops a command it never reads.
    expect(ruleFor('conversations:taskOutput').mode).toBe('never');
  });
});
