// SessionManager permission modes against the fake CLI (PERMISSION_SPEC §B/§C/§E; research §Bypass / §2 / §6).
// Covers: the stored mode + bypass gate flag on every spawn (send / continueOn); entering bypass respawns at the idle boundary
// WITH the flag and never mid-turn; bypass refused without the Settings opt-in; a set_permission_mode rejection reverts the
// stored + live mode with a warn notice; turning the opt-in off drops a running bypass session to Ask live and respawns without the
// flag; a Stop never lets a queued or running restart start a new process after it; and an ExitPlanMode approval updates the
// session's permission mode. Nothing here touches a real profile or the real CLI.
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatItem } from '@shared/chat';
import { ClaudeProcess } from '../../../src/main/claude/ClaudeProcess';
import { BYPASS_OFF_NOTE, BYPASS_OFF_PENDING_NOTE, BYPASS_PENDING_NOTE, BYPASS_RESTART_NOTE } from '../../../src/main/sessions/SessionManager';
import { setScenario } from '../../fixtures/home.mjs';
import { alive, makeHarness, type Harness } from './harness';

let H: Harness;

beforeEach(async () => {
  H = await makeHarness();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await H.cleanup();
});

const GATE = '--allow-dangerously-skip-permissions';
type Kind<K extends ChatItem['kind']> = Extract<ChatItem, { kind: K }>;
const ofKind = <K extends ChatItem['kind']>(items: ChatItem[], kind: K) => items.filter((i): i is Kind<K> => i.kind === kind);
const argAfter = (argv: string[], flag: string) => (argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined);
const notes = (id: string) => ofKind(H.items(id), 'system_note').map((n) => n.text);
/** Write the fake CLI's `plan` scenario control file directly (it is not in the typed FakeScenario union). */
const setPlanScenario = (dir: string) => fs.writeFileSync(path.join(dir, '.fake-scenario'), 'plan');

describe('the stored mode + bypass gate flag on spawn', () => {
  it('a bypass session spawns with --permission-mode bypassPermissions AND the gate flag when the opt-in is on', async () => {
    H.settings.allowBypassPermissions = true;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, permissionMode: 'bypassPermissions' });
    const state = await H.sendAndWait(conv.id, 'Go ahead');
    expect(state.permissionMode).toBe('bypassPermissions');
    const argv = H.log()[0]!.argv;
    expect(argAfter(argv, '--permission-mode')).toBe('bypassPermissions');
    expect(argv).toContain(GATE);
    expect(argv).not.toContain('--dangerously-skip-permissions');   // never the bare flag (§0 rule 4)
  });

  it('never carries the gate flag when the Settings opt-in is off (the session drops to Ask on spawn)', async () => {
    // opt-in off (the default). A conversation stored as bypass is dropped to Ask on spawn, with a one-time notice.
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, permissionMode: 'bypassPermissions' });
    const state = await H.sendAndWait(conv.id, 'Go ahead');
    expect(state.permissionMode).toBe('default');
    expect(H.log()[0]!.argv).not.toContain(GATE);
    expect(argAfter(H.log()[0]!.argv, '--permission-mode')).toBe('default');
    expect(H.store.getConversation(conv.id)!.permissionMode).toBe('default');   // persisted
    expect(H.events.some((e) => e.type === 'notice' && e.level === 'warn' && /Bypass permissions is off/i.test(e.message) && e.conversationId === conv.id)).toBe(true);
  });
});

