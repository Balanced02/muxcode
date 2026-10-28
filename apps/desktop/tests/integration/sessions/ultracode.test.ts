// SessionManager session ultracode against the fake CLI (ULTRA_SPEC A3/A5; §5.8). In MuxCode ultracode is a switch of its own beside the
// effort level, and runs at whatever level the session has (SDK Settings.ultracode, "at any effort level"). The fake follows the pinned
// CLI (TF 5.10, unchanged from 2.1.284 to 2.1.312): `{ ultracode: true }` alone keeps the level, a request carrying both keys applies
// both, an effortLevel that moves the level turns ultracode off, and get_settings reports ultracodeRequested / ultracodeAvailable — an
// unavailable ultracode is answered with success, not refused. Covers: setUltracode(true) sends ONE apply_flag_settings
// { ultracode: true } and persists it; setUltracode(false) sends { ultracode: null }; the persisted value is re-applied on every spawn; an
// explicit toggle on a session that cannot run it reverts with a warn notice and sends nothing; a level never turns ultracode off (it goes
// with ultracode: true while ultracode is on), across model changes too; and the owner's settings-file ultracode is shown as it runs.
// Nothing here touches a real profile or the real CLI.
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

/** apply_flag_settings payloads that carried an `effortLevel` key, newest last (the ultracode ON request carries one too). */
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
  it('setUltracode(true) sends ONE apply_flag_settings { ultracode: true }, persists it, and reads back applied', async () => {
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    expect(ultracodeCalls(flags)).toHaveLength(0);   // nothing sent while it is off (the launch carries no ultracode flag)

    await H.sm.setUltracode(conv.id, true);
    const calls = ultracodeCalls(flags);
    expect(calls).toHaveLength(1);
    // The exact wire shape: the flag alone, which keeps the session's level (TF 5.10).
    expect(calls[0]).toEqual({ ultracode: true });
    expect(H.store.getConversation(conv.id)!.ultracode).toBe(true);   // persisted app-side
    expect(H.store.getConversation(conv.id)!.effort).toBeUndefined();   // the level is not touched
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

  it('get_settings ultracodeAvailable false: nothing is sent, the stored + live value reverts and a warning names why', async () => {
    // Over stream-json the CLI never refuses ultracode: it answers success and leaves it off, and says so only in get_settings. Sending
    // anyway would leave the store claiming an ultracode the session does not run.
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    H.extraEnv.FAKE_CLAUDE_ULTRACODE_UNAVAILABLE = '1';
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    const effortBefore = H.store.getConversation(conv.id)!.effort;

    await H.sm.setUltracode(conv.id, true);          // read first -> unavailable -> revert (no throw)
    expect(ultracodeCalls(flags)).toHaveLength(0);
    expect(H.store.getConversation(conv.id)!.ultracode).toBeFalsy();   // reverted (off = absent)
    expect(H.store.getConversation(conv.id)!.effort).toBe(effortBefore);   // the level is not touched
    expect(H.state(conv.id)!.ultracode?.requested).toBe(false);
    expect(H.events.some((e) => e.type === 'notice' && e.level === 'warn' && e.message === ULTRACODE_UNAVAILABLE_NOTE && e.conversationId === conv.id)).toBe(true);
  });

  it('a CLI that refuses with "ultracode is not available" (no availability keys) still reverts the stored + live value and warns', async () => {
    // The lenient fallback: the 2.1.28x binaries word it so only on the Remote Control bridge, but a refusal must never leave the
    // store claiming ultracode.
    H.extraEnv.FAKE_CLAUDE_ULTRACODE_UNAVAILABLE = 'reject';
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');

    await H.sm.setUltracode(conv.id, true);          // sent live -> the fake refuses -> revert (no throw)
    expect(H.store.getConversation(conv.id)!.ultracode).toBeFalsy();
    expect(H.state(conv.id)!.ultracode?.requested).toBe(false);
    expect(H.events.some((e) => e.type === 'notice' && e.level === 'warn' && e.message === ULTRACODE_UNAVAILABLE_NOTE)).toBe(true);
  });

  it('a SPAWN onto an unavailable account keeps the stored preference and sends it anyway (no revert, no notice)', async () => {
    // Enable ultracode on a capable account, then resume where the CLI reports it unavailable: the preference must survive and there is
    // NO revert/notice — only the interactive toggle reverts and warns. The CLI records the request (not in effect), so a model that can
    // run it later turns it on by itself (set_model keeps the flag, TF 5.10).
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.setUltracode(conv.id, true);
    expect(H.store.getConversation(conv.id)!.ultracode).toBe(true);
    expect(ultracodeCalls(flags)).toHaveLength(1);

    H.extraEnv.FAKE_CLAUDE_ULTRACODE_UNAVAILABLE = '1';   // the next spawn's account can't run ultracode
    await H.restart();
    H.events.length = 0;
    await H.sendAndWait(conv.id, 'Again');                // spawn re-applies it -> the CLI records it, not in effect
    await H.waitFor(() => (H.state(conv.id)!.ultracode && 'applied' in H.state(conv.id)!.ultracode! ? true : undefined), 'ultracode state read on spawn');
    expect(H.store.getConversation(conv.id)!.ultracode).toBe(true);   // preference KEPT (not cleared)
    expect(H.state(conv.id)!.ultracode?.applied).toBe(false);        // not active on this account
    expect(ultracodeCalls(flags)).toHaveLength(2);                    // re-applied: requested, not in effect
    expect(H.state(conv.id)!.ultracode?.requested).toBe(true);
    expect(H.events.some((e) => e.type === 'notice' && e.message === ULTRACODE_UNAVAILABLE_NOTE)).toBe(false);
  });
});

