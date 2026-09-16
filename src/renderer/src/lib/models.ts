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
 * The model pill label: the chosen model's display name when the account lists that exact value, else the chosen id itself — a model
 * typed into "Use a specific model…" is never shown as a same-family entry (claude-opus-4-8 is not "Opus (1M context)"). With nothing
 * chosen: the plan default entry, else the running model's family match (a system/init id), else the raw running model ("Default" when
 * nothing is known).
 */
export function modelLabel(chosen: string | undefined, running: string | undefined, models: readonly ModelOption[] | undefined): string {
  if (chosen) {
    const exact = models?.find((m) => m.value === chosen);
    return exact ? modelOptionName(exact) : chosen;
  }
  const option = findModelOption(models, DEFAULT_MODEL_VALUE) ?? findModelOption(models, running);
  return option ? modelOptionName(option) : running ?? 'Default';
}

/** The picker entry to check: the chosen model (no entry is checked for an id the list lacks), else the plan default entry (when listed). */
export function selectedModelValue(chosen: string | undefined, models: readonly ModelOption[] | undefined): string | undefined {
  if (chosen) return chosen;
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
