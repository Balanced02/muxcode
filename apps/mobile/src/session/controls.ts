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
// The second half of the file is the one control whose choices are not simply a channel: the Thinking list, where a level and
// ultracode are the same question and a row can be refused by either of two channels. The model chip and sheet close it, named and
// checked by the Mac's own rules (@shared/modelNames).
//
// Pure TypeScript: no React, no React Native.

import type { IpcChannel } from '@protocol/channels';
import { BYPASS_OFF_MESSAGE } from '@protocol/guards';
import {
  CAP_LABELS, capActive, capFor, capMessage, denyReason,
  type PolicyView, type RemoteCap, type RemoteCaps,
} from '@protocol/policy';
import {
  clampEffort, effortChoiceDescription, effortChoiceLabel, effortChoiceState, supportedLevelsFor,
  ULTRACODE_DESCRIPTION, ULTRACODE_LABEL, type EffortChoice,
} from '@shared/effort';
import { formatClock } from '@shared/format';
import { DEFAULT_MODEL_VALUE, homeDefaultModel, modelLabel, selectedModelValue } from '@shared/modelNames';
import type { AccountModel, EffortLevel, PermissionMode } from '@shared/models';
import { PROVIDER_CAPS, featureUnavailableReason, permissionModeUnavailableReason, type AgentProvider } from '@shared/providers';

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
 *
 * A Grok session has Ask and Bypass only (ARCHITECTURE §2e): the other four answer with the Mac's own reason ("Grok over ACP has no
 * Accept edits mode"), which no capability would change.
 */
export function permissionModeControl(mode: PermissionMode, ctx: ControlContext, settings: MacSettings = {}, provider: AgentProvider = 'claude'): ControlState {
  const base = controlFor('conversations:setPermissionMode', ctx);
  if (!base.enabled) return base;
  const unsupported = permissionModeUnavailableReason(mode, provider);
  if (unsupported) return { enabled: false, reason: unsupported };
  if (mode !== 'bypassPermissions') return base;
  if (!hasCap('bypass', ctx)) return { enabled: false, reason: capMessage('bypass'), cap: 'bypass' };
  if (settings.allowBypassPermissions !== true) return { enabled: false, reason: BYPASS_OFF_MESSAGE };
  return OK;
}

/**
 * Every control the phone's screens draw, decided once — mostly the session's, but `create` belongs to Sessions and the two
 * archive fields to Settings › Archived sessions. A component reads a field; it never re-derives a rule, which is what keeps the
 * composer's Send and the toolbar's Model from disagreeing about whether this phone is connected.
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
  /** `/clear` — a fresh Claude context in the same session (§5.8d). `allow`, like the handoff it is a narrower form of. */
  clearContext: ControlState;
  archive: ControlState;
  /** `conversations:unarchive` — the way back. `allow`, like archive itself: it clears two keys on a record and starts nothing. */
  unarchive: ControlState;
  /**
   * `storage:archived` — the list an archived session appears in and no other. It travels with the two above for a reason that is
   * about this phone rather than about the read: a device that can archive a session and cannot list the archived ones owns a
   * one-way door (REMOTE.md §3.3).
   */
  archivedList: ControlState;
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
    clearContext: controlFor('conversations:clearContext', ctx),
    archive: controlFor('conversations:archive', ctx),
    unarchive: controlFor('conversations:unarchive', ctx),
    archivedList: controlFor('storage:archived', ctx),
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

// ---- the Thinking control's choices ------------------------------------------------------------------------------------
//
// Effort and ultracode are **two independent controls**, here as on the Mac (DESIGN §6.1, §6.17): the level rows (the model's default
// and the levels it accepts) and an Ultracode on/off switch under them that runs at whatever level is picked (TF 5.10). A level never
// changes ultracode. Two values are stored (`Conversation.effort` + `Conversation.ultracode`, ARCHITECTURE §5.8) and two channels carry
// them (`conversations:setEffort`, `conversations:setUltracode`, REMOTE.md §3). `'ultracode'` survives only as a typed
// `/effort ultracode` (xhigh with ultracode on) and is never sent as an effort level. This is the list, the switch, the reason a row
// cannot be used, and the calls a pick makes; the sheet draws it and the tests read it, which is the only way a React Native screen's
// rules get asserted in this runner.

/** What the current value is read from: the session's model, what it is set to, and what the CLI says it actually applied. */
export interface EffortChoiceState {
  /** The account's model list, for the levels this session's model accepts. */
  models?: readonly AccountModel[];
  /** The session's model (`live.model ?? conversation.model`); undefined = the account's default entry. */
  model?: string;
  /** `Conversation.effort`: the level the owner asked for. null/undefined = the model's default. */
  effort?: EffortLevel | null;
  /** `LiveSessionState.effort.applied`: what the CLI says it sends, after model downgrades and organisation caps. Wins when known. */
  applied?: EffortLevel | null;
  /** `Conversation.ultracode`: the ultracode the owner asked for. */
  ultracode?: boolean;
  /** `LiveSessionState.ultracode.applied`: what the CLI reports. Wins when known. */
  appliedUltracode?: boolean;
  /**
   * The agent the session runs on. A Grok session's `model`, `effort` come from `agentSettings.grok` (sessionModelSettings), it has no
   * ultracode (Claude Code's own, PROVIDER_CAPS), and with no model known it reads its home's default (`isDefault`). Default Claude.
   */
  provider?: AgentProvider;
}