/**
 * A lineup with a model that cannot run ultracode, for the fake and the account alike: Opus 5.5 and Sonnet 5.5 take every level, and
 * `haiku` runs Haiku 4.5, which takes none (2.1.312 lists Haiku 5.5 there, which takes all five; Haiku 4.5 named by id is the model
 * without xhigh it still knows, TF 5.10).
 */
function withNoXhighHaiku(): void {
  const all = ['low', 'medium', 'high', 'xhigh', 'max'];
  const rows = [
    { value: 'default', resolvedModel: 'claude-opus-5-5', supportsEffort: true, supportedEffortLevels: all },
    { value: 'opus', resolvedModel: 'claude-opus-5-5', supportsEffort: true, supportedEffortLevels: all },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', supportsEffort: true, supportedEffortLevels: all },
    { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001', supportsEffort: false },
  ];
  H.extraEnv.FAKE_MODELS_JSON = JSON.stringify(rows);
  H.personal.models = rows.map((r) => ({ ...r, supportedEffortLevels: r.supportedEffortLevels ? [...r.supportedEffortLevels] as never : undefined }));
}

describe('a level never turns ultracode off (§5.8; the CLI would, TF 5.10)', () => {
  beforeEach(withNoXhighHaiku);

  it('setEffort while ultracode is on sends the level with ultracode: true in ONE request, and both stay as picked', async () => {
    // A bare { effortLevel: 'low' } moves the level and so turns ultracode off in the CLI: the switch is its own control.
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'opus' });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.setUltracode(conv.id, true);

    await H.sm.setEffort(conv.id, 'low');

    expect(effortCalls(flags).at(-1)).toEqual({ effortLevel: 'low', ultracode: true });
    expect(H.store.getConversation(conv.id)!.ultracode).toBe(true);
    expect(H.store.getConversation(conv.id)!.effort).toBe('low');
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });
    expect(H.state(conv.id)!.effort).toEqual({ requested: 'low', applied: 'low' });
  });

  it('setEffort while ultracode is off sends the level alone', async () => {
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'opus' });
    await H.sendAndWait(conv.id, 'Hello');

    await H.sm.setEffort(conv.id, 'high');

    expect(effortCalls(flags)).toEqual([{ effortLevel: 'high' }]);
    expect(H.state(conv.id)!.ultracode?.applied).toBe(false);
  });

  it('setUltracode(true) at low runs ultracode at low: the level is not touched', async () => {
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'opus' });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.setEffort(conv.id, 'low');

    await H.sm.setUltracode(conv.id, true);

    expect(H.store.getConversation(conv.id)!.effort).toBe('low');
    expect(H.state(conv.id)!.effort).toEqual({ requested: 'low', applied: 'low' });
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });

    await H.sm.setUltracode(conv.id, false);
    expect(H.state(conv.id)!.effort).toEqual({ requested: 'low', applied: 'low' });   // off keeps the level too
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: false, applied: false });
  });

  it('a model that cannot run it keeps it requested, and the next model that can runs it again', async () => {
    // Opus → Haiku re-clamps the level to none, which goes out with ultracode: true, so the CLI keeps the request (not in effect on
    // Haiku); set_model keeps the flag, so Sonnet 5.5 turns it on by itself (TF 5.10's set_model rows).
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'opus', effort: 'high' });
    await H.sendAndWait(conv.id, 'Hello');
    await H.sm.setUltracode(conv.id, true);

    await H.sm.setModel(conv.id, 'haiku');
    expect(effortCalls(flags).at(-1)).toEqual({ effortLevel: null, ultracode: true });
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: false });
    expect(H.store.getConversation(conv.id)!.ultracode).toBe(true);

    const sent = effortCalls(flags).length;
    await H.sm.setModel(conv.id, 'sonnet');
    expect(effortCalls(flags).at(-1)).toEqual({ effortLevel: 'high', ultracode: true });   // the stored level, back where it fits
    expect(effortCalls(flags)).toHaveLength(sent + 1);
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });
    expect(H.state(conv.id)!.effort).toEqual({ requested: 'high', applied: 'high' });

    // A model that can run it all along gets nothing: set_model keeps the level and the flag.
    await H.sm.setModel(conv.id, 'opus');
    expect(effortCalls(flags)).toHaveLength(sent + 1);
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });
  });

  it('a Haiku start sends the stored ultracode anyway, and the switch to Sonnet 5.5 runs it at the stored level', async () => {
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'haiku' });
    H.store.updateConversation(conv.id, { effort: 'medium', ultracode: true });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => (H.state(conv.id)?.ultracode && 'applied' in H.state(conv.id)!.ultracode! ? true : undefined), 'the spawn\'s readback');
    expect(ultracodeCalls(flags)).toEqual([{ ultracode: true }]);
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: false });   // kept, not running

    await H.sm.setModel(conv.id, 'sonnet');

    expect(effortCalls(flags)).toEqual([{ effortLevel: 'medium', ultracode: true }]);
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });
    expect(H.state(conv.id)!.effort).toEqual({ requested: 'medium', applied: 'medium' });
  });

  it('an account that cannot run ultracode at all keeps the preference across a model change', async () => {
    // get_settings says ultracodeAvailable false on every model (workflows off): the request is recorded, never in effect.
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    H.extraEnv.FAKE_CLAUDE_ULTRACODE_UNAVAILABLE = '1';
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'haiku' });
    H.store.updateConversation(conv.id, { effort: 'xhigh', ultracode: true });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => (H.state(conv.id)?.ultracode && 'applied' in H.state(conv.id)!.ultracode! ? true : undefined), 'the spawn\'s readback');

    await H.sm.setModel(conv.id, 'sonnet');

    expect(effortCalls(flags)).toEqual([{ effortLevel: 'xhigh', ultracode: true }]);
    expect(H.state(conv.id)!.effort).toEqual({ requested: 'xhigh', applied: 'xhigh' });
    expect(H.state(conv.id)!.ultracode?.applied).toBe(false);
    expect(H.store.getConversation(conv.id)!.ultracode).toBe(true);   // still the owner's, for an account that can
    expect(H.events.some((e) => e.type === 'notice' && e.message === ULTRACODE_UNAVAILABLE_NOTE)).toBe(false);   // not a pick
  });

  it('a CLI that refuses ultracode outright still gets the level: the model change is not left at the other model\'s', async () => {
    // No availability keys, and "ultracode is not available" for every request that turns it on (the Remote Control bridge's reply):
    // the level with the flag is tried, and on that refusal the level goes out alone.
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    H.extraEnv.FAKE_CLAUDE_ULTRACODE_UNAVAILABLE = 'reject';
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'haiku' });
    H.store.updateConversation(conv.id, { effort: 'xhigh', ultracode: true });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => (H.state(conv.id)?.ultracode && 'applied' in H.state(conv.id)!.ultracode! ? true : undefined), 'the spawn\'s readback');

    await H.sm.setModel(conv.id, 'sonnet');

    expect(effortCalls(flags).at(-1)).toEqual({ effortLevel: 'xhigh' });
    expect(H.state(conv.id)!.effort).toEqual({ requested: 'xhigh', applied: 'xhigh' });
    expect(H.state(conv.id)!.ultracode?.applied).toBe(false);
    expect(H.store.getConversation(conv.id)!.ultracode).toBe(true);
    expect(H.events.some((e) => e.type === 'notice' && e.message === ULTRACODE_UNAVAILABLE_NOTE)).toBe(false);   // a model change, not a pick
  });
});

