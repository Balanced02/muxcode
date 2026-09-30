// The Thinking control's one list: what it offers, what it will not let the owner press, and the calls a pick makes.
//
// This suite has no renderer (vitest.config.ts: the phone's pure half only), so the sheet's rules are asserted where they live —
// `effortOptions` and `effortPickSteps`. The one worth stating out loud is the last group: folding ultracode into the effort
// list invented no frame. A level is still `conversations:setEffort`, ultracode is still `conversations:setUltracode`, and
// `'ultracode'` never leaves the phone as an effort level.

import { describe, expect, it } from 'vitest';

import { buildPolicyView, capMessage, noCaps } from '@protocol/policy';
import { isEffortLevel } from '@shared/effort';
import type { AccountModel } from '@shared/models';

import { phoneSlashAction } from '@mobile/composer/parsing';
import {
  currentEffortChoice, effortChipLabel, effortOptions, effortPickSteps, sessionControls,
  type EffortChoiceContext, type EffortChoiceState,
} from '@mobile/session/controls';

const NOW = 1_700_000_000_000;

const OPUS: AccountModel = {
  value: 'claude-opus-5', displayName: 'Opus 5', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
};
const SONNET: AccountModel = {
  value: 'claude-sonnet-4-5', displayName: 'Sonnet 4.5', supportsEffort: true, supportedEffortLevels: ['low', 'medium', 'high'],
};
const HAIKU: AccountModel = { value: 'claude-haiku-4-5', displayName: 'Haiku 4.5', supportsEffort: false };
const MODELS = [OPUS, SONNET, HAIKU];

const NO_XHIGH = "This session's model cannot do extra-high effort, so ultracode is not available for it.";

/** Both channels as a device paired into read-and-prompt really has them — free, per the policy table. */
const paired = sessionControls({ connected: true, caps: noCaps(), now: NOW });

const ctx = (o: Partial<EffortChoiceContext> = {}): EffortChoiceContext => ({
  models: MODELS,
  model: OPUS.value,
  effortControl: paired.effort,
  ultracodeControl: paired.ultracode,
  ...o,
});

const labels = (o: Partial<EffortChoiceContext> = {}) => effortOptions(ctx(o)).map((option) => option.label);
const rowFor = (label: string, o: Partial<EffortChoiceContext> = {}) => effortOptions(ctx(o)).find((option) => option.label === label)!;
const chosen = (o: Partial<EffortChoiceContext> = {}) => effortOptions(ctx(o)).filter((option) => option.selected).map((option) => option.choice);

describe('what the Thinking sheet offers', () => {
  it('puts ultracode in the same list as the levels, last, and offers only the levels the model accepts', () => {
    expect(labels()).toEqual(['Default', 'Low', 'Medium', 'High', 'Extra high', 'Max', 'Ultracode']);
    expect(labels({ model: SONNET.value })).toEqual(['Default', 'Low', 'Medium', 'High', 'Ultracode']);
  });

  it('describes ultracode as what it is, so the row does not need the switch caption it replaced', () => {
    expect(rowFor('Ultracode').description).toBe('Extra high effort with workflow orchestration');
    expect(rowFor('Ultracode').unavailable).toBeUndefined();
  });

  it('keeps every level pickable on a model that takes one', () => {
    for (const option of effortOptions(ctx())) expect(option.unavailable, option.label).toBeUndefined();
  });

  it('offers every level when the account has never been probed: the CLI downgrades what the model lacks', () => {
    expect(labels({ models: undefined })).toEqual(['Default', 'Low', 'Medium', 'High', 'Extra high', 'Max', 'Ultracode']);
    expect(rowFor('Ultracode', { models: undefined }).unavailable).toBeUndefined();
  });
});

describe('a model that cannot do extra-high effort', () => {
  it('still shows Ultracode, and says why it cannot be picked rather than dropping it', () => {
    const row = rowFor('Ultracode', { model: SONNET.value });
    expect(row.unavailable).toBe(NO_XHIGH);
    expect(rowFor('High', { model: SONNET.value }).unavailable).toBeUndefined();
  });

  it('says the same for a model with no effort setting at all, which is the sheet\'s only other row', () => {
    expect(labels({ model: HAIKU.value })).toEqual(['Default', 'Ultracode']);
    expect(rowFor('Ultracode', { model: HAIKU.value }).unavailable).toBe(NO_XHIGH);
  });

  it('never shows a stored ultracode preference as the chosen value there', () => {
    expect(chosen({ model: SONNET.value, effort: 'xhigh', ultracode: true })).toEqual(['high']);
    expect(chosen({ model: OPUS.value, effort: 'xhigh', ultracode: true })).toEqual(['ultracode']);
  });
});

