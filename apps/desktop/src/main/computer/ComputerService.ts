// Computer control's service in main (docs/ARCHITECTURE.md §5.21): the ONLY policy engine. It owns the helper (HelperClient) and its
// installation in ~/Applications (helperInstall.ts: setup installs it, an update replaces a stale copy, Settings removes it), the
// per-session grants, the standing rules, the audit log, the one-session lock, the Stop key and the overlay, and it is the
// `SessionComputerHost` SessionManager declares the in-process `muxcode-computer` MCP server with. No electron import: the Electron
// pieces (systemPreferences, the overlay windows, the tray) come in as functions and bindings.
//
// Phase B looks: list_apps, list_windows, request_access, screenshot, wait. Phase C clicks: click, double_click, drag, scroll — at pixels
// of the session's latest screenshot, on whatever app is on top there (it must hold `click`), while the picture still stands, under the
// one-session lock, never while the owner is using the Mac (hold.ts), at most 8 a second, and never in a packaged MuxCode whose own fuses
// aren't closed — and menu, the named app's own menu bar by title (the owner's decision of 2026-09-28), under the same rails. Every call
// runs the guard (guard.ts) first, and every decision and action is audited. The helper enforces the never list a second time from its
// sealed policy (TF 5.17), and checks every point again right before it posts anything.

import { EventEmitter } from 'node:events';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  appKey, appPolicy, appSignerLabel, levelAtLeast,
  type AppPolicy, type AppRef, type ComputerAccessRequest, type ComputerApp, type ComputerAuditEntry, type ComputerGrant, type ComputerLevel,
  type ComputerPhase, type ComputerRule, type ComputerSessionState, type ComputerState, type ComputerTestCapture, type ComputerToolName,
  type FuseState, type HelperPhase, type NeverReason, type OverlayAppChip, type TccState, computerActionLabel, menuPathLabel,
} from '@shared/computer';
import type { Conversation, PermissionMode } from '@shared/models';
import type { McpContent, McpTool, McpToolResult } from '../browser/mcpServer';
import type { ComputerAccessAnswer, ComputerCallContext, SessionComputerHost } from '../sessions/SessionManager';
import type { ComputerAudit } from './audit';
import { COMPUTER_INSTRUCTIONS, computerToolList, isOfferedTool, parseArgs, type InputArgs, type MenuArgs, type ParsedArgs } from './computerTools';
import { combineFuses } from './fuses';
import { shotChange, shotToGlobal, visualTokens, type ShotChange } from './geometry';
import {
  MAX_LEVEL, checkCall, clickReadiness, decideAccess, decideUse, expectedWindows, fusesAllowInput, grantStands, isInputTool, judgePoints, menuPathRefusal,
  staleRefusal, withinRate, type FeatureFacts, type GuardRefusal, type TargetApp,
} from './guard';
import { PATCH_PT, abortableSleep, holdForOwner, ownerActive, type HoldOutcome, type HoldTiming } from './hold';
import { HelperClient, HelperRequestError, type HelperClientOptions, type HelperClientState, type HelperTarget, type HelperTiming } from './HelperClient';
import { HelperInstaller, InstallError, installMessages, tildePath, type HelperInstallPlan, type InstallCheck, type InstallerDeps } from './helperInstall';
import { HELPER_APP_NAME, HELPER_BUNDLE_ID, type HelperSelection } from './helperPaths';
import { INSPECTOR_OPENED_NOTICE, watchInspector } from './inspectorWatch';
import { ComputerLock } from './lock';
import {
  ACCESSIBILITY_PENDING_NOTE, ACTION_CUT_SHORT, APPLE_MENU, CANCELLED, CHANGED_MIDWAY, DRAG_FROM_CONTROL, DRAG_TAKEN_BACK, dragLetGoCovered, dragLetGoOverItem, dragStartUnreadable, COMPUTER_UNKNOWN_TOOL_MESSAGE, DONE_BEFORE_CANCEL, FINANCE_WARNING, HELPER_BAD_REQUEST, HELPER_CANT_CLICK,
  itemUnreadable, HELPER_REFUSED_INPUT, HELPER_REFUSED_NEVER, HELPER_RESTARTED, HELPER_UNAVAILABLE, LOCK_HELD, MENU_BAR, MENU_UNREADABLE, NEVER_REASON_TEXT, opensItem,
  PAGE_UNREADABLE, PASSWORD_MANAGER,
  NOTHING_ALLOWED, NOTHING_THERE, NO_ACCESSIBILITY, NO_SCREENSHOT, NO_SCREEN_RECORDING, OFF_DISPLAY, DISPLAY_CORNER, DISPLAY_EDGE, DRAG_PATH_CORNER, DRAG_PATH_EDGE, OVER_STOP_BAR, OWNER_ACTIVE, OWNER_PRESSING,
  OWNER_STILL_ACTIVE, PLAN_MODE, RATE, SCREENSHOT_RATE, SERVICES_MENU, STALE_SHOT, SYSTEM_ON_TOP, accessTakenBack, alreadyAllowed, appAmbiguous, appNever, appNotRunning,
  appSignersDiffer, chose, clicked, covered, denied, dragged, granted, heldChanged, heldChangedMenu, heldChangedNoShot, heldUsedApp, menuAppGone,
  menuDisabled, menuIsSubmenu, menuListed, menuNoAnswer, menuNoSubmenu, menuNotFound, noAnswer, noWindow, noWindowOnDisplay, outOfShot,
  screenshotCaption, scrolled, SHOT_TOO_LARGE, stopped, unknownDisplay, unsignedNotRunning,
} from './messages';
import { OFF_INPUT, OverlayManager, type ComputerUiBindings, type OverlayInput } from './overlay';
import type { ComputerRules } from './rules';
import { DoubleEsc } from './stopKey';
import {
  CLICK_FEATURES, HELPER_LATE_ANSWER_MS, MENU_FEATURES, VIEW_FEATURES, type Expect, type HelperAppIdentity, type HelperHit, type HelperMethod, type HelperStatus,
  type HelperWindow, type ParamsOf, type Pt, type Rect, type ResultOf,
} from './wire';

/** How long a card waits for the owner before the tool answers NO_ANSWER (under the CLI's 600 s tool timeout). */
export const ASK_TIMEOUT_MS = 590_000;
/** A session that looked and then made no computer call for this long stops "viewing" (the overlay goes). */
export const VIEW_IDLE_MS = 60_000;
/** At most this many screenshots per session per second. */
export const SCREENSHOTS_PER_SECOND = 2;
/**
 * The longest `stop()` waits for the helper's `stop` and the sessions' interrupts once it has taken everything back (a hung CLI answers
 * an interrupt only at SessionManager's 10 s control timeout). They go on in the background; whoever awaited the Stop is answered.
 */
export const STOP_SETTLE_MS = 2_000;
/** The model's pictures: fit this box, JPEG, stepping quality down while over the byte cap (the CLI's image cap is 512 KB, TF 5.14). */
export const SHOT_MAX_EDGE = 1372;
/**
 * …and cost the model at most this many visual tokens (geometry.ts visualTokens): the standard tier's budget, the smallest of any model
 * (1568 px and 1568 tokens; Claude 4.7 and later allow 2576 px and 4784), so no model's API shrinks a picture and the pixels the model
 * answers in are the picture's own, whichever model the session runs (TF 5.17; the review's finding 6: a squarer window's 1372 × 983
 * shot was shrunk to 1290 × 924 for Haiku 4.5, and a click aimed 850 pt in landed about 50 pt short). A full display already fits.
 */
export const SHOT_MAX_TOKENS = 1568;
export const SHOT_MAX_BYTES = 400_000;
export const ICON_PX = 64;
export const ICON_MAX_BYTES = 16 * 1024;
/** After a permission request, main re-reads the helper's status every second for this long (the setup page follows it). */
export const TCC_POLL_MS = 1_000;
export const TCC_POLL_FOR_MS = 120_000;
/**
 * A helper that asks for a relaunch again this soon after the last one it asked for is not relaunched again (`relaunchForGrant`): a
 * new process has read Accessibility granted from its launch on and never asks (HelperCore GrantHistory), so asking again at once can
 * only be a fault, and a loop of relaunches would take the Mac from every session each time.
 */
export const GRANT_RELAUNCH_GAP_MS = 10_000;
/** getState over IPC re-reads the install at most this often (a codesign check; the Settings page asks on every event). */
export const INSTALL_CHECK_EVERY_MS = 2_000;
export const NOTHING_TO_REMOVE_MESSAGE = 'This MuxCode runs its computer helper in place (a dev or test build), so there is nothing to remove.';
/** Remove's notice when tccutil failed: the helper's permissions are still in System Settings, and only the owner can take them off. */
export const PERMISSIONS_NOT_CLEARED_MESSAGE =
  "MuxCode couldn't clear the permissions macOS gave MuxCode Computer Helper. In System Settings › Privacy & Security, select it under Screen & System Audio Recording (and under Accessibility or Input Monitoring, if you gave it those), then click −.";

export type StopBy = 'esc' | 'bar' | 'chip' | 'tray' | 'settings' | `phone:${string}`;

export const WARNING_SENTENCE: Readonly<Record<NonNullable<AppPolicy['warning']>, string>> = {
  finance: FINANCE_WARNING,
  files: 'Can read, write or open any file, apps included.',
  shell: 'Clicking in a terminal can run commands.',
};
export const UNSIGNED_WARNING = "This app isn't signed by a developer: MuxCode can't tell it from an impostor.";

export interface ComputerServiceOptions {
  selection: () => HelperSelection;
  appVersion: string;
  /**
   * The version MuxCode's helper is built with: MuxCode's package.json version (build-computer-helper.mjs writes it into the helper's
   * Info.plist, sign.cjs into the payload's manifest). The installer holds the payload and the installed copy to it. In a packaged build
   * it equals appVersion; unpackaged, Electron reports its own version as the app's. Default: appVersion.
   */
  helperVersion?: string;
  /** helperEnv.ts helperChildEnv(baseEnv, home): `open` hands it to the helper itself. */
  childEnv: () => Record<string, string>;
  /** settings.computerControl and settings.computerSetupDone. */
  enabled?: () => boolean;
  setupDone?: () => boolean;
  /** MuxCode.app's own grants, read without prompting (systemPreferences.getMediaAccessStatus('screen'), isTrustedAccessibilityClient(false)). */
  muxcodeHolds?: () => { screen: boolean; accessibility: boolean };
  /** node:inspector url(), for the release-only inspector watch. */
  inspectorUrl?: () => string | undefined;
  /**
   * MuxCode's own Electron fuses, read from the binary it runs (index.ts: fuses.ts ownFusesReader(process.execPath), whose read a
   * packaged build starts at launch): asked once, on the first `stateNow()`. Absent: only the helper's reading of its peer counts (tests).
   */
  ownFuses?: () => Promise<FuseState>;
  notice?: (text: string) => void;
  /** paths.homeDir(): the helper's location is shown relative to it (`~/Applications/…`). */
  home?: string;
  /** The installer's system calls for a selection's install plan (installerDeps.ts); tests inject the double. */
  installDeps?: (plan: HelperInstallPlan) => InstallerDeps;
  /** Remove the helper switches computer control off and marks it not set up (services: updateSettings). */
  setSetup?: (patch: { computerControl?: boolean; computerSetupDone?: boolean }) => void | Promise<unknown>;
  // ---- Phase B
  rules?: ComputerRules;
  audit?: ComputerAudit;
  /** The overlay windows and the menu-bar item (electronOverlay.ts); absent headless. */
  ui?: ComputerUiBindings;
  /**
   * Stop interrupts the session's turn (SessionManager.interrupt with holdQueue, services.ts): what is queued stays queued, and the
   * interrupted turn's end never sends it as a new turn. A session with no turn running is not interrupted (SessionManager.interrupt
   * does nothing then).
   */
  interrupt?: (conversationId: string) => Promise<void>;
  /**
   * Stop also stops the session's running background agents and workflows (SessionManager.stopBackgroundAgents, `stop_task` each): an
   * interrupt stops the turn only (perTaskStopAffordance, TF 5.8), and an agent left running could ask for the Mac again — granted with
   * no card in bypass mode or by a standing rule.
   */
  stopBackground?: (conversationId: string) => Promise<void>;
  /** One activity entry when a session stops using the Mac. */
  activity?: (entry: { conversationId: string; accountId: string; text: string }) => void;
  revealPath?: (p: string) => void;
  now?: () => number;
  askTimeoutMs?: number;
  viewIdleMs?: number;
  /** lock.ts LOCK_IDLE_MS (60 s with no computer call of the holder); tests shorten it. */
  lockIdleMs?: number;
  /** STOP_SETTLE_MS; tests shorten it. */
  stopSettleMs?: number;
  // ---- Phase C
  /**
   * A packaged MuxCode (index.ts: app.isPackaged): it clicks only while its own Electron fuses read closed (guard.ts fusesAllowInput,
   * owner decision 3). A release helper counts as packaged whatever this says. Unpackaged, the stock Electron's fuses are open by design.
   */
  packaged?: boolean;
  /** The owner's rail (hold.ts HOLD_TIMING: 2 s idle, 30 s at most, polled every 250 ms); tests shorten it. */
  holdTiming?: Partial<HoldTiming>;
  /** Test seams. */
  client?: (o: HelperClientOptions) => HelperClient;
  timing?: Partial<HelperTiming>;
  log?: (line: string) => void;
}

/**
 * The session's latest screenshot, which input coordinates are read against (geometry.ts): where it was taken, at what scale, the windows
 * it showed, and the apps it was of (to look at their windows again, and to take the next picture of the same apps after a hold).
 */
interface LastShot {
  displayId: number; origin: { x: number; y: number }; scale: number; width: number; height: number;
  bundleIds: string[]; windows: { id: number; bundleId: string; frame: Rect; layer?: number }[]; at: number;
  scope: AppRef[]; named?: TargetApp;
}

interface SessionRec {
  conversationId: string;
  accountId: string;
  accountAlias: string;
  sessionTitle: string;
  grants: Map<string, ComputerGrant>;
  phase: ComputerPhase;
  action?: string;
  actions: number;
  since?: number;
  refused: { app: AppRef; reason: NeverReason | 'ceiling' }[];
  inflight: Set<AbortController>;
  /** The app each in-flight input call acts on, once it is known (a click's target, the menu tool's app): taking that app back aborts it. */
  targetOf: WeakMap<AbortSignal, AppRef>;
  /**
   * The apps each in-flight looking call shows (a screenshot's scope — a held action's new picture too —, list_windows'), once known:
   * taking one of them back aborts it, so no picture or title of that app comes after (the re-review).
   */
  lookingAt: WeakMap<AbortSignal, AppRef[]>;
  /**
   * The session's permission mode as last heard (a call's, then SessionManager's changes): what every judgement of a call uses once it
   * has awaited anything (`modeOf`) — a call's own `ctx.permissionMode` is only the mode when it began (the final review: a click begun
   * in default or bypass mode judged by it after a switch to plan mode took the lock back, and recorded a bypass grant again).
   */
  mode?: PermissionMode;
  lastShot?: LastShot;
  shots: number;
  shotTimes: number[];
  /** When this session's recent input actions went (at most INPUTS_PER_SECOND a second). */
  inputTimes: number[];
  /** While an action is held for the owner (phase `paused`): where it will land, what it is, and what the owner is using. */
  held?: { at: Pt; label: string };
  pausedFront?: string;
  lastActiveAt: number;
  viewTimer?: NodeJS.Timeout;
  /** What this span of use touched, for the activity entry when it ends. */
  used: Map<string, { name: string; level: ComputerLevel }>;
  /** The apps each granted app sits inside (by appKey), so a never entry the owner adds for the outer app takes the grant back. */
  enclosing: Map<string, string[]>;
  usedActions: number;
}

type HelperApp = { pid: number; bundleId: string; name: string; teamId: string | null; platform: boolean; signed: boolean; cdhash?: string | null;
  category: string | null; active: boolean; hidden: boolean; bundlePath: string; enclosing?: string[] };

/** The apps a helper app's bundle sits inside (wire.ts `enclosing`), bundle ids only; [] when the helper said nothing. */
export function enclosingOf(a: { enclosing?: unknown }): string[] {
  return Array.isArray(a.enclosing) ? a.enclosing.filter((id): id is string => typeof id === 'string' && id.length > 0) : [];
}

/** An AppRef from what the helper reports. The cdhash is kept only for an app that is neither Apple's nor a team's: it is its name. */
export function refOf(a: { bundleId: string; teamId: string | null; name: string; platform: boolean; signed: boolean; cdhash?: string | null }): AppRef {
  return {
    bundleId: a.bundleId, teamId: a.teamId, name: a.name, platform: a.platform, signed: a.signed,
    ...(!a.platform && !a.teamId && a.cdhash ? { cdhash: a.cdhash.toLowerCase() } : {}),
  };
}

/** What the helper checks every process against for a grant: its bundle id and its signer (wire.ts HelperAppIdentity). */
export function identityOf(r: AppRef): HelperAppIdentity {
  const platform = r.teamId === null && r.platform !== false;
  return { bundleId: r.bundleId, teamId: platform ? null : r.teamId, platform, ...(!platform && !r.teamId && r.cdhash ? { cdhash: r.cdhash } : {}) };
}

/**
 * Thrown inside a tool call once its signal is aborted (a Stop, a release, the CLI's cancellation, access taken back): nothing after an
 * await runs on, so no grant is recorded, no helper request goes out and the overlay is not redrawn after a Stop took everything back
 * (security review). `call` answers it with STOPPED, CANCELLED or ACCESS_TAKEN_BACK — or, for an action the helper already had when the
 * call was aborted, with what the helper says it did (`action`: done in full, or cut short between two of its events).
 */
class CallAborted extends Error {
  /** `said`: what a cut-short action answers when it has more to say than ACTION_CUT_SHORT (a drag let go over another window). */
  constructor(readonly action?: 'done' | 'cut', readonly said?: string) {
    super('The call was stopped.');
    this.name = 'CallAborted';
  }
}

/**
 * Why a call's signal was aborted (the abort's reason): a Stop, a release of the session, access to the app it acts on taken back
 * (revokeApp, a rule, leaving bypass mode), or the session switched to plan mode while it acted (looking only). Undefined: the CLI
 * cancelled the call.
 */
type AbortWhy = { by: StopBy } | { by: 'release' } | { by: 'revoke'; app: string } | { by: 'plan' };
const abortWhy = (reason: unknown): AbortWhy | undefined =>
  (reason && typeof reason === 'object' && typeof (reason as { by?: unknown }).by === 'string' ? reason as AbortWhy : undefined);

const text = (t: string, isError = false): McpToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });
const refusal = (r: GuardRefusal): McpToolResult => text(r.text, r.isError);
const lower = (s: string) => s.toLowerCase();

/** A menu call as the audit and the refusals name it: "menu choose File › Export as PDF…", "menu list (menus)". */
const menuWhere = (p: Pick<MenuArgs, 'action' | 'path'>): string => `menu ${p.action} ${p.path.length ? menuPathLabel(p.path) : '(menus)'}`;

