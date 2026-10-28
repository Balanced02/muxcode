// The Thinking control: the level rows, the Ultracode switch beside them, and the calls each makes.
//
// This suite has no renderer (vitest.config.ts: the phone's pure half only), so the sheet's rules are asserted where they live —
// `effortOptions`, `ultracodeSwitch`, `effortPickSteps`. Ultracode is independent of the level: a level never changes it, the
// switch is its own `conversations:setUltracode`, and `'ultracode'` (a typed `/effort ultracode`) never leaves the phone as an
// effort level.

import { describe, expect, it } from 'vitest';

import { buildPolicyView, capMessage, noCaps } from '@protocol/policy';
import { isEffortLevel, ULTRACODE_DESCRIPTION } from '@shared/effort';
import type { AccountModel } from '@shared/models';

import { phoneSlashAction } from '@mobile/composer/parsing';
import {
  currentEffortChoice, effortChipLabel, effortOptions, effortPickSteps, sessionControls, ultracodeSwitch, ultracodeSwitchSteps,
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
const sw = (o: Partial<EffortChoiceContext> = {}) => ultracodeSwitch(ctx(o));
const chosen = (o: Partial<EffortChoiceContext> = {}) => effortOptions(ctx(o)).filter((option) => option.selected).map((option) => option.choice);

describe('what the Thinking sheet offers', () => {
  it('lists the default and the levels the model accepts, with no Ultracode row', () => {
    expect(labels()).toEqual(['Default', 'Low', 'Medium', 'High', 'Extra high', 'Max']);
    expect(labels({ model: SONNET.value })).toEqual(['Default', 'Low', 'Medium', 'High']);
    expect(labels({ model: HAIKU.value })).toEqual(['Default']);
  });

  it('keeps every level pickable on a model that takes one', () => {
    for (const option of effortOptions(ctx())) expect(option.unavailable, option.label).toBeUndefined();
  });

  it('offers every level when the account has never been probed: the CLI downgrades what the model lacks', () => {
    expect(labels({ models: undefined })).toEqual(['Default', 'Low', 'Medium', 'High', 'Extra high', 'Max']);
  });
});

describe('the Ultracode switch', () => {
  it('is its own control with the shared description, off by default', () => {
    expect(sw()).toEqual({ label: 'Ultracode', description: ULTRACODE_DESCRIPTION, on: false });
  });

  it('is on when ultracode is stored or applied, whatever the level', () => {
    expect(sw({ effort: 'low', ultracode: true })?.on).toBe(true);
    expect(sw({ effort: null, ultracode: true })?.on).toBe(true);
    expect(sw({ ultracode: false, appliedUltracode: true })?.on).toBe(true);
    expect(sw({ ultracode: true, appliedUltracode: false })?.on).toBe(false);
  });

  it('is offered when the account\'s models are unknown, as every level is', () => {
    expect(sw({ models: undefined })?.unavailable).toBeUndefined();
  });

  it('is greyed with the reason on a model that cannot do extra-high effort, and never reads on there', () => {
    expect(sw({ model: SONNET.value })?.unavailable).toBe(NO_XHIGH);
    expect(sw({ model: HAIKU.value })?.unavailable).toBe(NO_XHIGH);
    expect(sw({ model: SONNET.value, ultracode: true })?.on).toBe(false);
    expect(rowFor('High', { model: SONNET.value }).unavailable).toBeUndefined();
  });

  it('is absent on a Grok session', () => {
    expect(sw({ provider: 'grok' })).toBeNull();
    expect(sw({ provider: 'claude' })).not.toBeNull();
  });
});

describe('what the sheet shows as chosen', () => {
  const chosen = (o: Partial<EffortChoiceContext> = {}) => effortOptions(ctx(o)).filter((option) => option.selected).map((option) => option.choice);

  it('is the model\'s default until something is picked, and then the level, ultracode or not', () => {
    expect(chosen()).toEqual([null]);
    expect(chosen({ effort: 'max' })).toEqual(['max']);
    expect(chosen({ effort: 'low', ultracode: true })).toEqual(['low']);
    expect(chosen({ effort: 'xhigh', ultracode: true })).toEqual(['xhigh']);
  });

  it('prefers what the CLI applied over what was asked for', () => {
    expect(chosen({ effort: 'max', applied: 'high' })).toEqual(['high']);
    expect(chosen({ effort: null, applied: null })).toEqual([null]);
  });

  it('reads a level the model lacks as the nearest one it has', () => {
    expect(chosen({ model: SONNET.value, effort: 'xhigh', ultracode: true })).toEqual(['high']);
  });

  it('marks exactly one row, which is the chip\'s level too', () => {
    const state: EffortChoiceState = { models: MODELS, model: OPUS.value, effort: 'xhigh', ultracode: true };
    expect(chosen(state)).toHaveLength(1);
    expect(currentEffortChoice(state)).toBe('xhigh');
    expect(currentEffortChoice({ ...state, model: SONNET.value })).toBe('high');
  });
});

describe('the thinking chip', () => {
  it('names the level, and appends Ultracode while it is on', () => {
    expect(effortChipLabel({ models: MODELS, model: OPUS.value })).toBe('Default thinking');
    expect(effortChipLabel({ models: MODELS, model: OPUS.value, effort: 'low' })).toBe('Low');
    expect(effortChipLabel({ models: MODELS, model: OPUS.value, effort: 'low', ultracode: true })).toBe('Low · Ultracode');
    expect(effortChipLabel({ models: MODELS, model: OPUS.value, effort: 'xhigh', ultracode: true })).toBe('Extra high · Ultracode');
    expect(effortChipLabel({ models: MODELS, model: OPUS.value, effort: null, ultracode: true })).toBe('Default thinking · Ultracode');
  });

  it('names what the CLI reports, as the sheet does', () => {
    expect(effortChipLabel({ models: MODELS, model: OPUS.value, effort: null, applied: 'xhigh', appliedUltracode: true })).toBe('Extra high · Ultracode');
    expect(effortChipLabel({ models: MODELS, model: OPUS.value, effort: 'xhigh', ultracode: true, applied: 'xhigh', appliedUltracode: false })).toBe('Extra high');
  });

  it('drops Ultracode on a model that cannot run it, and on Grok', () => {
    expect(effortChipLabel({ models: MODELS, model: SONNET.value, effort: 'high', ultracode: true })).toBe('High');
    expect(effortChipLabel({ models: MODELS, model: OPUS.value, effort: 'high', ultracode: true, provider: 'grok' })).toBe('High');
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

  it('greys every level row and the switch with the Mac\'s own sentence, never a dead one', () => {
    const off = ctx({ effortControl: offline.effort, ultracodeControl: offline.ultracode });
    for (const option of effortOptions(off)) expect(option.unavailable, option.label).toBe('Not connected to your Mac.');
    expect(ultracodeSwitch(off)?.unavailable).toBe('Not connected to your Mac.');
  });

  it('shuts only the switch when just the ultracode channel is shut: a level never touches ultracode', () => {
    for (const o of [{}, { effort: 'xhigh', ultracode: true }] as Partial<EffortChoiceContext>[]) {
      const c = ctx({ ultracodeControl: guarded.ultracode, ...o });
      for (const option of effortOptions(c)) expect(option.unavailable, option.label).toBeUndefined();
      expect(ultracodeSwitch(c)?.unavailable).toBe(capMessage('write'));
    }
  });

  it('shuts only the level rows when just the effort channel is shut', () => {
    const c = ctx({ effortControl: offline.effort });
    expect(rowFor('High', c).unavailable).toBe('Not connected to your Mac.');
    expect(ultracodeSwitch(c)?.unavailable).toBeUndefined();
  });
});

describe('the calls a pick makes', () => {
  it('is one setEffort for a level or the default, whether or not ultracode is on', () => {
    expect(effortPickSteps('max', { ultracode: false })).toEqual([{ kind: 'effort', level: 'max' }]);
    expect(effortPickSteps('low', { ultracode: true })).toEqual([{ kind: 'effort', level: 'low' }]);
    expect(effortPickSteps(null, { ultracode: true, appliedUltracode: true })).toEqual([{ kind: 'effort', level: null }]);
    expect(effortPickSteps(null, {})).toEqual([{ kind: 'effort', level: null }]);
  });

  it('is xhigh and then ultracode on for a typed /effort ultracode, so a half-done pick leaves the weaker setting', () => {
    expect(effortPickSteps('ultracode', { ultracode: false })).toEqual([
      { kind: 'effort', level: 'xhigh' },
      { kind: 'ultracode', on: true },
    ]);
  });

  it('does not re-send an ultracode that is already on, judged by what the CLI reports', () => {
    expect(effortPickSteps('ultracode', { ultracode: true })).toEqual([{ kind: 'effort', level: 'xhigh' }]);
    expect(effortPickSteps('ultracode', { ultracode: false, appliedUltracode: true })).toEqual([{ kind: 'effort', level: 'xhigh' }]);
    // Stored on, not running (a model change took it off): it has to be turned on again.
    expect(effortPickSteps('ultracode', { ultracode: true, appliedUltracode: false })).toEqual([
      { kind: 'effort', level: 'xhigh' },
      { kind: 'ultracode', on: true },
    ]);
  });

  it('is one setUltracode for the switch, either way, and no setEffort', () => {
    expect(ultracodeSwitchSteps(true)).toEqual([{ kind: 'ultracode', on: true }]);
    expect(ultracodeSwitchSteps(false)).toEqual([{ kind: 'ultracode', on: false }]);
  });

  // A typed "/effort …" is a choice: the session screen feeds it to this same planner, so the command and the control of the same name
  // make the identical calls.
  it('a typed /effort makes the same calls as the control of the same name', () => {
    const typed = (text: string, current: { ultracode?: boolean; appliedUltracode?: boolean }) => {
      const action = phoneSlashAction(text);
      if (action?.kind !== 'effort') throw new Error(`not a native /effort: ${text}`);
      return effortPickSteps(action.choice, current);
    };
    expect(typed('/effort ultracode', { ultracode: false })).toEqual([{ kind: 'effort', level: 'xhigh' }, { kind: 'ultracode', on: true }]);
    expect(typed('/effort ultracode', { ultracode: true })).toEqual([{ kind: 'effort', level: 'xhigh' }]);
    expect(typed('/effort low', { ultracode: true })).toEqual([{ kind: 'effort', level: 'low' }]);
    expect(typed('/effort default', { ultracode: true })).toEqual([{ kind: 'effort', level: null }]);
    expect(typed('/effort max', { ultracode: false })).toEqual([{ kind: 'effort', level: 'max' }]);
  });

  it('never sends ultracode as an effort level, from any row, the typed choice and any state', () => {
    for (const choice of [...effortOptions(ctx()).map((o) => o.choice), 'ultracode' as const]) {
      for (const on of [false, true]) {
        for (const step of effortPickSteps(choice, { ultracode: on })) {
          if (step.kind === 'effort') expect(step.level === null || isEffortLevel(step.level)).toBe(true);
        }
      }
    }
  });
});
