// The eight argument guards (docs/REMOTE.md §3.3). Pure argument validation: no clock, no I/O, no services.
//
// A rule keyed only by channel cannot discriminate by argument, and several channels need exactly that: `app:updateSettings` decides
// which binary runs, and `conversations:respondPermission` is both "leave plan mode" (session-scoped, harmless) and "always allow"
// (a lasting rule written into an account's profile). Guards run on the Mac, before dispatch, and a guard may rewrite the arguments
// (pageLimit clamps a page size) — never in place: the caller's objects are cloned.
//
// The handlers still run their own checks afterwards (matchingPermissionSuggestions, the cwd guard, assertAbsolutePath …), so a phone
// gains nothing by lying here. These guards exist to keep a *capability* decision out of the handler layer, not to replace it.

import type { AppSettings } from '@shared/models';
import { COMPUTER_GRANT_SUGGESTION } from '@shared/computer';
import { EXIT_PLAN_MODE_ANSWERS, canonicalJson } from '@shared/permissions';
import { isDefaultableMode, isPermissionMode } from '@shared/permissionModes';
import type { PermissionMode } from '@shared/models';
import type { IpcChannel } from './channels';
import { RemoteError, isPlainObject } from './frames';
import { type GuardId, type RemoteCap, type RemoteCapHolder, capActive, capMessage } from './policy';

/** The Mac-side facts a guard needs. Everything else about the device stays in devices.ts. */
export interface GuardEnv {
  /** Epoch ms; defaults to now. Capability expiry is checked against it. */
  now?: number;
  /** settings.allowBypassPermissions: the Mac-wide gate that must be true as well as the device's `bypass` capability. */
  allowBypassPermissions?: boolean;
  /** The terminal ids this device's owner scope holds (handlersFor('remote:<id>') -> scope.terminals). Absent means none. */
  ownsTerminal?: (terminalId: string) => boolean;
}

/** Page size a remote caller may ask for, whatever it sends: HISTORY_PAGE_ITEMS, the desktop's own page (shared/transcript/window). */
export const REMOTE_PAGE_LIMIT = 300;

/**
 * app:updateSettings, field by field. Every AppSettings key is classified below and the `Exclude<>` check makes a new key fail
 * `npm run typecheck` until someone decides which list it belongs in.
 */
export const SETTINGS_FREE = [
  'theme', 'warnThresholdPct', 'idlePollMinutes', 'defaultPermissionMode', 'defaultEffort',
  'claudeInChrome', 'defaultBrowserProfileId', 'rightPanelOpen', 'offerShellAliases', 'defaultAccountId',
  'uiScale', 'agentsView', 'graphMouseWheel',
] as const satisfies readonly (keyof AppSettings)[];

/** These decide how permissions behave, so they are a `rules` privilege rather than a preference. */
export const SETTINGS_NEEDS_RULES = [
  'allowBypassPermissions', 'bypassConfirmed', 'confirmCrossOrgSwitch',
] as const satisfies readonly (keyof AppSettings)[];

/**
 * Never, at any capability: these decide which binary runs and where files land — plus the listener's own two settings, which are
 * reached through the `remote` IPC group and are `never` for a phone there too (REMOTE.md §3.3, §1.4). A device that could patch
 * `remotePort` could move the listener out from under the owner; one that could patch `remoteEnabled` could keep it bound.
 */
export const SETTINGS_NEVER = [
  'claudeBinary', 'customBinaryPath', 'newAccountDirPrefix', 'worktreesRoot', 'reposRoots', 'onboardingComplete',
  'remoteEnabled', 'remotePort', 'remoteTailscale',
  // Notifications are how the Mac gets the owner's attention while they are away from it. A phone that could silence them — or
  // turn them all on at 3 a.m. — would be deciding what the owner hears in a room it is not in (REMOTE.md §3.3).
  'notifications',
  // It decides whether the Mac fetches web pages on its own (ARCHITECTURE §5.8f); a phone never shows the pictures, so it has no
  // reason to switch it.
  'agentPageSnapshots',
  // Computer control (ARCHITECTURE §5.21) is switched on, set up and widened only at the Mac; a phone turns a SESSION's off with
  // conversations:setComputer (free) and stops it with computer:stop.
  'computerControl', 'computerNewSessions', 'computerSetupDone',
  // Which grok runs and where a new Grok home is created (ARCHITECTURE §2e): the same reasons as claudeBinary and newAccountDirPrefix.
  'grokBinary', 'customGrokBinaryPath', 'newGrokAccountDirPrefix',
  // Which copilot runs and where a new Copilot home is created (ARCHITECTURE §2e): the same reasons as grokBinary.
  'copilotBinary', 'customCopilotBinaryPath', 'newCopilotAccountDirPrefix',
  // Which codex runs and where a new Codex home is created (ARCHITECTURE §2e): the same reasons as grokBinary.
  'codexBinary', 'customCodexBinaryPath', 'newCodexAccountDirPrefix',
] as const satisfies readonly (keyof AppSettings)[];

