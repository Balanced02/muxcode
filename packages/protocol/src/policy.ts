// What a phone may call, and what it needs first (docs/REMOTE.md §1.4, §3). Pure TS.
//
// One entry per IPC channel, and the `Exclude<>` check below fails `npm run typecheck` — naming the channel — until someone decides.
// That is the structural answer to the only failure mode that really threatens this design: a desktop method added without a remote
// decision, or a channel that should have been `never` leaking in by default (REMOTE.md §8, "drift and policy rot").
//
// The rules are keyed by channel only. Anything that has to look at an argument is a `guard` (guards.ts), because a permission answer
// that writes a lasting rule into an account's profile and one that just leaves plan mode are the same channel.

import type { RemoteCap, RemoteCaps } from '@shared/models';
import { IPC_CHANNELS, isIpcChannel } from './channels';
import type { IpcChannel } from './channels';

// The capability names are declared in `@shared/models` (the desktop's Settings > Remote needs them too) and re-exported here,
// where the rules that use them live.
export type { RemoteCap, RemoteCaps };

export const REMOTE_CAPS = ['write', 'shell', 'bypass', 'rules'] as const satisfies readonly RemoteCap[];

type MissingCaps = Exclude<RemoteCap, (typeof REMOTE_CAPS)[number]>;
const _allCapsListed: [MissingCaps] extends [never] ? true : MissingCaps = true;
void _allCapsListed;

export type GuardId =
  | 'settingsPatch'      // app:updateSettings — a field allowlist
  | 'permissionAnswer'   // conversations:respondPermission — classify updatedPermissions
  | 'permissionMode'     // conversations:setPermissionMode — bypassPermissions needs the `bypass` cap
  | 'accountPatch'       // accounts:update — an alias change rewrites a shell rc file, so it stays local
  | 'terminalOwned'      // terminal:write|resize|close — the id must be in this device's scope
  | 'pageLimit'          // conversations:open|loadEarlier|agentTranscript — clamp the page size for remote callers
  | 'removeOptions'      // conversations:remove — a phone keeps the record-only removal; deleting transcripts or a worktree is local
  | 'computerSwitch';    // conversations:setComputer — turning computer control off is free; on is done at the Mac (ARCHITECTURE §5.21)

export const GUARD_IDS = [
  'settingsPatch', 'permissionAnswer', 'permissionMode', 'accountPatch', 'terminalOwned', 'pageLimit', 'removeOptions', 'computerSwitch',
] as const satisfies readonly GuardId[];

type MissingGuards = Exclude<GuardId, (typeof GUARD_IDS)[number]>;
const _allGuardsListed: [MissingGuards] extends [never] ? true : MissingGuards = true;
void _allGuardsListed;

export type RemoteRule =
  | { mode: 'allow'; timeoutMs?: number; guard?: GuardId }
  | { mode: 'cap'; cap: RemoteCap; timeoutMs?: number; guard?: GuardId }
  | { mode: 'never'; reason: string };

/** Default request timeout. The Mac drops the response after this and the phone shows the call as failed (REMOTE.md §2.3). */
export const DEFAULT_TIMEOUT_MS = 15_000;
/** The known-slow set: a probe, a model call, a clone, or a whole history page. */
export const SLOW_TIMEOUT_MS = 120_000;
/** A capability auto-expires this long after it was armed at the Mac (`capsUntil`; the phone shows the countdown). */
export const CAP_TTL_MS = 8 * 60 * 60 * 1000;

