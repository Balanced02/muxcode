// Model names, and which row of an account's model list a model string is (docs/ARCHITECTURE.md §2 Account.models, §6 lib/models;
// REMOTE.md §7). Pure TS: no node/electron imports.
//
// Names come only from an account's CLI model list (initialize / list_models, Account.models) and a running session's system/init model:
// nothing here lists models. The Mac's session header, New session popover and palette and the phone's model chip and sheet all name and
// check a model through these, so the two clients cannot disagree about which row a session is on.

import type { AccountModel } from './models';
import { DEFAULT_MODEL_VALUE, findModelInfo } from './effort';

export { DEFAULT_MODEL_VALUE };

type Named = Pick<AccountModel, 'value' | 'displayName'>;

const ONE_M = /\[1m\]$/i;

/**
 * `value` as `models` lists it. A listed value is itself. A stored `X[1m]` the list only has as `X` is `X`: CLI 2.1.283 renamed the row
 * `opus[1m]` "Opus (1M context)" to `opus` "Opus", whose window is 1M already (TF 5.6), so a conversation stored before the pin moved would
 * otherwise name no row. Anything else is returned unchanged. For names and checks only: a stored model still goes to `--model` byte for
 * byte (2.1.284 still resolves `opus[1m]`, to the same 1M model).
 */
export function listedModelValue(models: readonly Named[] | undefined, value: string): string;
export function listedModelValue(models: readonly Named[] | undefined, value: string | undefined): string | undefined;
export function listedModelValue(models: readonly Named[] | undefined, value: string | undefined): string | undefined {
  if (!value || !models?.length || models.some((m) => m.value === value) || !ONE_M.test(value)) return value;
  const base = value.replace(ONE_M, '');
  return models.some((m) => m.value === base) ? base : value;
}

/** "Default (recommended)" → "Default"; other display names as the CLI gives them ("Opus", "Sonnet", "Fable"); the value without one. */
export function modelOptionName(m: Named): string {
  const name = m.displayName?.trim() || m.value;
  return name.replace(/\s*\(recommended\)\s*$/i, '');
}

/**
 * The name a session's model goes by (the Mac's header pill and palette, the phone's model chip). A chosen model is named by its row —
 * the exact value, or the row a stored `X[1m]` became (listedModelValue) — else by the id itself: a model typed into "Use a specific
 * model…" is never shown as a same-family row (claude-sonnet-5 is not "Sonnet", which runs Sonnet 5.5 on 2.1.284). With nothing chosen:
 * the plan default row, else the running model's row (a system/init id), else the home's default row (a Grok list's `isDefault`, which
 * a Claude list never has), else the raw running model ("Default" when nothing is known).
 */
export function modelLabel(chosen: string | undefined, running: string | undefined, models: readonly AccountModel[] | undefined): string {
  if (chosen) {
    const listed = listedModelValue(models, chosen);
    const row = models?.find((m) => m.value === listed);
    return row ? modelOptionName(row) : chosen;
  }
  const row = findModelInfo(models, DEFAULT_MODEL_VALUE) ?? findModelInfo(models, running) ?? models?.find((m) => m.isDefault === true);
  return row ? modelOptionName(row) : running ?? 'Default';
}

/**
 * The model a session with nothing chosen opens on when its list says so: the row marked `isDefault` (a Grok home's
 * `modelState.currentModelId`, TF 10.5), else undefined (a Claude list, whose plan default is the `default` row itself).
 */
export function homeDefaultModel(models: readonly Pick<AccountModel, 'value' | 'isDefault'>[] | undefined): string | undefined {
  return models?.find((m) => m.isDefault === true)?.value;
}

/**
 * The row a model list checks: the chosen model's (listedModelValue; an id the list lacks checks none), else the plan default row when
 * listed, else the home's default row (homeDefaultModel: a Grok list). Never the running model's row: with nothing chosen the session
 * runs the plan default, whatever id that resolves to today.
 */
export function selectedModelValue(chosen: string | undefined, models: readonly (Named & Pick<AccountModel, 'isDefault'>)[] | undefined): string | undefined {
  if (chosen) return listedModelValue(models, chosen);
  return models?.some((m) => m.value === DEFAULT_MODEL_VALUE) ? DEFAULT_MODEL_VALUE : homeDefaultModel(models);
}