describe('entering bypass respawns with the gate flag', () => {
  it('respawns at once when idle, WITH the flag, keeping the session; a later send stays in bypass', async () => {
    H.settings.allowBypassPermissions = true;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    const first = await H.sendAndWait(conv.id, 'Hello');           // spawned WITHOUT the flag (mode was default)
    expect(H.log()[0]!.argv).not.toContain(GATE);
    const sid = H.store.latestSegment(conv.id)!.claudeSessionId;

    await H.sm.setPermissionMode(conv.id, 'bypassPermissions');
    await H.waitFor(() => (H.log().length >= 2 && H.state(conv.id)?.phase === 'idle' ? true : undefined), 'the bypass respawn');
    expect(alive(first.pid)).toBe(false);                          // the flagless process was stopped
    const respawn = H.log()[1]!;
    expect(argAfter(respawn.argv, '--permission-mode')).toBe('bypassPermissions');
    expect(respawn.argv).toContain(GATE);
    expect(argAfter(respawn.argv, '--resume')).toBe(sid);          // same session, resumed with the launch flag
    expect(notes(conv.id)).toContain(BYPASS_RESTART_NOTE);
    expect(H.state(conv.id)!.permissionMode).toBe('bypassPermissions');

    await H.sendAndWait(conv.id, 'Keep going');                    // still bypass, no further respawn
    expect(H.log()).toHaveLength(2);
  });

  it('defers the respawn while a turn is running and fires it at the idle boundary, never mid-turn', async () => {
    H.settings.allowBypassPermissions = true;
    H.extraEnv.FAKE_CLAUDE_SLOW_MS = '10000';
    setScenario(H.defaultProfile.dir, 'slow');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Take your time');
    const running = await H.waitFor(() => (H.state(conv.id)?.phase === 'running' ? H.state(conv.id) : undefined), 'the running turn');
    const pid = running.pid;

    await H.sm.setPermissionMode(conv.id, 'bypassPermissions');    // mid-turn: persist + defer, do NOT touch the process
    expect(H.state(conv.id)!.permissionMode).toBe('bypassPermissions');   // optimistic
    expect(H.log()).toHaveLength(1);                               // no respawn yet
    expect(alive(pid)).toBe(true);
    expect(notes(conv.id)).not.toContain(BYPASS_RESTART_NOTE);
    // B2/B4: the respawn is queued behind the active turn — the chip shows it is pending and the transcript says so.
    expect(H.state(conv.id)!.permissionModePending).toBe(true);
    expect(notes(conv.id)).toContain(BYPASS_PENDING_NOTE);

    setScenario(H.defaultProfile.dir, null);
    await H.sm.interrupt(conv.id);                                 // end the turn -> the idle boundary fires the deferred respawn
    await H.waitFor(() => (H.log().length >= 2 ? true : undefined), 'the deferred respawn at idle');
    expect(alive(pid)).toBe(false);
    expect(H.log()[1]!.argv).toContain(GATE);
    expect(argAfter(H.log()[1]!.argv, '--permission-mode')).toBe('bypassPermissions');
    expect(notes(conv.id)).toContain(BYPASS_RESTART_NOTE);
    // B2/B4: applying the queued mode clears the pending flag (no longer pending once the respawn carries it).
    await H.waitFor(() => (H.state(conv.id)?.permissionModePending ? undefined : true), 'the pending flag to clear');
    expect(H.state(conv.id)!.permissionModePending).toBeFalsy();
  });

  it('abandoning a queued bypass switch mid-turn (pick another mode) cancels the deferred respawn — no restart, no stuck pending', async () => {
    H.settings.allowBypassPermissions = true;
    H.extraEnv.FAKE_CLAUDE_SLOW_MS = '10000';
    setScenario(H.defaultProfile.dir, 'slow');
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sm.send(conv.id, 'Take your time');
    await H.waitFor(() => (H.state(conv.id)?.phase === 'running' ? H.state(conv.id) : undefined), 'the running turn');

    await H.sm.setPermissionMode(conv.id, 'bypassPermissions');   // mid-turn: defer a bypass respawn
    expect(H.state(conv.id)!.permissionModePending).toBe(true);
    expect(H.log()).toHaveLength(1);

    await H.sm.setPermissionMode(conv.id, 'acceptEdits');         // change of mind mid-turn: applied live, cancels the queued respawn
    expect(H.store.getConversation(conv.id)!.permissionMode).toBe('acceptEdits');   // the switch was applied + persisted
    expect(H.state(conv.id)!.permissionModePending).toBeFalsy();  // no longer pending

    setScenario(H.defaultProfile.dir, null);
    await H.sm.interrupt(conv.id);                                // end the turn -> the cancelled respawn must NOT fire
    await H.waitFor(() => (H.state(conv.id)?.phase === 'idle' ? true : undefined), 'the idle boundary');
    expect(H.log()).toHaveLength(1);                              // no extra spawn (the bypass respawn was cancelled)
    expect(notes(conv.id)).not.toContain(BYPASS_RESTART_NOTE);
  });

  it('a bypass-OFF mid-turn leaves bypass live at once and defers only the restart without the flag to the idle boundary', async () => {
    // Turning the Settings opt-in off under a running-in-bypass session while a turn is active: `set_permission_mode default` goes to
    // the running process at once (leaving bypass needs no flag), so nothing is pending; the restart that drops the gate flag waits for
    // the turn (never mid-turn) and runs at the idle boundary.
    H.settings.allowBypassPermissions = true;
    H.extraEnv.FAKE_CLAUDE_SLOW_MS = '10000';
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, permissionMode: 'bypassPermissions' });
    await H.sendAndWait(conv.id, 'Hello');                         // spawned WITH the gate flag
    expect(H.log()[0]!.argv).toContain(GATE);

    setScenario(H.defaultProfile.dir, 'slow');
    await H.sm.send(conv.id, 'Take your time');
    const running = await H.waitFor(() => (H.state(conv.id)?.phase === 'running' ? H.state(conv.id) : undefined), 'the running turn');

    const request = vi.spyOn(ClaudeProcess.prototype, 'request');
    H.settings.allowBypassPermissions = false;
    H.sm.applySettingsChanged();                                   // mid-turn: leave bypass live, defer the restart
    expect(request.mock.calls.filter((c) => c[0] === 'set_permission_mode').map((c) => c[1])).toEqual([{ mode: 'default' }]);
    expect(H.log()).toHaveLength(1);                               // no respawn yet
    expect(alive(running.pid)).toBe(true);
    expect(H.state(conv.id)!.permissionMode).toBe('default');
    expect(H.state(conv.id)!.permissionModePending).toBeFalsy();   // the mode already took effect: nothing is pending
    expect(notes(conv.id)).not.toContain(BYPASS_OFF_PENDING_NOTE);

    setScenario(H.defaultProfile.dir, null);
    await H.sm.interrupt(conv.id);                                 // end the turn -> the idle boundary fires the deferred restart
    await H.waitFor(() => (H.log().length >= 2 ? true : undefined), 'the deferred drop-to-Ask respawn');
    expect(H.log()[1]!.argv).not.toContain(GATE);
    expect(argAfter(H.log()[1]!.argv, '--permission-mode')).toBe('default');
    expect(notes(conv.id)).toContain(BYPASS_OFF_NOTE);
  });

  it('a bypass-OFF whose live switch the CLI refuses shows as pending until the restart without the flag', async () => {
    // B2/B4: when the running process stays in bypass, the drop is genuinely pending: the flag and the bypass-off note say so.
    H.settings.allowBypassPermissions = true;
    H.extraEnv.FAKE_CLAUDE_SLOW_MS = '10000';
    H.extraEnv.FAKE_CLAUDE_SET_MODE_ERROR = 'Cannot set permission mode: refused by the test';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, permissionMode: 'bypassPermissions' });
    await H.sendAndWait(conv.id, 'Hello');
    setScenario(H.defaultProfile.dir, 'slow');
    await H.sm.send(conv.id, 'Take your time');
    await H.waitFor(() => (H.state(conv.id)?.phase === 'running' ? true : undefined), 'the running turn');

    H.settings.allowBypassPermissions = false;
    H.sm.applySettingsChanged();
    await H.waitFor(() => (H.state(conv.id)?.permissionModePending ? true : undefined), 'the pending flag');
    expect(notes(conv.id)).toContain(BYPASS_OFF_PENDING_NOTE);
    expect(warn.mock.calls.some(([m]) => typeof m === 'string' && m.startsWith('[SessionManager] leaving bypass live failed'))).toBe(true);
    expect(H.log()).toHaveLength(1);

    setScenario(H.defaultProfile.dir, null);
    await H.sm.interrupt(conv.id);
    await H.waitFor(() => (H.log().length >= 2 && !H.state(conv.id)?.permissionModePending ? true : undefined), 'the restart clearing it');
    expect(H.log()[1]!.argv).not.toContain(GATE);
  });
});