// Deny reasons travel to the phone in `welcome.policy` so it greys the control with a sentence instead of failing a call.
const NEVER = {
  signIn: "Sign in on your Mac. A sign-in has to finish in Anthropic's own flow, on the machine that owns the profile.",
  credentials: 'Removing an account or its profile only happens at your Mac.',
  onboarding: 'Setup reads every profile directory on the Mac, so it stays at the keyboard.',
  shellAlias: 'Installing a shell alias writes your shell startup file, so it stays at the Mac.',
  openExternal: 'Opening a link would navigate a browser on a Mac nobody is sitting at.',
  clipboard: "Writing the Mac's clipboard would let a phone plant text you later paste into a shell.",
  testNotification: 'A test notification rings on the Mac, so it is only ever fired from the Mac.',
  pickDirectory: 'Choosing a folder needs the file dialog on your Mac.',
  reveal: 'Revealing a path opens a Finder window on your Mac.',
  browserWindow: 'Opening a profile window would show a Chrome signed in to your sites.',
  browserControl: 'The in-app browser is used at your Mac: its pages are signed in to your sites.',
  // Every channel of the `remote` group is `never`, so a stolen phone can neither pair a second device nor grant itself a
  // capability — the one rule in REMOTE.md §1.4 that the whole design leans on.
  remoteGroup: 'Pairing and device permissions are only ever changed at your Mac.',
  storage: 'Reviewing and deleting the Claude session files on your disk is done at your Mac, where every path can be seen first.',
  attachment: 'Attaching a file writes it onto your Mac, so files are only attached at the Mac.',
  // ARCHITECTURE §5.8 taskOutput: a background command's raw output (a dev server's log, which can print a secret). The phone draws no
  // shells yet; reaching it waits for that, decided then like files:read and agentTranscript.
  taskOutput: "A background command's output is read at your Mac: the phone doesn't show it yet.",
  // Computer control (ARCHITECTURE §5.21). A phone may stop it, take an app back and turn it off for a session; it is set up, widened
  // and looked at only at the Mac.
  computerSetup: 'Computer control is set up and changed only at your Mac.',
  computerPixels: "Pictures of your Mac's screen never go to the phone.",
  // Session windows (ARCHITECTURE §5.10): a phone never opens, raises, moves or closes a window on the Mac, and never takes over the
  // terminals a window left; `terminal:adopt` hands them to a window, and a phone's own terminals are never parked for one.
  desktopWindows: 'Windows are arranged at your Mac: a phone never opens or moves them.',
} as const;

/**
 * One rule per channel. `allow` is read-and-prompt: what a device is paired into. `cap` needs a capability armed at the Mac. `never`
 * is unreachable at any capability.
 *
 * The shape is `as const satisfies Record<IpcChannel, RemoteRule>`, so both directions are checked: a value that is not a rule fails
 * here, and a channel with no entry fails in the `Missing` check below.
 */