describe('what the sheet shows as chosen', () => {
  it('is the model\'s default until something is picked, and then the pick', () => {
    expect(chosen()).toEqual([null]);
    expect(chosen({ effort: 'max' })).toEqual(['max']);
    expect(chosen({ effort: 'xhigh', ultracode: true })).toEqual(['ultracode']);
  });

  it('prefers what the CLI applied over what was asked for', () => {
    expect(chosen({ effort: 'max', applied: 'high' })).toEqual(['high']);
    expect(chosen({ effort: null, applied: null })).toEqual([null]);
    // An ultracode the account could not run: the Mac reports it off, so the sheet shows the level rather than the request.
    expect(chosen({ effort: 'xhigh', ultracode: true, appliedUltracode: false })).toEqual(['xhigh']);
    expect(chosen({ effort: 'xhigh', ultracode: false, appliedUltracode: true })).toEqual(['ultracode']);
  });

  it('marks exactly one row, which is the chip\'s label too', () => {
    const state: EffortChoiceState = { models: MODELS, model: OPUS.value, effort: 'xhigh', ultracode: true };
    expect(chosen(state)).toHaveLength(1);
    expect(currentEffortChoice(state)).toBe('ultracode');
    expect(currentEffortChoice({ ...state, model: SONNET.value })).toBe('high');
    expect(effortChipLabel(state)).toBe('Ultracode');
    expect(effortChipLabel({ models: MODELS, model: OPUS.value })).toBe('Default thinking');
  });

  it('the chip names what the CLI reports, as the checked row does', () => {
    // The settings file's ultracode at xhigh, which the conversation never stored; and the owner's, which a model change took off.
    expect(effortChipLabel({ models: MODELS, model: OPUS.value, effort: null, applied: 'xhigh', appliedUltracode: true })).toBe('Ultracode');
    expect(effortChipLabel({ models: MODELS, model: OPUS.value, effort: 'xhigh', ultracode: true, applied: 'xhigh', appliedUltracode: false })).toBe('Extra high');
  });
});

describe('a control this phone may not use', () => {
  const offline = sessionControls({ connected: false, caps: noCaps(), now: NOW });
  // A Mac newer than this phone, which has moved ultracode behind a capability: its sentence, not this build's guess.
  const base = buildPolicyView(1);
  const guarded = sessionControls({
    connected: true,
    caps: noCaps(),
    now: NOW,
    policy: { ...base, caps: { ...base.caps, 'conversations:setUltracode': 'write' } },
  });

  it('greys every row with the Mac\'s own sentence, never a dead one', () => {
    for (const option of effortOptions(ctx({ effortControl: offline.effort, ultracodeControl: offline.ultracode }))) {
      expect(option.unavailable, option.label).toBe('Not connected to your Mac.');
    }
  });

  it('blocks only the rows that would change ultracode when just that channel is shut', () => {
    const off = ctx({ ultracodeControl: guarded.ultracode });
    expect(rowFor('High', off).unavailable).toBeUndefined();
    expect(rowFor('Ultracode', off).unavailable).toBe(capMessage('write'));

    // With ultracode already on, picking a level has to turn it off — so those rows are shut for the same reason.
    const on = ctx({ ultracodeControl: guarded.ultracode, effort: 'xhigh', ultracode: true });
    expect(rowFor('High', on).unavailable).toBe(capMessage('write'));
    expect(rowFor('Ultracode', on).unavailable).toBe(capMessage('write'));
  });

  it('judges "already on" by what the CLI reports, as the calls are planned', () => {
    // The owner's settings file runs ultracode the conversation never stored: a level row has to turn it off, so it needs that channel.
    const settings = ctx({ ultracodeControl: guarded.ultracode, effort: null, applied: 'xhigh', appliedUltracode: true });
    expect(rowFor('Extra high', settings).unavailable).toBe(capMessage('write'));
    // A stored Ultracode the CLI is not running (a model change took it off): a level row is the single setEffort it looks like.
    const stored = ctx({ ultracodeControl: guarded.ultracode, effort: 'xhigh', ultracode: true, applied: 'xhigh', appliedUltracode: false });
    expect(rowFor('High', stored).unavailable).toBeUndefined();
  });

  it('prefers the effort channel\'s reason, since that is the one every row needs', () => {
    const both = ctx({ effortControl: offline.effort, ultracodeControl: guarded.ultracode });
    expect(rowFor('Ultracode', both).unavailable).toBe('Not connected to your Mac.');
  });
});