type ClassifiedSetting = (typeof SETTINGS_FREE)[number] | (typeof SETTINGS_NEEDS_RULES)[number] | (typeof SETTINGS_NEVER)[number];
type MissingSettings = Exclude<keyof AppSettings, ClassifiedSetting>;
const _allSettingsClassified: [MissingSettings] extends [never] ? true : MissingSettings = true;
void _allSettingsClassified;

const FREE_SET: ReadonlySet<string> = new Set<string>(SETTINGS_FREE);
const RULES_SET: ReadonlySet<string> = new Set<string>(SETTINGS_NEEDS_RULES);
const NEVER_SET: ReadonlySet<string> = new Set<string>(SETTINGS_NEVER);

function requireCap(device: RemoteCapHolder, cap: RemoteCap, env: GuardEnv): void {
  if (!capActive(device, cap, env.now)) throw new RemoteError('NEEDS_CAP', capMessage(cap));
}

/**
 * Runs `guard` over `args` and returns the arguments to dispatch with (possibly rewritten). Throws a RemoteError the session turns
 * into `res{ok:false}`.
 */
export function applyGuard(
  guard: GuardId,
  ch: IpcChannel,
  args: readonly unknown[],
  device: RemoteCapHolder,
  env: GuardEnv = {},
): unknown[] {
  switch (guard) {
    case 'settingsPatch':
      return settingsPatch(args, device, env);
    case 'permissionAnswer':
      return permissionAnswer(args, device, env);
    case 'permissionMode':
      return permissionMode(ch, args, device, env);
    case 'accountPatch':
      return accountPatch(args);
    case 'terminalOwned':
      return terminalOwned(args, env);
    case 'pageLimit':
      return pageLimit(ch, args);
    case 'removeOptions':
      return removeOptions(args);
    case 'computerSwitch':
      return computerSwitch(args);
    default: {
      const never: never = guard;
      void never;
      throw new RemoteError('REMOTE_DENIED', 'This call has no remote guard.');
    }
  }
}

function settingsPatch(args: readonly unknown[], device: RemoteCapHolder, env: GuardEnv): unknown[] {
  const patch = args[0];
  if (!isPlainObject(patch)) throw new RemoteError('BAD_ARGS', 'A settings change needs a patch object.');
  for (const key of Object.keys(patch)) {
    if (NEVER_SET.has(key)) throw new RemoteError('REMOTE_DENIED', `"${key}" can only be changed on your Mac.`);
    if (RULES_SET.has(key)) {
      requireCap(device, 'rules', env);
      continue;
    }
    if (!FREE_SET.has(key)) throw new RemoteError('BAD_ARGS', `"${key}" is not a setting a phone can change.`);
  }
  // The desktop UI only ever offers the four defaultable modes; a phone must not be the one that stores `bypassPermissions` as the
  // default for every new session (shared/permissionModes.ts: DEFAULT_MODES).
  if ('defaultPermissionMode' in patch && !isDefaultableMode(patch.defaultPermissionMode)) {
    throw new RemoteError('BAD_ARGS', 'That is not a mode new sessions can default to.');
  }
  return [...args];
}