export const REMOTE_POLICY = {
  // ---- app ---------------------------------------------------------------------------------------------------------------------
  'app:getInfo': { mode: 'allow' },
  'app:updateSettings': { mode: 'allow', guard: 'settingsPatch' },
  'app:openExternal': { mode: 'never', reason: NEVER.openExternal },
  'app:pickDirectory': { mode: 'never', reason: NEVER.pickDirectory },
  'app:revealPath': { mode: 'never', reason: NEVER.reveal },
  'app:copyText': { mode: 'never', reason: NEVER.clipboard },
  'app:testNotification': { mode: 'never', reason: NEVER.testNotification },

  // ---- setup -------------------------------------------------------------------------------------------------------------------
  'setup:scan': { mode: 'never', reason: NEVER.onboarding },
  'setup:importCandidates': { mode: 'never', reason: NEVER.onboarding },
  'setup:completeOnboarding': { mode: 'never', reason: NEVER.onboarding },

  // ---- accounts ----------------------------------------------------------------------------------------------------------------
  'accounts:list': { mode: 'allow' },
  'accounts:update': { mode: 'allow', guard: 'accountPatch' },           // colour and weight are cosmetic; an alias rewrites a shell rc file
  'accounts:refresh': { mode: 'allow', timeoutMs: SLOW_TIMEOUT_MS },     // auth probe + identity/models
  'accounts:forget': { mode: 'never', reason: NEVER.credentials },
  'accounts:removeAppOwned': { mode: 'never', reason: NEVER.credentials },
  'accounts:beginLogin': { mode: 'never', reason: NEVER.signIn },
  'accounts:openLoginUrl': { mode: 'never', reason: NEVER.signIn },
  'accounts:submitLoginCode': { mode: 'never', reason: NEVER.signIn },
  'accounts:cancelLogin': { mode: 'never', reason: NEVER.signIn },
  'accounts:setDefault': { mode: 'allow' },
  'accounts:previewShellAlias': { mode: 'never', reason: NEVER.shellAlias },
  'accounts:installShellAlias': { mode: 'never', reason: NEVER.shellAlias },
  'accounts:mcpServers': { mode: 'allow' },
  'accounts:confirmNaming': { mode: 'allow' },

  // ---- usage -------------------------------------------------------------------------------------------------------------------
  'usage:getAll': { mode: 'allow' },
  'usage:refresh': { mode: 'allow', timeoutMs: SLOW_TIMEOUT_MS },
  'usage:rankFor': { mode: 'allow' },

  // ---- projects ----------------------------------------------------------------------------------------------------------------
  'projects:list': { mode: 'allow' },
  'projects:add': { mode: 'cap', cap: 'write' },
  'projects:update': { mode: 'cap', cap: 'write' },
  'projects:remove': { mode: 'cap', cap: 'write' },
  'projects:sessions': { mode: 'allow' },
  'projects:recentRepos': { mode: 'allow' },
  'projects:clone': { mode: 'cap', cap: 'write', timeoutMs: SLOW_TIMEOUT_MS },
  'projects:summaries': { mode: 'allow' },

  // ---- conversations -----------------------------------------------------------------------------------------------------------
  // Creating, archiving, prompting, interrupting and answering an ordinary permission card are all `allow`: that is the read-and-
  // prompt surface a device is paired into, and REMOTE.md §1.2 states plainly what it means for a stolen phone.
  'conversations:create': { mode: 'allow', guard: 'permissionMode' },
  'conversations:importDiscovered': { mode: 'allow' },
  'conversations:open': { mode: 'allow', guard: 'pageLimit', timeoutMs: SLOW_TIMEOUT_MS },
  'conversations:loadEarlier': { mode: 'allow', guard: 'pageLimit' },
  'conversations:rename': { mode: 'allow' },
  'conversations:archive': { mode: 'allow' },
  'conversations:unarchive': { mode: 'allow' },                           // the mirror of archive, and strictly less consequential: it puts a record back in a list and starts nothing
  // A clear is `conversations:continueOn` minus every extra: the same account, the same configDir, the same cwd, the conversation's
  // own model and effort, the same permission mode. That row is already `allow` and lets a phone discard a context entirely and
  // spend a second account's allowance; this one cannot even change account. Not `cap: 'write'` — REMOTE.md §3.2 scopes `write` to
  // changing files and history, and a clear unlinks nothing and drops no record. SLOW_TIMEOUT_MS for continueOn's own reason: it
  // stops a process, awaits a real exit and spawns another, and the 15 s default would report a clear that worked as failed.
  'conversations:clearContext': { mode: 'allow', timeoutMs: SLOW_TIMEOUT_MS },
  'conversations:previewRemove': { mode: 'allow' },                      // read-only: what a full removal would destroy, and what it would leave
  // `write` drops the app's record of a session — and only that: the `removeOptions` guard refuses a RemoveConversationOptions from a
  // phone, so the remote button keeps exactly the meaning it had before transcript deletion existed (REMOTE.md §3.3).
  'conversations:remove': { mode: 'cap', cap: 'write', guard: 'removeOptions' },
  'conversations:send': { mode: 'allow' },
  'conversations:dequeue': { mode: 'allow' },
  'conversations:interrupt': { mode: 'allow' },
  'conversations:stop': { mode: 'allow' },
  'conversations:setModel': { mode: 'allow' },
  'conversations:listModels': { mode: 'allow' },
  'conversations:slashCommands': { mode: 'allow' },
  'conversations:setEffort': { mode: 'allow' },
  'conversations:setUltracode': { mode: 'allow' },
  'conversations:setChrome': { mode: 'allow' },
  'conversations:checkChrome': { mode: 'allow' },
  'conversations:selectChromeBrowser': { mode: 'allow' },
  'conversations:setBrowserProfile': { mode: 'allow' },
  'conversations:setComputer': { mode: 'allow', guard: 'computerSwitch' },
  'conversations:setPermissionMode': { mode: 'allow', guard: 'permissionMode' },
  'conversations:respondPermission': { mode: 'allow', guard: 'permissionAnswer' },
  'conversations:previewSwitch': { mode: 'allow' },
  'conversations:handoffPreview': { mode: 'allow' },
  'conversations:regenerateHandoffSummary': { mode: 'allow', timeoutMs: SLOW_TIMEOUT_MS },
  'conversations:continueOn': { mode: 'allow', timeoutMs: SLOW_TIMEOUT_MS },
  'conversations:scheduleResumeAtReset': { mode: 'allow' },
  'conversations:cancelScheduledResume': { mode: 'allow' },
  'conversations:terminalCommand': { mode: 'allow' },
  'conversations:tasks': { mode: 'allow' },
  'conversations:backgroundTasks': { mode: 'allow' },
  'conversations:stopBackgroundTask': { mode: 'allow' },
  'conversations:taskOutput': { mode: 'never', reason: NEVER.taskOutput },
  'conversations:agentTranscript': { mode: 'allow', guard: 'pageLimit' },
  // Classified as agentTranscript is, because it exposes the same thing: a sub-agent's own tool calls, read from the same
  // `agent-<id>.jsonl` files, already capped (a few preview lines per agent instead of 200 transcript items). It changes nothing
  // and starts nothing but a file watch, which the device's scope releases when it goes (services.ts releaseOwner). No guard: there
  // is no page size to clamp, and the watch is ref-counted per owner, so a phone can only ever drop the watches it took itself.
  'conversations:watchAgents': { mode: 'allow' },
  'conversations:unwatchAgents': { mode: 'allow' },
  // Writes bytes the caller chose onto the Mac's disk, under a name derived from what the caller sent (REMOTE.md §1.4): a phone that could
  // reach it could plant files on the Mac. The phone's composer attaches project files by @-mention only, so it never needs this.
  'conversations:saveAttachment': { mode: 'never', reason: NEVER.attachment },

  // ---- git ---------------------------------------------------------------------------------------------------------------------
  'git:status': { mode: 'allow' },
  'git:diff': { mode: 'allow' },
  'git:commit': { mode: 'cap', cap: 'write' },
  'git:branches': { mode: 'allow' },
  'git:removeWorktree': { mode: 'cap', cap: 'write' },
  'git:previewRemoveWorktree': { mode: 'allow' },
  'git:watch': { mode: 'allow' },
  'git:unwatch': { mode: 'allow' },

  // ---- files -------------------------------------------------------------------------------------------------------------------
  'files:list': { mode: 'allow' },
  'files:read': { mode: 'allow' },
  'files:search': { mode: 'allow' },
  'files:open': { mode: 'allow' },
  'files:write': { mode: 'cap', cap: 'write' },
  'files:create': { mode: 'cap', cap: 'write' },
  'files:rename': { mode: 'cap', cap: 'write' },
  'files:remove': { mode: 'cap', cap: 'write' },
  'files:versions': { mode: 'allow' },

  // ---- activity, routines, browser, prompts ------------------------------------------------------------------------------------
  'activity:list': { mode: 'allow' },

  'routines:list': { mode: 'allow' },
  // "Nothing schedules work because a phone asked it to" (REMOTE.md §0): a routine is the Mac's own timer, and one created remotely would
  // keep firing after the device was revoked — with whatever permission mode it was given.
  'routines:create': { mode: 'never', reason: 'Routines are set up on your Mac.' },
  'routines:update': { mode: 'never', reason: 'Routines are changed on your Mac.' },
  'routines:remove': { mode: 'cap', cap: 'write' },
  'routines:runNow': { mode: 'cap', cap: 'write' },   // a run the owner asked for, with the phone in hand

  'browser:chrome': { mode: 'allow' },
  'browser:profiles': { mode: 'allow' },
  'browser:statuses': { mode: 'allow' },
  'browser:createProfile': { mode: 'allow' },                            // an app-owned profile dir, like creating a session
  'browser:updateProfile': { mode: 'allow' },
  'browser:removeProfile': { mode: 'cap', cap: 'write' },                // stops its Chrome and deletes its folder
  'browser:openProfile': { mode: 'never', reason: NEVER.browserWindow },
  'browser:stopProfile': { mode: 'allow' },
  // Unlike openProfile this shows nothing new: the window is already there, already signed in, and already on the owner's own screen.
  // Whoever can see it can see it either way; all this decides is whether it sits in the Dock or on the desktop.
  'browser:setWindowVisible': { mode: 'allow' },
  // The mirror is a desktop surface (§5.19a): its frames are the pixels of a Chrome signed in to the owner's sites, which is the same
  // thing `browser:openProfile` is refused for. Its events are dropped in coalesce.ts too, so neither half can reach a device.
  'browser:watch': { mode: 'never', reason: NEVER.browserWindow },
  'browser:unwatch': { mode: 'never', reason: NEVER.browserWindow },
  // The in-app browser (§5.19a): the owner types, clicks and pastes into pages signed in to their sites. Driving it from a phone would
  // be remote control of those accounts, and reading its activity would leak which sites the agent is on: all of it stays at the Mac.
  'browser:setViewport': { mode: 'never', reason: NEVER.browserControl },
  'browser:input': { mode: 'never', reason: NEVER.browserControl },
  'browser:clipboard': { mode: 'never', reason: NEVER.browserControl },
  'browser:navigate': { mode: 'never', reason: NEVER.browserControl },
  'browser:openTab': { mode: 'never', reason: NEVER.browserControl },
  'browser:closeTab': { mode: 'never', reason: NEVER.browserControl },
  'browser:selectTab': { mode: 'never', reason: NEVER.browserControl },
  'browser:setFollow': { mode: 'never', reason: NEVER.browserControl },
  'browser:answer': { mode: 'never', reason: NEVER.browserControl },
  'browser:activities': { mode: 'never', reason: NEVER.browserControl },

  'prompts:history': { mode: 'allow' },
  'prompts:record': { mode: 'allow' },

  // ---- terminal ----------------------------------------------------------------------------------------------------------------
  // A remote shell is the most dangerous thing here. `terminalOwned` closes a real gap: only open/close touch scope.terminals today.
  'terminal:open': { mode: 'cap', cap: 'shell' },
  'terminal:write': { mode: 'cap', cap: 'shell', guard: 'terminalOwned' },
  'terminal:resize': { mode: 'cap', cap: 'shell', guard: 'terminalOwned' },
  'terminal:close': { mode: 'cap', cap: 'shell', guard: 'terminalOwned' },
  // Taking over the terminals a closed session window left (ARCHITECTURE §5.9): a window's act. A phone opens its own shells.
  'terminal:adopt': { mode: 'never', reason: NEVER.desktopWindows },

  // ---- storage -------------------------------------------------------------------------------------------------------------------
  // A record read no wider than `projects:summaries`, and the pair of `conversations:unarchive`: a phone that can archive a session
  // must be able to find it again, or the phone owns a one-way door (REMOTE.md §3.3).
  'storage:archived': { mode: 'allow' },
  // The scan reads EVERY managed profile rather than one session's footprint, which is materially wider than the `previewRemove`
  // precedent and is not something REMOTE.md §3 covers; and an irreversible deletion of files no record claims cannot join `write`,
  // by the same argument §3.3 already makes for `removeOptions` — the owner armed `write` for a meaning that did not include it.
  'storage:scan': { mode: 'never', reason: NEVER.storage },
  'storage:remove': { mode: 'never', reason: NEVER.storage },

  // ---- computer ----------------------------------------------------------------------------------------------------------------
  // ARCHITECTURE §5.21. Taking access away is always safe, at every capability: Stop and revoking an app (token bucket below). The state
  // carries no pixels and no app list. Everything that sets it up or widens it, and every picture of the screen, stays at the Mac.
  'computer:getState': { mode: 'allow' },
  'computer:stop': { mode: 'allow' },
  'computer:revokeApp': { mode: 'allow' },
  'computer:startHelper': { mode: 'never', reason: NEVER.computerSetup },
  'computer:installHelper': { mode: 'never', reason: NEVER.computerSetup },
  'computer:removeHelper': { mode: 'never', reason: NEVER.computerSetup },
  'computer:restartHelper': { mode: 'never', reason: NEVER.computerSetup },
  'computer:requestPermission': { mode: 'never', reason: NEVER.computerSetup },
  'computer:apps': { mode: 'never', reason: NEVER.computerSetup },
  'computer:icons': { mode: 'never', reason: NEVER.computerSetup },
  'computer:rules': { mode: 'never', reason: NEVER.computerSetup },
  'computer:setRule': { mode: 'never', reason: NEVER.computerSetup },
  'computer:auditLog': { mode: 'never', reason: NEVER.computerSetup },
  'computer:revealAuditLog': { mode: 'never', reason: NEVER.computerSetup },
  'computer:testCapture': { mode: 'never', reason: NEVER.computerPixels },

  // ---- windows -----------------------------------------------------------------------------------------------------------------
  // Session and project windows (ARCHITECTURE §5.10): which window holds a session, where it opens, what it carries. All of it is the
  // Mac's own screen, and a phone reads and prompts a session the same way whichever window shows it.
  'windows:popOut': { mode: 'never', reason: NEVER.desktopWindows },
  'windows:dock': { mode: 'never', reason: NEVER.desktopWindows },
  'windows:focus': { mode: 'never', reason: NEVER.desktopWindows },
  'windows:showMain': { mode: 'never', reason: NEVER.desktopWindows },
  'windows:list': { mode: 'never', reason: NEVER.desktopWindows },
  'windows:stash': { mode: 'never', reason: NEVER.desktopWindows },
  'windows:takeCarry': { mode: 'never', reason: NEVER.desktopWindows },
  'windows:setEdited': { mode: 'never', reason: NEVER.desktopWindows },
  'windows:setInterruptible': { mode: 'never', reason: NEVER.desktopWindows },
  'windows:keepOpen': { mode: 'never', reason: NEVER.desktopWindows },
  'windows:popOutProject': { mode: 'never', reason: NEVER.desktopWindows },
  'windows:dockProject': { mode: 'never', reason: NEVER.desktopWindows },
  'windows:focusProject': { mode: 'never', reason: NEVER.desktopWindows },

  // ---- remote ------------------------------------------------------------------------------------------------------------------
  // The whole group, at any capability. A device that could reach any of these could pair a second device or arm its own `shell`
  // bit, which would make every other line of this table decorative (REMOTE.md §1.4).
  'remote:getState': { mode: 'never', reason: NEVER.remoteGroup },
  'remote:setEnabled': { mode: 'never', reason: NEVER.remoteGroup },
  'remote:setTailscale': { mode: 'never', reason: NEVER.remoteGroup },
  'remote:beginPairing': { mode: 'never', reason: NEVER.remoteGroup },
  'remote:confirmPairing': { mode: 'never', reason: NEVER.remoteGroup },
  'remote:devices': { mode: 'never', reason: NEVER.remoteGroup },
  'remote:setCapabilities': { mode: 'never', reason: NEVER.remoteGroup },
  'remote:revokeDevice': { mode: 'never', reason: NEVER.remoteGroup },
} as const satisfies Record<IpcChannel, RemoteRule>;