/** The above, plus the two channels the sheet's rows are judged against. */
export interface EffortChoiceContext extends EffortChoiceState {
  effortControl: ControlState;
  ultracodeControl: ControlState;
}

/** One row of the Thinking sheet, and of the chip that opens it. */
export interface EffortOption {
  choice: EffortLevel | null;
  label: string;
  description: string;
  /** The current value: `currentEffortChoice`, so the list and the chip never disagree. */
  selected: boolean;
  /** Why it cannot be picked, in the Mac's own words. Present means the row explains rather than disappears (REMOTE.md §9). */
  unavailable?: string;
}

const NOT_AVAILABLE = 'Not available from this phone.';

/** The model cannot run ultracode, which no capability at the Mac would change. Said in full, as the sheet's other refusals are. */
const NO_XHIGH = "This session's model cannot do extra-high effort, so ultracode is not available for it.";

/**
 * Whether ultracode is on now: what the CLI reports when the Mac says (`appliedUltracode`), else the stored request. One value for the
 * chip, the checked row and the calls a pick makes, as the Mac plans its own pick against what the CLI applied. The two differ after a
 * model change: the owner's settings file can have ultracode running that the conversation never stored, and a model that cannot run it
 * takes the owner's own off while the preference stays stored (ARCHITECTURE §5.8).
 */
export function ultracodeNow(o: { ultracode?: boolean; appliedUltracode?: boolean; provider?: AgentProvider }): boolean {
  if (o.provider !== undefined && !PROVIDER_CAPS[o.provider].ultracode) return false;
  return o.appliedUltracode !== undefined ? o.appliedUltracode : o.ultracode === true;
}

/** The model the Thinking choices are read for: the session's, else (a Grok or Copilot session with nothing chosen) its home's default. */
function choiceModel(o: EffortChoiceState): string | undefined {
  return o.model ?? (o.provider === 'grok' || o.provider === 'copilot' ? homeDefaultModel(o.models) : undefined);
}

/**
 * The level the control shows as chosen (null = the model's default). Reality beats the request: the CLI's applied level when the Mac
 * reports one (lowered by the model or an organisation cap), else what was asked for; a level the model lacks reads as the nearest
 * lower one it has. Ultracode is not part of it: the switch carries that (`ultracodeSwitch`).
 */
export function currentEffortChoice(o: EffortChoiceState): EffortLevel | null {
  const levels = supportedLevelsFor(o.models, choiceModel(o));
  return clampEffort(o.applied !== undefined ? o.applied : o.effort ?? null, levels);
}

/** Whether the session's model can run ultracode (xhigh among its levels) and the agent has it at all (never a Grok session, §2e). */
function ultracodeCapable(o: EffortChoiceState): boolean {
  return (o.provider === undefined || PROVIDER_CAPS[o.provider].ultracode) && supportedLevelsFor(o.models, choiceModel(o)).includes('xhigh');
}

/**
 * The thinking chip's text: the level the sheet behind it checks, with "Default thinking" rather than the sheet's bare "Default"
 * (a chip is read on its own), and " · Ultracode" appended while ultracode is on and this model can run it.
 */
export function effortChipLabel(o: EffortChoiceState): string {
  const level = currentEffortChoice(o);
  const base = level === null ? 'Default thinking' : effortChoiceLabel(level);
  return ultracodeNow(o) && ultracodeCapable(o) ? `${base} · ${ULTRACODE_LABEL}` : base;
}

/** The Thinking sheet's level rows: the model's default, then the levels that model accepts. Ultracode is the switch, not a row. */
export function effortOptions(ctx: EffortChoiceContext): EffortOption[] {
  const levels = supportedLevelsFor(ctx.models, choiceModel(ctx));
  const current = currentEffortChoice(ctx);
  // A level is judged on the effort channel alone: it never touches ultracode.
  const unavailable = ctx.effortControl.enabled ? undefined : ctx.effortControl.reason ?? NOT_AVAILABLE;
  const row = (choice: EffortLevel | null): EffortOption => ({
    choice,
    label: effortChoiceLabel(choice),
    description: effortChoiceDescription(choice),
    selected: current === choice,
    ...(unavailable !== undefined ? { unavailable } : {}),
  });
  return [row(null), ...levels.map(row)];
}

