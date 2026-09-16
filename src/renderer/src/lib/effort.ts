// Reasoning effort for the renderer (ARCHITECTURE §2 EffortLevel, §5.8): what the session header's Model & effort picker, the New session
// popover and the palette show. Levels come only from the account's CLI model list (Account.models supportedEffortLevels), clamped with
// the same rule main uses when it starts a process (@shared/effort).

import type { AccountModel, EffortLevel, LiveSessionState } from '@shared/models';
import { clampEffort, effortLabel, supportedLevelsFor } from '@shared/effort';

export interface EffortView {
  /** Levels the model accepts on this account, lowest first ([] = the model has no effort setting). */
  supported: EffortLevel[];
  /** The stored request (Conversation.effort; null = the model's default). */
  requested: EffortLevel | null;
  /** The level a start sends: `requested` clamped to `supported` (null = the model's default / no effort). */
  effective: EffortLevel | null;
  /** What the running CLI reports it applies (get_settings), when known. */
  applied?: EffortLevel | null;
  /** The pill suffix ("High": the pick, else the default the CLI applies), or undefined (no effort support, or the default is not known yet). */
  label?: string;
  /** `effective` is below `requested` because the model lacks it (e.g. Max on a model without max). */
  loweredForModel: boolean;
  /** The CLI applies something other than what MuxCode sent (an organisation cap). */
  capped: boolean;
}

/** The effort state of a session (or a new session: no live state) on `model` of an account's model list. */
export function effortView(o: {
  models: readonly AccountModel[] | undefined; model: string | undefined; requested: EffortLevel | null | undefined;
  live?: Pick<LiveSessionState, 'effort'>;
}): EffortView {
  const supported = supportedLevelsFor(o.models, o.model);
  const requested = o.requested ?? null;
  const effective = clampEffort(requested, supported);
  const live = o.live?.effort;
  const applied = live && 'applied' in live ? live.applied ?? null : undefined;
  // `applied` belongs to what the process was sent: a request changed since (no process yet) is not capped by it.
  const sentNow = live && (live.requested ?? null) === effective;
  const capped = applied !== undefined && sentNow === true && effective !== null && applied !== effective;
  // The pill names the pick; with the model's default it names the level the CLI reported for it (when this process runs that request).
  const shown = supported.length === 0 ? null : effective ?? (sentNow ? applied : null) ?? null;
  const view: EffortView = { supported, requested, effective, loweredForModel: requested !== null && effective !== requested, capped };
  if (applied !== undefined) view.applied = applied;
  if (shown) view.label = effortLabel(shown);
  return view;
}