// Compile-time exhaustiveness, the repo's own idiom (shared/ipc.ts): fails `npm run typecheck` naming the channel nobody decided on.
type MissingPolicy = Exclude<IpcChannel, keyof typeof REMOTE_POLICY>;
const _allChannelsClassified: [MissingPolicy] extends [never] ? true : MissingPolicy = true;
void _allChannelsClassified;

/** Per-channel token buckets on the Mac, so a buggy phone cannot wedge the app (REMOTE.md §2.3). Phase 2 enforces them. */
export const REMOTE_RATE_LIMITS: Readonly<Partial<Record<IpcChannel, { perSecond: number; burst: number }>>> = {
  'conversations:send': { perSecond: 3, burst: 6 },
  'files:search': { perSecond: 5, burst: 10 },
  'git:diff': { perSecond: 10, burst: 20 },
  'computer:stop': { perSecond: 2, burst: 4 },
  'computer:revokeApp': { perSecond: 2, burst: 4 },
};

/** At most this many requests from one device may be in flight. */
export const MAX_INFLIGHT_REQUESTS = 8;

/**
 * The rule for a channel. `REMOTE_POLICY` is `as const`, so each entry's type is its own literal shape; widening to `RemoteRule` here
 * is what lets the rest of the code narrow on `mode` instead of on 104 object types.
 */