describe('the calls a pick makes', () => {
  it('is the single setEffort it has always been while ultracode is off', () => {
    expect(effortPickSteps('max', { ultracode: false })).toEqual([{ kind: 'effort', level: 'max' }]);
    expect(effortPickSteps(null, {})).toEqual([{ kind: 'effort', level: null }]);
  });

  it('stores xhigh with ultracode, so the two agree and turning it off later leaves a sensible level', () => {
    expect(effortPickSteps('ultracode', { ultracode: false })).toEqual([
      { kind: 'effort', level: 'xhigh' },
      { kind: 'ultracode', on: true },
    ]);
  });

  it('turns ultracode off before the new level lands, so a half-done pick leaves the weaker setting', () => {
    expect(effortPickSteps('low', { ultracode: true })).toEqual([
      { kind: 'ultracode', on: false },
      { kind: 'effort', level: 'low' },
    ]);
    expect(effortPickSteps(null, { ultracode: true })).toEqual([
      { kind: 'ultracode', on: false },
      { kind: 'effort', level: null },
    ]);
  });

  it('does not re-send an ultracode that is already on', () => {
    expect(effortPickSteps('ultracode', { ultracode: true })).toEqual([{ kind: 'effort', level: 'xhigh' }]);
    expect(effortPickSteps('ultracode', { ultracode: false, appliedUltracode: true })).toEqual([{ kind: 'effort', level: 'xhigh' }]);
  });

  // The chip and the checked row show what the CLI reports; the calls are planned against the same value, as the Mac plans its pick
  // (applied, else what was sent, else stored). Planned against the stored flag alone, both of these taps did nothing the owner could see.
  it('plans against the ultracode the CLI reports, not only the stored preference', () => {
    // The settings file's ultracode, paired by a model change: stored unset, running. Extra high has to turn it off first.
    expect(effortPickSteps('xhigh', { ultracode: false, appliedUltracode: true })).toEqual([
      { kind: 'ultracode', on: false },
      { kind: 'effort', level: 'xhigh' },
    ]);
    // The owner's Ultracode that a model change took off: stored on, not running. Ultracode has to turn it on again.
    expect(effortPickSteps('ultracode', { ultracode: true, appliedUltracode: false })).toEqual([
      { kind: 'effort', level: 'xhigh' },
      { kind: 'ultracode', on: true },
    ]);
  });

  // A typed "/effort …" is a choice, not a level: the session screen feeds it to this same planner, so the command and the row of
  // the same name make the identical calls — typing a level turns ultracode off exactly as tapping that row does.
  it('a typed /effort makes the same calls as the row of the same name', () => {
    const typed = (text: string, current: { ultracode?: boolean; appliedUltracode?: boolean }) => {
      const action = phoneSlashAction(text);
      if (action?.kind !== 'effort') throw new Error(`not a native /effort: ${text}`);
      return effortPickSteps(action.choice, current);
    };
    expect(typed('/effort ultracode', { ultracode: false })).toEqual(effortPickSteps('ultracode', { ultracode: false }));
    expect(typed('/effort low', { ultracode: true })).toEqual([{ kind: 'ultracode', on: false }, { kind: 'effort', level: 'low' }]);
    expect(typed('/effort default', { ultracode: true })).toEqual([{ kind: 'ultracode', on: false }, { kind: 'effort', level: null }]);
    expect(typed('/effort max', { ultracode: false })).toEqual([{ kind: 'effort', level: 'max' }]);
    expect(typed('/effort ultracode', { ultracode: true, appliedUltracode: false })).toEqual(effortPickSteps('ultracode', { ultracode: true, appliedUltracode: false }));
  });

  it('never sends ultracode as an effort level, from any row and any state', () => {
    for (const option of effortOptions(ctx())) {
      for (const on of [false, true]) {
        for (const step of effortPickSteps(option.choice, { ultracode: on })) {
          if (step.kind === 'effort') expect(step.level === null || isEffortLevel(step.level)).toBe(true);
        }
      }
    }
  });
});
