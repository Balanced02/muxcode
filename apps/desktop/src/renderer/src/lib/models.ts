// Model names come only from each account's CLI `initialize` response (Account.models, refreshed by probes) and the running session's
// `system/init` model: nothing here lists models. Helpers for the session header's model picker, the New session popover and
// per-account availability (ARCHITECTURE §2 Account.models, §5.8 SwitchPreview.modelAvailable). The naming rules are @shared/modelNames,
// which the phone's model chip and sheet run too (REMOTE.md §7).

import type { Account } from '@shared/models';
import { findModelInfo } from '@shared/effort';
import { modelFamily } from '@shared/usage/rank';

export type ModelOption = NonNullable<Account['models']>[number];

export { DEFAULT_MODEL_VALUE, listedModelValue, modelLabel, modelOptionName, selectedModelValue } from '@shared/modelNames';

/**
 * The option a model string refers to: the same value, else (for a resolved id such as `claude-sonnet-5-5` from system/init) the option
 * that says it runs that id, else one of the same family with the same `[1m]` context suffix, else one of the same family. `default` only
 * matches itself. (The shared rule: `findModelInfo` in @shared/effort, which main uses to clamp effort to a model.)
 */
export function findModelOption(models: readonly ModelOption[] | undefined, value: string | undefined): ModelOption | undefined {
  return findModelInfo(models, value);
}

/**
 * Whether `account` can run `model`: true when it lists it (same value or family), false when its list is known and lacks it, null when
 * unknown (not probed yet, or no model chosen). The same rule as SessionManager's SwitchPreview.modelAvailable.
 */
export function modelAvailableOn(account: Pick<Account, 'models'> | undefined, model: string | undefined): boolean | null {
  if (!model || !account?.models?.length) return null;
  return account.models.some((m) => m.value === model || (!!modelFamily(m.value) && modelFamily(m.value) === modelFamily(model)));
}
