// Reasoning effort helpers (docs/ARCHITECTURE.md §2 EffortLevel, §5.8 effort). Pure TS: no node/electron imports.
//
// CLI 2.1.273 (verified with the pinned binary): `--effort <low|medium|high|xhigh|max>` sets the session's effort, the
// `apply_flag_settings` control request with `{ settings: { effortLevel } }` changes it mid-session (`null` = the model's default),
// and `get_settings` reports `applied.effort`: what the next request sends after model downgrades and organisation caps (`null` for a
// model without effort, e.g. Haiku). The CLI keeps a session level across `set_model` and downgrades it per model (max -> high on a
// model without max), so MuxCode clamps a requested level to the chosen model's `supportedEffortLevels` itself and sends that.

import type { AccountModel, EffortLevel, SwitchEffort } from './models';
import { modelFamily } from './usage/rank';

/** Every level, lowest first. */
export const EFFORT_LEVELS: readonly EffortLevel[] = ['low', 'medium', 'high', 'xhigh', 'max'];

/** Levels every effort-capable model accepts (a model whose list does not name its levels). */
export const BASE_EFFORT_LEVELS: readonly EffortLevel[] = ['low', 'medium', 'high'];

const LABELS: Readonly<Record<EffortLevel, string>> = {
  low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max',
};

const DESCRIPTIONS: Readonly<Record<EffortLevel, string>> = {
  low: 'Minimal thinking, fastest replies',
  medium: 'Moderate thinking for everyday work',
  // No "(the usual default)": a model's default is its own — medium for Opus 5.5 and Sonnet 5.5 on CLI 2.1.284, high for Fable (TF 5.6)
  // — and the picker names the applied one ("The model's default (Medium)").
  high: 'Deep reasoning for complex work',
  xhigh: 'Deeper than high for hard problems',
  max: 'Maximum reasoning; slowest, uses the most allowance',
};

export function isEffortLevel(v: unknown): v is EffortLevel {
  return typeof v === 'string' && (EFFORT_LEVELS as readonly string[]).includes(v);
}

/** "Low", "Medium", "High", "Extra high", "Max". */
export function effortLabel(level: EffortLevel): string {
  return LABELS[level];
}

/** One short line for a tooltip. */
export function effortDescription(level: EffortLevel): string {
  return DESCRIPTIONS[level];
}

// ---- effort choices (what `/effort` and the palette take) ------------------------------------------------------------
// Effort and ultracode are two independent controls (DESIGN §6.1): the effort dragger offers the model's default and the levels, and
// Ultracode is a switch beside it that runs at whatever level is picked (SDK `Settings.ultracode`: "standing dynamic-workflow
// orchestration at any effort level", TF 5.10). A level never turns ultracode off in MuxCode (main sends `ultracode: true` beside any
// level while it is on, §5.8). `/effort ultracode` is the one pick that sets both, the way the CLI's own `/effort ultracode` does: xhigh
// with ultracode on. 'ultracode' is a UI-side value only: only a real EffortLevel is ever sent as `--effort` / `effortLevel`.

/** What `/effort` (and the palette) takes: the model's default (null), a level, or ultracode (xhigh with ultracode on). */
export type EffortChoice = EffortLevel | 'ultracode' | null;

/** `/effort ultracode` (not an `EffortLevel`: never sent to the CLI as one). */
export const ULTRACODE_CHOICE = 'ultracode';

export function isUltracodeChoice(v: unknown): v is typeof ULTRACODE_CHOICE {
  return v === ULTRACODE_CHOICE;
}

/** The Ultracode switch's label and its one-line description (tooltips, the note under the effort control). */
export const ULTRACODE_LABEL = 'Ultracode';
export const ULTRACODE_DESCRIPTION = 'Workflow orchestration at any effort level';

/** "Default", "Low", … "Max", "Ultracode". */
export function effortChoiceLabel(choice: EffortChoice): string {
  if (isUltracodeChoice(choice)) return ULTRACODE_LABEL;
  return choice === null ? 'Default' : LABELS[choice];
}

/** One short line for a tooltip, for any choice (the model's default and `/effort ultracode` included). */
export function effortChoiceDescription(choice: EffortChoice): string {
  if (isUltracodeChoice(choice)) return 'Extra high effort with ultracode on';
  return choice === null ? "Use the model's default effort" : DESCRIPTIONS[choice];
}

/**
 * What a pick changes. A level (or the model's default) → that level, ultracode untouched (`ultracode` absent): the switch is its own
 * control. Ultracode → `{ effort: 'xhigh', ultracode: true }`, as the CLI's own `/effort ultracode` (TF 5.10).
 */
export function effortChoiceState(choice: EffortChoice): { effort: EffortLevel | null; ultracode?: true } {
  if (isUltracodeChoice(choice)) return { effort: 'xhigh', ultracode: true };
  return { effort: choice ?? null };
}

export type EffortModelInfo = Pick<AccountModel, 'supportsEffort' | 'supportedEffortLevels'>;

/**
 * The levels a model accepts, lowest first: none when `supportsEffort` is false; its `supportedEffortLevels` when listed; else the
 * base three (a model that is not in the list, or an entry from a CLI that does not describe effort).
 */