describe('a stop ends a queued restart with the process', () => {
  it('a Stop during a turn with a bypass restart queued for its end starts no new process', async () => {
    H.settings.allowBypassPermissions = true;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    H.extraEnv.FAKE_CLAUDE_SLOW_MS = '20000';
    setScenario(H.defaultProfile.dir, 'slow');
    await H.sm.send(conv.id, 'Take your time');
    await H.waitFor(() => (H.state(conv.id)?.phase === 'running' ? true : undefined), 'the running turn');
    await H.sm.setPermissionMode(conv.id, 'bypassPermissions');    // queued for the turn's end
    expect(H.state(conv.id)!.permissionModePending).toBe(true);
    setScenario(H.defaultProfile.dir, null);

    await H.sm.stop(conv.id);                                      // its interrupt ends the turn: that end must not run the restart
    await H.waitFor(() => (H.state(conv.id)?.phase === 'closed' ? true : undefined), 'the session closed');
    await new Promise((r) => setTimeout(r, 500));
    expect(H.log()).toHaveLength(1);
    expect(H.state(conv.id)!.pid).toBeUndefined();
    expect(notes(conv.id)).not.toContain(BYPASS_RESTART_NOTE);
    expect(H.store.getConversation(conv.id)!.permissionMode).toBe('bypassPermissions');   // the next send starts in it
  });

  it('a Stop while a restart is stopping the old process starts no new one', async () => {
    H.settings.allowBypassPermissions = true;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    // The Stop lands the moment the restart closes the old process's input, before that process has exited.
    let stopped: Promise<void> | undefined;
    const closeInput = ClaudeProcess.prototype.closeInput;
    vi.spyOn(ClaudeProcess.prototype, 'closeInput').mockImplementation(function (this: ClaudeProcess) {
      closeInput.call(this);
      stopped ??= H.sm.stop(conv.id);
    });
    await H.sm.setPermissionMode(conv.id, 'bypassPermissions');    // idle: the restart runs at once
    expect(stopped).toBeDefined();
    await stopped;
    await new Promise((r) => setTimeout(r, 500));
    expect(H.log()).toHaveLength(1);
    expect(H.state(conv.id)!.phase).toBe('closed');
    expect(H.state(conv.id)!.pid).toBeUndefined();
  });
});