export function ruleFor(ch: IpcChannel): RemoteRule {
  return REMOTE_POLICY[ch];
}

/** The reason a channel is unreachable from a phone, or undefined when it is reachable. */
export function denyReason(ch: IpcChannel): string | undefined {
  const rule = ruleFor(ch);
  return rule.mode === 'never' ? rule.reason : undefined;
}

/** The capability a channel needs, or undefined when it needs none. */
export function capFor(ch: IpcChannel): RemoteCap | undefined {
  const rule = ruleFor(ch);
  return rule.mode === 'cap' ? rule.cap : undefined;
}

/** The guard a channel's arguments go through, or undefined. */
export function guardFor(ch: IpcChannel): GuardId | undefined {
  const rule = ruleFor(ch);
  return rule.mode === 'never' ? undefined : rule.guard;
}

export function timeoutFor(ch: IpcChannel): number {
  const rule = ruleFor(ch);
  return (rule.mode === 'never' ? undefined : rule.timeoutMs) ?? DEFAULT_TIMEOUT_MS;
}

/** Every capability off: what a device is paired into, and the value to fall back on whenever caps are missing or unreadable. */
export function noCaps(): RemoteCaps {
  return { write: false, shell: false, bypass: false, rules: false };
}

/** Exactly the four known capabilities, from anything (a wire frame, a stored record). Unknown keys are dropped; missing ones are off. */
export function normaliseCaps(v: unknown): RemoteCaps {
  const src = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  return { write: src.write === true, shell: src.shell === true, bypass: src.bypass === true, rules: src.rules === true };
}

