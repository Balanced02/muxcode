// SessionManager session ultracode against the fake CLI (ULTRA_SPEC A3/A5; SDK Settings.ultracode = xhigh effort + standing workflow
// orchestration). Covers: setUltracode(true) sends apply_flag_settings { ultracode: true } over the control protocol, persists
// Conversation.ultracode and reads back applied; setUltracode(false) sends { ultracode: null } (off keeping the current effort); the
// persisted value is re-applied on the next spawn (resume); and a "ultracode is not available" rejection reverts the stored + live value
// with a warn notice. The last block is the other direction: the CLI couples the two flags (TF 5.10), so an effort request that is not
// 'xhigh' turns ultracode off and MuxCode's record has to follow. Nothing here touches a real profile or the real CLI.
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

/** apply_flag_settings payloads that carried an `effortLevel` key, newest last. */
function effortCalls(file: string): { effortLevel: unknown }[] {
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
    .filter((s): s is { effortLevel: unknown } => !!s && typeof s === 'object' && 'effortLevel' in s);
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
    expect(H.events.some((e) => e.type === 'notice' && e.level === 'warn' && e.message === ULTRACODE_UNAVAILABLE_NOTE && e.conversationId === conv.id)).toBe(true);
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

describe('setEffort while ultracode is on (the CLI couples them, TF 5.10)', () => {
  it('clears the stored + live ultracode when the level sent is not xhigh, so the next spawn does not bring it back', async () => {
    // conversations:setEffort is a channel of its own (and a REMOTE.md `allow` entry): both pickers send ultracode off first, but a
    // bare call must not leave MuxCode claiming an ultracode the CLI has just dropped.
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.setUltracode(conv.id, true);
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });

    await H.sm.setEffort(conv.id, 'low');

    expect(effortCalls(flags).at(-1)!.effortLevel).toBe('low');          // one request, the effort one: ultracode rides along with it
    expect(H.store.getConversation(conv.id)!.ultracode).toBeFalsy();     // the record follows the CLI
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: false, applied: false });
    expect(H.state(conv.id)!.effort).toEqual({ requested: 'low', applied: 'low' });

    // The proof that the stored flag mattered: a fresh process re-applies Conversation.ultracode, and there is nothing to re-apply.
    await H.sm.stop(conv.id);
    await H.sendAndWait(conv.id, 'Again');
    expect(ultracodeCalls(flags).filter((s) => s.ultracode === true)).toHaveLength(1);   // only the original enable
    expect(H.state(conv.id)!.ultracode?.applied).toBe(false);
  });

  it('a level re-clamped because the MODEL changed keeps the stored preference (the next start brings ultracode back)', async () => {
    // The opposite of an explicit pick: the owner chose a model, not a level. The CLI still drops ultracode for this process (and the
    // readback says so), but the session's standing preference waits — the same rule a spawn onto an account that cannot run it follows.
    H.personal.models = [
      { value: 'default', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
      { value: 'haiku', supportsEffort: false },
    ];
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.setEffort(conv.id, 'xhigh');
    await H.sm.setUltracode(conv.id, true);
    expect(H.store.getConversation(conv.id)!.ultracode).toBe(true);

    await H.sm.setModel(conv.id, 'haiku');   // no xhigh there: the effort re-clamps and the CLI drops ultracode

    expect(H.store.getConversation(conv.id)!.ultracode).toBe(true);        // the preference stays the owner's
    expect(H.state(conv.id)!.ultracode?.applied).toBe(false);              // reality is reported honestly
  });

  it('turning ultracode ON moves the stored level to xhigh, which is what the CLI then runs', async () => {
    // The other half of the coupling. conversations:setUltracode is its own channel, so a bare call must not leave the record naming a
    // level the session is not running.
    H.personal.models = H.personal.models!.map((m) => ({ ...m, supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] }));
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.setEffort(conv.id, 'low');
    expect(H.store.getConversation(conv.id)!.effort).toBe('low');

    await H.sm.setUltracode(conv.id, true);

    expect(H.store.getConversation(conv.id)!.effort).toBe('xhigh');
    expect(H.state(conv.id)!.effort).toMatchObject({ requested: 'xhigh', applied: 'xhigh' });
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });
  });

  it('leaves ultracode alone when the level sent IS xhigh (the CLI keeps it on there)', async () => {
    // The harness account lists its models without effort fields, which means the base three levels — so give this one xhigh, or
    // 'xhigh' would be clamped to 'high' here and never reach the CLI as the level that keeps ultracode on.
    H.personal.models = H.personal.models!.map((m) => ({ ...m, supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] }));
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.setUltracode(conv.id, true);

    await H.sm.setEffort(conv.id, 'xhigh');

    expect(H.store.getConversation(conv.id)!.ultracode).toBe(true);
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });
    expect(H.state(conv.id)!.effort?.applied).toBe('xhigh');
  });
});
