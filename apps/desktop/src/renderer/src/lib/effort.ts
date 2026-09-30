// Reasoning effort for the renderer (ARCHITECTURE §2 EffortLevel, §5.8): what the session header's Model & effort picker, the New session
// popover and the palette show. Levels come only from the account's CLI model list (Account.models supportedEffortLevels), clamped with
// the same rule main uses when it starts a process (@shared/effort).

import type { AccountModel, EffortLevel, LiveSessionState } from '@shared/models';
import { clampEffort, effortChoiceOf, effortLabel, supportedLevelsFor, type EffortChoice } from '@shared/effort';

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

export interface UltracodeView {
  /** The session's model supports ultracode (it accepts xhigh effort — `@shared/effort` supportsUltracode). */
  supported: boolean;
  /** The stored request (Conversation.ultracode). */
  requested: boolean;
  /** Whether ultracode is on for the session: what the running CLI applied (get_settings) when known, else what MuxCode sent, else the stored request. */
  on: boolean;
  /** What the running CLI reports it applied (get_settings), when known. */
  applied?: boolean;
}

/**
 * The ultracode state of a session (or a new session: no live state) on `model` of an account's model list. In MuxCode ultracode is
 * "xhigh effort + workflow orchestration" (§5.8; SDK `Settings.ultracode` is the orchestration half); it needs an xhigh-capable model, so `supported` mirrors the effort control's own
 * gate (`supportedLevelsFor` includes 'xhigh'). `on` reflects reality without fighting the user: the applied state, else what was sent,
 * else the optimistic stored request.
 */
export function ultracodeView(o: {
  models: readonly AccountModel[] | undefined; model: string | undefined; requested: boolean | undefined;
  live?: Pick<LiveSessionState, 'ultracode'>;
}): UltracodeView {
  const supported = supportedLevelsFor(o.models, o.model).includes('xhigh');
  const requested = o.requested ?? false;
  const live = o.live?.ultracode;
  const applied = live && 'applied' in live ? live.applied : undefined;
  const on = applied ?? live?.requested ?? requested;
  const view: UltracodeView = { supported, requested, on: !!on };
  if (applied !== undefined) view.applied = !!applied;
  return view;
}

/**
 * The choice the effort control shows (Default · a level · Ultracode): ultracode when it is on AND the session's model can run it —
 * a stored preference on an xhigh-incapable model renders as a plain level — else the effective level. Both views already prefer
 * reality over the stored request (the running CLI's applied state, then what was sent), so this only joins them.
 */
export function effortChoice(effort: Pick<EffortView, 'supported' | 'effective'>, ultracode: Pick<UltracodeView, 'on'>): EffortChoice {
  return effortChoiceOf({ effort: effort.effective, ultracode: ultracode.on, supported: effort.supported });
}
