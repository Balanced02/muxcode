// SessionManager session ultracode against the fake CLI (ULTRA_SPEC A3/A5; SDK Settings.ultracode = xhigh effort + standing workflow
// orchestration). Covers: setUltracode(true) sends apply_flag_settings { ultracode: true } over the control protocol, persists
// Conversation.ultracode and reads back applied; setUltracode(false) sends { ultracode: null } (off keeping the current effort); the
// persisted value is re-applied on the next spawn (resume); and a "ultracode is not available" rejection reverts the stored + live value
// with a warn notice. Nothing here touches a real profile or the real CLI.
import fs from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ULTRACODE_UNAVAILABLE_NOTE } from '../../../src/main/sessions/SessionManager';
import { makeHarness, type Harness } from './harness';

let H: Harness;

beforeEach(async () => {
  H = await makeHarness();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await H.cleanup();
});

/** apply_flag_settings payloads the fake received (FAKE_CLAUDE_FLAGS_LOG), newest last, that carried an `ultracode` key. */
function ultracodeCalls(file: string): { ultracode: unknown }[] {
  let raw = '';
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  return raw
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l).settings)
    .filter((s): s is { ultracode: unknown } => !!s && typeof s === 'object' && 'ultracode' in s);
}

describe('setUltracode over the control protocol', () => {
  it('setUltracode(true) sends apply_flag_settings { ultracode: true }, persists it, and reads back applied', async () => {
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    expect(ultracodeCalls(flags)).toHaveLength(0);   // nothing sent while it is off (the launch carries no ultracode flag)

    await H.sm.setUltracode(conv.id, true);
    const calls = ultracodeCalls(flags);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.ultracode).toBe(true);           // the exact wire shape: { settings: { ultracode: true } }
    expect(H.store.getConversation(conv.id)!.ultracode).toBe(true);   // persisted app-side
    const state = H.state(conv.id)!;
    expect(state.ultracode).toEqual({ requested: true, applied: true });   // get_settings readback
  });

  it('setUltracode(false) sends apply_flag_settings { ultracode: null } (off keeps the current effort) and clears the stored value', async () => {
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.setUltracode(conv.id, true);
    await H.sm.setUltracode(conv.id, false);

    const calls = ultracodeCalls(flags);
    expect(calls).toHaveLength(2);
    expect(calls[1]!.ultracode).toBeNull();           // off = null (not false), per the SDK
    expect(H.store.getConversation(conv.id)!.ultracode).toBeFalsy();   // off is stored as absent
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: false, applied: false });
  });

  it('re-applies the persisted ultracode on the next spawn (resume)', async () => {
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.setUltracode(conv.id, true);
    expect(ultracodeCalls(flags).filter((s) => s.ultracode === true)).toHaveLength(1);

    await H.restart();
    expect(H.store.getConversation(conv.id)!.ultracode).toBe(true);   // survived the reload
    await H.sendAndWait(conv.id, 'Again');
    // The resume has no ultracode launch flag, so the persisted value is re-applied over the control protocol on the fresh spawn.
    await H.waitFor(() => (ultracodeCalls(flags).filter((s) => s.ultracode === true).length >= 2 ? true : undefined), 're-applied ultracode on resume');
  });

  it('re-applies ultracode on an in-process WARM respawn (stop then send in the same manager — not a cold restart)', async () => {
    // Regression: a fresh CLI process always starts with ultracode off; the spawn re-apply must reset live.state.ultracode so the
    // non-force syncUltracode detects the change. Without the reset, a carried-over requested:true made the guard skip the re-apply and
    // the new process ran WITHOUT ultracode while the UI still showed it on.
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.setUltracode(conv.id, true);
    expect(ultracodeCalls(flags).filter((s) => s.ultracode === true)).toHaveLength(1);

    await H.sm.stop(conv.id);                 // the process exits; the Live entry is KEPT in this same manager (warm)
    await H.sendAndWait(conv.id, 'Again');     // a fresh process (ultracode off) -> the persisted preference must be re-applied
    await H.waitFor(() => (ultracodeCalls(flags).filter((s) => s.ultracode === true).length >= 2 ? true : undefined), 're-applied ultracode on the warm respawn');
    expect(H.state(conv.id)!.ultracode?.applied).toBe(true);
  });

  it('a "ultracode is not available" rejection reverts the stored + live value and warns', async () => {
    H.extraEnv.FAKE_CLAUDE_ULTRACODE_UNAVAILABLE = '1';
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');

    await H.sm.setUltracode(conv.id, true);          // sent live -> the fake rejects -> revert (no throw)
    expect(H.store.getConversation(conv.id)!.ultracode).toBeFalsy();   // reverted (off = absent)
    expect(H.state(conv.id)!.ultracode?.requested).toBe(false);
    expect(H.events.some((e) => e.type === 'notice' && e.level === 'warn' && e.message === ULTRACODE_UNAVAILABLE_NOTE)).toBe(true);
  });

  it('a SPAWN onto an unavailable account keeps the stored preference (no interactive revert, no notice)', async () => {
    // Enable ultracode on a capable account, then resume where the CLI reports it unavailable: the preference must survive (a capable
    // account re-applies it later) and there is NO revert/notice — only the interactive toggle reverts and warns.
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.setUltracode(conv.id, true);
    expect(H.store.getConversation(conv.id)!.ultracode).toBe(true);

    H.extraEnv.FAKE_CLAUDE_ULTRACODE_UNAVAILABLE = '1';   // the next spawn's account can't run ultracode
    await H.restart();
    H.events.length = 0;
    await H.sendAndWait(conv.id, 'Again');                // spawn re-applies -> rejected -> keep preference, mark inactive
    expect(H.store.getConversation(conv.id)!.ultracode).toBe(true);   // preference KEPT (not cleared)
    expect(H.state(conv.id)!.ultracode?.applied).toBe(false);        // not active on this account
    expect(H.events.some((e) => e.type === 'notice' && e.message === ULTRACODE_UNAVAILABLE_NOTE)).toBe(false);
  });
});
