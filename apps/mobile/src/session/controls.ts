// Which controls this phone may actually use, and what it says about the ones it may not (docs/REMOTE.md §3, §9).
//
// The rule the whole screen hangs on: **a control whose channel needs a capability that is not armed is still drawn, and it
// explains itself.** Hiding it would leave the owner guessing why the app is missing something the Mac has; leaving it live
// would make a round trip whose only outcome is a refusal. So every control asks here first, and what comes back is either
// "enabled" or the same sentence the Mac would have refused with — `capMessage(cap)` for a capability, `PolicyView.never` for a
// channel a phone can never reach at any capability, and `BYPASS_OFF_MESSAGE` for bypass's second gate.
//
// The policy is read from `welcome.policy` when the connection has one, falling back to this build's own table. That is not
// belt and braces: the Mac may be newer than the phone, and a channel this build thinks is free could have been moved behind a
// capability since — in which case the Mac's copy is the true one, and the phone should grey the control with the Mac's reason
// rather than its own guess.
//
// Pure TypeScript: no React, no React Native.

import type { IpcChannel } from '@protocol/channels';
import { BYPASS_OFF_MESSAGE } from '@protocol/guards';
import {
  CAP_LABELS, capActive, capFor, capMessage, denyReason,
  type PolicyView, type RemoteCap, type RemoteCaps,
} from '@protocol/policy';
import { formatClock } from '@shared/format';
import type { PermissionMode } from '@shared/models';

/** One control's answer: usable, or not usable and why. */
export interface ControlState {
  enabled: boolean;
  /** Why not, in the Mac's own words. Present exactly when `enabled` is false. */
  reason?: string;
  /** The capability that would unlock it, when arming one would. Absent for `never` channels and for being offline. */
  cap?: RemoteCap;
}

/** What every control is judged against. One snapshot, so a screen cannot ask two controls under two different clocks. */
export interface ControlContext {
  /** A live socket. Everything is unusable without one, and saying so is more useful than a capability sentence. */
  connected: boolean;
  caps: RemoteCaps;
  /** When the armed capabilities lapse (`welcome.capsUntil`). A cap with no expiry counts as expired: see `capActive`. */
  capsUntil?: number;
  /** `welcome.policy`. Absent before the first `welcome`, when this build's own table stands in. */
  policy?: PolicyView;
  now?: number;
}

const OFFLINE: ControlState = Object.freeze({ enabled: false, reason: 'Not connected to your Mac.' });
const OK: ControlState = Object.freeze({ enabled: true });

/** The rule for a channel, preferring the Mac's copy over this build's (see the header). */
function ruleOf(ch: IpcChannel, ctx: ControlContext): { never?: string; cap?: RemoteCap } {
  if (ctx.policy) {
    const never = ctx.policy.never[ch];
    return never !== undefined ? { never } : { ...(ctx.policy.caps[ch] ? { cap: ctx.policy.caps[ch] } : {}) };
  }
  const never = denyReason(ch);
  if (never !== undefined) return { never };
  const cap = capFor(ch);
  return cap ? { cap } : {};
}

/** True when a capability is armed, unexpired and this phone is connected. */
export function hasCap(cap: RemoteCap, ctx: ControlContext): boolean {
  return ctx.connected && capActive({ caps: ctx.caps, ...(ctx.capsUntil !== undefined ? { capsUntil: ctx.capsUntil } : {}) }, cap, ctx.now);
}

/** The state of a control that is exactly one channel. */
export function controlFor(ch: IpcChannel, ctx: ControlContext): ControlState {
  if (!ctx.connected) return OFFLINE;
  const rule = ruleOf(ch, ctx);
  if (rule.never !== undefined) return { enabled: false, reason: rule.never };
  if (rule.cap && !hasCap(rule.cap, ctx)) return { enabled: false, reason: capMessage(rule.cap), cap: rule.cap };
  return OK;
}

/**
 * The state of a control whose capability comes from a **guard** rather than from the channel's rule — "Always allow", which is
 * `conversations:respondPermission` (an `allow` channel) plus the `permissionAnswer` guard's `rules` requirement. A guard's
 * decision depends on the argument, so the policy table cannot answer it and the phone has to ask for the capability directly.
 */
export function guardedControl(ch: IpcChannel, cap: RemoteCap, ctx: ControlContext): ControlState {
  const base = controlFor(ch, ctx);
  if (!base.enabled) return base;
  return hasCap(cap, ctx) ? OK : { enabled: false, reason: capMessage(cap), cap };
}