describe('bypass is refused without the Settings opt-in', () => {
  it('rejects setPermissionMode(bypassPermissions) and touches no process', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await expect(H.sm.setPermissionMode(conv.id, 'bypassPermissions')).rejects.toThrow(/Allow bypass permissions/i);
    expect(H.log()).toHaveLength(1);                               // no respawn
    expect(H.state(conv.id)!.permissionMode).toBe('default');      // unchanged
    expect(H.store.getConversation(conv.id)!.permissionMode).toBe('default');
  });
});

describe('a set_permission_mode rejection reverts and notifies', () => {
  it('reverts the stored + live mode to the previous one and emits a warn notice with the CLI message', async () => {
    const message = 'bypassPermissions not supported in restricted mode';
    H.extraEnv.FAKE_CLAUDE_SET_MODE_ERROR = message;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    expect(H.state(conv.id)!.permissionMode).toBe('default');

    await H.sm.setPermissionMode(conv.id, 'acceptEdits');          // sent live -> the fake rejects -> revert
    expect(H.state(conv.id)!.permissionMode).toBe('default');      // reverted
    expect(H.store.getConversation(conv.id)!.permissionMode).toBe('default');
    expect(H.events.some((e) => e.type === 'notice' && e.level === 'warn' && e.message.includes(message) && e.conversationId === conv.id)).toBe(true);
  });
});

