// Computer control's service in main (docs/ARCHITECTURE.md §5.21): the ONLY policy engine. It owns the helper (HelperClient) and its
// installation in ~/Applications (helperInstall.ts: setup installs it, an update replaces a stale copy, Settings removes it), the
// per-session grants, the standing rules, the audit log, the one-session lock, the Stop key and the overlay, and it is the
// `SessionComputerHost` SessionManager declares the in-process `muxcode-computer` MCP server with. No electron import: the Electron
// pieces (systemPreferences, the overlay windows, the tray) come in as functions and bindings.
//
// Phase B is view only: list_apps, list_windows, request_access, screenshot, wait. Every call runs the guard (guard.ts) first, and
// every decision and action is audited. The helper enforces the never list a second time from its sealed policy (TF 5.17).

import { EventEmitter } from 'node:events';
import { readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import {
  appKey, appPolicy, appSignerLabel, levelAtLeast,
  type AppPolicy, type AppRef, type ComputerAccessRequest, type ComputerApp, type ComputerAuditEntry, type ComputerGrant, type ComputerLevel,
  type ComputerPhase, type ComputerRule, type ComputerSessionState, type ComputerState, type ComputerTestCapture, type ComputerToolName,
  type FuseState, type HelperPhase, type NeverReason, type OverlayAppChip, type TccState, computerActionLabel,
} from '@shared/computer';
import type { Conversation, PermissionMode } from '@shared/models';
import type { McpContent, McpTool, McpToolResult } from '../browser/mcpServer';
import type { ComputerAccessAnswer, ComputerCallContext, SessionComputerHost } from '../sessions/SessionManager';
import type { ComputerAudit } from './audit';
import { COMPUTER_INSTRUCTIONS, computerToolList, isOfferedTool, parseArgs, type ParsedArgs } from './computerTools';
import { combineFuses } from './fuses';
import {
  MAX_LEVEL, checkCall, decideAccess, decideUse, grantStands, type FeatureFacts, type GuardRefusal, type TargetApp,
} from './guard';
import { HelperClient, HelperRequestError, type HelperClientOptions, type HelperClientState, type HelperTarget, type HelperTiming } from './HelperClient';
import { HelperInstaller, InstallError, installMessages, tildePath, type HelperInstallPlan, type InstallCheck, type InstallerDeps } from './helperInstall';
import { HELPER_APP_NAME, HELPER_BUNDLE_ID, type HelperSelection } from './helperPaths';
import { INSPECTOR_OPENED_NOTICE, watchInspector } from './inspectorWatch';
import { ComputerLock } from './lock';
import {
  CANCELLED, COMPUTER_UNKNOWN_TOOL_MESSAGE, FINANCE_WARNING, HELPER_REFUSED_NEVER, HELPER_RESTARTED, HELPER_UNAVAILABLE, NEVER_REASON_TEXT,
  NOTHING_ALLOWED, NO_SCREEN_RECORDING, SCREENSHOT_RATE, alreadyAllowed, appAmbiguous, appNever, appNotRunning, appSignersDiffer, denied,
  granted, noAnswer, noWindow, noWindowOnDisplay, screenshotCaption, stopped, unknownDisplay, unsignedNotRunning,
} from './messages';
import { OFF_INPUT, OverlayManager, type ComputerUiBindings, type OverlayInput } from './overlay';
import type { ComputerRules } from './rules';
import { DoubleEsc } from './stopKey';
import {
  VIEW_FEATURES, type HelperAppIdentity, type HelperMethod, type HelperStatus, type HelperWindow, type ParamsOf, type Rect, type ResultOf,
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
export const SHOT_MAX_BYTES = 400_000;
export const ICON_PX = 64;
export const ICON_MAX_BYTES = 16 * 1024;
/** After a permission request, main re-reads the helper's status every second for this long (the setup page follows it). */
export const TCC_POLL_MS = 1_000;
export const TCC_POLL_FOR_MS = 120_000;
/** getState over IPC re-reads the install at most this often (a codesign check; the Settings page asks on every event). */
export const INSTALL_CHECK_EVERY_MS = 2_000;
export const NOTHING_TO_REMOVE_MESSAGE = 'This MuxCode runs its computer helper in place (a dev or test build), so there is nothing to remove.';
/** Remove's notice when tccutil failed: the helper's permissions are still in System Settings, and only the owner can take them off. */
export const PERMISSIONS_NOT_CLEARED_MESSAGE =
  "MuxCode couldn't clear the permissions macOS gave MuxCode Computer Helper. In System Settings › Privacy & Security, select it under Screen & System Audio Recording (and under Accessibility or Input Monitoring, if you gave it those), then click −.";

export type StopBy = 'esc' | 'bar' | 'chip' | 'tray' | 'settings' | `phone:${string}`;

export const WARNING_SENTENCE: Readonly<Record<NonNullable<AppPolicy['warning']>, string>> = {
  finance: FINANCE_WARNING,
  files: 'Can read or write any file.',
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
  /** Stop interrupts the session's turn (SessionManager.interrupt); the queue stays. */
  interrupt?: (conversationId: string) => Promise<void>;
  /** One activity entry when a session stops using the Mac. */
  activity?: (entry: { conversationId: string; accountId: string; text: string }) => void;
  revealPath?: (p: string) => void;
  now?: () => number;
  askTimeoutMs?: number;
  viewIdleMs?: number;
  /** STOP_SETTLE_MS; tests shorten it. */
  stopSettleMs?: number;
  /** Test seams. */
  client?: (o: HelperClientOptions) => HelperClient;
  timing?: Partial<HelperTiming>;
  log?: (line: string) => void;
}

interface LastShot {
  displayId: number; origin: { x: number; y: number }; scale: number; width: number; height: number;
  bundleIds: string[]; windows: { id: number; bundleId: string; frame: Rect }[]; at: number;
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
  /** Why the in-flight calls were aborted: a Stop (they answer STOPPED) or a release (CANCELLED). */
  abortedBy?: StopBy | 'release';
  lastShot?: LastShot;
  shots: number;
  shotTimes: number[];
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
 * Thrown inside a tool call once its signal is aborted (a Stop, a release, the CLI's cancellation): nothing after an await runs on, so
 * no grant is recorded, no helper request goes out and the overlay is not redrawn after a Stop took everything back (security review).
 * `call` answers it with STOPPED or CANCELLED.
 */
class CallAborted extends Error {
  constructor() {
    super('The call was stopped.');
    this.name = 'CallAborted';
  }
}

const text = (t: string, isError = false): McpToolResult => ({ content: [{ type: 'text', text: t }], ...(isError ? { isError: true } : {}) });
const refusal = (r: GuardRefusal): McpToolResult => text(r.text, r.isError);
const lower = (s: string) => s.toLowerCase();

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

  constructor(o: ComputerServiceOptions) {
    super();
    this.o = o;
    this.version = o.appVersion;
    this.lock = new ComputerLock((id) => this.lockReleased(id));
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

  /** Re-reads the helper's status (permission state, fuses, refused peers). */
  async refreshStatus(): Promise<ComputerState> {
    if (this.client?.state().phase === 'ready') {
      try {
        this.status = await this.client.request('status', {});
        this.setTcc({ screenRecording: this.status.screenRecording, accessibility: this.status.accessibility });
      } catch (e) {
        this.o.log?.(`[computer] status failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      this.emitState();
    }
    return this.getState();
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
    try {
      const parsed = parseArgs(tool, args);
      if ('error' in parsed) return text(parsed.error, true);
      const result = await this.run(ctx, rec, parsed, controller.signal);
      if (controller.signal.aborted) return this.abortedResult(rec);
      return result;
    } catch (e) {
      if (controller.signal.aborted) return this.abortedResult(rec);
      return text(this.helperErrorText(e), true);
    } finally {
      ctx.signal.removeEventListener('abort', onAbort);
      rec.inflight.delete(controller);
      if (rec.inflight.size === 0) rec.abortedBy = undefined;
    }
  }

  async release(conversationId: string, why: 'stop' | 'exit' | 'archive' | 'off' | 'turnEnd'): Promise<void> {
    const rec = this.sessions.get(conversationId);
    if (why === 'turnEnd') {
      this.turnEnded(conversationId);
      return;
    }
    if (rec) {
      this.abortCalls(rec, 'release');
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
    if (rec) this.pruneGrants(rec, mode);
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
    // What bypass mode or a rule gave and no longer would goes before anything reads the grants (seeable() included).
    this.pruneGrants(rec, ctx.permissionMode);
    // Step 1–3 (guard.ts): the helper is started here on first use, when computer control is on and set up.
    if ((this.o.enabled?.() ?? false) && (this.o.setupDone?.() ?? false)) await this.ensureHelper();
    if (signal.aborted) throw new CallAborted();
    const facts: FeatureFacts = {
      enabled: this.o.enabled?.() ?? false,
      setupDone: this.o.setupDone?.() ?? false,
      helperReady: this.helperReady(),
      helperCurrent: this.helperCurrent(),
      screenRecording: this.tcc?.screenRecording ?? 'unknown',
      mode: ctx.permissionMode,
      conversationId: ctx.conversationId,
      ...(this.lock.holder() ? { lockHolder: this.lock.holder()!.conversationId } : {}),
    };
    const stop = checkCall(tool, facts, asked);
    if (stop) {
      this.audit(ctx, { tool, outcome: 'refused', detail: stop.code });
      return refusal(stop);
    }
    switch (p.tool) {
      case 'list_apps': return this.listApps(ctx, rec, signal);
      case 'list_windows': return this.listWindows(ctx, rec, p.app, signal);
      case 'request_access': return this.requestAccess(ctx, rec, p.app, p.level, p.reason, signal);
      case 'screenshot': return this.screenshot(ctx, rec, p.app, p.display, signal);
      case 'wait': return this.wait(p.seconds, signal);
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
  private async resolve(arg: string, allowInstalled: boolean, signal: AbortSignal): Promise<{ app: TargetApp; running: boolean } | { error: string }> {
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
      return { app: pick(named[0]!), running: true };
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

  private appFacts(ctx: ComputerCallContext, rec: SessionRec, app: TargetApp) {
    const rules = this.o.rules;
    return {
      app,
      ownerNever: rules?.ownerNever() ?? new Set<string>(),
      grants: rec.grants,
      ...(rules?.get(app.ref) ? { rule: rules.get(app.ref)! } : {}),
      mode: ctx.permissionMode,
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
      return text(granted(app.ref.name, d.level, d.by, finance));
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
    if (signal.aborted) return this.abortedResult(rec);
    if ('granted' in answer) {
      // SessionManager only lets through a level the card offered; checked again here, because a grant is the whole point.
      if (!d.options.includes(answer.granted)) return text(denied(app.ref.name), true);
      if (answer.by === 'phone' && answer.granted !== 'see') return text(denied(app.ref.name), true);
      this.recordGrant(ctx, rec, app, answer.granted, answer.by);
      return text(granted(app.ref.name, answer.granted, answer.by, finance));
    }
    if ('denied' in answer) {
      this.audit(ctx, { tool: 'request_access', app: app.ref, level, outcome: 'denied', detail: answer.message ? 'denied with a note' : 'denied', ...this.warn(app) });
      return text(denied(app.ref.name, answer.message), true);
    }
    if (signal.aborted) return this.abortedResult(rec);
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
    const apps = scope.map(identityOf);
    const bundleIds = scope.map((a) => a.bundleId);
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
    let shot;
    rec.shotTimes.push(this.now());
    try {
      shot = await this.ask(signal, 'screenshot', {
        apps, displayId, crop: 'apps', maxEdge: SHOT_MAX_EDGE, format: 'jpeg', quality: 80, maxBytes: SHOT_MAX_BYTES, background: 'black',
      });
    } catch (e) {
      if (e instanceof HelperRequestError) {
        if (e.code === 'never_app') return text(HELPER_REFUSED_NEVER, true);
        if (e.code === 'no_screen_recording') {
          void this.refreshStatus();
          return text(NO_SCREEN_RECORDING, true);
        }
        if (e.code === 'no_window') return text(noWindowOnDisplay([...names.values()], displayId));
        if (e.code === 'not_found') return text(unknownDisplay(displayId, displays.map((d) => d.id)), true);
      }
      throw e;
    }
    rec.shots += 1;
    rec.lastShot = {
      displayId: shot.displayId, origin: shot.origin, scale: shot.scale, width: shot.width, height: shot.height, bundleIds,
      windows: shot.windows, at: this.now(),
    };
    const included = [...new Set(shot.windows.map((w) => names.get(lower(w.bundleId)) ?? w.bundleId))];
    const appsInShot = included.length ? included : [...names.values()];
    const label = appsInShot.join(', ');
    // The outlines first, so the overlay's first "viewing" frame already draws them.
    this.outline = shot.windows.map((w) => ({ frame: w.frame, bundleId: w.bundleId }));
    this.touched(ctx, rec, 'screenshot', { app: label }, true);
    for (const a of scope) {
      const g = rec.grants.get(appKey(a));
      if (g) rec.used.set(appKey(g.app), { name: g.app.name, level: 'see' });
    }
    this.audit(ctx, {
      tool: 'screenshot', outcome: 'screenshot', detail: `${label} on display ${shot.displayId} · ${shot.width} × ${shot.height}`,
      sha256: shot.sha256, level: 'see', ...(named ? { app: named.ref, ...this.warn(named) } : {}),
    });
    this.refreshOverlay(shot.displayId);
    const content: McpContent[] = [
      { type: 'text', text: screenshotCaption(rec.shots, appsInShot, shot.displayId, shot.width, shot.height) },
      { type: 'image', data: shot.data, mimeType: shot.mediaType },
    ];
    return { content };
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

  // ============================================================================================ grants, use, stop

  private rec(ctx: Pick<ComputerCallContext, 'conversationId' | 'accountId' | 'accountAlias' | 'sessionTitle'>): SessionRec {
    let rec = this.sessions.get(ctx.conversationId);
    if (!rec) {
      rec = {
        conversationId: ctx.conversationId, accountId: ctx.accountId, accountAlias: ctx.accountAlias, sessionTitle: ctx.sessionTitle,
        grants: new Map(), phase: 'idle', actions: 0, refused: [], inflight: new Set(), shots: 0, shotTimes: [], lastActiveAt: this.now(),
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

  private armViewIdle(rec: SessionRec): void {
    if (rec.viewTimer) clearTimeout(rec.viewTimer);
    rec.viewTimer = setTimeout(() => {
      rec.viewTimer = undefined;
      if (rec.inflight.size > 0) return this.armViewIdle(rec);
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
   * unknown), a rule's when the rule for that app no longer allows as much. Each is audited; the session and the overlay are updated.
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
    }
    if (!changed) return;
    if (!rec.grants.size) this.endUse(rec);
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

  private abortCalls(rec: SessionRec, by: StopBy | 'release'): void {
    if (!rec.inflight.size) return;
    rec.abortedBy = by;
    for (const c of rec.inflight) c.abort();
  }

  private abortedResult(rec: SessionRec): McpToolResult {
    const by = rec.abortedBy;
    if (!by || by === 'release') return text(CANCELLED, true);
    return text(stopped(by.startsWith('phone:') ? 'their phone' : STOP_WORDS[by] ?? 'the Stop button'), true);
  }

  private lockReleased(conversationId: string): void {
    const rec = this.sessions.get(conversationId);
    if (rec) this.emitSession(rec);
    this.emitState();
    this.refreshOverlay();
  }

  /**
   * Stop (Esc Esc, the Stop bar, the chip, the menu-bar item, Settings, a phone): the session's calls answer STOPPED, its grants are
   * taken back (standing rules stay), a waiting card goes, the lock and the overlay go, and it is audited — all at once, before anything
   * is awaited; then the helper lets go of everything and the turn is interrupted (the queue stays). A call still waiting on the helper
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
    for (const rec of targets) {
      this.abortCalls(rec, by);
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
    const pending = Promise.allSettled([
      settle(() => (this.helperReady() ? this.client!.request('stop', {}) : undefined)),
      ...targets.map((rec) => settle(() => this.o.interrupt?.(rec.conversationId))),
    ]);
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([pending, new Promise<void>((resolve) => { timer = setTimeout(resolve, this.o.stopSettleMs ?? STOP_SETTLE_MS); })]);
    clearTimeout(timer);
  }

  revokeApp(conversationId: string, bundleId: string): void {
    const rec = this.sessions.get(conversationId);
    if (!rec || typeof bundleId !== 'string') return;
    for (const [key, g] of rec.grants) {
      if (lower(g.app.bundleId) !== lower(bundleId)) continue;
      rec.grants.delete(key);
      this.o.audit?.append({ conversationId, accountId: rec.accountId, app: g.app, level: g.level, outcome: 'stopped', detail: 'access taken back by the user' });
    }
    if (!rec.grants.size) {
      this.lock.release(conversationId);
      this.endUse(rec);
    }
    this.emitSession(rec);
    this.refreshOverlay();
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

  /** The outlines follow the subject's granted apps' windows (the helper's `windows` events, at most 10 a second, on change only). */
  private setWatch(rec: SessionRec | undefined): void {
    if (!this.overlay || !this.helperReady()) return;
    const grants = rec ? [...rec.grants.values()].sort((a, b) => appKey(a.app).localeCompare(appKey(b.app))) : [];
    const key = grants.map((g) => appKey(g.app)).join('\n');
    if (key === (this.watching ?? '')) return;
    this.watching = key || undefined;
    if (!grants.length) {
      this.outline = [];
      void this.client!.request('unwatch', {}).catch(() => undefined);
      return;
    }
    void this.client!.request('watch', { apps: grants.map((g) => identityOf(g.app)), maxHz: 10, owner: false }).catch(() => undefined);
  }

  /** The helper's Esc watch is on exactly while the overlay shows (owner decision 4: two Esc stop; one Esc still reaches the app). */
  private setEscArmed(on: boolean): void {
    if (on === this.escArmed || !this.helperReady()) return;
    this.escArmed = on;
    this.esc.reset();
    void this.client!.request('keyWatch', { escape: on }).then((r) => {
      const available = on && r.available === true;
      if (available !== this.escAvailable) {
        this.escAvailable = available;
        if (on) this.refreshOverlay();
      }
    }, () => {
      this.escAvailable = false;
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

  async requestPermission(kind: 'screenRecording' | 'accessibility'): Promise<ComputerState> {
    if (kind !== 'screenRecording') throw new Error("Accessibility isn't used before click and type.");
    if (!this.helperReady()) await this.startHelper();
    if (!this.helperReady()) throw new Error(this.getState().helper.error ?? HELPER_UNAVAILABLE);
    await this.client!.request('requestPermission', { kind });
    this.pollTcc();
    return this.refreshStatus();
  }

  /** Every second for a while after a permission request: the setup page follows the grant without asking again. */
  private pollTcc(): void {
    this.tccPollUntil = this.now() + TCC_POLL_FOR_MS;
    if (this.tccPoll) return;
    this.tccPoll = setInterval(() => {
      if (this.now() > this.tccPollUntil || !this.helperReady()) {
        clearInterval(this.tccPoll);
        this.tccPoll = undefined;
        return;
      }
      void this.refreshStatus();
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
      }
      if (changed) this.emitSession(rec);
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
    for (const rec of this.sessions.values()) {
      this.abortCalls(rec, 'release');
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

  private setTcc(next: { screenRecording: TccState; accessibility: TccState }): void {
    this.tcc = next;
    this.setUpOnceGranted();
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
      this.clientState = s;
      if (s.phase !== 'ready') {
        this.status = undefined;
        this.tcc = undefined;
        this.watching = undefined;
        this.escArmed = false;
        this.escAvailable = false;
      }
      this.watchInspectorWhileReady(target, s);
      this.emitState();
      // The helper came back under a session that was using it: outlines, the overlays' numbers and the Esc watch again.
      if (s.phase !== was && (s.phase === 'ready' || s.phase === 'starting')) this.refreshOverlay();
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
        this.setTcc({ screenRecording: tcc(e.d.screenRecording), accessibility: tcc(e.d.accessibility) });
        this.emitState();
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