/** A menu refusal's `e.data` (wire.ts: the helper's MenuStop), read leniently. */
function menuDataOf(data: Record<string, unknown> | undefined): { why?: string; name: string; items: string[]; at: string[] } {
  const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
  return {
    ...(typeof data?.why === 'string' ? { why: data.why } : {}),
    name: typeof data?.name === 'string' ? data.name : '', items: strings(data?.items), at: strings(data?.at),
  };
}

/**
 * What a drag was let go over where it started, in the owner's log (`e.data.droppedOnItem`; the final review's re-check). 'other' is
 * another item allowed on its own, one still moving, or no item where the drag started on one — the view moved or a folder opened, and
 * the file may have gone into the folder shown (the fifth review: the log said "another item" for that too).
 */
const LET_GO_ITEM: Readonly<Record<string, string>> = {
  app: 'an app', program: 'a program', never: 'an item an app Claude may never use opens', unreadable: 'an item it couldn’t read',
  other: 'another item or the folder shown there',
};

/** How an input action is named where it waits or changed ("the click waited", "Held: double-click"). */
const INPUT_VERB: Readonly<Record<InputArgs['tool'], string>> = { click: 'click', double_click: 'double-click', drag: 'drag', scroll: 'scroll' };
/** The helper's `stale` refusals' `e.data.change` (HelperCore StaleChange), as main names them. */
const STALE_KINDS: readonly ShotChange['kind'][] = ['appeared', 'moved', 'resized', 'raised', 'changing', 'slow'];

/** The helper's scroll: whole lines, positive `dy` down and `dx` right (wire.ts). */
export function scrollDelta(direction: 'up' | 'down' | 'left' | 'right', lines: number): { dx: number; dy: number } {
  switch (direction) {
    case 'up': return { dx: 0, dy: -lines };
    case 'down': return { dx: 0, dy: lines };
    case 'left': return { dx: -lines, dy: 0 };
    case 'right': return { dx: lines, dy: 0 };
  }
}

/** An input refusal's `e.data.hit` (wire.ts HelperHit), read leniently: only its window is used, to name what covers the point. */
function hitOf(data: Record<string, unknown> | undefined): Pick<HelperHit, 'window'> | undefined {
  const hit = data?.hit;
  if (!hit || typeof hit !== 'object') return undefined;
  const w = (hit as { window?: unknown }).window;
  if (!w || typeof w !== 'object') return { window: null };
  const win = w as Record<string, unknown>;
  const f = win.frame && typeof win.frame === 'object' ? win.frame as Record<string, unknown> : {};
  const n = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
  return {
    window: {
      id: typeof win.id === 'number' ? win.id : 0, pid: typeof win.pid === 'number' ? win.pid : 0,
      bundleId: typeof win.bundleId === 'string' ? win.bundleId : null, name: typeof win.name === 'string' ? win.name : null,
      // Its size names it in a stale answer's audit note (a pop-up, a panel, a document window); zero when the helper gave none.
      frame: { x: n(f.x), y: n(f.y), w: n(f.w), h: n(f.h) }, layer: typeof win.layer === 'number' ? win.layer : 0,
    },
  };
}

const STOP_WORDS: Readonly<Record<string, 'Esc' | 'the Stop button' | 'their phone'>> = {
  esc: 'Esc', bar: 'the Stop button', chip: 'the Stop button', tray: 'the Stop button', settings: 'the Stop button',
};

export class ComputerService extends EventEmitter implements SessionComputerHost {
  readonly instructions = COMPUTER_INSTRUCTIONS;
  readonly version: string;
  private readonly o: ComputerServiceOptions;
  private client: HelperClient | undefined;
  private clientState: HelperClientState | undefined;
  private status: HelperStatus | undefined;
  /** The permission state: from `status`, then from each `tcc` event; the latest reading wins. */
  private tcc: { screenRecording: TccState; accessibility: TccState } | undefined;
  /** setUpOnceGranted is recording `computerSetupDone` (so a burst of status readings records it once). */
  private recordingSetup = false;
  /** The relaunch the helper asked for (`relaunchForGrant`), while it runs; and when the last one began. */
  private relaunching: Promise<void> | undefined;
  private grantRelaunchAt: number | undefined;
  /** relaunchForGrant's relaunch is under way: the permission reading stands until the new helper's status replaces it. */
  private grantRelaunchRuns = false;
  /** A relaunch the gap refused, asked for again once it has passed (`retryGrantRelaunch`). */
  private grantRelaunchRetry: NodeJS.Timeout | undefined;
  /**
   * The running helper read Accessibility as not granted at a reading main took (its status, its `tcc` event) since it started. (Its
   * own readings, which main may not have seen, are `status.deniedSinceLaunch`.)
   */
  private helperReadDenied = false;
  private offForThisRun: string | undefined;
  private stopWatch: (() => void) | undefined;
  private readonly sessions = new Map<string, SessionRec>();
  private readonly lock: ComputerLock;
  private readonly overlay: OverlayManager | undefined;
  private readonly esc: DoubleEsc;
  private escAvailable = false;
  private escArmed = false;
  private watching: string | undefined;
  private outline: { frame: Rect; bundleId: string }[] = [];
  private readonly iconCache = new Map<string, string>();
  private overlayWarned = false;
  private tccPoll: NodeJS.Timeout | undefined;
  private tccPollUntil = 0;
  private disposed = false;
  /** ownFuses' answer, once read; `ownFusesRead` is that one read. */
  private fuses: FuseState | undefined;
  private ownFusesRead: Promise<void> | undefined;
  private bundleBytes: { path: string; bytes: number | undefined } | undefined;
  /** The installer for the selection's install plan (release, or the E2E fake with a payload), keyed by that plan. */
  private installerRec: { key: string; installer: HelperInstaller } | undefined;
  private installCheck: InstallCheck | undefined;
  private installCheckedAt = 0;
  /** Why the helper can't be launched from where it should be installed; shown as the helper's error until a start succeeds. */
  private installFailure: string | undefined;
  private installing: Promise<InstallCheck> | undefined;
  /** Bumped whenever the helper becomes ready or stops being ready: an action that waited across a restart is never replayed. */
  private helperEpoch = 0;
  /**
   * Sessions with an action the helper has not answered yet (`act`: click, drag, scroll, a menu choice), and how many. Such a session
   * keeps the Mac until the helper answers, even once its lock is let go (a Stop, a release, the turn's end): no other session acts
   * meanwhile — one writer at a time (the review: a call aborted while the helper posted freed the lock with events still going out).
   */
  private readonly acting = new Map<string, number>();

  constructor(o: ComputerServiceOptions) {
    super();
    this.o = o;
    this.version = o.appVersion;
    // Every computer call of the holder keeps the lock, and one still in flight when the 60 s run out does too (call(); the review).
    this.lock = new ComputerLock((id) => this.lockReleased(id), undefined, o.lockIdleMs,
      (id) => (this.sessions.get(id)?.inflight.size ?? 0) > 0);
    this.esc = new DoubleEsc(() => void this.stop(undefined, 'esc'), () => this.now());
    this.overlay = o.ui ? new OverlayManager({
      ui: o.ui,
      onStop: () => void this.stop(undefined, 'bar'),
      onLayout: (layout) => {
        if (this.helperReady()) void this.client!.request('setOverlays', layout).catch(() => undefined);
      },
    }) : undefined;
  }

  private now(): number {
    return this.o.now?.() ?? Date.now();
  }

  // ============================================================================================ state

  getState(): ComputerState {
    const selection = this.o.selection();
    const client = this.clientState;
    let phase: HelperPhase;
    let error: string | undefined;
    if (this.offForThisRun) {
      phase = 'error';
      error = this.offForThisRun;
    } else if (selection.kind === 'missing') {
      phase = 'off';
      error = selection.reason;
    } else if (this.installFailure && client?.phase !== 'ready' && client?.phase !== 'starting') {
      phase = 'error';
      error = this.installFailure;
    } else {
      phase = client?.phase ?? 'off';
      error = client?.error;
    }
    const installer = selection.kind === 'missing' ? undefined : this.installerFor(selection);
    const location = installer ? installer.where
      : selection.kind === 'app' ? tildePath(selection.appPath, this.o.home ?? '') : undefined;
    // The build is the helper's own word once it said hello, else what main selected (setup's footnote needs it before the launch).
    const build = client?.hello?.build ?? (selection.kind === 'app' ? selection.build : undefined);
    const bytes = installer ? installer.manifestOrUndefined()?.bytes
      : selection.kind === 'app' ? this.helperBytes(selection.appPath) : undefined;
    const unknown: TccState = 'unknown';
    const lock = this.lock.holder();
    return {
      included: selection.kind !== 'missing',
      enabled: this.o.enabled?.() ?? false,
      setupDone: this.o.setupDone?.() ?? false,
      helper: {
        phase,
        ...(client?.hello ? { version: client.hello.helperVersion } : {}),
        ...(build ? { build } : {}),
        ...(selection.kind === 'fake' ? { fake: true } : {}),
        ...(bytes ? { bytes } : {}),
        ...(error && phase !== 'ready' ? { error } : {}),
        ...(this.status ? { peerRefusals: this.status.peerRefusals } : {}),
        ...(location ? { location } : {}),
        ...(installer && this.installCheck ? { install: this.installCheck.state } : {}),
      },
      screenRecording: this.tcc?.screenRecording ?? unknown,
      accessibility: this.tcc?.accessibility ?? unknown,
      ...(this.status?.postEvents ? { postEvents: this.status.postEvents } : {}),
      ...(this.helperReady() ? { click: clickReadiness(this.inputFacts()) } : {}),
      muxcodeHolds: this.o.muxcodeHolds?.() ?? { screen: false, accessibility: false },
      // Main's own reading of the binary it runs, and the helper's of its peer's: open if either says so.
      fuses: combineFuses(this.fuses, this.status?.fuses),
      ...(lock ? { lock } : {}),
    };
  }

  /** getState with the install re-read first (at most every INSTALL_CHECK_EVERY_MS) and the fuses read once: what the IPC answers. */
  async stateNow(): Promise<ComputerState> {
    await Promise.all([this.refreshInstall(false), this.readOwnFuses()]);
    return this.getState();
  }

  /** MuxCode's own fuses, read once a run (a chunked scan of the framework, fuses.ts); a state event follows the answer. */
  private readOwnFuses(): Promise<void> {
    const read = this.o.ownFuses;
    if (!read) return Promise.resolve();
    this.ownFusesRead ??= read().catch((): FuseState => 'unknown').then((fuses) => {
      this.fuses = fuses;
      if (!this.disposed) this.emitState();
    });
    return this.ownFusesRead;
  }