describe('turning the opt-in off under a running bypass session', () => {
  it('drops the session to Ask and respawns without the flag (applySettingsChanged)', async () => {
    H.settings.allowBypassPermissions = true;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, permissionMode: 'bypassPermissions' });
    const first = await H.sendAndWait(conv.id, 'Hello');
    expect(H.log()[0]!.argv).toContain(GATE);

    H.settings.allowBypassPermissions = false;
    H.sm.applySettingsChanged();
    await H.waitFor(() => (H.log().length >= 2 ? true : undefined), 'the drop-to-Ask respawn');
    expect(alive(first.pid)).toBe(false);
    expect(H.log()[1]!.argv).not.toContain(GATE);
    expect(argAfter(H.log()[1]!.argv, '--permission-mode')).toBe('default');
    expect(H.state(conv.id)!.permissionMode).toBe('default');
    expect(H.store.getConversation(conv.id)!.permissionMode).toBe('default');
    expect(notes(conv.id)).toContain(BYPASS_OFF_NOTE);
  });
});

describe('bypass rides along on continueOn', () => {
  it('continueOn spawns the target with the stored bypass mode AND the gate flag', async () => {
    H.settings.allowBypassPermissions = true;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, permissionMode: 'bypassPermissions' });
    await H.sendAndWait(conv.id, 'Hello');
    expect(H.log()[0]!.argv).toContain(GATE);

    await H.sm.continueOn(conv.id, H.work.id, { mode: 'clean', acknowledgeCrossOrg: true });
    await H.waitFor(() => (H.log().length >= 2 && H.state(conv.id)?.phase === 'idle' ? true : undefined), 'the target spawn');
    const target = H.log()[1]!;
    expect(target.CLAUDE_CONFIG_DIR).toBe(H.work.configDir);
    expect(argAfter(target.argv, '--permission-mode')).toBe('bypassPermissions');
    expect(target.argv).toContain(GATE);
    expect(H.state(conv.id)!.permissionMode).toBe('bypassPermissions');
  });
});

describe('plan approval updates the permission mode', () => {
  it('an ExitPlanMode approval with setMode acceptEdits switches the session to acceptEdits', async () => {
    setPlanScenario(H.defaultProfile.dir);
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, permissionMode: 'plan' });
    await H.sm.send(conv.id, 'Plan the header work');
    const waiting = await H.waitFor(() => {
      const s = H.state(conv.id);
      return s?.phase === 'requires_action' && s.pendingPermissions[0]?.toolName === 'ExitPlanMode' ? s : undefined;
    }, 'the ExitPlanMode request');
    const req = waiting.pendingPermissions[0]!;
    // The fake offers BOTH documented answers (research §6).
    expect(req.suggestions).toEqual([
      { type: 'setMode', mode: 'acceptEdits', destination: 'session' },
      { type: 'setMode', mode: 'default', destination: 'session' },
    ]);

    await H.sm.respondPermission(conv.id, req.requestId, {
      behavior: 'allow', updatedPermissions: [{ type: 'setMode', mode: 'acceptEdits', destination: 'session' }],
    });
    const done = await H.waitFor(() => {
      const s = H.state(conv.id);
      return s?.phase === 'idle' && s.permissionMode === 'acceptEdits' ? s : undefined;
    }, 'the approved plan turn');
    expect(done.permissionMode).toBe('acceptEdits');
    expect(H.store.getConversation(conv.id)!.permissionMode).toBe('acceptEdits');
    expect(ofKind(H.items(conv.id), 'assistant_text').some((t) => /acceptEdits/.test(t.text))).toBe(true);
  });

  it('keeping planning (deny) leaves the session in plan mode', async () => {
    setPlanScenario(H.defaultProfile.dir);
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, permissionMode: 'plan' });
    await H.sm.send(conv.id, 'Plan the header work');
    const req = await H.waitFor(() => H.state(conv.id)?.pendingPermissions[0], 'the ExitPlanMode request');
    await H.sm.respondPermission(conv.id, req.requestId, { behavior: 'deny', message: 'Refine step 2 first.' });
    await H.waitFor(() => (H.state(conv.id)?.phase === 'idle' ? true : undefined), 'the kept-planning turn');
    expect(H.state(conv.id)!.permissionMode).toBe('plan');
    expect(H.store.getConversation(conv.id)!.permissionMode).toBe('plan');
  });
});
