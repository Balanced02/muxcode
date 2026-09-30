// SessionManager session ultracode against the fake CLI (ULTRA_SPEC A3/A5; in MuxCode ultracode = xhigh effort + standing workflow
// orchestration, §5.8). The fake follows the pinned 2.1.284 (TF 5.10): `{ ultracode: true }` alone no longer moves the level, a request
// carrying both keys applies both, an effortLevel that moves the level turns ultracode off, and get_settings reports ultracodeRequested /
// ultracodeAvailable — an unavailable ultracode is answered with success, not refused. Covers: setUltracode(true) sends ONE
// apply_flag_settings { ultracode: true, effortLevel: 'xhigh' }, persists Conversation.ultracode and the xhigh level and reads back applied;
// setUltracode(false) sends { ultracode: null } (off keeping the current effort); the persisted value is re-applied on the next spawn
// (resume); a session that cannot run it (get_settings ultracodeAvailable false, or a CLI that refuses) reverts the stored + live value
// with a warn notice and sends nothing. The last block is the other direction: an effort request that moves the level off xhigh turns
// ultracode off and MuxCode's record has to follow. Nothing here touches a real profile or the real CLI.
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
  it('setUltracode(true) sends ONE apply_flag_settings { ultracode: true, effortLevel: \'xhigh\' }, persists it, and reads back applied', async () => {
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    expect(ultracodeCalls(flags)).toHaveLength(0);   // nothing sent while it is off (the launch carries no ultracode flag)

    await H.sm.setUltracode(conv.id, true);
    const calls = ultracodeCalls(flags);
    expect(calls).toHaveLength(1);
    // The exact wire shape: both keys in one request. 2.1.284 keeps the session's level on a bare { ultracode: true } (TF 5.10), and
    // this is the request that gives xhigh + ultracode on either CLI.
    expect(calls[0]).toEqual({ ultracode: true, effortLevel: 'xhigh' });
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

  it('get_settings ultracodeAvailable false: nothing is sent, the stored + live value reverts and a warning names why', async () => {
    // 2.1.284 over stream-json never refuses ultracode: it answers success and leaves it off, and says so only in get_settings. Sending
    // anyway would move the level to xhigh for nothing and leave the store claiming an ultracode the session does not run.
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    H.extraEnv.FAKE_CLAUDE_ULTRACODE_UNAVAILABLE = '1';
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id });
    await H.sendAndWait(conv.id, 'Hello');
    const effortBefore = H.store.getConversation(conv.id)!.effort;

    await H.sm.setUltracode(conv.id, true);          // read first -> unavailable -> revert (no throw)
    expect(ultracodeCalls(flags)).toHaveLength(0);
    expect(H.store.getConversation(conv.id)!.ultracode).toBeFalsy();   // reverted (off = absent)
    expect(H.store.getConversation(conv.id)!.effort).toBe(effortBefore);   // the level is not moved to xhigh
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

  it('a SPAWN onto an unavailable account keeps the stored preference (no interactive revert, no notice, nothing sent)', async () => {
    // Enable ultracode on a capable account, then resume where the CLI reports it unavailable: the preference must survive (a capable
    // account re-applies it later) and there is NO revert/notice — only the interactive toggle reverts and warns.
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
    await H.sendAndWait(conv.id, 'Again');                // spawn reads availability -> unavailable -> keep preference, mark inactive
    await H.waitFor(() => (H.state(conv.id)!.ultracode && 'applied' in H.state(conv.id)!.ultracode! ? true : undefined), 'ultracode state read on spawn');
    expect(H.store.getConversation(conv.id)!.ultracode).toBe(true);   // preference KEPT (not cleared)
    expect(H.state(conv.id)!.ultracode?.applied).toBe(false);        // not active on this account
    expect(ultracodeCalls(flags)).toHaveLength(1);                    // nothing re-applied onto an account that cannot run it
    expect(H.events.some((e) => e.type === 'notice' && e.message === ULTRACODE_UNAVAILABLE_NOTE)).toBe(false);
  });
});

