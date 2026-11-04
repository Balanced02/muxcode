// Permission-mode helpers (docs/ARCHITECTURE.md §2 PermissionMode, docs/DESIGN.md §4 composer chip). Pure TS: no node/electron.
//
// Verified against CLI 2.1.273 (scratchpad/reports/permission-research.md):
//  - Enum: default | acceptEdits | plan | auto | bypassPermissions | dontAsk. Runtime map: auto -> classify, bypassPermissions ->
//    allow, dontAsk -> deny, else ask.
//  - Shift+Tab cycle order (binary qXe): default -> acceptEdits -> plan -> [bypassPermissions if available] -> [auto if gated on] ->
//    default. bypassPermissions sits right after plan; dontAsk is menu-only (NOT in the cycle).
//  - Valid settings.defaultPermissionMode = default | acceptEdits | plan | auto ONLY (bypassPermissions & dontAsk are not valid defaults).

import type { InheritedPermissionMode, PermissionMode } from './models';
import { PROVIDER_CAPS, type AgentProvider } from './providers';

export type { PermissionMode } from './models';

/** Every permission mode. */
export const ALL_MODES: readonly PermissionMode[] = [
  'default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions', 'dontAsk',
];

/**
 * Shift+Tab cycle base order (mirrors the TUI qXe): default -> acceptEdits -> plan -> bypassPermissions -> auto -> default.
 * bypassPermissions and auto are filtered out at cycle time by availableCycleModes when unavailable. dontAsk is NOT here (menu-only).
 */
export const CYCLE_ORDER: readonly PermissionMode[] = [
  'default', 'acceptEdits', 'plan', 'bypassPermissions', 'auto',
];

/** The modes valid as settings.defaultPermissionMode (per research): never bypassPermissions or dontAsk. */
export const DEFAULT_MODES: readonly PermissionMode[] = ['default', 'acceptEdits', 'plan', 'auto'];

export interface ModeMeta {
  title: string;
  short: string;
  description: string;
  risk: 'low' | 'medium' | 'high';
  icon: string;   // lucide icon name
}

export const MODE_META: Readonly<Record<PermissionMode, ModeMeta>> = {
  default: {
    title: 'Ask',
    short: 'Ask',
    description: 'Ask before running tools or editing files.',
    risk: 'low',
    icon: 'shield',
  },
  acceptEdits: {
    title: 'Accept edits',
    short: 'Edits',
    description: 'Auto-accept file edits; still ask before other tools.',
    risk: 'medium',
    icon: 'pencil',
  },
  plan: {
    title: 'Plan',
    short: 'Plan',
    description: 'Research and plan only; nothing runs until you approve the plan.',
    risk: 'low',
    icon: 'clipboard-list',
  },
  auto: {
    title: 'Auto',
    short: 'Auto',
    description: 'Claude decides; asks only for actions it judges risky.',
    risk: 'high',
    icon: 'zap',
  },
  bypassPermissions: {
    title: 'Bypass',
    short: 'Bypass',
    description: 'Run every tool and edit without asking. Dangerous.',
    risk: 'high',
    icon: 'shield-off',
  },
  dontAsk: {
    title: "Don't ask",
    short: "Don't ask",
    description: 'Deny anything not already allowed, without prompting.',
    risk: 'high',
    icon: 'shield-x',
  },
};

/** Availability derived from settings (allowBypassPermissions) plus any live derivation of auto support, and the session's provider. */
export interface ModeAvailability {
  allowBypass: boolean;
  autoAvailable?: boolean;   // only false removes auto; undefined/true keep it
  provider?: AgentProvider;  // undefined = Claude. A mode the provider does not support (PROVIDER_CAPS, §2e) is never offered
}

/**
 * CYCLE_ORDER minus bypassPermissions (unless allowBypass), minus auto (only when autoAvailable === false), and minus every mode the
 * provider does not support (a Grok session cycles Ask ↔ Bypass only, ARCHITECTURE §2e).
 */