/** The Ultracode switch under the level rows. */
export interface UltracodeSwitch {
  label: string;
  description: string;
  /** On now: the CLI's applied flag when known, else the stored one; never on where the model cannot run it. */
  on: boolean;
  /** Why it cannot be flipped (the ultracode channel's reason, or the model's lack of xhigh). Present means the switch is greyed. */
  unavailable?: string;
}

/**
 * The switch, or null where the agent has no ultracode (a Grok session). Enabled iff the session's model is xhigh-capable (the levels
 * the rows come from, so a phone that has not seen the account's models yet offers it, as it offers every level) and the ultracode
 * channel is open.
 */
export function ultracodeSwitch(ctx: EffortChoiceContext): UltracodeSwitch | null {
  if (ctx.provider !== undefined && !PROVIDER_CAPS[ctx.provider].ultracode) return null;
  const capable = ultracodeCapable(ctx);
  const unavailable = !capable ? NO_XHIGH : ctx.ultracodeControl.enabled ? undefined : ctx.ultracodeControl.reason ?? NOT_AVAILABLE;
  return {
    label: ULTRACODE_LABEL,
    description: ULTRACODE_DESCRIPTION,
    on: capable && ultracodeNow(ctx),
    ...(unavailable !== undefined ? { unavailable } : {}),
  };
}

/** Why `/effort ultracode` is refused on this session (a Grok one: the Mac's own sentence), else undefined. */
export function ultracodeRefusal(provider: AgentProvider | undefined): string | undefined {
  return provider === undefined ? undefined : featureUnavailableReason('ultracode', provider);
}

/** One control call a pick makes. The wire is unchanged: still `setEffort` and `setUltracode`, never an 'ultracode' level. */
export type EffortPickStep = { kind: 'effort'; level: EffortLevel | null } | { kind: 'ultracode'; on: boolean };

/**
 * The calls one pick of a level (or the model's default) makes: one `setEffort`, ultracode untouched. `/effort ultracode` is the one
 * pick that is two: the level goes to xhigh **before** ultracode goes on, so a pick interrupted between them leaves the weaker setting,
 * and the `setUltracode` is skipped when ultracode is already on (`ultracodeNow`: the CLI's flag when the Mac reports one).
 */
export function effortPickSteps(choice: EffortChoice, current: { ultracode?: boolean; appliedUltracode?: boolean; provider?: AgentProvider }): EffortPickStep[] {
  const next = effortChoiceState(choice);
  const steps: EffortPickStep[] = [{ kind: 'effort', level: next.effort }];
  if (next.ultracode && !ultracodeNow(current)) steps.push({ kind: 'ultracode', on: true });
  return steps;
}

/** The one call the Ultracode switch makes. */
export function ultracodeSwitchSteps(on: boolean): EffortPickStep[] {
  return [{ kind: 'ultracode', on }];
}

// ---- the model chip and sheet ------------------------------------------------------------------------------------------------------
// The chip used to name `live.model ?? conversation.model` by exact value, so a running Sonnet 5.5 session read "claude-sonnet-5-5", and
// the sheet checked the row whose value equalled that system/init id, which none does. Both now follow the Mac's header pill.

/** The model chip's text: the Mac's pill (`modelLabel`) — the chosen model's row, else the plan default's, else the running id. */
export function modelChipLabel(o: { models?: readonly AccountModel[]; chosen?: string; running?: string }): string {
  return modelLabel(o.chosen, o.running, o.models);
}

export interface ModelRow {
  value: string;
  title: string;
  description?: string;
  /** The id the row runs today (`resolvedModel`: `sonnet` → claude-sonnet-5-5), which neither its value nor its name says. */
  meta?: string;
  selected: boolean;
}

/**
 * The Model sheet's rows, one per model the account lists. `meta` is the id the row runs (`resolvedModel`), else the value when that is
 * not the plan default's alias. The checked row is the Mac's (`selectedModelValue`): the chosen model's row — a stored `opus[1m]` checks
 * the `opus` row 2.1.283 renamed it to — else the plan default's; never the one whose value equals the running id.
 */
export function modelSheetRows(models: readonly AccountModel[], chosen?: string): ModelRow[] {
  const selected = selectedModelValue(chosen, models);
  return models.map((m) => {
    const meta = m.resolvedModel ?? (m.value !== DEFAULT_MODEL_VALUE ? m.value : undefined);
    return {
      value: m.value,
      title: m.displayName ?? m.value,
      ...(m.description ? { description: m.description } : {}),
      ...(meta ? { meta } : {}),
      selected: m.value === selected,
    };
  });
}

/**
 * The model a press on a Model sheet row picks, or null for the checked row: picking the row the session already shows changes nothing,
 * as on the Mac's picker. A stored `opus[1m]` checks the `opus` row (above), and re-sending `opus` for it would replace the stored
 * string `--model` gets byte for byte, restart the model on a live process and re-clamp its effort.
 */
export function modelSheetPick(row: Pick<ModelRow, 'value' | 'selected'>): string | null {
  return row.selected ? null : row.value;
}