/** The part of a device record the policy needs. The full record (keys, push refs) never leaves devices.ts. */
export interface RemoteCapHolder {
  caps: RemoteCaps;
  /** Epoch ms at which every armed capability expires. Absent counts as expired: an armed cap always carries its expiry. */
  capsUntil?: number;
  revokedAt?: number;
}

/**
 * True when a capability is armed, unexpired and the device is not revoked.
 *
 * Fail closed on a missing `capsUntil`: a capability is armed at the Mac with a countdown (REMOTE.md §3.4), so a record with a cap on
 * and no expiry is a record someone built by hand, and it must not be the one that opens a remote shell.
 */
export function capActive(d: RemoteCapHolder, cap: RemoteCap, now: number = Date.now()): boolean {
  if (d.revokedAt !== undefined) return false;
  if (d.caps[cap] !== true) return false;
  return typeof d.capsUntil === 'number' && d.capsUntil > now;
}

/** The capability names as the UI says them, on both the Mac and the phone. */
export const CAP_LABELS: Readonly<Record<RemoteCap, string>> = {
  write: 'Files and Git',
  shell: 'Terminals',
  bypass: 'Bypass mode',
  rules: 'Permission rules',
};

const CAP_MESSAGES: Readonly<Record<RemoteCap, string>> = {
  write: 'Turn on "Files and Git" for this device on your Mac to change files, commit, or remove things.',
  shell: 'Turn on "Terminals" for this device on your Mac to open a shell.',
  bypass: 'Turn on "Bypass mode" for this device on your Mac to skip permission prompts.',
  rules: 'Turn on "Permission rules" for this device on your Mac to write a lasting permission rule.',
};