export function availableCycleModes(a: ModeAvailability): PermissionMode[] {
  const caps = PROVIDER_CAPS[a.provider ?? 'claude'].permissionModes;
  return CYCLE_ORDER.filter((m) => {
    if (caps[m] === 'unsupported') return false;
    if (m === 'bypassPermissions') return !!a.allowBypass;
    if (m === 'auto') return a.autoAvailable !== false;
    return true;
  });
}

/**
 * Shift+Tab: the next mode in availableCycleModes, wrapping. A `current` that is not in the available cycle (a menu-only mode
 * such as dontAsk, or a cycle mode filtered out because it is unavailable) resolves to the first available mode.
 */
export function nextMode(current: PermissionMode, a: ModeAvailability): PermissionMode {
  const avail = availableCycleModes(a);
  const i = avail.indexOf(current);
  if (i === -1) return avail[0]!;              // avail always contains default
  return avail[(i + 1) % avail.length]!;
}

/** The human label for a mode (MODE_META title). */
export function modeLabel(m: PermissionMode): string {
  return MODE_META[m].title;
}

/**
 * A mode's one-line description on a session of `provider`: MODE_META's, and on Grok, for a mode it takes by restarting (Ask and Bypass:
 * `_meta.yoloMode` is only sent when a session opens, TF 10.7), that switching restarts Grok. A Claude session's are unchanged.
 */
export function modeDescriptionFor(m: PermissionMode, provider?: AgentProvider): string {
  const description = MODE_META[m].description;
  if (provider === 'grok' && PROVIDER_CAPS.grok.permissionModes[m] === 'restart') return `${description} Switching restarts Grok.`;
  if (provider === 'copilot' && PROVIDER_CAPS.copilot.permissionModes[m] === 'restart') return `${description} Switching restarts Copilot.`;
  if (provider === 'codex' && PROVIDER_CAPS.codex.permissionModes[m] === 'restart') return `${description} Switching restarts Codex.`;
  return description;
}

/**
 * The warning a Grok session shows when Claude settings' `permissions.defaultMode` applies to it over ACP (LiveSessionState
 * .inheritedPermissionMode, grok design R1, TF 10.12): "Grok also follows ~/.claude's default mode: Accept edits".
 */
export function inheritedModeWarning(inherited: InheritedPermissionMode): string {
  const where = inherited.source === 'project' ? "this project's .claude" : "~/.claude's";
  return `Grok also follows ${where} default mode: ${modeLabel(inherited.mode)}`;
}

/** What the owner can do about it, the warning's second sentence: "MuxCode can't turn it off over ACP: change permissions.defaultMode …". */
export function inheritedModeRemedy(inherited: InheritedPermissionMode): string {
  const where = inherited.source === 'project' ? "the project's .claude/settings.json or settings.local.json" : '~/.claude/settings.json or settings.local.json';
  return `MuxCode can't turn it off over ACP: change permissions.defaultMode ("${inherited.mode}") in ${where}.`;
}

/**
 * The whole warning (DESIGN §6.22): inheritedModeWarning, then inheritedModeRemedy. The Mac's chip says it as its tooltip and accessible
 * name, and the mode menu and the phone's mode sheet repeat it.
 */
export function inheritedModeSentence(inherited: InheritedPermissionMode): string {
  return `${inheritedModeWarning(inherited)}. ${inheritedModeRemedy(inherited)}`;
}

/** True when `v` is one of the six PermissionMode values. */
export function isPermissionMode(v: unknown): v is PermissionMode {
  return typeof v === 'string' && (ALL_MODES as readonly string[]).includes(v);
}

/** True when `v` is a mode valid as settings.defaultPermissionMode (default|acceptEdits|plan|auto). */
export function isDefaultableMode(v: unknown): v is PermissionMode {
  return typeof v === 'string' && (DEFAULT_MODES as readonly string[]).includes(v);
}