function permissionAnswer(args: readonly unknown[], device: RemoteCapHolder, env: GuardEnv): unknown[] {
  const decision = args[2];
  if (!isPlainObject(decision)) throw new RemoteError('BAD_ARGS', 'A permission answer needs a decision.');
  if (decision.behavior === 'deny') return [...args];                  // deny is always free: it is the safe direction
  if (decision.behavior !== 'allow') throw new RemoteError('BAD_ARGS', 'A permission answer is either allow or deny.');

  const updates = decision.updatedPermissions;
  if (updates === undefined || updates === null) return [...args];     // a plain allow: the card the CLI already asked about
  if (!Array.isArray(updates)) throw new RemoteError('BAD_ARGS', 'updatedPermissions must be a list.');
  if (updates.length === 0) return [...args];

  // MuxCode's computer control card (ARCHITECTURE §5.21) is answered with its own grant, never mixed with a CLI rule. Until the phone's
  // `computer` capability exists (the plan's Phase E), no phone may grant any level; main refuses a phone above `see` on its own too.
  const computer = updates.filter((u) => isPlainObject(u) && u.type === COMPUTER_GRANT_SUGGESTION);
  if (computer.length > 0) {
    if (computer.length !== updates.length) throw new RemoteError('BAD_ARGS', 'A computer control answer cannot carry other permission changes.');
    throw new RemoteError('REMOTE_DENIED', COMPUTER_GRANT_AT_MAC_MESSAGE);
  }

  // The two documented ExitPlanMode answers are a session-scoped setMode and never a profile write (shared/permissions.ts), so
  // leaving plan mode from a phone is free. Anything else is the CLI writing a lasting rule into the account's settings: `rules`.
  // This guard cannot see the request: on one the CLI marked suppress_always_allow_rule the handler refuses every lasting answer
  // itself (refuseSuppressedUpdates, TF 5.5), at every capability.
  const sessionScopedOnly = updates.every((u) => EXIT_PLAN_MODE_ANSWERS.has(canonicalJson(u)));
  if (!sessionScopedOnly) requireCap(device, 'rules', env);
  return [...args];
}

/**
 * Every channel that can carry a permission mode, not only the one that sets it: creating a session takes a mode too, and that path would
 * otherwise reach bypass without the capability the guard exists to require. A session created remotely may also ask for a worktree, which
 * writes branches and a checked-out tree, so that needs `write`.
 */
function permissionMode(ch: IpcChannel, args: readonly unknown[], device: RemoteCapHolder, env: GuardEnv): unknown[] {
  if (ch === 'conversations:create') {
    const opts = args[1];
    if (opts !== undefined && !isPlainObject(opts)) throw new RemoteError('BAD_ARGS', 'That call needs an options object.');
    if (isPlainObject(opts) && opts.worktree !== undefined && opts.worktree !== null) requireCap(device, 'write', env);
    const asked = isPlainObject(opts) ? opts.permissionMode : undefined;
    // No mode named: the Mac's own default applies, which is the same as asking from the app.
    if (asked === undefined) return [...args];
    if (!isPermissionMode(asked)) throw new RemoteError('BAD_ARGS', 'That is not a permission mode.');
    requireBypassGates(asked, device, env);
    return [...args];
  }
  const mode = args[1];
  if (!isPermissionMode(mode)) throw new RemoteError('BAD_ARGS', 'That is not a permission mode.');
  requireBypassGates(mode, device, env);
  return [...args];
}

/**
 * The second of bypass's two gates, refused in the Mac's own words. Exported because the phone greys the control with this
 * sentence instead of making a call it knows will fail (docs/REMOTE.md §3.4, §9: explain, never a dead button), and one copy is
 * what keeps the explanation and the refusal from drifting apart.
 */
export const BYPASS_OFF_MESSAGE = 'Bypass mode is off for this Mac. Turn it on in Settings on your Mac first.';

/** dontAsk maps to *deny* at runtime (shared/permissionModes.ts), so it only ever increases safety: free, like the other modes. */
function requireBypassGates(mode: PermissionMode, device: RemoteCapHolder, env: GuardEnv): void {
  if (mode !== 'bypassPermissions') return;
  requireCap(device, 'bypass', env);
  // Both gates, and no new AppSettings key: the device's `bypass` capability sits on top of the Mac's existing opt-in.
  if (env.allowBypassPermissions !== true) throw new RemoteError('REMOTE_DENIED', BYPASS_OFF_MESSAGE);
}

/**
 * An account's colour and tier weight are cosmetic, but its alias is written into the owner's shell rc file — the very write
 * `accounts:installShellAlias` is `never` for. Nothing else about an account may be changed from a phone either.
 */