/** What the phone shows when a call needs a capability that is not armed. */
export function capMessage(cap: RemoteCap): string {
  return CAP_MESSAGES[cap];
}

/**
 * The policy as the phone needs it, sent once in `welcome`: it greys a control with its reason instead of making a round trip that
 * fails. An older phone simply does not find its newer channels here, which is why every map is partial.
 */
export interface PolicyView {
  /** The protocol version the host built this from. */
  v: number;
  never: Readonly<Partial<Record<IpcChannel, string>>>;
  caps: Readonly<Partial<Record<IpcChannel, RemoteCap>>>;
  guards: Readonly<Partial<Record<IpcChannel, GuardId>>>;
}

/** Builds the `welcome.policy` payload from REMOTE_POLICY. `v` is the negotiated protocol version. */
export function buildPolicyView(v: number): PolicyView {
  const never: Partial<Record<IpcChannel, string>> = {};
  const caps: Partial<Record<IpcChannel, RemoteCap>> = {};
  const guards: Partial<Record<IpcChannel, GuardId>> = {};
  for (const ch of IPC_CHANNELS) {
    const rule = ruleFor(ch);
    if (rule.mode === 'never') {
      never[ch] = rule.reason;
      continue;
    }
    if (rule.mode === 'cap') caps[ch] = rule.cap;
    if (rule.guard) guards[ch] = rule.guard;
  }
  return { v, never, caps, guards };
}