  /** The dev helper bundle's size on disk (setup's footnote: "<size> MB · Dev build …"), read once from the bundle itself. */
  private helperBytes(appPath: string): number | undefined {
    if (this.bundleBytes?.path === appPath) return this.bundleBytes.bytes;
    let bytes = 0;
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(p);
        else if (entry.isFile()) bytes += statSync(p).size;
      }
    };
    try {
      walk(appPath);
    } catch {
      bytes = 0;
    }
    this.bundleBytes = { path: appPath, bytes: bytes || undefined };
    return this.bundleBytes.bytes;
  }

  /** The session's computer state as LiveSessionState carries it (`connected` is SessionManager's to set). */
  sessionState(conversationId: string): ComputerSessionState {
    const rec = this.sessions.get(conversationId);
    const holds = this.lock.holder()?.conversationId === conversationId;
    if (!rec) return { connected: false, grants: [], phase: 'idle', holdsLock: holds, actions: 0 };
    return {
      connected: false,
      grants: [...rec.grants.values()].map((g) => ({ ...g, app: { ...g.app } })),
      phase: rec.phase,
      holdsLock: holds,
      ...(rec.action ? { action: rec.action } : {}),
      actions: rec.actions,
      ...(rec.since !== undefined ? { since: rec.since } : {}),
      ...(rec.refused.length ? { refused: rec.refused.map((r) => ({ ...r })) } : {}),
    };
  }

  /**
   * Launches the helper (LaunchServices), connects, verifies both ways and says hello; then reads its status. The release helper runs
   * only from its installed copy in ~/Applications: a stale copy (another version: MuxCode was updated) is replaced first, from this
   * MuxCode's payload; a missing one is not installed here (that is setup's `installHelper`, the owner's choice), and anything that is
   * not provably ours is never touched — each is the helper's error, in a sentence.
   */
  async startHelper(): Promise<ComputerState> {
    return this.startFrom(false);
  }

  /** Setup step 1: install the helper in ~/Applications (verified, atomic; a current copy is kept), then start it. */
  async installHelper(): Promise<ComputerState> {
    return this.startFrom(true);
  }

  private async startFrom(install: boolean): Promise<ComputerState> {
    if (this.offForThisRun) return this.getState();
    const selection = this.o.selection();
    if (selection.kind === 'missing') {
      this.emitState();
      return this.getState();
    }
    const installer = this.installerFor(selection);
    if (installer && !(await this.readyToLaunch(installer, install))) return this.getState();
    const client = this.ensureClient(selection);
    await client.start();
    if (client.state().phase === 'ready') await this.refreshStatus();
    return this.getState();
  }

  /**
   * Settings › Remove the helper: stops every session using the Mac, quits the helper, clears every permission macOS gave it
   * (`tccutil reset All app.muxcode.computer`: the helper's own id, never MuxCode's, and only here) and moves our own helper to the
   * Trash; then computer control is off and not set up. Refuses — touching nothing — when what is at its path is not provably ours.
   * When tccutil fails, a notice says how to take the helper off System Settings' lists by hand.
   */
  async removeHelper(): Promise<ComputerState> {
    const selection = this.o.selection();
    const installer = selection.kind === 'missing' ? undefined : this.installerFor(selection);
    if (!installer) throw new Error(NOTHING_TO_REMOVE_MESSAGE);
    // An install in flight (an update on start, setup) finishes first, so it cannot put the helper back after it was removed.
    if (this.installing) await this.installing.catch(() => undefined);
    // Refused before anything is stopped: what is there is not provably ours (remove() checks again right before the Trash).
    const found = await this.refreshInstall(true);
    if (found?.state === 'foreign' || found?.state === 'blocked') throw new InstallError(found.message);
    await this.stop(undefined, 'settings');
    await this.client?.stop();
    let result: { removed: boolean; tccReset: boolean };
    try {
      result = await installer.remove();
    } catch (e) {
      await this.refreshInstall(true);
      throw e;
    }
    this.o.audit?.append({
      outcome: 'done',
      detail: `${result.removed ? 'the helper was moved to the Trash' : 'the helper was not installed'}; ${result.tccReset ? 'its permissions were cleared' : "its permissions could not be cleared"}`,
    });
    if (!result.tccReset) this.o.notice?.(PERMISSIONS_NOT_CLEARED_MESSAGE);
    this.installFailure = undefined;
    await this.o.setSetup?.({ computerControl: false, computerSetupDone: false });
    await this.refreshInstall(true);
    this.emitState();
    return this.getState();
  }

  /** The installer for a selection with an install plan; undefined when the helper runs in place (dev, the plain fake). */
  private installerFor(selection: Exclude<HelperSelection, { kind: 'missing' }>): HelperInstaller | undefined {
    const plan = selection.install;
    if (!plan || !this.o.installDeps) return undefined;
    const key = `${plan.signing}|${plan.payloadDir}|${plan.installDir}`;
    if (this.installerRec?.key !== key) {
      this.installerRec = {
        key,
        installer: new HelperInstaller({
          plan, bundleId: HELPER_BUNDLE_ID, appName: HELPER_APP_NAME, appVersion: this.o.helperVersion ?? this.o.appVersion, deps: this.o.installDeps(plan),
          home: this.o.home ?? '', ...(this.o.log ? { log: this.o.log } : {}),
        }),
      };
      this.installCheck = undefined;
      this.installCheckedAt = 0;
    }
    return this.installerRec.installer;
  }

  /** Re-reads what is installed (throttled unless forced); emits the state when it changed. */
  private async refreshInstall(force: boolean): Promise<InstallCheck | undefined> {
    const selection = this.o.selection();
    const installer = selection.kind === 'missing' ? undefined : this.installerFor(selection);
    if (!installer) return undefined;
    if (!force && this.installCheck && this.now() - this.installCheckedAt < INSTALL_CHECK_EVERY_MS) return this.installCheck;
    let found: InstallCheck;
    try {
      found = await installer.check();
    } catch (e) {
      found = { state: 'blocked', message: e instanceof Error ? e.message : String(e) };
    }
    const changed = found.state !== this.installCheck?.state;
    this.installCheck = found;
    this.installCheckedAt = this.now();
    if (changed) this.emitState();
    return found;
  }

  /** Whether the installed helper may be launched now; replaces a stale copy (and, when `install`, installs a missing one). */
  private async readyToLaunch(installer: HelperInstaller, install: boolean): Promise<boolean> {
    const found = (await this.refreshInstall(true))!;
    if (found.state === 'current') {
      this.installFailure = undefined;
      return true;
    }
    if (found.state === 'foreign' || found.state === 'blocked') return this.failInstall(found.message);
    if (found.state === 'missing' && !install) return this.failInstall(installMessages.notInstalled(installer.where));
    // Missing (setup) or stale (MuxCode was updated): install from this MuxCode's payload. A helper still running is quit first — it may
    // be the old one — and it is launched again below.
    if (this.client && this.client.state().phase !== 'off') await this.client.stop();
    try {
      this.installing ??= installer.install().finally(() => {
        this.installing = undefined;
      });
      this.installCheck = await this.installing;
      this.installCheckedAt = this.now();
      this.installFailure = undefined;
      this.o.audit?.append({
        outcome: 'done',
        detail: found.state === 'stale'
          ? `the helper was updated to ${this.o.helperVersion ?? this.o.appVersion}${found.version ? ` (it was ${found.version})` : ''}`
          : `the helper was installed at ${installer.where}`,
      });
      this.emitState();
      return true;
    } catch (e) {
      await this.refreshInstall(true);
      return this.failInstall(e instanceof Error ? e.message : String(e));
    }
  }

  private failInstall(message: string): false {
    this.installFailure = message;
    this.emitState();
    return false;
  }

  async restartHelper(): Promise<ComputerState> {
    if (!this.client) return this.startHelper();
    await this.client.restart();
    if (this.client.state().phase === 'ready') await this.refreshStatus();
    return this.getState();
  }

  /** The helper's status for what the `tcc` event doesn't carry (postEvents, fuses); the event's permission state stands. */
  private async refreshPostEvents(): Promise<void> {
    if (!this.helperReady()) return;
    const epoch = this.helperEpoch;
    try {
      const status = await this.client!.request('status', {});
      // The answer of a helper that has gone since (a relaunch, a crash) is not the running one's reading.
      if (epoch !== this.helperEpoch) return;
      this.status = status;
      this.emitState();
      if (this.status.relaunch === true) void this.relaunchForGrant();
    } catch {
      // the next status read has it
    }
  }

  /**
   * Re-reads the helper's status (permission state, fuses, refused peers). When it says Accessibility came after it started
   * (`relaunch`), the helper is relaunched first and its new status read (`relaunchForGrant`): what this resolves with — the state, or
   * the check before a click — sees the grant.
   */
  async refreshStatus(): Promise<ComputerState> {
    if (this.client?.state().phase === 'ready' && (await this.readStatus())) await this.relaunchForGrant();
    return this.getState();
  }

  /** One status read, its permission state taken and the state sent; whether the helper asked to be relaunched. */
  private async readStatus(): Promise<boolean> {
    const client = this.client;
    if (!client || client.state().phase !== 'ready') return false;
    const epoch = this.helperEpoch;
    try {
      const status = await client.request('status', {});
      // The answer of a helper that has gone since (a relaunch, a crash): the reading kept, or the next helper's, stands.
      if (epoch !== this.helperEpoch) return false;
      this.status = status;
      this.setTcc({ screenRecording: status.screenRecording, accessibility: status.accessibility }, true, status.relaunch === true);
    } catch (e) {
      this.o.log?.(`[computer] status failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    this.emitState();
    return this.status?.relaunch === true;
  }

  /**
   * The helper asked to be relaunched (`status.relaunch`, the `tcc` event's): Accessibility came after it started, and macOS answers a
   * process's posting and listening preflights from what it read first, so until a new process runs every click is refused and the
   * owner's mouse tap was never made (TF 5.17, the owner's Mac, 2026-09-29: setup read "Waiting for you" until a manual relaunch). One
   * relaunch at a time, audited, never again within GRANT_RELAUNCH_GAP_MS; then the new helper's status, read at once, reaches the UI
   * (and a click waiting on it) — and when that helper asks at once, the gap refuses it as any ask (`refusedByGap`). The watches — the
   * windows, the owner, the Esc key — and the overlays' layout are asked for again as for any helper that comes back (`ensureClient`'s
   * `state` handler). Nothing on this path asks macOS for anything.
   */
  private relaunchForGrant(): Promise<void> {
    if (this.relaunching) return this.relaunching;
    const client = this.client;
    const bar = this.grantRelaunchBar();
    if (bar === 'off' || !client) return Promise.resolve();
    if (bar === 'gap') {
      this.refusedByGap();
      return Promise.resolve();
    }
    this.cancelGrantRelaunchRetry();
    this.grantRelaunchAt = this.now();
    this.o.log?.('[computer] Accessibility came while the helper ran: relaunching it so that it can post and watch the mouse');
    this.o.audit?.append({ outcome: 'done', detail: 'relaunched the helper: Accessibility was granted while it ran' });
    // Before client.relaunch(), which sends its `starting` at once (ensureClient's `state` handler keeps the reading while this is set).
    this.grantRelaunchRuns = true;
    this.relaunching = (async () => {
      await client.relaunch();
      // The new helper asks at once: it read Accessibility off at its launch — the owner switched it off and on while it relaunched —
      // and granted by its hello, so its `tcc` event never comes and main never saw it read off (the review of §9.47: the ask was
      // dropped, and clicking stayed blocked). Its own `deniedSinceLaunch` is what `refusedByGap` asks again on.
      if (await this.readStatus()) this.refusedByGap();
    })().finally(() => {
      this.relaunching = undefined;
      this.grantRelaunchRuns = false;
    });
    return this.relaunching;
  }

  /**
   * Why relaunchForGrant would not relaunch the helper now — 'off': MuxCode quits, computer control is off for this run (a helper being
   * stopped is not brought back: the re-review), the helper is not ready, or a stop is under way ("Reopen the helper", Remove: it waits
   * for `quit` with the phase still ready, and HelperClient.relaunch does nothing then — so nothing is audited either: the review of
   * §9.47 found a relaunch that never ran in the owner's log); 'gap': the last one began within GRANT_RELAUNCH_GAP_MS; undefined: it
   * would.
   */
  private grantRelaunchBar(): 'off' | 'gap' | undefined {
    const client = this.client;
    if (this.disposed || this.offForThisRun || !client || !this.helperReady() || client.stopping()) return 'off';
    if (this.grantRelaunchAt !== undefined && this.now() - this.grantRelaunchAt < GRANT_RELAUNCH_GAP_MS) return 'gap';
    return undefined;
  }

  /**
   * An ask the gap refused: left as it is — and asked again once the gap has passed when this helper read Accessibility off since it
   * started, by main's own reading (`helperReadDenied`: the owner switched it off and on again, and its `tcc` event comes only on a
   * change, so nothing might read its status again; the re-review) or by its own (`status.deniedSinceLaunch`: it read it off at its
   * launch alone; the review of §9.47). The ask is the helper's own rule's then. A helper that asks with nothing of the kind read is
   * left alone: no loop.
   */
  private refusedByGap(): void {
    const readDenied = this.helperReadDenied || this.status?.deniedSinceLaunch === true;
    if (!this.grantRelaunchRetry) {
      this.o.log?.(`[computer] the helper asked to be relaunched again at once; ${readDenied ? 'relaunching it once the gap has passed' : 'left as it is'}`);
    }
    if (readDenied) this.retryGrantRelaunch();
  }

  /**
   * The relaunch the gap refused, asked for again once it has passed: the helper's status is read then (every TCC_POLL_MS until it has),
   * and relaunchForGrant runs if it still asks. Only while the same helper is ready; a relaunch that runs meanwhile cancels it.
   */
  private retryGrantRelaunch(): void {
    if (this.grantRelaunchRetry || this.disposed) return;
    const tick = () => {
      this.grantRelaunchRetry = undefined;
      if (this.disposed || !this.helperReady()) return;
      if (this.grantRelaunchAt !== undefined && this.now() - this.grantRelaunchAt < GRANT_RELAUNCH_GAP_MS) {
        this.grantRelaunchRetry = setTimeout(tick, TCC_POLL_MS);
        this.grantRelaunchRetry.unref?.();
        return;
      }
      void this.refreshStatus();
    };
    this.grantRelaunchRetry = setTimeout(tick, TCC_POLL_MS);
    this.grantRelaunchRetry.unref?.();
  }

  private cancelGrantRelaunchRetry(): void {
    if (this.grantRelaunchRetry) clearTimeout(this.grantRelaunchRetry);
    this.grantRelaunchRetry = undefined;
  }

  /**
   * Settings › Computer control changed (services.ts calls this after every settings update): the state is sent again (`enabled`,
   * `setupDone`), and switching computer control OFF stops every session using the Mac at once — the guard would refuse their next call
   * anyway, but a turn in the middle of looking should not keep its grants.
   */
  settingsChanged(prev: { computerControl?: boolean; computerSetupDone?: boolean }, next: { computerControl?: boolean; computerSetupDone?: boolean }): void {
    if (prev.computerControl === next.computerControl && prev.computerSetupDone === next.computerSetupDone) return;
    if (prev.computerControl === true && next.computerControl !== true) {
      for (const rec of this.sessions.values()) {
        if (rec.grants.size || rec.phase !== 'idle' || rec.inflight.size) void this.stop(rec.conversationId, 'settings');
      }
    }
    this.emitState();
  }

  /** The helper this service drives. */
  helper(): HelperClient | undefined {
    return this.client;
  }

  private helperReady(): boolean {
    return this.client?.state().phase === 'ready';
  }

  private helperCurrent(): boolean {
    const features = this.client?.state().hello?.features ?? [];
    return VIEW_FEATURES.every((f) => features.includes(f));
  }

  /** The helper answers every method clicking uses (Phase C). */
  private helperClicks(): boolean {
    const features = this.client?.state().hello?.features ?? [];
    return CLICK_FEATURES.every((f) => features.includes(f));
  }

  /** The helper answers every method the menu tool uses (an app's own menus, Phase C). */
  private helperMenus(): boolean {
    const features = this.client?.state().hello?.features ?? [];
    return MENU_FEATURES.every((f) => features.includes(f));
  }

  /** A packaged MuxCode (or a release helper, which only a packaged MuxCode selects): its own fuses must read closed to click. */
  private packagedBuild(): boolean {
    const selection = this.o.selection();
    return this.o.packaged === true || (selection.kind === 'app' && selection.build === 'release');
  }

  /** What clicking needs beyond looking (guard.ts clickReadiness): a helper that clicks, this build's fuses, the helper's grants. */
  private inputFacts(): Pick<FeatureFacts, 'helperClicks' | 'fusesAllowInput' | 'accessibility' | 'postEvents'> {
    return {
      helperClicks: this.helperClicks(),
      fusesAllowInput: fusesAllowInput(this.packagedBuild(), this.fuses, this.status?.fuses),
      accessibility: this.tcc?.accessibility ?? 'unknown',
      postEvents: this.status?.postEvents,
    };
  }

  /** The helper, started when computer control is on and set up (it idles out on its own when MuxCode lets go of it). */
  private async ensureHelper(): Promise<boolean> {
    if (this.helperReady()) return true;
    if (this.offForThisRun || !(this.o.enabled?.() ?? false)) return false;
    await this.startHelper();
    return this.helperReady();
  }

  // ============================================================================================ SessionComputerHost

  declared(conversation: Conversation): boolean {
    return (this.o.enabled?.() ?? false) && conversation.computer === true && this.o.selection().kind !== 'missing';
  }

  tools(): McpTool[] {
    return computerToolList();
  }

  async call(ctx: ComputerCallContext, tool: string, args: Record<string, unknown>): Promise<McpToolResult> {
    if (!isOfferedTool(tool)) return text(COMPUTER_UNKNOWN_TOOL_MESSAGE, true);
    const rec = this.rec(ctx);
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    if (ctx.signal.aborted) controller.abort();
    else ctx.signal.addEventListener('abort', onAbort, { once: true });
    rec.inflight.add(controller);
    rec.lastActiveAt = this.now();
    this.armViewIdle(rec);
    // Any computer call of the lock's holder — a screenshot, list_windows, wait, a menu list — keeps the lock: its 60 s start over now
    // and again when the call ends (ARCHITECTURE §5.21 step 5; the review: a session that only looked after a click lost it mid-turn).
    this.lock.touch(rec.conversationId);
    try {
      const parsed = parseArgs(tool, args);
      if ('error' in parsed) {
        // Audited like every other outcome (plan §5.3), by the tool alone: none of the arguments is copied (a stray "text" never reaches
        // the log) — the model reads the parser's sentence (the review's finding 23).
        this.audit(ctx, { tool, outcome: 'refused', detail: `BAD_ARGS · ${tool}`, ...(isInputTool(tool) ? { level: 'click' as const } : {}) });
        return text(parsed.error, true);
      }
      const result = await this.run(ctx, rec, parsed, controller.signal);
      if (controller.signal.aborted) return this.abortedResult(controller.signal);
      return result;
    } catch (e) {
      if (controller.signal.aborted) return this.abortedResult(controller.signal, e instanceof CallAborted ? e.action : undefined, e instanceof CallAborted ? e.said : undefined);
      return text(this.helperErrorText(e), true);
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
      rec.inflight.delete(controller);
      this.lock.touch(rec.conversationId);
      // The view's 60 s run from the end of the session's last call too, as the lock's do (the re-review of the review's fixes).
      if (!this.disposed) this.armViewIdle(rec);
    }
  }

  async release(conversationId: string, why: 'stop' | 'exit' | 'archive' | 'off' | 'turnEnd'): Promise<void> {
    const rec = this.sessions.get(conversationId);
    if (why === 'turnEnd') {
      this.turnEnded(conversationId);
      return;
    }
    if (rec) {
      this.abortCalls(rec, { by: 'release' });
      if (why !== 'exit') {
        // Grants survive a restart of the session's process (like the agent browser's sites), never a Stop, an archive, turning computer
        // control off for the session, or quitting MuxCode.
        this.revokeAll(rec, why === 'stop' ? 'the session was stopped' : why === 'archive' ? 'the session was archived' : 'computer control was turned off for the session');
      }
      this.endUse(rec);
    }
    this.lock.release(conversationId);
    if (rec) this.emitSession(rec);
    this.refreshOverlay();
  }

  /**
   * The session's permission mode changed (SessionManager, from its one state choke point): leaving bypass mode takes back what bypass
   * mode granted, at once, so the chip, the overlay and the next call agree. The next call would drop them anyway (run → pruneGrants).
   */
  permissionModeChanged(conversationId: string, mode: PermissionMode): void {
    const rec = this.sessions.get(conversationId);
    if (!rec) return;
    rec.mode = mode;
    // Plan mode allows looking only (the guard's step 2): an action the session has on its way — held for the owner, or at the helper —
    // ends now, as when its app is taken back (the re-review: a click held while the owner switched to plan mode went once they were idle).
    if (mode === 'plan') {
      for (const c of rec.inflight) if (rec.targetOf.has(c.signal) && !c.signal.aborted) c.abort({ by: 'plan' } satisfies AbortWhy);
      // It can no longer act, so it lets go of the Mac: its use ends (lockReleased), a look after makes it viewing, and another
      // session may click (the re-review: it kept the lock, reading Controlling, for as long as it kept looking).
      this.lock.release(conversationId);
    }
    this.pruneGrants(rec, mode);
  }

  turnEnded(conversationId: string): void {
    this.lock.release(conversationId);
    const rec = this.sessions.get(conversationId);
    if (!rec) return;
    this.endUse(rec);
    this.emitSession(rec);
    this.refreshOverlay();
  }

  // ============================================================================================ the tools

  private async run(ctx: ComputerCallContext, rec: SessionRec, p: ParsedArgs, signal: AbortSignal): Promise<McpToolResult> {
    const tool: ComputerToolName = p.tool;
    const asked = p.tool === 'request_access' ? p.level : undefined;
    rec.mode = ctx.permissionMode;
    // Plan mode heard from a call of the session (the belt beside permissionModeChanged): looking only, so it holds no lock.
    if (rec.mode === 'plan') this.lock.release(rec.conversationId);
    // What bypass mode or a rule gave and no longer would goes before anything reads the grants (seeable() included).
    this.pruneGrants(rec, ctx.permissionMode);
    // Step 1–3 (guard.ts): the helper is started here on first use, when computer control is on and set up.
    if ((this.o.enabled?.() ?? false) && (this.o.setupDone?.() ?? false)) await this.ensureHelper();
    if (isInputTool(tool) && this.helperReady()) {
      // A packaged build's own fuses are read once, before its first click (fuses.ts: at launch there already).
      if (this.packagedBuild()) await this.readOwnFuses();
      // The helper's grants as it reads them now, before a click is refused for a stale reading (the owner may have just granted it) —
      // and a new helper's before its first click (the reading kept through a grant relaunch is the old process's).
      if (this.tcc?.accessibility !== 'granted' || !this.status || this.status.postEvents === 'denied') await this.refreshStatus();
    }
    if (signal.aborted) throw new CallAborted();
    const holder = this.holderNow();
    const facts: FeatureFacts = {
      enabled: this.o.enabled?.() ?? false,
      setupDone: this.o.setupDone?.() ?? false,
      helperReady: this.helperReady(),
      helperCurrent: this.helperCurrent(),
      screenRecording: this.tcc?.screenRecording ?? 'unknown',
      // The mode now: permissionModeChanged may have come while the helper was started or its status read.
      mode: this.modeOf(ctx, rec),
      conversationId: ctx.conversationId,
      ...(holder !== undefined ? { lockHolder: holder } : {}),
      ...this.inputFacts(),
      helperMenus: this.helperMenus(),
    };
    const stop = checkCall(tool, facts, asked);
    if (stop) {
      // An input action is audited with its coordinates, whatever stopped it (the model's pixels; never any text).
      const where = p.tool === 'drag' ? ` · drag (${p.from.x}, ${p.from.y}) → (${p.to.x}, ${p.to.y})`
        : p.tool === 'menu' ? ` · ${menuWhere(p)}` : 'x' in p ? ` · ${p.tool} (${p.x}, ${p.y})` : '';
      this.audit(ctx, { tool, outcome: 'refused', detail: `${stop.code}${where}`, ...(isInputTool(tool) ? { level: 'click' as const } : {}) });
      return refusal(stop);
    }
    switch (p.tool) {
      case 'list_apps': return this.listApps(ctx, rec, signal);
      case 'list_windows': return this.listWindows(ctx, rec, p.app, signal);
      case 'request_access': return this.requestAccess(ctx, rec, p.app, p.level, p.reason, signal);
      case 'screenshot': return this.screenshot(ctx, rec, p.app, p.display, signal);
      case 'wait': return this.wait(p.seconds, signal);
      case 'click':
      case 'double_click':
      case 'drag':
      case 'scroll':
      case 'menu':
        return (p.tool === 'menu' ? this.menu(ctx, rec, p, signal) : this.input(ctx, rec, p, signal)).catch((e: unknown) => {
          // A helper request that failed on the way (a crash: HELPER_RESTARTED) is audited too; a Stop is audited by stop().
          if (!(e instanceof CallAborted) && !signal.aborted) {
            this.audit(ctx, { tool, level: 'click', outcome: 'refused', detail: `${e instanceof HelperRequestError ? e.code : 'error'} · ${tool}` });
          }
          throw e;
        });
    }
  }

  /**
   * One helper request of a tool call: never sent once the call was stopped, and given up the moment a Stop comes while it waits (the
   * call answers STOPPED at once; the helper's late answer, if any, is dropped).
   */
  private async ask<M extends HelperMethod>(signal: AbortSignal, method: M, params: ParamsOf<M>): Promise<ResultOf<M>> {
    if (signal.aborted) throw new CallAborted();
    const result = await new Promise<ResultOf<M>>((resolve, reject) => {
      const onAbort = () => reject(new CallAborted());
      signal.addEventListener('abort', onAbort, { once: true });
      this.client!.request(method, params).then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
    });
    if (signal.aborted) throw new CallAborted();
    return result;
  }

  /** The running apps; within a tool call, through `ask` (so a Stop cuts it off). */
  private async runningApps(signal?: AbortSignal): Promise<HelperApp[]> {
    return (signal ? await this.ask(signal, 'apps', {}) : await this.client!.request('apps', {})) as HelperApp[];
  }

  /**
   * An app the model named: a bundle id (any case) or an exact name, among the running apps; a bundle id may name an installed one.
   * When running apps share the bundle id but not the signer (an impostor, or two builds of one app), neither is picked: a name or a
   * bundle id could mean either, and the card would name one app while the owner thinks of the other (security review).
   */
  private async resolve(arg: string, allowInstalled: boolean, signal: AbortSignal):
    Promise<{ app: TargetApp; running: boolean; process?: HelperApp } | { error: string }> {
    const apps = await this.runningApps(signal);
    const pick = (a: HelperApp): TargetApp => ({ ref: refOf(a), category: a.category, signed: a.signed, enclosing: enclosingOf(a) });
    const byId = apps.filter((a) => lower(a.bundleId) === lower(arg));
    const named = byId.length ? byId : apps.filter((a) => lower(a.name) === lower(arg));
    const ids = [...new Map(named.map((a) => [lower(a.bundleId), a])).values()];
    if (ids.length > 1) return { error: appAmbiguous(arg, ids) };
    if (ids.length === 1) {
      const bundleId = ids[0]!.bundleId;
      const signers = [...new Map(apps.filter((a) => lower(a.bundleId) === lower(bundleId)).map((a) => [appKey(refOf(a)), a])).values()];
      if (signers.length > 1) return { error: appSignersDiffer(bundleId, signers.map((a) => ({ name: a.name, signer: appSignerLabel(a) }))) };
      // The running copy an action goes to (the menu tool): the frontmost one when several run.
      const process = named.find((a) => a.active) ?? named[0]!;
      return { app: pick(process), running: true, process };
    }
    if (allowInstalled && /^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(arg)) {
      try {
        const r = await this.ask(signal, 'resolveApp', { bundleId: arg });
        if (r.installed) {
          // Neither Apple's nor a team's: named by the cdhash of the code that runs, which a copy on disk cannot promise.
          if (!r.running && !r.platform && !r.teamId) return { error: unsignedNotRunning(r.name) };
          return {
            app: { ref: refOf(r), category: r.category, signed: r.signed, regular: typeof r.regular === 'boolean' ? r.regular : null, enclosing: enclosingOf(r) },
            running: r.running,
          };
        }
      } catch (e) {
        if (!(e instanceof HelperRequestError && e.code === 'not_found')) throw e;
      }
    }
    return { error: appNotRunning(arg) };
  }

  /** The session's permission mode now: as last heard (SessionManager's change, or a later call's), else the call's own. */
  private modeOf(ctx: ComputerCallContext, rec: SessionRec): PermissionMode {
    return rec.mode ?? ctx.permissionMode;
  }

  private appFacts(ctx: ComputerCallContext, rec: SessionRec, app: TargetApp) {
    const rules = this.o.rules;
    return {
      app,
      ownerNever: rules?.ownerNever() ?? new Set<string>(),
      grants: rec.grants,
      ...(rules?.get(app.ref) ? { rule: rules.get(app.ref)! } : {}),
      // The mode now, not when the call began: a call that left bypass mode behind while it awaited records no bypass grant again.
      mode: this.modeOf(ctx, rec),
    };
  }

  private noteRefusal(rec: SessionRec, app: AppRef, r: GuardRefusal): void {
    const reason: NeverReason | 'ceiling' | undefined = r.never ?? (r.code === 'CEILING' ? 'ceiling' : undefined);
    if (!reason) return;
    rec.refused = [...rec.refused.filter((x) => x.app.bundleId !== app.bundleId), { app, reason }];
    this.emitSession(rec);
  }

  private async listApps(ctx: ComputerCallContext, rec: SessionRec, signal: AbortSignal): Promise<McpToolResult> {
    const apps = await this.runningApps(signal);
    const ownerNever = this.o.rules?.ownerNever() ?? new Set<string>();
    const seen = new Set<string>();
    const lines: string[] = [];
    // A bundle id two signers share is listed once per signer, each saying who signed it: that is how the model tells them apart.
    const signersOf = (id: string) => new Set(apps.filter((x) => lower(x.bundleId) === lower(id)).map((x) => appKey(refOf(x)))).size;
    for (const a of apps) {
      const ref = refOf(a);
      if (seen.has(appKey(ref))) continue;
      seen.add(appKey(ref));
      const policy = appPolicy(a.bundleId, a.category, ownerNever, enclosingOf(a));
      const grant = rec.grants.get(appKey(ref));
      const rule = this.o.rules?.get(ref);
      let status: string;
      if (policy.never) status = `never available (${NEVER_REASON_TEXT[policy.never]})`;
      else if (grant) status = `allowed: ${grant.level}`;
      else if (rule?.mode === 'allow' && a.signed) status = `allowed by the user's rule (${rule.level}); call request_access to use it`;
      else if (policy.ceiling) status = `ask with request_access (a ${policy.ceiling.category === 'browser' ? 'browser' : 'terminal or IDE'}: up to ${policy.ceiling.level} unless the user allows more)`;
      else status = 'ask with request_access';
      const notes = [
        policy.warning === 'finance' ? 'finance/trading app' : undefined, a.signed ? undefined : 'unsigned',
        signersOf(a.bundleId) > 1 ? `signed by ${appSignerLabel(a)}, and another running app uses the same bundle id` : undefined,
        a.active ? 'frontmost' : undefined,
      ].filter(Boolean);
      lines.push(`${a.name} (${a.bundleId}) — ${status}${notes.length ? ` · ${notes.join(' · ')}` : ''}`);
    }
    this.touched(ctx, rec, 'list_apps', {});
    this.audit(ctx, { tool: 'list_apps', outcome: 'done', detail: `${lines.length} apps` });
    return text(lines.length ? lines.join('\n') : 'No apps are running.');
  }

  /** The apps this session may see, as bundle ids (a grant, or a rule/bypass recorded as one). */
  private seeable(rec: SessionRec): ComputerGrant[] {
    const ownerNever = this.o.rules?.ownerNever() ?? new Set<string>();
    return [...rec.grants.values()].filter((g) => levelAtLeast(g.level, 'see')
      && !appPolicy(g.app.bundleId, null, ownerNever, rec.enclosing.get(appKey(g.app))).never);
  }

  /** Runs the use check for a named app; records a rule's or bypass mode's grant. */
  private useApp(ctx: ComputerCallContext, rec: SessionRec, tool: ComputerToolName, app: TargetApp): McpToolResult | undefined {
    const d = decideUse(tool, 'see', this.appFacts(ctx, rec, app));
    if (!d.ok) {
      this.noteRefusal(rec, app.ref, d);
      this.audit(ctx, { tool, app: app.ref, outcome: 'refused', detail: d.code, ...this.warn(app) });
      return refusal(d);
    }
    if (d.by === 'rule' || d.by === 'bypass') this.recordGrant(ctx, rec, app, d.level, d.by);
    return undefined;
  }

  private async listWindows(ctx: ComputerCallContext, rec: SessionRec, appArg: string | undefined, signal: AbortSignal): Promise<McpToolResult> {
    let scope: AppRef[];
    const names = new Map<string, string>();
    if (appArg) {
      const r = await this.resolve(appArg, false, signal);
      if ('error' in r) return text(r.error, true);
      const refused = this.useApp(ctx, rec, 'list_windows', r.app);
      if (refused) return refused;
      scope = [r.app.ref];
      names.set(lower(r.app.ref.bundleId), r.app.ref.name);
    } else {
      const seeable = this.seeable(rec);
      if (!seeable.length) return text(NOTHING_ALLOWED, true);
      scope = seeable.map((g) => g.app);
      for (const g of seeable) names.set(lower(g.app.bundleId), g.app.name);
    }
    this.looksAt(rec, signal, scope);
    // The helper lists a window only when its owner's bundle id AND signer are a granted app's (wire.ts HelperAppIdentity).
    const windows = await this.ask(signal, 'windows', { apps: scope.map(identityOf), titles: this.tcc?.screenRecording === 'granted' });
    const lines = windows.filter((w) => w.onScreen).map((w) => {
      const app = names.get(lower(w.bundleId ?? '')) ?? w.bundleId ?? 'an app';
      const title = w.title ? `“${w.title}”` : 'a window';
      return `${app} · ${title} · ${Math.round(w.frame.w)} × ${Math.round(w.frame.h)} at (${Math.round(w.frame.x)}, ${Math.round(w.frame.y)}) · display ${w.displayId}`;
    });
    this.touched(ctx, rec, 'list_windows', appArg ? { app: names.values().next().value } : {}, true);
    this.audit(ctx, { tool: 'list_windows', outcome: 'done', detail: `${lines.length} windows` });
    return text(lines.length ? lines.join('\n') : `No window of ${[...names.values()].join(', ')} is on screen.`);
  }

  private async requestAccess(ctx: ComputerCallContext, rec: SessionRec, appArg: string, level: ComputerLevel, reason: string,
    signal: AbortSignal): Promise<McpToolResult> {
    const r = await this.resolve(appArg, true, signal);
    if ('error' in r) return text(r.error, true);
    const app = r.app;
    const d = decideAccess(level, this.appFacts(ctx, rec, app));
    if ('ok' in d) {
      this.noteRefusal(rec, app.ref, d);
      this.audit(ctx, { tool: 'request_access', app: app.ref, level, outcome: 'refused', detail: d.code, ...this.warn(app) });
      return refusal(d);
    }
    const finance = d.policy.warning === 'finance';
    this.touched(ctx, rec, 'request_access', { app: app.ref.name });
    if (d.kind === 'already') return text(alreadyAllowed(app.ref.name, d.level));
    if (d.kind === 'grant') {
      this.recordGrant(ctx, rec, app, d.level, d.by);
      return text(granted(app.ref.name, d.level, d.by, finance) + this.accessibilityNote(level, d.level));
    }
    const warnings = [
      ...(d.policy.warning ? [WARNING_SENTENCE[d.policy.warning]] : []),
      ...(app.signed ? [] : [UNSIGNED_WARNING]),
    ];
    const request: ComputerAccessRequest = {
      app: { ...app.ref }, asked: level, options: d.options, ...(d.policy.ceiling ? { ceiling: d.policy.ceiling } : {}),
      reason, warnings, ...(app.signed ? {} : { unsigned: true }),
    };
    const timeout = new AbortController();
    const timer = setTimeout(() => timeout.abort(), this.o.askTimeoutMs ?? ASK_TIMEOUT_MS);
    const both = AbortSignal.any([signal, timeout.signal]);
    let answer: ComputerAccessAnswer;
    try {
      answer = await ctx.ask(request, both);
    } finally {
      clearTimeout(timer);
    }
    // A Stop while the card was up: whatever the card says now, nothing is granted after the grants were taken back.
    if (signal.aborted) return this.abortedResult(signal);
    if ('granted' in answer) {
      // SessionManager only lets through a level the card offered; checked again here, because a grant is the whole point.
      if (!d.options.includes(answer.granted)) return text(denied(app.ref.name), true);
      if (answer.by === 'phone' && answer.granted !== 'see') return text(denied(app.ref.name), true);
      this.recordGrant(ctx, rec, app, answer.granted, answer.by);
      return text(granted(app.ref.name, answer.granted, answer.by, finance) + this.accessibilityNote(level, answer.granted));
    }
    if ('denied' in answer) {
      this.audit(ctx, { tool: 'request_access', app: app.ref, level, outcome: 'denied', detail: answer.message ? 'denied with a note' : 'denied', ...this.warn(app) });
      return text(denied(app.ref.name, answer.message), true);
    }
    if (signal.aborted) return this.abortedResult(signal);
    if (timeout.signal.aborted) {
      this.audit(ctx, { tool: 'request_access', app: app.ref, level, outcome: 'denied', detail: 'no answer' });
      return text(noAnswer(app.ref.name), true);
    }
    return text(CANCELLED, true);
  }

  private async screenshot(ctx: ComputerCallContext, rec: SessionRec, appArg: string | undefined, displayArg: number | undefined,
    signal: AbortSignal): Promise<McpToolResult> {
    // At most two pictures a second per session: counted when a picture is asked of the helper, not for a call refused before that.
    const now = this.now();
    rec.shotTimes = rec.shotTimes.filter((t) => now - t < 1_000);
    if (rec.shotTimes.length >= SCREENSHOTS_PER_SECOND) return text(SCREENSHOT_RATE, true);

    let scope: AppRef[];
    const names = new Map<string, string>();
    let named: TargetApp | undefined;
    if (appArg) {
      const r = await this.resolve(appArg, false, signal);
      if ('error' in r) return text(r.error, true);
      const refused = this.useApp(ctx, rec, 'screenshot', r.app);
      if (refused) return refused;
      named = r.app;
      scope = [r.app.ref];
      names.set(lower(r.app.ref.bundleId), r.app.ref.name);
    } else {
      const seeable = this.seeable(rec);
      if (!seeable.length) return text(NOTHING_ALLOWED, true);
      scope = seeable.map((g) => g.app);
      for (const g of seeable) names.set(lower(g.app.bundleId), g.app.name);
    }
    // From here the call shows these apps: taking one back (revokeApp, a rule, leaving bypass mode) aborts it (abortActingOn).
    this.looksAt(rec, signal, scope);
    const apps = scope.map(identityOf);
    const displays = await this.ask(signal, 'displays', {});
    const windows = (await this.ask(signal, 'windows', { apps, titles: false })).filter((w) => w.onScreen);
    let displayId: number;
    if (displayArg !== undefined) {
      if (!displays.some((d) => d.id === displayArg)) return text(unknownDisplay(displayArg, displays.map((d) => d.id)), true);
      displayId = displayArg;
    } else if (named) {
      // The display holding most of the app's frontmost on-screen window (CGWindowList lists front to back).
      const front = windows.find((w) => lower(w.bundleId ?? '') === lower(named!.ref.bundleId));
      if (!front) return text(noWindow(named.ref.name));
      displayId = front.displayId;
    } else {
      const last = rec.lastShot?.displayId;
      const withWindows = new Set(windows.map((w) => w.displayId));
      displayId = last !== undefined && withWindows.has(last) ? last
        : displays.find((d) => d.main && withWindows.has(d.id))?.id ?? windows[0]?.displayId ?? displays.find((d) => d.main)?.id ?? 0;
    }
    const onDisplay = windows.filter((w) => w.displayId === displayId);
    if (!onDisplay.length) {
      const list = [...names.values()];
      return text(named && !windows.length ? noWindow(named.ref.name) : noWindowOnDisplay(list, displayId));
    }
    rec.shotTimes.push(this.now());
    const taken = await this.shoot(ctx, rec, scope, names, displayId, named, signal, displays.map((d) => d.id));
    return 'content' in taken ? { content: taken.content } : taken.refused;
  }

  /**
   * One picture of `scope` on `displayId` for the model (screenshot, and a held action whose screen changed): taken by the helper, kept
   * as the session's latest shot (what input coordinates are read against), outlined on the overlay, audited by its hash.
   */
  private async shoot(ctx: ComputerCallContext, rec: SessionRec, scope: AppRef[], names: Map<string, string>, displayId: number,
    named: TargetApp | undefined, signal: AbortSignal, displayIds?: number[]): Promise<{ content: McpContent[] } | { refused: McpToolResult }> {
    this.looksAt(rec, signal, scope);
    const apps = scope.map(identityOf);
    const bundleIds = scope.map((a) => a.bundleId);
    let shot;
    try {
      shot = await this.ask(signal, 'screenshot', {
        apps, displayId, crop: 'apps', maxEdge: SHOT_MAX_EDGE, maxTokens: SHOT_MAX_TOKENS, format: 'jpeg', quality: 80, maxBytes: SHOT_MAX_BYTES,
        background: 'black',
      });
    } catch (e) {
      if (e instanceof HelperRequestError) {
        if (e.code === 'never_app') return { refused: text(HELPER_REFUSED_NEVER, true) };
        if (e.code === 'no_screen_recording') {
          void this.refreshStatus();
          return { refused: text(NO_SCREEN_RECORDING, true) };
        }
        if (e.code === 'no_window') return { refused: text(noWindowOnDisplay([...names.values()], displayId)) };
        if (e.code === 'not_found') return { refused: text(unknownDisplay(displayId, displayIds ?? []), true) };
      }
      throw e;
    }
    // Checked again here: a picture the model's API would shrink (a helper that ignored `maxTokens`: an older one) is never kept, since
    // the pixels the model answers in would not be the picture's — every click read against it would land off target. Fails closed.
    if (!(shot.width >= 1 && shot.height >= 1 && Math.max(shot.width, shot.height) <= SHOT_MAX_EDGE
      && visualTokens(shot.width, shot.height) <= SHOT_MAX_TOKENS)) {
      this.audit(ctx, { tool: 'screenshot', outcome: 'refused', detail: `SHOT_TOO_LARGE · ${shot.width} × ${shot.height}`, level: 'see' });
      return { refused: text(SHOT_TOO_LARGE, true) };
    }
    rec.shots += 1;
    rec.lastShot = {
      displayId: shot.displayId, origin: shot.origin, scale: shot.scale, width: shot.width, height: shot.height, bundleIds,
      windows: shot.windows, at: this.now(), scope: scope.map((a) => ({ ...a })), ...(named ? { named } : {}),
    };
    const included = [...new Set(shot.windows.map((w) => names.get(lower(w.bundleId)) ?? w.bundleId))];
    const appsInShot = included.length ? included : [...names.values()];
    const label = appsInShot.join(', ');
    // The outlines first, so the overlay's first "viewing" frame already draws them.
    this.outline = shot.windows.map((w) => ({ frame: w.frame, bundleId: w.bundleId }));
    this.touched(ctx, rec, 'screenshot', { app: label }, true);
    for (const a of scope) {
      const g = rec.grants.get(appKey(a));
      if (g && !rec.used.has(appKey(g.app))) rec.used.set(appKey(g.app), { name: g.app.name, level: 'see' });
    }
    this.audit(ctx, {
      tool: 'screenshot', outcome: 'screenshot', detail: `${label} on display ${shot.displayId} · ${shot.width} × ${shot.height}`,
      sha256: shot.sha256, level: 'see', ...(named ? { app: named.ref, ...this.warn(named) } : {}),
    });
    this.refreshOverlay(shot.displayId);
    return {
      content: [
        { type: 'text', text: screenshotCaption(rec.shots, appsInShot, shot.displayId, shot.width, shot.height) },
        { type: 'image', data: shot.data, mimeType: shot.mediaType },
      ],
    };
  }

  private wait(seconds: number, signal: AbortSignal): Promise<McpToolResult> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve(text(`Waited ${seconds} s.`));
      };
      const timer = setTimeout(done, Math.round(seconds * 1000));
      signal.addEventListener('abort', done, { once: true });
    });
  }

  // ============================================================================================ Phase C: the input tools

  /**
   * click, double_click, drag, scroll. In order, the first failure the answer, every outcome audited with the tool, the app and the
   * coordinates (never any text): at most INPUTS_PER_SECOND a second; the latest screenshot, the point(s) in it, and the picture still
   * standing (every window it showed where it showed it); what the helper finds on top at each point now — the window the picture showed
   * in front there (not one raised over it since), whose app is the target, and it must hold `click` (a grant, a rule, bypass mode); the
   * one-session lock; the owner's rail (hold.ts: held while the owner uses the Mac, checked again before it goes); then the helper, told
   * exactly which app, which of the shot's windows and which window in front at each point to expect, checks every point once more right
   * before it posts. A restart of the helper while an action waited ends it: nothing is replayed.
   */
  private async input(ctx: ComputerCallContext, rec: SessionRec, p: InputArgs, signal: AbortSignal): Promise<McpToolResult> {
    const tool = p.tool;
    const points: Pt[] = p.tool === 'drag' ? [p.from, p.to] : [{ x: p.x, y: p.y }];
    const where = points.map((pt) => `(${pt.x}, ${pt.y})`).join(' → ');
    // A cut-short action (the helper stopped it between two events: part of it may have happened) is audited `stopped`, not refused;
    // `note` says more for the owner's log (a drag let go over another window).
    const refused = (r: { code: string; text: string; isError: boolean; note?: string }, app?: TargetApp): McpToolResult => {
      this.audit(ctx, {
        tool, ...(app ? { app: app.ref, ...this.warn(app) } : {}), level: 'click', outcome: r.code === 'ACTION_CUT_SHORT' ? 'stopped' : 'refused',
        detail: `${r.code} · ${tool} ${where}${r.note ? ` · ${r.note}` : ''}`,
      });
      return text(r.text, r.isError);
    };
    const now = this.now();
    rec.inputTimes = rec.inputTimes.filter((t) => now - t < 1_000);
    if (!withinRate(rec.inputTimes, now)) return refused({ code: 'RATE', text: RATE, isError: true });
    rec.inputTimes.push(now);

    // The picture the coordinates are read against, and every point in it.
    const shot = rec.lastShot;
    if (!shot) return refused({ code: 'NO_SCREENSHOT', text: NO_SCREENSHOT, isError: true });
    const globals: Pt[] = [];
    for (const pt of points) {
      const g = shotToGlobal(shot, pt.x, pt.y);
      if (!g) return refused({ code: 'OUT_OF_SHOT', text: outOfShot(pt.x, pt.y, shot.width, shot.height), isError: true });
      globals.push(g);
    }
    // Which window made it stale is said (never a title); a passing one away from the points doesn't (geometry.ts passing).
    const change = await this.shotChangeNow(shot, globals, signal);
    if (change) return refused(this.stale(rec, change));

    // What is on top at each point now; its owner is the target (the arguments never name an app).
    const hits: HelperHit[] = [];
    for (const g of globals) hits.push(await this.ask(signal, 'hitTest', g));
    const judged = judgePoints(hits, shot, globals, (bundleId) => this.appName(rec, bundleId));
    if (!judged.ok) return refused(judged);
    const owner = (await this.runningApps(signal)).find((a) => a.pid === judged.target.pid && lower(a.bundleId) === lower(judged.target.bundleId));
    if (!owner) {
      // The app of the window at the point quit since the hit test (or another process has its pid now).
      const gone = hits.find((x) => x.window?.id === judged.target.windowId)?.window;
      return refused(this.stale(rec, { kind: 'closed', bundleId: judged.target.bundleId, atPoint: true,
        ...(gone ? { size: { w: gone.frame.w, h: gone.frame.h }, layer: gone.layer } : {}) }));
    }
    const app: TargetApp = { ref: refOf(owner), category: owner.category, signed: owner.signed, enclosing: enclosingOf(owner) };
    // Plan mode since the call began (it was placed meanwhile: the picture, the hit test, the apps): looking only, so nothing below —
    // no grant recorded, no lock taken (the final review: taking it back undid permissionModeChanged's release, and read Controlling).
    // From here to the lock nothing is awaited.
    if (this.modeOf(ctx, rec) === 'plan') return refused({ code: 'PLAN_MODE', text: PLAN_MODE, isError: true }, app);
    const d = decideUse(tool, 'click', this.appFacts(ctx, rec, app));
    if (!d.ok) {
      this.noteRefusal(rec, app.ref, d);
      return refused(d, app);
    }
    if (d.by === 'rule' || d.by === 'bypass') this.recordGrant(ctx, rec, app, d.level, d.by);
    if (!this.takeLock(rec, shot.displayId)) return refused({ code: 'LOCK_HELD', text: LOCK_HELD, isError: true }, app);
    // From here the call acts on this app: taking it back (revokeApp, a rule, leaving bypass mode) aborts it (abortActingOn).
    rec.targetOf.set(signal, { ...app.ref });

    // The helper checks the point(s) again right before it posts: this app, the windows of it the picture showed, where it saw them, and
    // at each point the very window the picture showed in front there (a window raised over it since is `stale`).
    // At most EXPECT_MAX_WINDOWS of them, the ones in front at the points first (guard.ts expectedWindows: the review's finding 25).
    const expect: Expect = {
      pid: owner.pid, bundleId: owner.bundleId,
      windows: expectedWindows(shot, owner.bundleId, judged.front),
      front: [...judged.front],
    };
    const verb = INPUT_VERB[tool];
    const epoch = this.helperEpoch;
    const held = await this.holdForOwner(ctx, rec, { tool, app, expect, at: globals[0]!, points: globals, verb, shot, where }, signal, epoch);
    if (held) return held;
    if (this.helperEpoch !== epoch) return refused({ code: 'HELPER_RESTARTED', text: HELPER_RESTARTED, isError: true }, app);
    // The hold may have taken up to 30 s: the lock and the grant are looked at again, with the session's mode and the rules now.
    const still = this.stillAllowed(ctx, rec, tool, app);
    if (still) return refused(still, app);

    const acted = await (p.tool === 'click' ? this.act(rec, signal, 'click', { ...globals[0]!, button: p.button, count: 1, mods: [...p.modifiers], expect })
      : p.tool === 'double_click' ? this.act(rec, signal, 'click', { ...globals[0]!, button: 'left', count: 2, mods: [], expect })
        : p.tool === 'drag' ? this.act(rec, signal, 'drag', { from: globals[0]!, to: globals[1]!, expect })
          : this.act(rec, signal, 'scroll', { ...globals[0]!, ...scrollDelta(p.direction, p.amount), expect }));
    const said = acted.ok ? (acted.result as { label?: unknown }).label : undefined;
    const label = typeof said === 'string' && said.trim() ? said : undefined;
    const global = globals.map((g) => `(${g.x}, ${g.y})`).join(' → ');
    const how = p.tool === 'click' ? `${p.button === 'left' ? '' : ` ${p.button}`}${p.modifiers.length ? ` ${p.modifiers.join('+')}` : ''}`
      : p.tool === 'scroll' ? ` ${p.direction} ${p.amount}` : '';
    const doneDetail = `${tool}${how} ${where} · global ${global}${label ? ` · “${label}”` : ''}`;
    const failed = (e: unknown) => this.inputError(e, app, rec) ?? { code: e instanceof HelperRequestError ? e.code : 'error', text: this.helperErrorText(e), isError: true };
    if (signal.aborted) {
      // Aborted while the helper had it (a Stop, a release, the CLI's cancellation, the app taken back): the helper was told to stop,
      // and its answer is what happened — audited as that; the call then answers as aborted, saying the action went if it did.
      if (acted.ok) {
        this.audit(ctx, { tool, app: app.ref, level: 'click', outcome: 'done', detail: `${doneDetail} · done before the stop reached the helper`, ...this.warn(app) });
        throw new CallAborted('done');
      }
      const r = failed(acted.error);
      refused(r, app);
      throw new CallAborted(r.code === 'ACTION_CUT_SHORT' ? 'cut' : undefined, r.note ? r.text : undefined);
    }
    if (!acted.ok) return refused(failed(acted.error), app);

    const name = app.ref.name;
    rec.action = computerActionLabel(tool, {}, label, name);
    rec.actions += 1;
    rec.usedActions += 1;
    rec.lastActiveAt = this.now();
    rec.used.set(appKey(app.ref), { name, level: 'click' });
    this.armViewIdle(rec);
    this.audit(ctx, { tool, app: app.ref, level: 'click', outcome: 'done', detail: doneDetail, ...this.warn(app) });
    this.emitSession(rec);
    this.refreshOverlay(shot.displayId);
    switch (p.tool) {
      case 'click': return text(clicked(name, { button: p.button, count: 1, mods: p.modifiers, ...(label ? { label } : {}) }));
      case 'double_click': return text(clicked(name, { count: 2, ...(label ? { label } : {}) }));
      case 'drag': return text(dragged(name, p.from, p.to));
      case 'scroll': return text(scrolled(name, p.direction, p.amount));
    }
  }

  /**
   * menu {app, action, path} (the owner's decision of 2026-09-28): the named app's OWN menu bar, by title, through the helper's
   * Accessibility — never a pointer event. In order, the first failure the answer, every outcome audited with the app and the path (the
   * app's titles; never any text): a choice counts against INPUTS_PER_SECOND with the clicks; the path is never the Apple menu, Services
   * or Quick Actions (menuPathRefusal, main's belt); the app, running (a bundle id or an exact name, as the other tools take it), must
   * hold `click` (a grant, a rule, bypass mode; the never list at every setting); the one-session lock; for a choice, the owner's rail
   * (held while the owner uses the Mac — paused, with no marker: there is no point —, then checked again: the same app in front); then
   * the helper, told the app's pid and bundle id, walks that pid's own menu bar and refuses the rest again (MenuRules: the Apple menu by
   * its place, Services and Quick Actions in every language, missing and disabled items), and presses the item with AXPress.
   */
  private async menu(ctx: ComputerCallContext, rec: SessionRec, p: MenuArgs, signal: AbortSignal): Promise<McpToolResult> {
    const tool = 'menu' as const;
    const where = menuWhere(p);
    const refused = (r: { code: string; text: string; isError: boolean }, app?: TargetApp): McpToolResult => {
      this.audit(ctx, {
        tool, ...(app ? { app: app.ref, ...this.warn(app) } : {}), level: 'click', outcome: r.code === 'ACTION_CUT_SHORT' ? 'stopped' : 'refused',
        detail: `${r.code} · ${where}`,
      });
      return text(r.text, r.isError);
    };
    if (p.action === 'choose') {
      const now = this.now();
      rec.inputTimes = rec.inputTimes.filter((t) => now - t < 1_000);
      if (!withinRate(rec.inputTimes, now)) return refused({ code: 'RATE', text: RATE, isError: true });
      rec.inputTimes.push(now);
    }
    const belt = menuPathRefusal(p.path);
    if (belt) return refused(belt);

    const r = await this.resolve(p.app, false, signal);
    if ('error' in r) return refused({ code: 'APP_NOT_RUNNING', text: r.error, isError: true });
    const { app, process } = r;
    if (!process) return refused({ code: 'APP_NOT_RUNNING', text: appNotRunning(p.app), isError: true });
    // Plan mode since the call began (the app was being found): no grant recorded, no lock taken — as for a click (the final review).
    if (this.modeOf(ctx, rec) === 'plan') return refused({ code: 'PLAN_MODE', text: PLAN_MODE, isError: true }, app);
    const d = decideUse(tool, 'click', this.appFacts(ctx, rec, app));
    if (!d.ok) {
      this.noteRefusal(rec, app.ref, d);
      return refused(d, app);
    }
    if (d.by === 'rule' || d.by === 'bypass') this.recordGrant(ctx, rec, app, d.level, d.by);
    if (!this.takeLock(rec, rec.lastShot?.displayId)) return refused({ code: 'LOCK_HELD', text: LOCK_HELD, isError: true }, app);
    // From here the call acts on this app: taking it back (revokeApp, a rule, leaving bypass mode) aborts it (abortActingOn).
    rec.targetOf.set(signal, { ...app.ref });

    const expect: Expect = { pid: process.pid, bundleId: process.bundleId };
    const name = app.ref.name;
    if (p.action === 'choose') {
      const epoch = this.helperEpoch;
      const held = await this.holdForOwner(ctx, rec, { tool, app, expect, verb: 'menu choice', where }, signal, epoch);
      if (held) return held;
      if (this.helperEpoch !== epoch) return refused({ code: 'HELPER_RESTARTED', text: HELPER_RESTARTED, isError: true }, app);
      // As for a click: after the hold the lock and the grant are looked at again, now.
      const still = this.stillAllowed(ctx, rec, tool, app);
      if (still) return refused(still, app);
    }
    rec.action = computerActionLabel(tool, { action: p.action, path: p.path }, undefined, name);
    this.emitSession(rec);
    const failed = (e: unknown) => this.menuError(e, app, p.path) ?? { code: e instanceof HelperRequestError ? e.code : 'error', text: this.helperErrorText(e), isError: true };
    let answer: string;
    let titles: string[];
    if (p.action === 'list') {
      try {
        const listed = await this.ask(signal, 'menuList', { path: p.path, expect });
        titles = Array.isArray(listed.path) ? listed.path : p.path;
        const items = (Array.isArray(listed.items) ? listed.items : []).filter((i) => typeof i?.title === 'string' && i.title.trim() !== '');
        answer = menuListed(name, titles, items.map((i) => ({ title: i.title, enabled: i.enabled !== false, hasSubmenu: i.hasSubmenu === true, checked: i.checked === true })));
      } catch (e) {
        if (e instanceof CallAborted || signal.aborted) throw e;
        return refused(failed(e), app);
      }
    } else {
      const acted = await this.act(rec, signal, 'menuChoose', { path: p.path, expect });
      titles = acted.ok && Array.isArray(acted.result.path) && acted.result.path.length ? acted.result.path : p.path;
      if (signal.aborted) {
        // Aborted while the helper had the choice: it was told to stop (between two steps), and its answer is what happened.
        if (acted.ok) {
          this.audit(ctx, { tool, app: app.ref, level: 'click', outcome: 'done', detail: `${menuWhere({ action: p.action, path: titles })} · done before the stop reached the helper`, ...this.warn(app) });
          throw new CallAborted('done');
        }
        const r = failed(acted.error);
        refused(r, app);
        throw new CallAborted(r.code === 'ACTION_CUT_SHORT' ? 'cut' : undefined);
      }
      if (!acted.ok) return refused(failed(acted.error), app);
      answer = chose(name, titles, acted.result.confirmed !== false);
    }
    rec.action = computerActionLabel(tool, { action: p.action, path: titles }, undefined, name);
    rec.actions += 1;
    rec.usedActions += 1;
    rec.lastActiveAt = this.now();
    rec.used.set(appKey(app.ref), { name, level: 'click' });
    this.armViewIdle(rec);
    this.audit(ctx, { tool, app: app.ref, level: 'click', outcome: 'done', detail: menuWhere({ action: p.action, path: titles }), ...this.warn(app) });
    this.emitSession(rec);
    this.refreshOverlay();
    return text(answer);
  }

  /** A helper's refusal of a menu method, as the model reads it (wire.ts codes; `e.data` says where in the path, and what is there). */
  private menuError(e: unknown, app: TargetApp, path: readonly string[]): { code: string; text: string; isError: boolean } | undefined {
    if (!(e instanceof HelperRequestError)) return undefined;
    const notDone = (code: string, t: string) => ({ code, text: t, isError: false });
    const name = app.ref.name;
    const d = menuDataOf(e.data);
    switch (e.code) {
      case 'no_accessibility':
        void this.refreshStatus();
        return { code: 'NO_ACCESSIBILITY', text: NO_ACCESSIBILITY, isError: true };
      case 'apple_menu': return { code: 'APPLE_MENU', text: APPLE_MENU, isError: true };
      case 'services': return { code: 'SERVICES_MENU', text: SERVICES_MENU, isError: true };
      // An item named after a password manager (a browser's "Google Password Manager": the review's finding 15).
      case 'password_manager': return { code: 'PASSWORD_MANAGER', text: PASSWORD_MANAGER, isError: true };
      case 'disabled': return notDone('MENU_DISABLED', menuDisabled(name, d.at, d.name || path.at(-1) || ''));
      case 'not_found':
        switch (d.why) {
          case 'missing': return notDone('MENU_NOT_FOUND', menuNotFound(name, d.at, d.name, d.items));
          case 'noSubmenu': return notDone('MENU_NO_SUBMENU', menuNoSubmenu(name, d.at, d.name));
          case 'isSubmenu': return notDone('MENU_IS_SUBMENU', menuIsSubmenu(name, d.at, d.name, d.items));
          default: return notDone('MENU_APP_GONE', menuAppGone(name));
        }
      case 'timeout': return notDone('MENU_NO_ANSWER', menuNoAnswer(name));
      case 'muxcode':
      case 'never_app':
        return { code: 'HELPER_REFUSED_NEVER', text: HELPER_REFUSED_NEVER, isError: true };
      case 'stopped': return notDone('ACTION_CUT_SHORT', ACTION_CUT_SHORT);
      case 'not_authorized':
        void this.refreshStatus();
        return { code: 'HELPER_REFUSED_INPUT', text: HELPER_REFUSED_INPUT, isError: true };
      case 'restarted':
      case 'unavailable':
        return { code: 'HELPER_RESTARTED', text: HELPER_RESTARTED, isError: true };
      default:
        return undefined;
    }
  }

  /** An app's windows as the helper lists them now — front to back, each one's id, frame and title (when it gives titles) —, as one string. */
  private async appWindowsNow(identity: HelperAppIdentity, signal: AbortSignal): Promise<string> {
    const now = await this.ask(signal, 'windows', { apps: [identity], titles: true });
    return JSON.stringify(now.map((w) => [w.id, w.frame.x, w.frame.y, w.frame.w, w.frame.h, w.onScreen, w.title ?? null]));
  }

  /**
   * What no longer stands of the picture for an action at `points` (geometry.ts shotChange: a window of it not on screen where it saw it,
   * but a passing one away from the points), read from the helper now; undefined when it stands.
   */
  private async shotChangeNow(shot: LastShot, points: readonly Pt[], signal: AbortSignal): Promise<ShotChange | undefined> {
    const now = await this.ask(signal, 'windows', { apps: shot.scope.map(identityOf), titles: false });
    return shotChange(shot, now, points);
  }

  /** STALE_SHOT naming the app whose window changed, and how (guard.ts staleRefusal); `hitName` the helper's own name for it. */
  private stale(rec: SessionRec, c: ShotChange, hitName?: string | null): GuardRefusal {
    return staleRefusal(c, (bundleId) => (bundleId ? this.appName(rec, bundleId) ?? hitName ?? bundleId : hitName ?? 'another app'));
  }

  /** An app's name for the model, by bundle id: the session's grants, else the latest picture's apps. */
  private appName(rec: SessionRec, bundleId: string): string | undefined {
    const id = lower(bundleId);
    return [...rec.grants.values()].find((g) => lower(g.app.bundleId) === id)?.app.name
      ?? rec.lastShot?.scope.find((a) => lower(a.bundleId) === id)?.name;
  }

  /**
   * Takes (or refreshes) the one-session lock for an input action: the session now controls the Mac — the overlay says so, the helper's
   * owner watch runs (its listen-only tap tells the owner's mouse from the helper's own tagged events). False: another session holds it.
   */
  private takeLock(rec: SessionRec, displayId: number | undefined): boolean {
    const had = this.lock.holder()?.conversationId === rec.conversationId;
    // Another session has the Mac: its lock, or an action of its the helper has not answered yet (holderNow).
    const other = this.holderNow();
    if (other !== undefined && other !== rec.conversationId) return false;
    if (!this.lock.acquire(rec.conversationId)) return false;
    const was = rec.phase;
    if (rec.phase === 'idle' || rec.phase === 'viewing') {
      rec.phase = 'controlling';
      rec.since ??= this.now();
    }
    if (!had) this.emitState();
    // Newly taken, or the phase just became controlling: the chip and the overlay say so before the action goes (the re-review: a
    // holder left idle by the view timer clicked while both still said viewing).
    if (!had || rec.phase !== was) {
      this.emitSession(rec);
      this.refreshOverlay(displayId);
    }
    return true;
  }

  /**
   * Who has the Mac now: the lock's holder, else a session whose action the helper has not answered yet (its lock let go meanwhile: a
   * Stop, a release, the turn's end). The guard's LOCK_HELD and takeLock both ask this.
   */
  private holderNow(): string | undefined {
    return this.lock.holder()?.conversationId ?? this.acting.keys().next().value;
  }

  /**
   * Right before an action goes to the helper, after the owner's rail (which may have held it up to 30 s): the session must not be in
   * plan mode, must still hold the lock, and its grant for the app must still stand — with the session's permission mode and the rules
   * as they are now —, or nothing is sent. Taking the app back aborts the call first (abortActingOn); this is the belt beside it (the review: a click held
   * while the owner took the app back used to go once they were idle, with no grant and no lock).
   */
  private stillAllowed(ctx: ComputerCallContext, rec: SessionRec, tool: ComputerToolName, app: TargetApp): { code: string; text: string; isError: boolean } | undefined {
    const mode = this.modeOf(ctx, rec);
    // Plan mode since (the guard's step 2 — decideUse knows only bypass mode): looking only. permissionModeChanged aborts the call first.
    // Asked before the lock: plan mode lets go of it (the re-review), and PLAN_MODE is why.
    if (mode === 'plan') return { code: 'PLAN_MODE', text: PLAN_MODE, isError: true };
    // The lock let go meanwhile (its turn ended, 60 s idle; a Stop, a release or the app taken back abort the call first).
    const holder = this.lock.holder()?.conversationId;
    if (holder !== rec.conversationId) {
      return holder === undefined ? { code: 'LOCK_LOST', text: CANCELLED, isError: true } : { code: 'LOCK_HELD', text: LOCK_HELD, isError: true };
    }
    const d = decideUse(tool, 'click', this.appFacts(ctx, rec, app));
    if (!d.ok) return d;
    // The grant the call went ahead on (a rule's and bypass mode's were recorded then): gone since, it is not given again mid-action.
    if (d.by !== 'session') return { code: 'ACCESS_TAKEN_BACK', text: accessTakenBack(app.ref.name), isError: true };
    return undefined;
  }

  /**
   * One ACTION of a tool call (click, drag, scroll, a menu choice): never sent once the call is aborted; once sent it is never given up
   * on, unlike `ask`. An abort while the helper has it (a Stop, a release, the CLI's cancellation, the app taken back) — or main's own
   * timeout — tells the helper to stop (`cutShort`: between two of its events, a menu choice between two steps), and the helper's own
   * answer is waited for (bounded by the request's timeout, and after main's own timeout by HELPER_LATE_ANSWER_MS more): done, cut
   * short (`stopped`) or refused, which the caller audits. Until that answer the session keeps the Mac (`acting`): no other session
   * takes the lock while events may still go out.
   */
  private async act<M extends 'click' | 'drag' | 'scroll' | 'menuChoose'>(rec: SessionRec, signal: AbortSignal, method: M, params: ParamsOf<M>):
    Promise<{ ok: true; result: ResultOf<M> } | { ok: false; error: unknown }> {
    if (signal.aborted) throw new CallAborted();
    const id = rec.conversationId;
    this.acting.set(id, (this.acting.get(id) ?? 0) + 1);
    let cut: Promise<void> | undefined;
    const cutShort = () => {
      cut ??= this.cutShort();
    };
    signal.addEventListener('abort', cutShort, { once: true });
    try {
      return { ok: true, result: await this.client!.request(method, params, { lateMs: HELPER_LATE_ANSWER_MS }) };
    } catch (e) {
      if (e instanceof HelperRequestError && e.code === 'timeout') {
        // Main stopped waiting (its own timeout): the helper may still be at it, so it is told to stop as well — and its own answer
        // to the action, which says what it did (a drag let go at its drop, or over another item at its start), is still waited for,
        // a while (HELPER_LATE_ANSWER_MS; the sixth review: it was dropped, and the audit said only "cut short").
        cutShort();
        const late = await e.late;
        if (late) return late.ok ? { ok: true, result: late.result as ResultOf<M> } : { ok: false, error: late.error };
      }
      return { ok: false, error: e };
    } finally {
      signal.removeEventListener('abort', cutShort);
      if (cut) await cut;
      const left = (this.acting.get(id) ?? 1) - 1;
      if (left > 0) this.acting.set(id, left);
      else this.acting.delete(id);
    }
  }

  /**
   * Tells the helper to stop the action it has — between two of its events, every button it holds released; a menu choice between two
   * steps — and waits for its answer. The helper's `stop` ends its window and owner watches too: main asks for them again for whoever
   * still uses the Mac.
   */
  private async cutShort(): Promise<void> {
    if (!this.helperReady()) return;
    await this.client!.request('stop', {}).catch(() => undefined);
    this.watching = undefined;
    this.refreshOverlay();
  }

  /**
   * The owner's rail (hold.ts) around one action. Undefined: act now. Otherwise the call's answer: HELD_CHANGED with a new picture,
   * OWNER_STILL_ACTIVE, or HELPER_RESTARTED. While it holds, the session is `paused` with the held target and what the owner is using.
   * `at`: the point the overlay marks (a drag's start); `points`: every point of the action, each one's pixels checked again (a drag's
   * drop too: the review's finding 19). A menu choice has neither, nor a picture: its app's own windows are held to themselves instead.
   */
  private async holdForOwner(ctx: ComputerCallContext, rec: SessionRec,
    t: { tool: InputArgs['tool'] | 'menu'; app: TargetApp; expect: Expect; at?: Pt; points?: readonly Pt[]; verb: string; shot?: LastShot; where: string },
    signal: AbortSignal, epoch: number): Promise<McpToolResult | undefined> {
    const identity = identityOf(t.app.ref);
    const audit = (detail: string) => this.audit(ctx, {
      tool: t.tool, app: t.app.ref, level: 'click', outcome: 'held', detail: `${t.tool === 'menu' ? t.where : `${t.tool} ${t.where}`}: ${detail}`,
      ...this.warn(t.app),
    });
    let paused = false;
    let outcome: HoldOutcome;
    try {
      outcome = await holdForOwner({
        signal,
        ...(this.o.holdTiming ? { timing: this.o.holdTiming } : {}),
        now: () => this.now(),
        sleep: abortableSleep,
        // The owner's pointer on the Stop pill counts as using the Mac: its card is open and its display's overlay takes every click, so
        // an action now would press Stop or land on the overlay — and would pull the pointer off Stop as the owner reaches for it
        // (overlay.ts; the review's finding 7).
        activity: async () => {
          const a = await this.ask(signal, 'activity', {});
          // On the pill alone the owner is reaching for Stop, not using the app in front (hold.ts `target` doesn't count it).
          return this.overlay?.pointerOnPill() && !ownerActive(a) ? { ...a, active: true, pointerOnStop: true } : a;
        },
        // The owner using the app acted on while the action waited is a change (the review's finding 10).
        target: t.app.ref.bundleId,
        // Every point of the action, one patch each (a drag's drop as well as its start: the review's finding 19). A menu choice has none.
        patch: async () => {
          const hashes: string[] = [];
          for (const at of t.points ?? (t.at ? [t.at] : [])) hashes.push((await this.ask(signal, 'patch', { apps: [identity], at, size: PATCH_PT })).sha256);
          return hashes.join(' ');
        },
        // Which window of the picture changed is kept for the audit line (the review of §9.47: it named none).
        framesChanged: () => (t.shot ? this.shotChangeNow(t.shot, t.points ?? [], signal) : Promise.resolve(undefined)),
        // No picture to hold the windows to (a menu choice): the app's own, as they were when the hold began — which window is in front,
        // where, and its title (another folder, another document) —, read again before it goes.
        ...(t.shot ? {} : { appWindows: () => this.appWindowsNow(identity, signal) }),
        sameHelper: () => this.helperEpoch === epoch && this.helperReady(),
        paused: (front) => {
          paused = true;
          rec.phase = 'paused';
          rec.pausedFront = front?.name;
          rec.held = t.at ? { at: t.at, label: `Held: ${t.verb}` } : undefined;
          audit(`held while the user was using the Mac${front ? ` (${front.name})` : ''}`);
          this.emitSession(rec);
          this.refreshOverlay(t.shot?.displayId);
          // What is held, for the overlay's marker: the element's label under the point, when the helper can read one (best effort).
          const at = t.at;
          if (!at) return;
          void this.ask(signal, 'elementAt', { ...at, expect: t.expect }).then((el) => {
            if (!el?.label || rec.phase !== 'paused' || !rec.held) return;
            rec.held = { at, label: `Held: ${t.verb} “${el.label}”` };
            this.refreshOverlay();
          }, () => undefined);
        },
      });
    } catch (e) {
      // A held action that never went: say why in the audit (a Stop is audited by stop() too; the app taken back by revokeApp and co).
      if (paused && signal.aborted) {
        const why = abortWhy(signal.reason);
        const because = why?.by === 'revoke' ? 'access was taken back' : why?.by === 'plan' ? 'the session switched to plan mode'
          : why && why.by !== 'release' ? `stopped by ${why.by}` : 'the call was cancelled';
        audit(`not done: ${because} while it waited`);
      }
      throw e;
    } finally {
      // Back to controlling — unless a Stop already took the session back (endUse), which the hold must not undo.
      if (paused && rec.phase === 'paused') {
        rec.phase = 'controlling';
        rec.held = undefined;
        rec.pausedFront = undefined;
        this.emitSession(rec);
        this.refreshOverlay();
      }
    }
    switch (outcome.kind) {
      case 'clear':
        return undefined;
      case 'resumed':
        audit(`went after ${Math.round(outcome.heldMs / 100) / 10} s, nothing changed`);
        return undefined;
      case 'restarted':
        audit('not done: the helper restarted while it waited');
        return text(HELPER_RESTARTED, true);
      case 'stillActive':
        audit('not done: the user kept using the Mac for 30 s');
        return text(OWNER_STILL_ACTIVE);
      case 'changed': {
        const name = t.app.ref.name;
        // The picture's window that changed, named as a STALE_SHOT's note is (never a title): "· a window of TextEdit closed or left the
        // screen, at the point · 180 × 24 pt, layer 101".
        const note = outcome.shot ? this.stale(rec, outcome.shot).note : undefined;
        const which = note ? ` · ${note}` : '';
        audit(outcome.what === 'target' ? `not done: the user used ${name} while it waited`
          : `not done: the ${outcome.what === 'patch' ? 'pixels around the target' : outcome.what === 'front' ? 'front app' : 'windows'} changed while it waited${which}`);
        if (t.tool === 'menu') return text(heldChangedMenu(name, outcome.what === 'patch' ? 'windows' : outcome.what));
        const picture = await this.reshoot(ctx, rec, signal);
        const said = outcome.what === 'target' ? heldUsedApp(t.verb, name, !!picture) : picture ? heldChanged(t.verb) : heldChangedNoShot(t.verb);
        return { content: [{ type: 'text', text: said }, ...(picture ?? [])] };
      }
    }
  }

  /** A new picture of what the latest one showed (the apps still seeable, the same display), for HELD_CHANGED; undefined when none. */
  private async reshoot(ctx: ComputerCallContext, rec: SessionRec, signal: AbortSignal): Promise<McpContent[] | undefined> {
    const last = rec.lastShot;
    if (!last) return undefined;
    const seeable = new Set(this.seeable(rec).map((g) => appKey(g.app)));
    const scope = last.scope.filter((a) => seeable.has(appKey(a)));
    if (!scope.length) return undefined;
    const names = new Map(scope.map((a) => [lower(a.bundleId), a.name]));
    try {
      const taken = await this.shoot(ctx, rec, scope, names, last.displayId, scope.length === 1 ? last.named : undefined, signal);
      return 'content' in taken ? taken.content : undefined;
    } catch (e) {
      if (e instanceof CallAborted || signal.aborted) throw e;
      return undefined;
    }
  }

  /**
   * A helper's refusal of an input action, as the model reads it (wire.ts error codes; `e.data.hit` names what is at the point). `note`:
   * what the owner's log adds to the code.
   */
  private inputError(e: unknown, app: TargetApp, rec?: SessionRec): { code: string; text: string; isError: boolean; note?: string } | undefined {
    if (!(e instanceof HelperRequestError)) return undefined;
    const notDone = (code: string, t: string) => ({ code, text: t, isError: false });
    // A drag let go where it started with another window over that point too (taken back, or stopped; the re-review): whatever else
    // the helper says, what was dragged may have been dropped into that window — the model and the owner's log say so.
    if (e.data?.dropCovered === true) {
      const w = hitOf({ hit: e.data.droppedOn })?.window;
      // In Finder, another item of its own under the start (the final review's re-check): the file may have gone into it or opened.
      const item = typeof e.data.droppedOnItem === 'string' ? e.data.droppedOnItem : undefined;
      if (!w && item) {
        const what = LET_GO_ITEM[item] ?? 'another item';
        return { ...notDone('ACTION_CUT_SHORT', dragLetGoOverItem(app.ref.name)), note: `let go where it started, over ${what} in ${app.ref.name}` };
      }
      const over = w ? (w.bundleId ? w.name ?? w.bundleId : 'a system window') : undefined;
      return { ...notDone('ACTION_CUT_SHORT', dragLetGoCovered(over)), note: `let go where it started, over ${over ?? 'another window'}` };
    }
    // A drag in Finder stopped while its drop was looked at, which found an empty spot of the very view it started in: the helper let
    // go there, not where it started (the fifth review) — the file most likely stayed in its folder; the owner's log says where.
    if (e.data?.letGoAtDrop === true) {
      return { ...notDone('ACTION_CUT_SHORT', ACTION_CUT_SHORT), note: `let go where it was to end, on an empty spot of the view it started in, in ${app.ref.name}` };
    }
    const hit = hitOf(e.data);
    // Refused after part of the action went (the helper looks again before every press, drop and scroll event: the review's finding
    // 8): cut short, audited `stopped` — a drop point that changed was taken back to where the drag started.
    if (e.data?.partial === true) return notDone('ACTION_CUT_SHORT', e.data.dragReturned === true ? DRAG_TAKEN_BACK : CHANGED_MIDWAY);
    switch (e.code) {
      case 'no_accessibility':
        void this.refreshStatus();
        return { code: 'NO_ACCESSIBILITY', text: NO_ACCESSIBILITY, isError: true };
      case 'off_display': return notDone('OFF_DISPLAY', OFF_DISPLAY);
      // A display's corner (a hot corner; the re-review): the point itself, or a point on the drag's way there or back (`e.data.path`).
      case 'corner': return notDone('DISPLAY_CORNER', e.data?.path === true ? DRAG_PATH_CORNER : DISPLAY_CORNER);
      // A display's outer edge, where the move brings up the Dock or a full-screen app's menu bar (the re-check's review).
      case 'edge': return notDone('DISPLAY_EDGE', e.data?.path === true ? DRAG_PATH_EDGE : DISPLAY_EDGE);
      case 'stop_bar': return notDone('OVER_STOP_BAR', OVER_STOP_BAR);
      case 'no_window': return notDone('NOTHING_THERE', NOTHING_THERE);
      case 'muxcode': return notDone('COVERED', covered('MuxCode', app.ref.name));
      case 'stale': {
        // What changed at the point (`e.data.change`), named with the app of what is there now (`e.data.hit`) — but for 'changing' and
        // 'slow' — never a title. No `change` (an older helper): the bare STALE_SHOT.
        const kind = STALE_KINDS.find((k) => k === e.data?.change);
        if (!kind || !rec) return notDone('STALE_SHOT', STALE_SHOT);
        // What the target showed there — its open menu, its page — changed while the helper read it, or the helper's look took too long:
        // the target's own, named whatever is at the point after it (the desktop, another app's window: the re-review).
        if (kind === 'changing' || kind === 'slow') return this.stale(rec, { kind, bundleId: app.ref.bundleId, atPoint: true }, app.ref.name);
        const w = hit?.window;
        if (!w) return notDone('STALE_SHOT', STALE_SHOT);
        const shown = rec.lastShot?.windows.find((s) => s.id === w.id);
        const frame = (kind === 'moved' || kind === 'resized') && shown ? shown.frame : w.frame;
        return this.stale(rec, {
          kind, bundleId: w.bundleId, ...(frame.w > 0 || frame.h > 0 ? { size: { w: frame.w, h: frame.h } } : {}), layer: w.layer, atPoint: true,
          // The helper refuses `raised` only among the target's own windows.
          ...(kind === 'raised' && w.bundleId ? { over: w.bundleId } : {}),
        }, w.name);
      }
      // The owner holding a button, or (e.data.owner 'active', the review's finding 20) using the Mac since main's hold last looked.
      case 'owner_active': return e.data?.owner === 'active' ? notDone('OWNER_ACTIVE', OWNER_ACTIVE) : notDone('OWNER_PRESSING', OWNER_PRESSING);
      // The menu bar strip, and a point inside a menu the app has open: the Apple menu, Services, an item the helper can't read.
      case 'menu_bar': return notDone('MENU_BAR', MENU_BAR);
      case 'apple_menu': return { code: 'APPLE_MENU', text: APPLE_MENU, isError: true };
      case 'services': return { code: 'SERVICES_MENU', text: SERVICES_MENU, isError: true };
      case 'menu_unreadable': return notDone('MENU_UNREADABLE', MENU_UNREADABLE);
      // In a browser, a password manager's pop-up, an extension's page, a page of saved passwords (the review's finding 15).
      case 'password_manager':
        return e.data?.page === 'unreadable' ? notDone('PAGE_UNREADABLE', PAGE_UNREADABLE)
          : { code: 'PASSWORD_MANAGER', text: PASSWORD_MANAGER, isError: true };
      // In Finder or another file manager, what a double-click or a drop would open there (the review's finding 14; the final review's
      // re-check): an app, a program, a document a never-listed app opens — or an item the helper couldn't read.
      case 'opens_item':
        // The item a drag starts on, which a take-back or a stop would let go over (the final review's re-check): only unreadable.
        if (e.data?.at === 'start') return notDone('FINDER_UNREADABLE', dragStartUnreadable(app.ref.name));
        return e.data?.item === 'unreadable' ? notDone('FINDER_UNREADABLE', itemUnreadable(app.ref.name))
          : { code: 'OPENS_ITEM', text: opensItem(app.ref.name), isError: true };
      // A drag whose start is on a button or another control that tracks the mouse (the re-check's review): letting go there, as a
      // take-back or a stop does, would press it.
      case 'control': return notDone('DRAG_FROM_CONTROL', DRAG_FROM_CONTROL);
      case 'covered':
      case 'never_app': {
        const w = hit?.window;
        if (w) return notDone('COVERED', w.bundleId ? covered(w.name ?? w.bundleId, app.ref.name) : SYSTEM_ON_TOP);
        return e.code === 'never_app' ? { code: 'HELPER_REFUSED_NEVER', text: HELPER_REFUSED_NEVER, isError: true }
          : notDone('COVERED', covered('another window', app.ref.name));
      }
      case 'stopped':
      case 'timeout':
        return notDone('ACTION_CUT_SHORT', ACTION_CUT_SHORT);
      case 'not_authorized':
        void this.refreshStatus();
        return { code: 'HELPER_REFUSED_INPUT', text: HELPER_REFUSED_INPUT, isError: true };
      case 'restarted':
      case 'unavailable':
        return { code: 'HELPER_RESTARTED', text: HELPER_RESTARTED, isError: true };
      // Main and the helper disagree on the wire (e.g. more windows than it takes, before main capped them: the review's finding 25).
      case 'bad_request': return { code: 'HELPER_BAD_REQUEST', text: HELPER_BAD_REQUEST, isError: true };
      default:
        return undefined;
    }
  }

  // ============================================================================================ grants, use, stop

  private rec(ctx: Pick<ComputerCallContext, 'conversationId' | 'accountId' | 'accountAlias' | 'sessionTitle'>): SessionRec {
    let rec = this.sessions.get(ctx.conversationId);
    if (!rec) {
      rec = {
        conversationId: ctx.conversationId, accountId: ctx.accountId, accountAlias: ctx.accountAlias, sessionTitle: ctx.sessionTitle,
        grants: new Map(), phase: 'idle', actions: 0, refused: [], inflight: new Set(), targetOf: new WeakMap(), lookingAt: new WeakMap(), shots: 0, shotTimes: [], inputTimes: [],
        lastActiveAt: this.now(),
        used: new Map(), usedActions: 0, enclosing: new Map(),
      };
      this.sessions.set(ctx.conversationId, rec);
    }
    rec.accountId = ctx.accountId;
    rec.accountAlias = ctx.accountAlias;
    rec.sessionTitle = ctx.sessionTitle;
    return rec;
  }

  private recordGrant(ctx: ComputerCallContext, rec: SessionRec, app: TargetApp, level: ComputerLevel, by: ComputerGrant['by']): void {
    const capped = levelAtLeast(MAX_LEVEL, level) ? level : MAX_LEVEL;
    const g: ComputerGrant = { app: { ...app.ref }, level: capped, by, at: this.now() };
    rec.grants.set(appKey(app.ref), g);
    rec.enclosing.set(appKey(app.ref), [...(app.enclosing ?? [])]);
    rec.refused = rec.refused.filter((x) => x.app.bundleId !== app.ref.bundleId);
    const detail = by === 'bypass' ? 'auto-granted (bypass mode)' : by === 'rule' ? "by the user's rule" : by === 'phone' ? 'from the phone' : 'by the user';
    this.audit(ctx, { tool: 'request_access', app: app.ref, level: capped, outcome: 'granted', detail, ...this.warn(app) });
    this.emitSession(rec);
    this.refreshOverlay();
  }

  /** Asked for and given clicking while the helper has no Accessibility yet: the model is told before its first click is refused. */
  private accessibilityNote(asked: ComputerLevel, given: ComputerLevel): string {
    return levelAtLeast(asked, 'click') && levelAtLeast(given, 'click') && this.tcc?.accessibility !== 'granted' ? ` ${ACCESSIBILITY_PENDING_NOTE}` : '';
  }

  private warn(app: TargetApp): { warning?: 'finance' } {
    return appPolicy(app.ref.bundleId, app.category, new Set()).warning === 'finance' ? { warning: 'finance' } : {};
  }

  /** A call did something: the action line, the count, and (for looking) the viewing phase and the overlay. */
  private touched(_ctx: ComputerCallContext, rec: SessionRec, tool: ComputerToolName, input: Record<string, unknown>, looking = false): void {
    rec.action = computerActionLabel(tool, input);
    rec.actions += 1;
    rec.usedActions += 1;
    rec.lastActiveAt = this.now();
    if (looking && rec.phase === 'idle') {
      rec.phase = 'viewing';
      rec.since ??= this.now();
    }
    this.armViewIdle(rec);
    this.emitSession(rec);
    if (looking) this.refreshOverlay();
  }

  /**
   * The view's own idle end: 60 s after the session's last call (armed when a call starts and again when it ends) with none in flight,
   * a session that only looked is idle again. The lock's holder is not: its use ends when the lock lets go (lockReleased) — the re-review
   * of the review's fixes: the lock's 60 s start again when a call ends, and this timer, armed when it began, ran out first, leaving the
   * holder idle with the lock (the overlay said viewing, the activity entry was written mid-turn, and its next click went so).
   */
  private armViewIdle(rec: SessionRec): void {
    if (rec.viewTimer) clearTimeout(rec.viewTimer);
    rec.viewTimer = setTimeout(() => {
      rec.viewTimer = undefined;
      if (rec.inflight.size > 0) return this.armViewIdle(rec);
      if (this.lock.holder()?.conversationId === rec.conversationId) return this.armViewIdle(rec);
      if (rec.phase !== 'idle') {
        this.endUse(rec);
        this.emitSession(rec);
        this.refreshOverlay();
      }
    }, this.o.viewIdleMs ?? 60_000);
    rec.viewTimer.unref?.();
  }

  /** The session stops using the Mac for now (turn end, idle, Stop): back to idle, the activity entry, grants kept. */
  private endUse(rec: SessionRec): void {
    if (rec.viewTimer) clearTimeout(rec.viewTimer);
    rec.viewTimer = undefined;
    const wasUsing = rec.phase !== 'idle';
    rec.phase = 'idle';
    rec.action = undefined;
    rec.since = undefined;
    rec.held = undefined;
    rec.pausedFront = undefined;
    if (wasUsing && rec.usedActions > 0) {
      const apps = [...rec.used.values()].map((u) => `${u.name} (${u.level})`).join(', ');
      this.o.activity?.({
        conversationId: rec.conversationId, accountId: rec.accountId,
        text: `Claude used your Mac in ${rec.sessionTitle}${apps ? ` · ${apps}` : ''} · ${rec.usedActions} ${rec.usedActions === 1 ? 'action' : 'actions'}`,
      });
    }
    rec.used.clear();
    rec.usedActions = 0;
  }

  /**
   * Drops the grants that no longer stand (guard.ts grantStands): bypass mode's when the session is not in it (skipped when `mode` is
   * unknown), a rule's when the rule for that app no longer allows as much. Each is audited, and the session's calls acting on that app
   * are aborted (abortActingOn: a held click, a menu choice on its way); with no grant left the session lets go of the lock too. The
   * session and the overlay are updated.
   */
  private pruneGrants(rec: SessionRec, mode: PermissionMode | undefined): void {
    let changed = false;
    for (const [key, g] of rec.grants) {
      if (g.by === 'bypass' && mode === undefined) continue;
      const rule = g.by === 'rule' ? this.o.rules?.get(g.app) : undefined;
      if (grantStands(g, { mode: mode ?? 'bypassPermissions', ...(rule ? { rule } : {}), app: { ref: g.app, category: null, signed: g.app.signed !== false } })) continue;
      rec.grants.delete(key);
      changed = true;
      const why = g.by === 'bypass' ? 'the session left bypass mode' : "the user's rule changed";
      this.o.audit?.append({ conversationId: rec.conversationId, accountId: rec.accountId, app: g.app, level: g.level, outcome: 'stopped', detail: `access taken back: ${why}` });
      this.abortActingOn(rec, (a) => appKey(a) === key, g.app.name);
    }
    if (!changed) return;
    this.lettingGo(rec);
  }

  /**
   * After grants were taken back: with none left the session stops using the Mac and lets go of the lock; with only `see` left it can
   * look but no longer act, so it lets go of the lock (lockReleased ends its use; a look after makes it viewing — the re-review: it kept
   * the Mac, reading Controlling, for as long as it kept looking); then it is redrawn.
   */
  private lettingGo(rec: SessionRec): void {
    if (!rec.grants.size) {
      this.lock.release(rec.conversationId);
      this.endUse(rec);
    } else if (![...rec.grants.values()].some((g) => levelAtLeast(g.level, 'click'))) {
      this.lock.release(rec.conversationId);
    }
    this.emitSession(rec);
    this.refreshOverlay();
  }

  private revokeAll(rec: SessionRec, why: string): void {
    if (!rec.grants.size) return;
    for (const g of rec.grants.values()) {
      this.o.audit?.append({ conversationId: rec.conversationId, accountId: rec.accountId, app: g.app, level: g.level, outcome: 'stopped', detail: `access taken back: ${why}` });
    }
    rec.grants.clear();
  }

  private abortCalls(rec: SessionRec, why: AbortWhy): void {
    for (const c of rec.inflight) if (!c.signal.aborted) c.abort(why);
  }

  /**
   * Taking an app back (revokeApp, a rule, a never entry, leaving bypass mode) aborts the session's calls acting on it — an action held
   * for the owner ends at once, and one the helper already has is cut short (`act`) — and the ones showing it (a screenshot or
   * list_windows of it, alone or with other apps: no picture or title of it comes after), and answers them ACCESS_TAKEN_BACK. Its other
   * calls (a card, a look at other apps only) go on.
   */
  private abortActingOn(rec: SessionRec, gone: (app: AppRef) => boolean, name: string): void {
    for (const c of rec.inflight) {
      if (c.signal.aborted) continue;
      const target = rec.targetOf.get(c.signal);
      if ((target && gone(target)) || (rec.lookingAt.get(c.signal) ?? []).some(gone)) c.abort({ by: 'revoke', app: name } satisfies AbortWhy);
    }
  }

  /** A looking call's apps (lookingAt), added to what it already shows. */
  private looksAt(rec: SessionRec, signal: AbortSignal, apps: readonly AppRef[]): void {
    const had = rec.lookingAt.get(signal) ?? [];
    const keys = new Set(had.map(appKey));
    rec.lookingAt.set(signal, [...had, ...apps.filter((a) => !keys.has(appKey(a))).map((a) => ({ ...a }))]);
  }

  /**
   * An aborted call's answer, by why it was aborted (its signal's reason): a Stop → STOPPED; access to its app taken back →
   * ACCESS_TAKEN_BACK; the session switched to plan mode → PLAN_MODE; a release or the CLI's cancellation → CANCELLED. An action the helper already had says what the helper did instead
   * (`action`, after a Stop too it is STOPPED): done in full → DONE_BEFORE_CANCEL, cut short between two events → ACTION_CUT_SHORT.
   */
  private abortedResult(signal: AbortSignal, action?: 'done' | 'cut', said?: string): McpToolResult {
    const why = abortWhy(signal.reason);
    if (why && why.by !== 'release' && why.by !== 'revoke' && why.by !== 'plan') {
      return text(stopped(why.by.startsWith('phone:') ? 'their phone' : STOP_WORDS[why.by] ?? 'the Stop button'), true);
    }
    if (action === 'done') return text(DONE_BEFORE_CANCEL);
    if (action === 'cut') return text(said ?? ACTION_CUT_SHORT);
    if (why?.by === 'revoke') return text(accessTakenBack(why.app), true);
    if (why?.by === 'plan') return text(PLAN_MODE, true);
    return text(CANCELLED, true);
  }

  private lockReleased(conversationId: string): void {
    const rec = this.sessions.get(conversationId);
    // The holder let go (its turn ended, 60 s with no computer call, Stop, exit): it no longer controls the Mac — even with a call still
    // in flight, which then answers as it can (an action held for the owner finds the lock gone: LOCK_LOST). A session never reads
    // Controlling without the lock (the review: its chip did while another session clicked).
    if (rec && (rec.phase === 'controlling' || rec.phase === 'paused')) this.endUse(rec);
    if (rec) this.emitSession(rec);
    this.emitState();
    this.refreshOverlay();
  }

  /**
   * Stop (Esc Esc, the Stop bar, the chip, the menu-bar item, Settings, a phone): the session's calls answer STOPPED, its grants are
   * taken back (standing rules stay), a waiting card goes, the lock and the overlay go, and it is audited — all at once, before anything
   * is awaited; then the helper lets go of everything, a running turn is interrupted (the queue is held: nothing queued starts a new turn,
   * `interrupt`) and the session's background agents and workflows are stopped (`stopBackground`). A call still waiting on the helper
   * wakes up aborted (`ask`): it records no grant, asks for no picture and redraws no overlay after this (security review). Without an
   * id: every session using the computer or holding any of it — viewing, a call in flight, the lock, or a grant (a session that was
   * allowed an app and has not looked yet is about to) — and all of them are taken back in that first pass, before any one of them is
   * interrupted, so one hung CLI cannot leave another session looking after a Stop (security review F2). The helper's `stop` and the
   * interrupts then go out together and are waited for at most STOP_SETTLE_MS: none of them holds up another, or the caller.
   */
  async stop(conversationId: string | undefined, by: StopBy): Promise<void> {
    const targets = conversationId !== undefined
      ? [this.sessions.get(conversationId)].filter((r): r is SessionRec => !!r)
      : [...this.sessions.values()].filter((r) => r.phase !== 'idle' || r.inflight.size > 0 || r.grants.size > 0
        || this.lock.holder()?.conversationId === r.conversationId);
    // The helper's `stop` is helper-wide: it cuts short WHATEVER action it has and ends its watches. A Stop for one session sends it only
    // when that session has an action at the helper or holds the lock (then no other session's can be there: one writer) — another
    // session's click or drag is never cut short by it, and a session still clicking keeps its owner watch and outlines (the review's
    // finding 11). A viewer has nothing at the helper that main does not take back itself. Read before the aborts and releases below.
    const holder = this.lock.holder()?.conversationId;
    const cutHelper = conversationId === undefined
      || targets.some((r) => this.acting.has(r.conversationId) || r.conversationId === holder);
    for (const rec of targets) {
      this.abortCalls(rec, { by });
      this.o.audit?.append({ conversationId: rec.conversationId, accountId: rec.accountId, outcome: 'stopped', detail: `stopped by ${by}` });
      this.revokeAll(rec, `stopped by ${by}`);
      this.endUse(rec);
      this.lock.release(rec.conversationId);
      this.emitSession(rec);
    }
    if (conversationId !== undefined && !targets.length) this.lock.release(conversationId);
    this.refreshOverlay();
    // Everything above already happened. A slow, hung or throwing helper or CLI holds up neither the others nor the Stop's caller.
    const settle = (work: () => Promise<unknown> | undefined): Promise<unknown> => Promise.resolve().then(work);
    // The helper's `stop` also ends its window and owner watches: cutShort asks for them again for a session still using the Mac (a
    // Stop for one session left another one clicking without its owner watch — its own clicks then read as the owner's — and outlines).
    // A stopped session's action at the helper is cut short by its own call too (`act`, on the abort above); this is the Stop's own.
    const pending = Promise.allSettled([
      settle(() => (cutHelper ? this.cutShort() : undefined)),
      ...targets.map((rec) => settle(() => this.o.interrupt?.(rec.conversationId))),
      ...targets.map((rec) => settle(() => this.o.stopBackground?.(rec.conversationId))),
    ]);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([pending, new Promise<void>((resolve) => { timer = setTimeout(resolve, this.o.stopSettleMs ?? STOP_SETTLE_MS); })]);
    clearTimeout(timer);
  }

  /**
   * The chip popover's ✕ or a phone: one app taken back from the session. Taking access away is always safe, and it is at once: the
   * session's calls acting on that app are aborted (a click held for the owner never goes; one the helper already has is cut short), and
   * with no grant left the session lets go of the lock.
   */
  revokeApp(conversationId: string, bundleId: string): void {
    const rec = this.sessions.get(conversationId);
    if (!rec || typeof bundleId !== 'string') return;
    for (const [key, g] of rec.grants) {
      if (lower(g.app.bundleId) !== lower(bundleId)) continue;
      rec.grants.delete(key);
      this.o.audit?.append({ conversationId, accountId: rec.accountId, app: g.app, level: g.level, outcome: 'stopped', detail: 'access taken back by the user' });
    }
    const name = [...rec.inflight].flatMap((c) => [rec.targetOf.get(c.signal), ...(rec.lookingAt.get(c.signal) ?? [])])
      .find((a) => a && lower(a.bundleId) === lower(bundleId))?.name ?? bundleId;
    this.abortActingOn(rec, (a) => lower(a.bundleId) === lower(bundleId), name);
    this.lettingGo(rec);
  }

  // ============================================================================================ the overlay and the Stop key

  private subject(): SessionRec | undefined {
    const holder = this.lock.holder()?.conversationId;
    if (holder && this.sessions.get(holder)) return this.sessions.get(holder);
    return [...this.sessions.values()].filter((r) => r.phase !== 'idle').sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0];
  }

  private chips(rec: SessionRec, level: ComputerLevel): OverlayAppChip[] {
    return [...rec.grants.values()].filter((g) => g.level === level).map((g) => {
      const icon = this.iconCache.get(lower(g.app.bundleId));
      if (!icon) void this.icon(g.app.bundleId).then((i) => i && this.refreshOverlay());
      return { bundleId: g.app.bundleId, name: g.app.name, ...(icon ? { icon } : {}) };
    });
  }

  private refreshOverlay(targetDisplayId?: number): void {
    if (this.disposed) return;
    const rec = this.subject();
    if (!rec) {
      this.overlay?.update(OFF_INPUT);
      this.setEscArmed(false);
      this.setWatch(undefined);
      return;
    }
    const levels = new Map([...rec.grants.values()].map((g) => [lower(g.app.bundleId), g]));
    const input: OverlayInput = {
      phase: this.clientState && this.clientState.phase === 'starting' ? 'reconnecting' : rec.phase === 'idle' ? 'viewing' : rec.phase,
      conversationId: rec.conversationId,
      sessionTitle: rec.sessionTitle,
      accountAlias: rec.accountAlias,
      ...(rec.action ? { action: rec.action } : {}),
      ...(rec.phase === 'paused' && rec.pausedFront ? { pausedFront: rec.pausedFront } : {}),
      ...(rec.phase === 'paused' && rec.held ? { held: { at: { ...rec.held.at }, label: rec.held.label } } : {}),
      scope: { click: this.chips(rec, 'click'), type: this.chips(rec, 'type'), see: this.chips(rec, 'see') },
      windows: this.outline.flatMap((w) => {
        const g = levels.get(lower(w.bundleId));
        return g ? [{ frame: w.frame, level: g.level, app: g.app.name }] : [];
      }),
      esc: this.escAvailable,
      ...(targetDisplayId ?? rec.lastShot?.displayId ? { targetDisplayId: targetDisplayId ?? rec.lastShot!.displayId } : {}),
    };
    this.overlay?.update(input);
    this.setEscArmed(true);
    this.setWatch(rec);
  }

  /**
   * The outlines follow the subject's granted apps' windows (the helper's `windows` events, at most 10 a second, on change only). While
   * the subject holds the lock (it clicks), the watch also asks for the owner's activity (`owner: true`): that is what makes the helper
   * time the owner's mouse with its listen-only tap, which ignores the helper's own tagged events (hold.ts reads `activity`).
   */
  private setWatch(rec: SessionRec | undefined): void {
    if (!this.overlay || !this.helperReady()) return;
    const grants = rec ? [...rec.grants.values()].sort((a, b) => appKey(a.app).localeCompare(appKey(b.app))) : [];
    const owner = !!rec && grants.length > 0 && this.lock.holder()?.conversationId === rec.conversationId;
    const key = grants.map((g) => appKey(g.app)).join('\n') + (owner ? '\nowner' : '');
    if (key === (this.watching ?? '')) return;
    this.watching = key || undefined;
    if (!grants.length) {
      this.outline = [];
      void this.client!.request('unwatch', {}).catch(() => undefined);
      return;
    }
    void this.client!.request('watch', { apps: grants.map((g) => identityOf(g.app)), maxHz: 10, owner }).catch(() => undefined);
  }

  /**
   * The helper's Esc watch is on exactly while the overlay shows (owner decision 4: two Esc stop; one Esc still reaches the app). Only
   * the running helper's answer counts: one from a helper that has gone since — quit for a relaunch, crashed — says nothing of the
   * watch now (the review of §9.47: the old helper's late `available` showed "esc esc" on the Stop pill while no helper watched Esc).
   */
  private setEscArmed(on: boolean): void {
    if (on === this.escArmed || !this.helperReady()) return;
    this.escArmed = on;
    this.esc.reset();
    const epoch = this.helperEpoch;
    void this.client!.request('keyWatch', { escape: on }).then((r) => {
      if (epoch !== this.helperEpoch) return;
      const available = on && r.available === true;
      if (available !== this.escAvailable) {
        this.escAvailable = available;
        if (on) this.refreshOverlay();
      }
    }, () => {
      if (epoch === this.helperEpoch) this.escAvailable = false;
    });
    if (!on) this.escAvailable = false;
  }

  /** An overlay page's request (the Stop bar, the pointer), from a webContents index.ts checked is one of ours. */
  overlayRequest(contentsId: number, req: unknown): void {
    this.overlay?.request(contentsId, req);
  }

  /** Whether a webContents is one of the overlay windows. */
  ownsOverlay(contentsId: number): boolean {
    return this.overlay?.owns(contentsId) ?? false;
  }

  /** The tray's "Stop Claude". */
  stopFromTray(): Promise<void> {
    return this.stop(undefined, 'tray');
  }

  // ============================================================================================ IPC: setup, Settings

  /**
   * The owner's own click only (setup's Screen Recording card; "Grant Accessibility to the helper" in the card, Settings or setup): the
   * helper raises the macOS prompt — which names the helper, never MuxCode — and opens the pane; main then follows its status. Nothing
   * else ever asks for a permission, and no phone reaches this (REMOTE policy `never`). Accessibility is asked only of a helper that clicks.
   */
  async requestPermission(kind: 'screenRecording' | 'accessibility'): Promise<ComputerState> {
    if (kind !== 'screenRecording' && kind !== 'accessibility') throw new Error('Unknown permission');
    if (!this.helperReady()) await this.startHelper();
    if (!this.helperReady()) throw new Error(this.getState().helper.error ?? HELPER_UNAVAILABLE);
    if (kind === 'accessibility' && !this.helperClicks()) throw new Error(HELPER_CANT_CLICK);
    await this.client!.request('requestPermission', { kind });
    this.o.audit?.append({
      outcome: 'done',
      detail: kind === 'accessibility' ? 'asked macOS to let the helper use Accessibility (the owner’s click)' : 'asked macOS to let the helper record the screen (the owner’s click)',
    });
    this.pollTcc();
    return this.refreshStatus();
  }

  /**
   * Every second for a while after a permission request: the setup page follows the grant without asking again. A helper coming back
   * (the relaunch a grant brings, a crash) skips a tick; one that is off or failed ends the poll (the re-review: the grant's own relaunch
   * ended it, and a later grant went unread).
   */
  private pollTcc(): void {
    this.tccPollUntil = this.now() + TCC_POLL_FOR_MS;
    if (this.tccPoll) return;
    this.tccPoll = setInterval(() => {
      const phase = this.client?.state().phase;
      if (this.now() > this.tccPollUntil || (phase !== 'ready' && phase !== 'starting')) {
        clearInterval(this.tccPoll);
        this.tccPoll = undefined;
        return;
      }
      if (phase === 'ready') void this.refreshStatus();
    }, TCC_POLL_MS);
    this.tccPoll.unref?.();
  }

  /** Setup step 3: exactly what Claude would see of one app — a PNG on a clear background, never stored anywhere. */
  async testCapture(bundleIdArg: string): Promise<ComputerTestCapture> {
    if (!(await this.ensureHelperForSetup())) throw new Error(this.getState().helper.error ?? HELPER_UNAVAILABLE);
    if (this.tcc?.screenRecording !== 'granted') await this.refreshStatus();
    if (this.tcc?.screenRecording !== 'granted') throw new Error(NO_SCREEN_RECORDING);
    const apps = await this.runningApps();
    const ownerNever = this.o.rules?.ownerNever() ?? new Set<string>();
    const wanted = typeof bundleIdArg === 'string' ? bundleIdArg.trim() : '';
    const policyOf = (a: HelperApp) => appPolicy(a.bundleId, a.category, ownerNever, enclosingOf(a));
    const app = wanted
      ? apps.find((a) => lower(a.bundleId) === lower(wanted))
      : apps.find((a) => a.bundleId === 'com.apple.Notes') ?? apps.find((a) => !policyOf(a).never && !policyOf(a).ceiling);
    if (!app) throw new Error(appNotRunning(wanted || 'an app'));
    const policy = policyOf(app);
    if (policy.never) throw new Error(appNever(app.name, policy.never));
    const ref = refOf(app);
    const scope = [identityOf(ref)];
    const windows = (await this.client!.request('windows', { apps: scope, titles: false })).filter((w) => w.onScreen);
    if (!windows.length) throw new Error(noWindow(app.name));
    const displayId = windows[0]!.displayId;
    const displays = await this.client!.request('displays', {});
    const display = displays.find((d) => d.id === displayId);
    const shot = await this.client!.request('screenshot', {
      apps: scope, displayId, crop: 'apps', maxEdge: SHOT_MAX_EDGE, format: 'png', background: 'clear',
    });
    this.o.audit?.append({ app: { bundleId: app.bundleId, teamId: app.teamId, name: app.name }, outcome: 'screenshot', detail: 'setup test screenshot', sha256: shot.sha256 });
    return {
      dataUrl: `data:${shot.mediaType};base64,${shot.data}`, width: shot.width, height: shot.height,
      app: ref,
      display: { w: display?.frame.w ?? 0, h: display?.frame.h ?? 0 },
    };
  }

  private async ensureHelperForSetup(): Promise<boolean> {
    if (this.helperReady()) return true;
    if (this.offForThisRun) return false;
    await this.startHelper();
    return this.helperReady();
  }

  /** The running apps (and the apps with a rule), each with its policy and rule. */
  async apps(): Promise<ComputerApp[]> {
    const ownerNever = this.o.rules?.ownerNever() ?? new Set<string>();
    const rules = this.o.rules?.list() ?? [];
    const out = new Map<string, ComputerApp>();
    // Opening Settings before setup launches nothing: only a set-up (or switched-on) computer control starts the helper for the list.
    const start = (this.o.setupDone?.() ?? false) || (this.o.enabled?.() ?? false);
    if (start ? await this.ensureHelperForSetup() : this.helperReady()) {
      for (const a of await this.runningApps()) {
        const ref = refOf(a);
        if (out.has(appKey(ref))) continue;
        const rule = rules.find((r) => appKey(r.app) === appKey(ref));
        out.set(appKey(ref), { app: ref, running: true, active: a.active, policy: appPolicy(a.bundleId, a.category, ownerNever, enclosingOf(a)), ...(rule ? { rule } : {}) });
      }
    }
    for (const rule of rules) {
      if (out.has(appKey(rule.app))) continue;
      out.set(appKey(rule.app), { app: rule.app, running: false, active: false, policy: appPolicy(rule.app.bundleId, null, ownerNever), rule });
    }
    return [...out.values()].sort((a, b) => a.app.name.localeCompare(b.app.name));
  }

  async icons(bundleIds: unknown): Promise<Record<string, string>> {
    const ids = Array.isArray(bundleIds) ? bundleIds.filter((b): b is string => typeof b === 'string' && /^[A-Za-z0-9.-]{1,255}$/.test(b)).slice(0, 64) : [];
    const out: Record<string, string> = {};
    for (const id of ids) {
      const icon = await this.icon(id);
      if (icon) out[id] = icon;
    }
    return out;
  }

  private async icon(bundleId: string): Promise<string | undefined> {
    const cached = this.iconCache.get(lower(bundleId));
    if (cached) return cached;
    if (!this.helperReady()) return undefined;
    for (const px of [ICON_PX, 32]) {
      try {
        const r = await this.client!.request('icon', { bundleId, px });
        const url = `data:image/png;base64,${r.png}`;
        if (url.length <= ICON_MAX_BYTES * 1.4) {
          this.iconCache.set(lower(bundleId), url);
          return url;
        }
      } catch {
        return undefined;
      }
    }
    return undefined;
  }

  rules(): ComputerRule[] {
    return this.o.rules?.list() ?? [];
  }

  /**
   * A standing rule; a new `never` also takes the app back from every session at once, and a rule removed or lowered takes back what it
   * had granted in every session (pruneGrants).
   */
  setRule(app: unknown, rule: unknown): ComputerRule[] {
    if (!this.o.rules) throw new Error('Computer control rules are not available.');
    const list = this.o.rules.set(app, rule);
    const ownerNever = this.o.rules.ownerNever();
    for (const rec of this.sessions.values()) {
      this.pruneGrants(rec, undefined);
      let changed = false;
      for (const [key, g] of rec.grants) {
        // The app itself, or an app its bundle sits inside (a never entry for a password manager covers its menu bar extra).
        if (!appPolicy(g.app.bundleId, null, ownerNever, rec.enclosing.get(key)).never) continue;
        rec.grants.delete(key);
        changed = true;
        this.o.audit?.append({ conversationId: rec.conversationId, accountId: rec.accountId, app: g.app, outcome: 'stopped', detail: 'the user blocked the app' });
        this.abortActingOn(rec, (a) => appKey(a) === key, g.app.name);
      }
      if (changed) this.lettingGo(rec);
    }
    this.refreshOverlay();
    return list;
  }

  auditLog(limit?: number): ComputerAuditEntry[] {
    return this.o.audit?.read(typeof limit === 'number' ? limit : 50) ?? [];
  }

  revealAuditLog(): void {
    if (!this.o.audit) return;
    this.o.audit.append({ outcome: 'done', detail: 'the log was opened in Finder' });
    this.o.revealPath?.(this.o.audit.file);
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.stopWatch?.();
    this.stopWatch = undefined;
    if (this.tccPoll) clearInterval(this.tccPoll);
    this.tccPoll = undefined;
    this.cancelGrantRelaunchRetry();
    for (const rec of this.sessions.values()) {
      this.abortCalls(rec, { by: 'release' });
      if (rec.viewTimer) clearTimeout(rec.viewTimer);
    }
    this.lock.release();
    this.overlay?.dispose();
    if (this.helperReady()) await this.client!.request('stop', {}).catch(() => undefined);
    await this.client?.stop();
  }

  // ============================================================================================ internals

  private audit(ctx: ComputerCallContext, e: Omit<ComputerAuditEntry, 'ts' | 'conversationId' | 'accountId'>): void {
    this.o.audit?.append({ conversationId: ctx.conversationId, accountId: ctx.accountId, ...e });
  }

  private helperErrorText(e: unknown): string {
    if (e instanceof HelperRequestError) {
      if (e.code === 'restarted') return HELPER_RESTARTED;
      if (e.code === 'unavailable' || e.code === 'timeout' || e.code === 'stopped') return HELPER_UNAVAILABLE;
      if (e.code === 'never_app') return HELPER_REFUSED_NEVER;
      if (e.code === 'no_screen_recording') return NO_SCREEN_RECORDING;
      return e.message || HELPER_UNAVAILABLE;
    }
    return e instanceof Error ? e.message : String(e);
  }

  /**
   * The helper's permission state, from a status read (`withStatus`: postEvents came with it) or a `tcc` event — whichever sees a change
   * first. When Accessibility came or went: postEvents is read with it, and the Esc watch is asked for again (it needs Accessibility,
   * owner decision 4). Here, not in the event's handler: pollTcc and the check before a click read the grant too, often first, and the
   * event that followed found nothing changed — so the double Esc stayed off while Claude clicked (the review's finding 16).
   */
  private setTcc(next: { screenRecording: TccState; accessibility: TccState }, withStatus = false, relaunch = false): void {
    const before = this.tcc?.accessibility;
    this.tcc = next;
    if (next.accessibility !== 'granted') this.helperReadDenied = true;
    this.setUpOnceGranted();
    if (next.accessibility === before) return;
    if (!withStatus) void this.refreshPostEvents();
    // Not of a helper that asks to be relaunched for the grant, unless the gap leaves it running: it is about to be quit, and the new
    // helper's `ready` asks for the watch (the review of §9.47: the old one's answer showed the double Esc while no helper watched, and
    // it made a keyboard tap in a process whose listening reading was its launch's).
    if (this.escArmed && (!relaunch || this.grantRelaunchBar() === 'gap')) {
      this.escArmed = false;
      this.setEscArmed(true);
    }
  }

  /**
   * Setup is done the moment the helper holds Screen Recording (the owner, 2026-09-27; the test screenshot is optional, still offered):
   * recorded as `computerSetupDone` from the running, verified helper's own reading — whether or not the setup page is still open — and
   * audited. It turns nothing on: the master switch is still the owner's (setup's Finish, or Settings), and every guard still applies
   * (NOT_SET_UP before this, COMPUTER_OFF, NO_SCREEN_RECORDING on every screen tool). Remove the helper un-does it.
   */
  private setUpOnceGranted(): void {
    if (this.tcc?.screenRecording !== 'granted' || !this.helperReady() || !this.o.setSetup || this.recordingSetup) return;
    if (this.o.setupDone?.() ?? false) return;
    this.recordingSetup = true;
    this.o.audit?.append({ outcome: 'done', detail: 'set up: the helper holds Screen Recording' });
    void Promise.resolve(this.o.setSetup({ computerSetupDone: true }))
      .catch((e: unknown) => this.o.log?.(`[computer] could not record that setup is done: ${e instanceof Error ? e.message : String(e)}`))
      .finally(() => {
        this.recordingSetup = false;
      });
  }

  private ensureClient(target: HelperTarget): HelperClient {
    if (this.client) return this.client;
    const installer = this.installerFor(target);
    const options: HelperClientOptions = {
      target,
      appVersion: this.o.appVersion,
      childEnv: this.o.childEnv,
      // The installed copy is verified again right before every launch, and the listener pinned to its cdhash (helperInstall.ts).
      ...(installer ? { prepareLaunch: () => (this.installerFor(target) ?? installer).verifyForLaunch() } : {}),
      ...(this.o.timing ? { timing: this.o.timing } : {}),
      ...(this.o.log ? { log: this.o.log } : {}),
    };
    const client = this.o.client?.(options) ?? new HelperClient(options);
    client.on('state', (s: HelperClientState) => {
      const was = this.clientState?.phase;
      if ((s.phase === 'ready') !== (was === 'ready')) this.helperEpoch += 1;
      this.clientState = s;
      if (s.phase !== 'ready') {
        this.status = undefined;
        // The relaunch main asked for keeps the permission reading until the new helper's status replaces it (the re-review: setup's
        // Screen Recording card read Off, and Finish was disabled, for as long as the relaunch took — the moment the owner granted
        // Accessibility). The new process's own readings — postEvents, what it asks — come with that status.
        if (!(this.grantRelaunchRuns && s.phase === 'starting')) this.tcc = undefined;
        this.helperReadDenied = false;
        this.watching = undefined;
        this.escArmed = false;
        this.escAvailable = false;
      }
      this.watchInspectorWhileReady(target, s);
      this.emitState();
      // A new helper knows nothing of the overlays: their window numbers (click-through for it) and the Stop pill, sent again even
      // when they haven't changed (a relaunch, a crash).
      if (s.phase === 'ready' && was !== 'ready') this.overlay?.helperReconnected();
      // The helper came back under a session that was using it: outlines, the overlays' numbers and the Esc watch again. Off or failed
      // too: the overlay no longer reads "Reconnecting…", nor offers the double Esc no helper watches (the review of §9.47).
      if (s.phase !== was) this.refreshOverlay();
    });
    client.on('event', (e: { ev: string; d: Record<string, unknown> }) => this.helperEvent(e));
    this.client = client;
    this.clientState = client.state();
    return client;
  }

  private helperEvent(e: { ev: string; d: Record<string, unknown> }): void {
    switch (e.ev) {
      case 'tcc': {
        const tcc = (v: unknown): TccState => (v === 'granted' || v === 'denied' ? v : 'unknown');
        // Accessibility coming or going reads postEvents and asks for the Esc watch again (setTcc) — of the new helper, when this one
        // asks to be relaunched for it.
        this.setTcc({ screenRecording: tcc(e.d.screenRecording), accessibility: tcc(e.d.accessibility) }, false, e.d.relaunch === true);
        this.emitState();
        // Granted after the helper started: a new helper takes it (relaunchForGrant; TF 5.17, 2026-09-29).
        if (e.d.relaunch === true) void this.relaunchForGrant();
        return;
      }
      case 'escape':
        if (this.escArmed) this.esc.press();
        return;
      case 'windows': {
        const list = Array.isArray(e.d.windows) ? (e.d.windows as HelperWindow[]) : [];
        this.outline = list.filter((w) => w && w.onScreen && w.frame && typeof w.bundleId === 'string')
          .map((w) => ({ frame: w.frame, bundleId: w.bundleId! }));
        this.refreshOverlay();
        return;
      }
      case 'overlayCheck':
        if (e.d.ok === false && !this.overlayWarned) {
          this.overlayWarned = true;
          this.o.notice?.("The computer control border isn't hidden from screen recordings on this Mac. It still shows you what Claude is doing.");
        }
        return;
      default:
    }
  }

  /** Release helpers only (inspectorWatch.ts): an inspector opened in this running process turns control off for the run. */
  private watchInspectorWhileReady(target: HelperTarget, s: HelperClientState): void {
    const release = target.kind === 'app' && target.build === 'release';
    if (!release || s.phase !== 'ready') {
      this.stopWatch?.();
      this.stopWatch = undefined;
      return;
    }
    if (this.stopWatch) return;
    this.stopWatch = watchInspector({
      ...(this.o.inspectorUrl ? { url: this.o.inspectorUrl } : {}),
      onOpened: () => {
        this.offForThisRun = INSPECTOR_OPENED_NOTICE;
        this.o.notice?.(INSPECTOR_OPENED_NOTICE);
        void this.stop(undefined, 'settings');
        void this.client?.stop();
        this.emitState();
      },
    });
  }

  private emitSession(rec: SessionRec): void {
    this.emit('session', { conversationId: rec.conversationId, state: this.sessionState(rec.conversationId) });
  }

  private emitState(): void {
    this.emit('state', this.getState());
  }
}