function accountPatch(args: readonly unknown[]): unknown[] {
  const patch = args[1];
  if (!isPlainObject(patch)) throw new RemoteError('BAD_ARGS', 'That call needs a patch object.');
  const LOCAL_ONLY = new Set(['alias', 'configDir', 'label']);
  for (const key of Object.keys(patch)) {
    if (LOCAL_ONLY.has(key)) throw new RemoteError('REMOTE_DENIED', `"${key}" can only be changed on your Mac.`);
  }
  return [...args];
}

/**
 * A phone's "Remove from MuxCode" keeps exactly the meaning it had when it was built: drop the app's record, leave the files alone.
 * `conversations:remove` now takes a second argument (`RemoveConversationOptions`) that deletes every segment's transcript and
 * destroys an app-created worktree with whatever uncommitted work is in it. That is not a change a paired device may make on its own
 * — the meaning of a button already on someone's phone must not change under them (REMOTE.md §3.3). So any second argument at all is
 * refused, and the call is dispatched with the id alone: even an empty object cannot slip a future field through.
 */
function removeOptions(args: readonly unknown[]): unknown[] {
  const opts = args[1];
  if (opts !== undefined && opts !== null) {
    throw new RemoteError('REMOTE_DENIED', 'Deleting a session\'s transcripts or its worktree can only be done on your Mac.');
  }
  return [args[0]];
}

/** What a phone reads when it tries to let Claude use an app on the Mac (ARCHITECTURE §5.21). */
export const COMPUTER_GRANT_AT_MAC_MESSAGE = 'Letting Claude use an app on your Mac is only given at your Mac.';
/** What a phone reads when it tries to turn computer control on for a session. */
export const COMPUTER_ON_AT_MAC_MESSAGE = 'Turning computer control on is done at your Mac.';

/**
 * conversations:setComputer. Off is the safe direction and always free (it also revokes the session's grants); on is only ever done at
 * the Mac, at every capability — the plan's phone capability (Phase E) may relax this later.
 */
function computerSwitch(args: readonly unknown[]): unknown[] {
  if (typeof args[0] !== 'string' || args[0] === '') throw new RemoteError('BAD_ARGS', 'That call needs a session id.');
  if (args[1] === false) return [args[0], false];
  if (args[1] === true) throw new RemoteError('REMOTE_DENIED', COMPUTER_ON_AT_MAC_MESSAGE);
  throw new RemoteError('BAD_ARGS', 'Computer control is either on or off.');
}

function terminalOwned(args: readonly unknown[], env: GuardEnv): unknown[] {
  const terminalId = args[0];
  if (typeof terminalId !== 'string' || terminalId === '') throw new RemoteError('BAD_ARGS', 'That call needs a terminal id.');
  // Fail closed when the session did not pass an owner check at all.
  if (env.ownsTerminal?.(terminalId) !== true) throw new RemoteError('NOT_OWNER', 'That terminal belongs to another window.');
  return [...args];
}

function clampLimit(limit: unknown): number {
  if (typeof limit === 'number' && Number.isInteger(limit) && limit >= 1) return Math.min(limit, REMOTE_PAGE_LIMIT);
  return REMOTE_PAGE_LIMIT;
}

/**
 * Clamps the page size of the three history calls. An absent limit means "everything" to the desktop; for a phone it means one page,
 * because an unprojected whole history really is megabytes (REMOTE.md §2.4).
 */
function pageLimit(ch: IpcChannel, args: readonly unknown[]): unknown[] {
  const next = [...args];
  switch (ch) {
    case 'conversations:open': {
      const opts = isPlainObject(next[1]) ? next[1] : {};
      next[1] = { ...opts, limit: clampLimit(opts.limit) };
      return next;
    }
    case 'conversations:loadEarlier': {
      if (typeof next[1] !== 'string' || next[1] === '') throw new RemoteError('BAD_ARGS', 'loadEarlier needs the item to load before.');
      next[2] = clampLimit(next[2]);
      return next;
    }
    case 'conversations:agentTranscript': {
      const opts = isPlainObject(next[1]) ? next[1] : {};
      next[1] = { ...opts, limit: clampLimit(opts.limit) };
      return next;
    }
    default:
      return next;
  }
}