describe("ultracode the owner's settings turn on (it starts at the session's own level, TF 5.10)", () => {
  beforeEach(() => {
    // The profile's own settings.json asks for ultracode; Sonnet 5.5 runs at its default, medium, and can run it.
    withNoXhighHaiku();
    fs.writeFileSync(`${H.defaultProfile.dir}/settings.json`, JSON.stringify({ ultracode: true }));
  });

  it('a spawn shows it as it runs: on at medium, nothing sent and nothing stored', async () => {
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'sonnet' });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => H.state(conv.id)?.ultracode?.applied === true, 'the settings\' ultracode read back');

    expect(ultracodeCalls(flags)).toEqual([]);
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: false, applied: true });
    expect(H.state(conv.id)!.effort?.applied).toBe('medium');
    expect(H.store.getConversation(conv.id)!.ultracode).toBeUndefined();   // the preference is the settings file's
    expect(H.store.getConversation(conv.id)!.effort).toBeUndefined();
  });

  it('a level pick keeps it on: the level goes with ultracode: true', async () => {
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'sonnet' });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => H.state(conv.id)?.ultracode?.applied === true, 'the settings\' ultracode read back');

    await H.sm.setEffort(conv.id, 'high');

    expect(effortCalls(flags)).toEqual([{ effortLevel: 'high', ultracode: true }]);
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });
    expect(H.state(conv.id)!.effort).toEqual({ requested: 'high', applied: 'high' });
    expect(H.store.getConversation(conv.id)!.ultracode).toBeUndefined();   // still the file's
  });

  it('turned off by hand, no later level or model change turns it back on', async () => {
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'opus' });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => H.state(conv.id)?.ultracode?.applied === true, 'the settings\' ultracode read back');
    await H.sm.setUltracode(conv.id, false);

    await H.sm.setEffort(conv.id, 'low');
    await H.sm.setModel(conv.id, 'haiku');
    await H.sm.setModel(conv.id, 'sonnet');

    expect(ultracodeCalls(flags)).toEqual([{ ultracode: null }]);
    expect(H.state(conv.id)!.ultracode?.applied).toBe(false);
  });

  it('a start on Haiku, which cannot run it, gets it from the model change that can, with nothing sent', async () => {
    // applied.ultracode is the flag AND the model's availability (TF 5.10): set_model alone turns the file's ultracode on.
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'haiku' });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => (H.state(conv.id)?.ultracode && 'applied' in H.state(conv.id)!.ultracode! ? true : undefined), 'the spawn\'s readback');
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: false, applied: false });

    await H.sm.setModel(conv.id, 'sonnet');
    expect(effortCalls(flags)).toEqual([]);
    expect(ultracodeCalls(flags)).toEqual([]);
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: false, applied: true });
    expect(H.state(conv.id)!.effort?.applied).toBe('medium');

    // And back: the read after set_model turns it off on Haiku, so the switch must not keep showing it on.
    await H.sm.setModel(conv.id, 'haiku');
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: false, applied: false });
  });
});