describe('setEffort while ultracode is on (the CLI couples them, TF 5.10)', () => {
  it('clears the stored + live ultracode when the level sent moves the session off xhigh, so the next spawn does not bring it back', async () => {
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

  describe("the owner's own Ultracode across a model that cannot run it", () => {
    const XHIGH = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
    beforeEach(() => {
      // The rows as modelsFromList maps 2.1.284's list: Haiku has no level at all.
      H.personal.models = H.personal.models!.map((m) => (m.value === 'haiku' ? { ...m, supportsEffort: false } : { ...m, supportsEffort: true, supportedEffortLevels: [...XHIGH] }));
    });

    it('Opus to Haiku to Sonnet 5.5 brings it back on Sonnet 5.5, as the settings file\'s ultracode comes back', async () => {
      // Haiku's level turns ultracode off in the CLI while Conversation.ultracode stays the owner's. Back on a model that can run it, a
      // bare { effortLevel: 'xhigh' } moves Haiku's level and so leaves ultracode off (TF 5.10): the pill read "Extra high" until the next
      // start brought Ultracode back unasked.
      const flags = H.h.path('flags.log');
      H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
      const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'opus' });
      await H.sendAndWait(conv.id, 'Hello');
      await H.sm.setUltracode(conv.id, true);
      expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });

      await H.sm.setModel(conv.id, 'haiku');
      expect(effortCalls(flags).at(-1)).toEqual({ effortLevel: null });
      expect(H.state(conv.id)!.ultracode).toEqual({ requested: false, applied: false });
      expect(H.store.getConversation(conv.id)!.ultracode).toBe(true);

      await H.sm.setModel(conv.id, 'sonnet');
      expect(effortCalls(flags).at(-1)).toEqual({ ultracode: true, effortLevel: 'xhigh' });
      expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });
      expect(H.state(conv.id)!.effort).toEqual({ requested: 'xhigh', applied: 'xhigh' });

      // A model that can run it all along gets nothing: set_model keeps the level and the flag.
      const sent = effortCalls(flags).length;
      await H.sm.setModel(conv.id, 'opus');
      expect(effortCalls(flags)).toHaveLength(sent);
      expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });
    });

    it('a stored Ultracode a Haiku start kept but could not apply is applied by the switch to a model that can run it', async () => {
      const flags = H.h.path('flags.log');
      H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
      const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'haiku' });
      H.store.updateConversation(conv.id, { effort: 'xhigh', ultracode: true });
      await H.sendAndWait(conv.id, 'Hello');
      await H.waitFor(() => (H.state(conv.id)?.ultracode && 'applied' in H.state(conv.id)!.ultracode! ? true : undefined), 'the spawn\'s readback');
      expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: false });   // kept, not running (§5.8's spawn rule)
      expect(ultracodeCalls(flags)).toEqual([]);

      await H.sm.setModel(conv.id, 'sonnet');

      expect(ultracodeCalls(flags)).toEqual([{ ultracode: true, effortLevel: 'xhigh' }]);
      expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });
      expect(H.state(conv.id)!.effort).toEqual({ requested: 'xhigh', applied: 'xhigh' });
    });

    it('an account that cannot run ultracode at all gets no pairing from a model change: the level alone, as before', async () => {
      // get_settings says ultracodeAvailable false on every model (workflows off): pairing there would only move the flag the CLI ignores.
      const flags = H.h.path('flags.log');
      H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
      H.extraEnv.FAKE_CLAUDE_ULTRACODE_UNAVAILABLE = '1';
      const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'haiku' });
      H.store.updateConversation(conv.id, { effort: 'xhigh', ultracode: true });
      await H.sendAndWait(conv.id, 'Hello');
      await H.waitFor(() => (H.state(conv.id)?.ultracode && 'applied' in H.state(conv.id)!.ultracode! ? true : undefined), 'the spawn\'s readback');

      await H.sm.setModel(conv.id, 'sonnet');

      expect(ultracodeCalls(flags)).toEqual([]);
      expect(effortCalls(flags)).toEqual([{ effortLevel: 'xhigh' }]);
      expect(H.state(conv.id)!.ultracode?.applied).toBe(false);
      expect(H.store.getConversation(conv.id)!.ultracode).toBe(true);   // still the owner's, for an account that can
    });

    it('a CLI that refuses the pair outright still gets the level: the model change is not left at the other model\'s', async () => {
      // No availability keys, and "ultracode is not available" for every request that turns it on (the Remote Control bridge's reply):
      // the pair is tried, and on that refusal the re-clamped level goes out alone, as it did before the pair existed.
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

  it('a bare setUltracode(true) at low ends with the session applied at xhigh, the stored level with it', async () => {
    // conversations:setUltracode is its own channel (and a REMOTE.md allow entry), so a bare call is a whole pick. On 2.1.284 a bare
    // { ultracode: true } would leave the session at low with ultracode on while the record said xhigh (TF 5.10); the both-keys request
    // makes the CLI run what the record names.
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

  it('leaves ultracode alone when the level sent IS xhigh (the level does not move, so the CLI keeps it on)', async () => {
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

describe("ultracode the owner's settings turn on (2.1.284 starts it at the session's own level, TF 5.10)", () => {
  const XHIGH = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
  beforeEach(() => {
    // The profile's own settings.json asks for ultracode; Sonnet 5.5 runs at its default, medium, and can run ultracode. Haiku's row is
    // the one modelsFromList makes of 2.1.284's list, which gives Haiku no effort keys: no level at all, so a Haiku start sends no --effort.
    fs.writeFileSync(`${H.defaultProfile.dir}/settings.json`, JSON.stringify({ ultracode: true }));
    H.personal.models = H.personal.models!.map((m) => (m.value === 'haiku' ? { ...m, supportsEffort: false } : { ...m, supportsEffort: true, supportedEffortLevels: [...XHIGH] }));
  });

  it("a spawn pairs it with xhigh, so the session runs what the pill's Ultracode means; nothing is stored", async () => {
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'sonnet' });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => H.state(conv.id)?.effort?.applied === 'xhigh', 'the session at xhigh');
    // One request with both keys, as for a pick; before it the CLI ran ultracode at medium while MuxCode showed "Ultracode".
    expect(ultracodeCalls(flags)).toEqual([{ ultracode: true, effortLevel: 'xhigh' }]);
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });
    // The preference is the settings file's: the conversation's record is not written.
    expect(H.store.getConversation(conv.id)!.ultracode).toBeUndefined();
    expect(H.store.getConversation(conv.id)!.effort).toBeUndefined();
  });

  it("a bare level pick (the phone's) turns it off and the readback says so; the settings file turns it on again at the next start", async () => {
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'sonnet' });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => H.state(conv.id)?.ultracode?.applied === true && H.state(conv.id)?.effort?.applied === 'xhigh', 'the pairing');

    // A bare setEffort, with no ultracode-off step: a client that plans by Conversation.ultracode, which the settings never set, sends it.
    await H.sm.setEffort(conv.id, 'high');
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: false, applied: false });
    expect(H.state(conv.id)!.effort).toEqual({ requested: 'high', applied: 'high' });

    // The preference is the file's, as on 2.1.280: a new process has it again, paired.
    await H.sm.stop(conv.id);
    await H.sendAndWait(conv.id, 'Again');
    await H.waitFor(() => ultracodeCalls(flags).length === 2, 'the second start');
    await H.waitFor(() => H.state(conv.id)?.ultracode?.applied === true && H.state(conv.id)?.effort?.applied === 'xhigh', 'the pairing again');
  });

  it('a model change keeps the pairing: Opus to Sonnet 5.5 sends no level and stays at xhigh with ultracode on', async () => {
    // The pairing stored no level, so re-clamping Conversation.effort (null) for the new model would send a bare { effortLevel: null },
    // which moves the level and turns ultracode off on 2.1.284 (TF 5.10): the owner changed only the model.
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'opus' });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => H.state(conv.id)?.ultracode?.applied === true && H.state(conv.id)?.effort?.applied === 'xhigh', 'the pairing');

    await H.sm.setModel(conv.id, 'sonnet');

    expect(effortCalls(flags)).toEqual([{ ultracode: true, effortLevel: 'xhigh' }]);   // the start's pairing only
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });
    expect(H.state(conv.id)!.effort).toEqual({ requested: 'xhigh', applied: 'xhigh' });
    expect(H.store.getConversation(conv.id)!.effort).toBeUndefined();   // still the file's preference, not the conversation's
  });

  it('a model without xhigh takes the pairing off for now, and the next model that has it pairs again', async () => {
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'opus' });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => H.state(conv.id)?.ultracode?.applied === true && H.state(conv.id)?.effort?.applied === 'xhigh', 'the pairing');

    await H.sm.setModel(conv.id, 'haiku');   // no level there: the model's default, which moves the level, and the CLI drops ultracode
    expect(effortCalls(flags).at(-1)).toEqual({ effortLevel: null });
    expect(H.state(conv.id)!.ultracode?.applied).toBe(false);

    await H.sm.setModel(conv.id, 'sonnet');
    expect(effortCalls(flags).at(-1)).toEqual({ ultracode: true, effortLevel: 'xhigh' });
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });
    expect(H.state(conv.id)!.effort).toEqual({ requested: 'xhigh', applied: 'xhigh' });
  });

  it('a start on Haiku, which cannot run it, is paired by the model change that can: Sonnet 5.5 would run it at medium', async () => {
    // On 2.1.284 applied.ultracode is requested AND available for the model (TF 5.10), so set_model alone turns the settings file's
    // ultracode on: no level is sent (the conversation has none), and the spawn found nothing to pair on Haiku.
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'haiku' });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => (H.state(conv.id)?.ultracode && 'applied' in H.state(conv.id)!.ultracode! ? true : undefined), 'the spawn\'s readback');
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: false, applied: false });
    expect(effortCalls(flags)).toEqual([]);

    await H.sm.setModel(conv.id, 'sonnet');

    expect(effortCalls(flags)).toEqual([{ ultracode: true, effortLevel: 'xhigh' }]);
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });
    expect(H.state(conv.id)!.effort).toEqual({ requested: 'xhigh', applied: 'xhigh' });
    expect(H.store.getConversation(conv.id)!.effort).toBeUndefined();   // still the file's preference, not the conversation's

    // And it is a pairing like the spawn's: Haiku takes it off for now, and Sonnet 5.5 after it pairs again.
    await H.sm.setModel(conv.id, 'haiku');
    expect(H.state(conv.id)!.ultracode?.applied).toBe(false);
    await H.sm.setModel(conv.id, 'sonnet');
    expect(effortCalls(flags).at(-1)).toEqual({ ultracode: true, effortLevel: 'xhigh' });
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });
  });

  it.each(['high', 'xhigh'] as const)(
    'a Haiku start with a stored %s is paired by the switch to Sonnet 5.5, as a start there would be: its own level is not sent first',
    async (stored) => {
      // The conversation keeps a level from earlier use on Sonnet 5.5 and starts on Haiku, which takes none: no --effort, and the settings
      // file's ultracode is requested but cannot run, so nothing is paired. set_model turns it on at medium (TF 5.10). The stored level
      // re-clamped for Sonnet 5.5, sent bare before the readback, moved the level and so turned ultracode off: nothing was left to pair,
      // while a start on Sonnet 5.5 with the same record runs xhigh + ultracode.
      const flags = H.h.path('flags.log');
      H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
      const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'haiku' });
      H.store.updateConversation(conv.id, { effort: stored });
      await H.sendAndWait(conv.id, 'Hello');
      await H.waitFor(() => (H.state(conv.id)?.ultracode && 'applied' in H.state(conv.id)!.ultracode! ? true : undefined), 'the spawn\'s readback');
      expect(H.state(conv.id)!.ultracode).toEqual({ requested: false, applied: false });
      expect(H.state(conv.id)!.effort?.requested).toBeNull();

      await H.sm.setModel(conv.id, 'sonnet');

      expect(effortCalls(flags)).toEqual([{ ultracode: true, effortLevel: 'xhigh' }]);
      expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });
      expect(H.state(conv.id)!.effort).toEqual({ requested: 'xhigh', applied: 'xhigh' });
      expect(H.store.getConversation(conv.id)!.effort).toBe(stored);   // the conversation's own level is kept, as at a spawn

      // A pairing like any other: Haiku takes it off for now, and the next model that can run it pairs it again.
      await H.sm.setModel(conv.id, 'haiku');
      expect(H.state(conv.id)!.ultracode?.applied).toBe(false);
      await H.sm.setModel(conv.id, 'opus');
      expect(effortCalls(flags).at(-1)).toEqual({ ultracode: true, effortLevel: 'xhigh' });
      expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });
    },
  );

  it('a model change that sends no level still reads applied.ultracode back: Haiku turns it off, and the pill must not keep "Ultracode"', async () => {
    // A process whose pairing was refused runs the settings file's ultracode unpaired; Haiku gets no level (the conversation has none),
    // and set_model alone turns ultracode off there (TF 5.10).
    H.extraEnv.FAKE_CLAUDE_FAIL = 'apply_flag_settings';
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'sonnet' });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => H.state(conv.id)?.ultracode?.applied === true, 'the settings\' ultracode read back');
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: false, applied: true });

    await H.sm.setModel(conv.id, 'haiku');

    expect(H.state(conv.id)!.ultracode).toEqual({ requested: false, applied: false });
  });

  it('a start already at xhigh is marked too: Opus to Haiku to Sonnet 5.5 pairs again, as a start with no stored level does', async () => {
    // The stored xhigh made the spawn send nothing; unmarked, Sonnet 5.5 got a bare { effortLevel: 'xhigh' }, which moves the level off
    // Haiku's (the model's default) and so leaves ultracode off on 2.1.284 (TF 5.10).
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'opus', effort: 'xhigh' });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => H.state(conv.id)?.ultracode?.applied === true, 'the settings\' ultracode read back');
    expect(effortCalls(flags)).toEqual([]);

    await H.sm.setModel(conv.id, 'haiku');
    expect(effortCalls(flags)).toEqual([{ effortLevel: null }]);
    expect(H.state(conv.id)!.ultracode?.applied).toBe(false);

    await H.sm.setModel(conv.id, 'sonnet');
    expect(effortCalls(flags).at(-1)).toEqual({ ultracode: true, effortLevel: 'xhigh' });
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: true, applied: true });
    expect(H.state(conv.id)!.effort).toEqual({ requested: 'xhigh', applied: 'xhigh' });
  });

  it('after an explicit level pick a model change keeps that level: the pick ended the pairing', async () => {
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'opus' });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => H.state(conv.id)?.ultracode?.applied === true && H.state(conv.id)?.effort?.applied === 'xhigh', 'the pairing');
    await H.sm.setEffort(conv.id, 'high');
    const sent = effortCalls(flags).length;

    await H.sm.setModel(conv.id, 'sonnet');

    expect(effortCalls(flags)).toHaveLength(sent);   // high on Sonnet 5.5 too: nothing to send, and ultracode is not brought back
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: false, applied: false });
    expect(H.state(conv.id)!.effort).toEqual({ requested: 'high', applied: 'high' });
  });

  it('after ultracode is turned off by hand, no later model change turns it back on', async () => {
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'opus' });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => H.state(conv.id)?.ultracode?.applied === true && H.state(conv.id)?.effort?.applied === 'xhigh', 'the pairing');
    await H.sm.setUltracode(conv.id, false);

    await H.sm.setModel(conv.id, 'haiku');
    await H.sm.setModel(conv.id, 'sonnet');

    expect(ultracodeCalls(flags).filter((s) => s.ultracode === true)).toHaveLength(1);   // the start's pairing only
    expect(H.state(conv.id)!.ultracode?.applied).toBe(false);
  });

  it('already at xhigh nothing is sent; a later level that moves it off is read back, not left showing "Ultracode"', async () => {
    const flags = H.h.path('flags.log');
    H.extraEnv.FAKE_CLAUDE_FLAGS_LOG = flags;
    const conv = await H.sm.create(H.project.id, { accountId: H.personal.id, model: 'sonnet', effort: 'xhigh' });
    await H.sendAndWait(conv.id, 'Hello');
    await H.waitFor(() => H.state(conv.id)?.ultracode?.applied === true, 'the settings\' ultracode read back');
    expect(ultracodeCalls(flags)).toEqual([]);                          // xhigh + ultracode already: MuxCode's pairing as it is
    expect(H.state(conv.id)!.ultracode).toEqual({ requested: false, applied: true });

    await H.sm.setEffort(conv.id, 'medium');                            // moves the level: the CLI turns ultracode off
    expect(H.state(conv.id)!.ultracode?.applied).toBe(false);
    expect(H.state(conv.id)!.effort?.applied).toBe('medium');
  });
});
