// Model names come only from each account's CLI `initialize` response (Account.models, refreshed by probes) and the running session's
// `system/init` model: nothing here lists models. Pure helpers for the session header's model picker, the New session popover and
// per-account availability (ARCHITECTURE §2 Account.models, §5.8 SwitchPreview.modelAvailable).

import type { Account } from '@shared/models';
import { DEFAULT_MODEL_VALUE, findModelInfo } from '@shared/effort';
import { modelFamily } from '@shared/usage/rank';

export type ModelOption = NonNullable<Account['models']>[number];

/** The CLI's "use the plan default" entry. */
export { DEFAULT_MODEL_VALUE };

/**
 * The option a model string refers to: the same value, else (for a resolved id such as `claude-opus-5[1m]` from system/init) an option
 * of the same family with the same `[1m]` context suffix, else one of the same family. `default` only matches itself.
 * (The shared rule: `findModelInfo` in @shared/effort, which main uses to clamp effort to a model.)
 */
export function findModelOption(models: readonly ModelOption[] | undefined, value: string | undefined): ModelOption | undefined {
  return findModelInfo(models, value);
}

/** "Default (recommended)" → "Default"; other display names as the CLI gives them ("Opus (1M context)", "Fable"). */
export function modelOptionName(m: ModelOption): string {
  const name = m.displayName?.trim() || m.value;
  return name.replace(/\s*\(recommended\)\s*$/i, '');
}

/**
 * The model pill label: the chosen model's display name from the account's list (the plan default when none was chosen), else the
 * running model's family match, else the raw model string ("Default" when nothing is known).
 */
export function modelLabel(chosen: string | undefined, running: string | undefined, models: readonly ModelOption[] | undefined): string {
  const option = chosen ? findModelOption(models, chosen) : findModelOption(models, DEFAULT_MODEL_VALUE) ?? findModelOption(models, running);
  if (option) return modelOptionName(option);
  return chosen ?? running ?? 'Default';
}

/** The picker entry to check: the chosen model, else the plan default entry (when the account lists one). */
export function selectedModelValue(chosen: string | undefined, models: readonly ModelOption[] | undefined): string | undefined {
  if (chosen) return findModelOption(models, chosen)?.value ?? chosen;
  return models?.some((m) => m.value === DEFAULT_MODEL_VALUE) ? DEFAULT_MODEL_VALUE : undefined;
}

/**
 * Whether `account` can run `model`: true when it lists it (same value or family), false when its list is known and lacks it, null when
 * unknown (not probed yet, or no model chosen). The same rule as SessionManager's SwitchPreview.modelAvailable.
 */
export function modelAvailableOn(account: Pick<Account, 'models'> | undefined, model: string | undefined): boolean | null {
  if (!model || !account?.models?.length) return null;
  return account.models.some((m) => m.value === model || (!!modelFamily(m.value) && modelFamily(m.value) === modelFamily(model)));
}