const CAP_SET: ReadonlySet<string> = new Set<string>(REMOTE_CAPS);
const GUARD_SET: ReadonlySet<string> = new Set<string>(GUARD_IDS);

function pickStrings(v: unknown, keep: (value: string) => boolean): Partial<Record<IpcChannel, string>> {
  const out: Partial<Record<IpcChannel, string>> = {};
  if (!v || typeof v !== 'object' || Array.isArray(v)) return out;
  for (const [k, value] of Object.entries(v as Record<string, unknown>)) {
    if (isIpcChannel(k) && typeof value === 'string' && keep(value)) out[k] = value;
  }
  return out;
}

/**
 * A PolicyView off the wire, leniently: a channel this build does not know is dropped (it cannot be called from a UI that has no
 * control for it), and so is an unknown capability or guard name.
 */
export function decodePolicyView(v: unknown, fallbackVersion = 0): PolicyView {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  const version = typeof o.v === 'number' && Number.isInteger(o.v) ? o.v : fallbackVersion;
  return {
    v: version,
    never: pickStrings(o.never, (s) => s.length > 0),
    caps: pickStrings(o.caps, (s) => CAP_SET.has(s)) as Partial<Record<IpcChannel, RemoteCap>>,
    guards: pickStrings(o.guards, (s) => GUARD_SET.has(s)) as Partial<Record<IpcChannel, GuardId>>,
  };
}