export function supportedLevels(model: EffortModelInfo | undefined): EffortLevel[] {
  if (model?.supportsEffort === false) return [];
  if (Array.isArray(model?.supportedEffortLevels)) return EFFORT_LEVELS.filter((l) => model.supportedEffortLevels!.includes(l));
  return [...BASE_EFFORT_LEVELS];
}

/**
 * A model supports **ultracode** iff it supports xhigh effort: the CLI's own test for "a model that supports ultracode" (TF 5.10; on
 * 2.1.312 still so — Haiku 4.5 named by id, which has no effort, reports `ultracodeAvailable: false`, while every listed model has xhigh).
 * Ultracode then runs at any level. Pure — this checks only the model side (the levels include `'xhigh'`); whether workflows are on is
 * the CLI's, which a live session reports as get_settings `applied.ultracodeAvailable`.
 */
export function supportsUltracode(model: Pick<AccountModel, 'supportedEffortLevels' | 'supportsEffort'> | undefined): boolean {
  return supportedLevels(model).includes('xhigh');
}

/**
 * `level` when `supported` has it, else the nearest lower supported level (max -> xhigh -> high -> medium -> low), else the lowest
 * supported one. null for no level (model default) or a model without effort.
 */
export function clampEffort(level: EffortLevel | null | undefined, supported: readonly EffortLevel[]): EffortLevel | null {
  if (!isEffortLevel(level) || supported.length === 0) return null;
  if (supported.includes(level)) return level;
  for (let i = EFFORT_LEVELS.indexOf(level) - 1; i >= 0; i--) {
    if (supported.includes(EFFORT_LEVELS[i]!)) return EFFORT_LEVELS[i]!;
  }
  return EFFORT_LEVELS.find((l) => supported.includes(l)) ?? null;
}

const has1m = (value: string) => /\[1m\]$/i.test(value);

/** The CLI's "use the plan default" entry. */
export const DEFAULT_MODEL_VALUE = 'default';

/**
 * The list entry a model string refers to: the same value; else, for a resolved id from system/init, the entry that says it runs that id
 * (`resolvedModel`; `claude-sonnet-5-5` is the `sonnet` row on 2.1.284, TF 5.6), the plan default aside; else an entry of the same family
 * with the same `[1m]` suffix, else one of the same family — an explicit `claude-sonnet-5` still takes the Sonnet row's effort levels,
 * which are the same. `default` only matches itself.
 */
export function findModelInfo<M extends AccountModel>(models: readonly M[] | undefined, value: string | undefined): M | undefined {
  if (!models?.length || !value) return undefined;
  const exact = models.find((m) => m.value === value);
  if (exact || value === DEFAULT_MODEL_VALUE) return exact;
  const rows = models.filter((m) => m.value !== DEFAULT_MODEL_VALUE);
  const resolved = rows.find((m) => m.resolvedModel === value);
  if (resolved) return resolved;
  const family = modelFamily(value);
  if (!family) return undefined;
  const same = rows.filter((m) => modelFamily(m.value) === family);
  return same.find((m) => has1m(m.value) === has1m(value)) ?? same[0];
}

/**
 * The levels `model` accepts on an account (`model` undefined = the account's default entry). An account whose model list is not
 * known yet (never probed) offers every level: the CLI downgrades what its model lacks, and get_settings reports what it applied.
 */
export function supportedLevelsFor(models: readonly AccountModel[] | undefined, model: string | undefined): EffortLevel[] {
  if (!models?.length) return [...EFFORT_LEVELS];
  return supportedLevels(findModelInfo(models, model ?? DEFAULT_MODEL_VALUE));
}

/** The level to send for `requested` on `model` of an account (clampEffort over supportedLevelsFor); null = send none. */
export function effortForModel(requested: EffortLevel | null | undefined, models: readonly AccountModel[] | undefined, model: string | undefined): EffortLevel | null {
  return clampEffort(requested, supportedLevelsFor(models, model));
}

/**
 * SwitchPreview.effort and its warning (kind 'effort'): the session's requested effort on the target account's model (`model` undefined =
 * the target's default model, as continueOn passes it when the target lacks the session's model). `warning` only when that lowers it.
 */
export function switchEffort(
  requested: EffortLevel | null | undefined, to: { alias: string; models?: readonly AccountModel[] }, model: string | undefined,
): { effort: SwitchEffort; warning?: string } {
  const req = isEffortLevel(requested) ? requested : null;
  const target = effortForModel(req, to.models, model);
  const effort: SwitchEffort = { requested: req, target, lowered: req !== null && target !== req };
  if (!effort.lowered || !req) return { effort };
  const row = findModelInfo(to.models, model ?? DEFAULT_MODEL_VALUE);
  const name = row?.displayName?.replace(/\s*\(recommended\)\s*$/i, '') || model || 'The default model';
  return {
    effort,
    warning: target
      ? `${effortLabel(req)} effort isn't available for ${name} on ${to.alias}; the session uses ${effortLabel(target)}`
      : `${name} on ${to.alias} has no effort setting; the session uses the model's default`,
  };
}