/** Settings that only the Mac knows, fetched with the cold sync (`app.getInfo().settings`). */
export interface MacSettings {
  /** `settings.allowBypassPermissions`: bypass's Mac-wide opt-in, the second of its two gates (REMOTE.md §3.4). */
  allowBypassPermissions?: boolean;
  /** `settings.confirmCrossOrgSwitch`: whether continuing across an organisation still needs the acknowledgement. */
  confirmCrossOrgSwitch?: boolean;
}

/**
 * One permission mode, as its row in the mode sheet.
 *
 * `bypassPermissions` is the only mode with anything to say: it needs the device's `bypass` capability **and** the Mac's own
 * opt-in, and the two failures have different answers — arm a capability on the devices list, or turn a setting on in Settings.
 * The other five are free, `dontAsk` included: it maps to *deny* at runtime, so it only ever increases safety (guards.ts).
 */
export function permissionModeControl(mode: PermissionMode, ctx: ControlContext, settings: MacSettings = {}): ControlState {
  const base = controlFor('conversations:setPermissionMode', ctx);
  if (!base.enabled || mode !== 'bypassPermissions') return base;
  if (!hasCap('bypass', ctx)) return { enabled: false, reason: capMessage('bypass'), cap: 'bypass' };
  if (settings.allowBypassPermissions !== true) return { enabled: false, reason: BYPASS_OFF_MESSAGE };
  return OK;
}

/**
 * Every control the session screen draws, decided once. A component reads a field; it never re-derives a rule, which is what
 * keeps the composer's Send and the toolbar's Model from disagreeing about whether this phone is connected.
 */
export interface SessionControls {
  send: ControlState;
  interrupt: ControlState;
  dequeue: ControlState;
  model: ControlState;
  effort: ControlState;
  ultracode: ControlState;
  permissionMode: ControlState;
  rename: ControlState;
  archive: ControlState;
  create: ControlState;
  /** `conversations:remove` — dropping the app's record of a session. Behind `write`. */
  remove: ControlState;
  /** A session created with a new worktree writes branches and a checked-out tree, so the `permissionMode` guard asks for `write`. */
  worktree: ControlState;
  switchAccount: ControlState;
  /** Answering a permission card at all: allow, deny, and the AskUserQuestion answers. */
  respondPermission: ControlState;
  /** Sending the request's own suggestions back — the CLI writes a lasting rule, so `rules` (REMOTE.md §3.3). */
  alwaysAllow: ControlState;
  history: ControlState;
  mentions: ControlState;
  slashCommands: ControlState;
}

export function sessionControls(ctx: ControlContext): SessionControls {
  return {
    send: controlFor('conversations:send', ctx),
    interrupt: controlFor('conversations:interrupt', ctx),
    dequeue: controlFor('conversations:dequeue', ctx),
    model: controlFor('conversations:setModel', ctx),
    effort: controlFor('conversations:setEffort', ctx),
    ultracode: controlFor('conversations:setUltracode', ctx),
    permissionMode: controlFor('conversations:setPermissionMode', ctx),
    rename: controlFor('conversations:rename', ctx),
    archive: controlFor('conversations:archive', ctx),
    create: controlFor('conversations:create', ctx),
    remove: controlFor('conversations:remove', ctx),
    worktree: hasCap('write', ctx) ? OK : { enabled: false, reason: capMessage('write'), cap: 'write' },
    switchAccount: controlFor('conversations:continueOn', ctx),
    respondPermission: controlFor('conversations:respondPermission', ctx),
    alwaysAllow: guardedControl('conversations:respondPermission', 'rules', ctx),
    history: controlFor('prompts:history', ctx),
    mentions: controlFor('files:search', ctx),
    slashCommands: controlFor('conversations:slashCommands', ctx),
  };
}

/**
 * "Files and Git is on until 14:31" — the countdown of §3.4, as one line under a control that a capability just unlocked. It is
 * worth showing: eight hours after arming it lapses on its own, and a control that stops working without warning is the thing
 * this line exists to prevent. Undefined when the capability is not armed, or when the Mac sent no expiry.
 */
export function capNote(cap: RemoteCap, ctx: ControlContext): string | undefined {
  if (!hasCap(cap, ctx) || ctx.capsUntil === undefined) return undefined;
  return `${CAP_LABELS[cap]} is on until ${formatClock(ctx.capsUntil)}.`;
}
