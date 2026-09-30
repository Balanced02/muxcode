// The per-call guard of computer control (docs/ARCHITECTURE.md §5.21): which decision a computer tool call gets, before the helper is
// asked for anything. Pure: every fact it needs is passed in, so the decision table is unit-tested row by row
// (tests/unit/main/computer/guard.test.ts). ComputerService.call runs it and acts on the answer.
//
// Order matters; the first failure is the answer:
//   1. feature   computer control on, set up, the helper ready and new enough, Screen Recording for the screen tools; for the input
//                tools (Phase C) also a helper that can click, a packaged MuxCode's own fuses closed (owner decision 3's belt and
//                braces, beside the release helper's own refusal), Screen Recording and the helper's Accessibility
//   2. mode      plan mode allows looking only
//   3. lock      click and type need the one-session lock (viewing never holds it, owner decision 5)
//   4. target    an input tool's point(s): read against the latest screenshot, the picture still standing, and what the helper finds on
//                top there now — the target app is whoever owns that window, which must be the one the screenshot showed in front
//                at that point, and never the menu bar strip (judgePoint); the menu tool's path: never the Apple menu, Services or Quick Actions (menuPathRefusal,
//                main's belt beside the helper's MenuRules, which also knows the Apple menu by its place)
//   5. never     a never-listed app — or one inside a never-listed app's bundle — is refused at every mode, rule and grant, and no
//                card is ever shown for it; so is an app with no Dock presence (a menu bar extra, an agent, a prompt host:
//                LSUIElement, LSBackgroundOnly, running as an accessory)
//   6. ceiling   the DEFAULT ceiling (browsers see, terminals/IDEs click) caps a card and a session without a rule or bypass mode; a
//                standing rule or bypass mode lifts it (owner decision 1)
//   7. grant     the session's grant, else a standing rule, else bypass mode, else NOT_ALLOWED / LEVEL_TOO_LOW (or the card, for
//                request_access). A grant bypass mode gave counts only while the session is in bypass mode, and one a rule gave only
//                while that rule still allows as much (liveGrant): neither outlives what gave it (security review)
// Then ComputerService takes the lock, holds the action while the owner uses the Mac (hold.ts), and at most INPUTS_PER_SECOND actions a
// second go (withinRate). The keyboard rails (password fields, secure input, system combos) are Phase D's.

import {
  COMPUTER_LEVELS, COMPUTER_TOOL_LEVEL, appKey, appPolicy, isRefusedMenuTitle, levelAtLeast, menuTitleKey, namesPasswordManager,
  type AppPolicy, type AppRef, type ComputerClickReadiness, type ComputerGrant, type ComputerLevel, type ComputerRule, type ComputerToolName,
  type FuseState, type NeverReason, type TccState,
} from '@shared/computer';
import type { PermissionMode } from '@shared/models';
import { sameFrame, shotWindowAt, type ShotChange, type ShotGeometry } from './geometry';
import {
  APPLE_MENU, COMPUTER_OFF, FUSES_OPEN, HELPER_TOO_OLD, HELPER_UNAVAILABLE, LOCK_HELD, MENU_BAR, NO_ACCESSIBILITY, NO_SCREEN_RECORDING,
  DISPLAY_CORNER, DISPLAY_EDGE, NOT_SET_UP, NOTHING_THERE, OFF_DISPLAY, OVER_STOP_BAR, PASSWORD_MANAGER, PLAN_MODE, SERVICES_MENU, SYSTEM_ON_TOP,
  appBackground, appNever,
  ceilingReached, covered, dragAcross, levelNotAvailable, levelTooLow, notAllowed, staleNote, staleShot,
} from './messages';
import { EXPECT_MAX_WINDOWS, type Expect, type HelperHit, type Pt } from './wire';

/**
 * The most any grant reaches in this version: click (Phase C). Typing and keys (Phase D) come next. A packaged MuxCode clicks only while
 * its own fuses read closed (owner decision 3: build/fuses.cjs closes them; `fusesAllowInput` below).
 */
export const MAX_LEVEL: ComputerLevel = 'click';
/** At most this many input actions (click, double_click, drag, scroll, a menu choice) a second per session (the owner's rail). */
export const INPUTS_PER_SECOND = 8;

export const minLevel = (a: ComputerLevel, b: ComputerLevel): ComputerLevel =>
  COMPUTER_LEVELS[Math.min(COMPUTER_LEVELS.indexOf(a), COMPUTER_LEVELS.indexOf(b))]!;

/** The levels a card offers for an app: from see up to the default ceiling, and no further than this version can act. */
export function offeredLevels(policy: AppPolicy): ComputerLevel[] {
  const top = minLevel(policy.ceiling?.level ?? 'type', MAX_LEVEL);
  return COMPUTER_LEVELS.slice(0, COMPUTER_LEVELS.indexOf(top) + 1);
}

/** Tools that take the one-session lock: acting, not looking (owner decision 5). */
export function needsLock(tool: ComputerToolName): boolean {
  const need = COMPUTER_TOOL_LEVEL[tool];
  return need === 'click' || need === 'type';
}

/** The tools that act on the Mac (click and type levels): the lock, the owner's rail, the rate and the input readiness apply. */
export const isInputTool = needsLock;

/** Tools that read the screen, and so need the helper's Screen Recording grant (the input tools too: they act on a screenshot). */
export const SCREEN_TOOLS: ReadonlySet<ComputerToolName> = new Set(['screenshot']);

/** `note`: what the owner's audit log adds to the code (STALE_SHOT: which app's window changed, and how). */
export type GuardRefusal = { ok: false; code: GuardCode; text: string; isError: boolean; never?: NeverReason; note?: string };
export type GuardCode = 'COMPUTER_OFF' | 'NOT_SET_UP' | 'HELPER_UNAVAILABLE' | 'HELPER_TOO_OLD' | 'NO_SCREEN_RECORDING' | 'PLAN_MODE'
  | 'LOCK_HELD' | 'APP_NEVER' | 'APP_BACKGROUND' | 'CEILING' | 'LEVEL_NOT_AVAILABLE' | 'NOT_ALLOWED' | 'LEVEL_TOO_LOW'
  // Phase C
  | 'NO_ACCESSIBILITY' | 'FUSES_OPEN' | 'OFF_DISPLAY' | 'DISPLAY_CORNER' | 'DISPLAY_EDGE' | 'OVER_STOP_BAR' | 'NOTHING_THERE' | 'COVERED' | 'STALE_SHOT' | 'DRAG_ACROSS'
  // Phase C, an app's own menus
  | 'MENU_BAR' | 'APPLE_MENU' | 'SERVICES_MENU' | 'PASSWORD_MANAGER';

const refuse = (code: GuardCode, text: string, extra: Partial<GuardRefusal> = {}): GuardRefusal => ({ ok: false, code, text, isError: true, ...extra });
/** The "Not done:" family: a normal result, not an error (the model was right to try; the screen changed under it). */
const notDone = (code: GuardCode, text: string): GuardRefusal => ({ ok: false, code, text, isError: false });

// ---------------------------------------------------------------------------------------------- 1–3: before any app is named

export interface FeatureFacts {
  enabled: boolean;                 // settings.computerControl
  setupDone: boolean;               // settings.computerSetupDone
  helperReady: boolean;
  /** The helper answers every VIEW_FEATURES method. */
  helperCurrent: boolean;
  screenRecording: TccState;
  mode: PermissionMode;
  /** The session the call is from, and the lock's holder (a click/type session), if any. */
  conversationId: string;
  lockHolder?: string;
  // ---- Phase C: what the input tools need beyond looking (clickReadiness)
  /** The helper answers every CLICK_FEATURES method. */
  helperClicks: boolean;
  /** The helper answers every MENU_FEATURES method (the menu tool); undefined: not asked (every tool but menu). */
  helperMenus?: boolean;
  /** fusesAllowInput(): a packaged MuxCode's own fuses read closed (always true unpackaged). */
  fusesAllowInput: boolean;
  /** The helper's Accessibility, and whether macOS lets it post events (undefined: a helper that doesn't say). */
  accessibility: TccState;
  postEvents: TccState | undefined;
}

/**
 * Owner decision 3's belt and braces, beside the release helper's own refusal: a PACKAGED MuxCode clicks only while its own reading of
 * the Electron fuses it runs is `closed` (fuses.ts ownFusesReader: RunAsNode, NODE_OPTIONS and --inspect all off) and the helper's reading
 * of it is not `open`. Unknown counts as open: this fails closed. Unpackaged (dev, E2E) the stock Electron's fuses are open by design and
 * nothing here applies; the dev helper does not ask either.
 */
export function fusesAllowInput(packaged: boolean, own: FuseState | undefined, helper: FuseState | undefined): boolean {
  if (!packaged) return true;
  return own === 'closed' && helper !== 'open';
}

/** Whether a session could click now, or the first thing in the way (ComputerState.click; the guard's step 1 for input tools). */
export function clickReadiness(f: Pick<FeatureFacts, 'helperClicks' | 'fusesAllowInput' | 'accessibility' | 'postEvents'>): ComputerClickReadiness {
  if (!f.helperClicks) return 'helper';
  if (!f.fusesAllowInput) return 'fuses';
  if (f.accessibility !== 'granted' || f.postEvents === 'denied') return 'accessibility';
  return 'ready';
}

/** At most `max` actions in any `windowMs`: whether one more may go now, given when the recent ones went. */
export function withinRate(times: readonly number[], now: number, max: number = INPUTS_PER_SECOND, windowMs = 1_000): boolean {
  return times.filter((t) => now - t < windowMs && t <= now).length < max;
}

/** Steps 1–3. `asked` is request_access's level (plan mode lets a session ask to see, nothing more). */
export function checkCall(tool: ComputerToolName, f: FeatureFacts, asked?: ComputerLevel): GuardRefusal | undefined {
  if (!f.enabled) return refuse('COMPUTER_OFF', COMPUTER_OFF);
  if (!f.setupDone) return refuse('NOT_SET_UP', NOT_SET_UP);
  if (!f.helperReady) return refuse('HELPER_UNAVAILABLE', HELPER_UNAVAILABLE);
  if (!f.helperCurrent) return refuse('HELPER_TOO_OLD', HELPER_TOO_OLD);
  if (SCREEN_TOOLS.has(tool) && f.screenRecording !== 'granted') return refuse('NO_SCREEN_RECORDING', NO_SCREEN_RECORDING);
  if (f.mode === 'plan') {
    const need = COMPUTER_TOOL_LEVEL[tool];
    const looking = tool === 'request_access' ? asked === 'see' : need === null || need === 'see';
    if (!looking || tool === 'open_app') return refuse('PLAN_MODE', PLAN_MODE);
  }
  if (isInputTool(tool)) {
    // What only acting needs, in the order the owner can fix it: a helper that clicks, this build's fuses, then the helper's grants.
    const ready = clickReadiness(f);
    if (ready === 'helper' || (tool === 'menu' && f.helperMenus === false)) return refuse('HELPER_TOO_OLD', HELPER_TOO_OLD);
    if (ready === 'fuses') return refuse('FUSES_OPEN', FUSES_OPEN);
    if (f.screenRecording !== 'granted') return refuse('NO_SCREEN_RECORDING', NO_SCREEN_RECORDING);
    if (ready === 'accessibility') return refuse('NO_ACCESSIBILITY', NO_ACCESSIBILITY);
    if (f.lockHolder !== undefined && f.lockHolder !== f.conversationId) return refuse('LOCK_HELD', LOCK_HELD);
  }
  return undefined;
}

// ---------------------------------------------------------------------------------------------- 4: the point an input tool acts at

/**
 * STALE_SHOT for what changed (geometry.ts ShotChange, from main's own check or the helper's `e.data.change`): the answer names the app
 * and how its window changed, the note adds where and its size — never a title (TF 5.17, 2026-09-29). `name` names an app by bundle id.
 */
export function staleRefusal(c: ShotChange, name: (bundleId: string | null) => string): GuardRefusal {
  const what = {
    kind: c.kind, app: name(c.bundleId), ...(c.over !== undefined ? { over: name(c.over) } : {}), ...(c.size ? { size: c.size } : {}),
    ...(c.layer !== undefined ? { layer: c.layer } : {}), atPoint: c.atPoint,
  };
  return { ...notDone('STALE_SHOT', staleShot(what)), note: staleNote(what) };
}

/** What an input tool acts on at a point: the owner of the window on top there, which the latest screenshot showed. */
export interface InputTarget { pid: number; bundleId: string; windowId: number }

/**
 * Step 4 for one point: what the helper's hit test finds on top there NOW, read against the latest screenshot. The target app is whoever
 * owns that window — the tool's arguments never name an app — and the window must be the one the picture showed in front at that point,
 * where it showed it: a window of the picture that was behind another there and has been raised since (by Claude's own click, or the
 * owner's) keeps its frame, but what the model saw at that pixel was the other one (STALE_SHOT naming both; the picture's windows are front to
 * back, the helper's capture orders them by CGWindowList). The menu bar strip (MENU_BAR: an app's menus are the menu tool's),
 * notifications and any other window without an app (the hit test counts them, failing closed) are never a target.
 * `nameOf` names an app by bundle id for the model (the grants' names); the hit's own name is used for what covers the point.
 */
export function judgePoint(hit: HelperHit, shot: Pick<ShotGeometry, 'windows'>, at: Pt, nameOf: (bundleId: string) => string | undefined):
  { ok: true; target: InputTarget } | GuardRefusal {
  const seen = shotWindowAt(shot, at);
  const seenApp = seen ? nameOf(seen.bundleId) ?? seen.bundleId : undefined;
  const appName = (bundleId: string | null) => (bundleId ? nameOf(bundleId) ?? (hit.window?.bundleId === bundleId ? hit.window.name : undefined) ?? bundleId : 'another app');
  const layerOf = (layer: number | undefined) => (layer !== undefined ? { layer } : {});
  if (hit.kind === 'offDisplay') return notDone('OFF_DISPLAY', OFF_DISPLAY);
  // A display's corner: the move there would set off the owner's hot corner (the re-review; the helper refuses it too, `corner`).
  if (hit.kind === 'corner') return notDone('DISPLAY_CORNER', DISPLAY_CORNER);
  // A display's outer edge: the move there brings up the Dock or a full-screen app's menu bar (the re-check's review; `edge`).
  if (hit.kind === 'edge') return notDone('DISPLAY_EDGE', DISPLAY_EDGE);
  if (hit.kind === 'stopBar') return notDone('OVER_STOP_BAR', OVER_STOP_BAR);
  const w = hit.window;
  // Only the desktop there: the picture showed a window at the point (it moved or closed), or the model aimed at nothing.
  if (hit.kind === 'none' || !w) {
    return seen ? staleRefusal({ kind: 'left', bundleId: seen.bundleId, size: { w: seen.frame.w, h: seen.frame.h }, ...layerOf(seen.layer), atPoint: true }, appName)
      : notDone('NOTHING_THERE', NOTHING_THERE);
  }
  // MuxCode's own window, named as MuxCode whatever its process calls itself (in dev it is the stock Electron's).
  if (hit.muxcode) return notDone('COVERED', covered('MuxCode', seenApp));
  // The menu bar strip — the menu bar, anyone's status item on it — is never clicked: an app's menus are the menu tool's (the owner's
  // decision of 2026-09-28; the helper refuses it too, `menu_bar`).
  if (MENU_BAR_LAYERS.has(w.layer)) return notDone('MENU_BAR', MENU_BAR);
  if (!w.bundleId) return notDone('COVERED', SYSTEM_ON_TOP);
  const bundleId = w.bundleId;
  const same = (b: string) => b.toLowerCase() === bundleId.toLowerCase();
  const name = w.name ?? nameOf(bundleId) ?? bundleId;
  // A never-listed app's window is never a target, even one the picture showed (the helper reads its sealed list now).
  if (hit.never) return notDone('COVERED', covered(name, seen && !same(seen.bundleId) ? seenApp : undefined));
  const shown = shot.windows.find((s) => s.id === w.id);
  if (shown && same(shown.bundleId)) {
    if (!sameFrame(shown.frame, w.frame)) {
      const resized = Math.abs(shown.frame.w - w.frame.w) > 0.5 || Math.abs(shown.frame.h - w.frame.h) > 0.5;
      return staleRefusal({ kind: resized ? 'resized' : 'moved', bundleId, size: { w: shown.frame.w, h: shown.frame.h }, ...layerOf(shown.layer), atPoint: true }, appName);
    }
    // Another of the picture's windows was in front here when it was taken: this one has been raised over it since.
    if (seen && seen.id !== w.id) {
      return staleRefusal({ kind: 'raised', bundleId, over: seen.bundleId, size: { w: w.frame.w, h: w.frame.h }, layer: w.layer, atPoint: true }, appName);
    }
    return { ok: true, target: { pid: w.pid, bundleId, windowId: w.id } };
  }
  // A window the picture didn't show, of an app it did (a new window, a sheet, a menu): the picture is old.
  if (shot.windows.some((s) => same(s.bundleId))) {
    return staleRefusal({ kind: 'appeared', bundleId, size: { w: w.frame.w, h: w.frame.h }, layer: w.layer, atPoint: true }, appName);
  }
  return notDone('COVERED', covered(name, seenApp));
}

/**
 * kCGMainMenuWindowLevel (the menu bar: Window Server's, TF 5.17 C-a) and kCGStatusWindowLevel (status items and menu extras): the menu
 * bar strip, which no pointer click reaches. A menu an app has open (kCGPopUpMenuWindowLevel, 101) is that app's own window.
 */
export const MENU_BAR_LAYERS: ReadonlySet<number> = new Set([24, 25]);

/**
 * The menu tool's path, before the helper is asked (main's belt; the helper's MenuRules are the braces and also know the Apple menu by
 * its place, the menu bar's first menu): a first title "Apple", any title that is the Services submenu or Quick Actions in any
 * language AppKit or Finder ships (@shared/computer isRefusedMenuTitle), or one named after a password manager (namesPasswordManager:
 * a browser's "Google Password Manager"; the review's finding 15), is refused — never available, so an error.
 */
export function menuPathRefusal(path: readonly string[]): GuardRefusal | undefined {
  if (path.length && menuTitleKey(path[0]!) === 'apple') return refuse('APPLE_MENU', APPLE_MENU);
  if (path.some(isRefusedMenuTitle)) return refuse('SERVICES_MENU', SERVICES_MENU);
  if (path.some(namesPasswordManager)) return refuse('PASSWORD_MANAGER', PASSWORD_MANAGER);
  return undefined;
}

/**
 * Step 4 for every point of a tool (a drag's two ends): each must pass, and all must be the same app's (the helper refuses the rest).
 * `front`: the window the picture showed in front at each point, in order — the helper is told (`Expect.front`) and refuses the action
 * when another window is in front there by the time it posts (`stale`).
 */
export function judgePoints(hits: readonly HelperHit[], shot: Pick<ShotGeometry, 'windows'>, at: readonly Pt[],
  nameOf: (bundleId: string) => string | undefined): { ok: true; target: InputTarget; front: number[] } | GuardRefusal {
  let first: InputTarget | undefined;
  const front: number[] = [];
  for (const [i, hit] of hits.entries()) {
    const judged = judgePoint(hit, shot, at[i]!, nameOf);
    if (!judged.ok) return judged;
    front.push(judged.target.windowId);
    if (!first) first = judged.target;
    else if (judged.target.pid !== first.pid) {
      const name = (t: InputTarget) => nameOf(t.bundleId) ?? t.bundleId;
      return notDone('DRAG_ACROSS', dragAcross(name(first), name(judged.target)));
    }
  }
  if (!first) return notDone('NOTHING_THERE', NOTHING_THERE);
  return { ok: true, target: first, front };
}

/**
 * `expect.windows` for an action on `bundleId` (wire.ts Expect): the latest shot's windows of that app, where it saw them — the windows
 * it showed in front at the action's points (`front`, judgePoints) first, then the rest front to back, at most EXPECT_MAX_WINDOWS. The
 * helper refuses a longer list as a bad request, and looks up only the window on top at each point, which must be that point's `front`:
 * an app with more windows on screen than that still clicks, checked exactly as before (the review's finding 25). Pure.
 */
export function expectedWindows(shot: Pick<ShotGeometry, 'windows'>, bundleId: string, front: readonly number[]): NonNullable<Expect['windows']> {
  const id = bundleId.toLowerCase();
  const mine = shot.windows.filter((w) => w.bundleId.toLowerCase() === id);
  const first = new Set(front);
  const ordered = [...mine.filter((w) => first.has(w.id)), ...mine.filter((w) => !first.has(w.id))];
  return ordered.slice(0, EXPECT_MAX_WINDOWS).map((w) => ({ id: w.id, frame: { ...w.frame } }));
}

// ---------------------------------------------------------------------------------------------- 5–7: an app

/**
 * An app as the helper reports it, with what the guard needs to know about it. `regular` is false for an app with no Dock presence
 * (resolveApp reads it from the running app, else from its Info.plist); undefined or null when unknown (every app `apps` lists is regular).
 * `enclosing`: the bundle ids of the apps its bundle sits inside, outermost first — an app inside a never-listed one is never-listed.
 */
export interface TargetApp { ref: AppRef; category: string | null; signed: boolean; regular?: boolean | null; enclosing?: readonly string[] }

export interface AppFacts {
  app: TargetApp;
  /** The owner's own never entries (bundle ids, any team). */
  ownerNever: ReadonlySet<string>;
  /** The session's grants, by appKey. */
  grants: ReadonlyMap<string, ComputerGrant>;
  /** The standing rule for exactly this app (bundle id AND team), if any. */
  rule?: ComputerRule;
  mode: PermissionMode;
}

export type GrantDecision =
  | { ok: true; level: ComputerLevel; by: ComputerGrant['by'] | 'session'; policy: AppPolicy }
  | GuardRefusal;

/** Steps 5 and 6 for any use of an app: never, then (for a level a card would have to offer) the default ceiling. */
export function checkApp(app: TargetApp, ownerNever: ReadonlySet<string>): { policy: AppPolicy } | GuardRefusal {
  // An app inside a never-listed app's bundle (a password manager's menu bar extra or login item) is never-listed with it (CC-SEC-1).
  const policy = appPolicy(app.ref.bundleId, app.category, ownerNever, app.enclosing);
  if (policy.never) return refuse('APP_NEVER', appNever(app.ref.name, policy.never), { never: policy.never });
  // What list_apps shows is what Claude may ask for: the system's prompt hosts and menu bar extras live behind it (security review).
  if (app.regular === false) return refuse('APP_BACKGROUND', appBackground(app.ref.name));
  return { policy };
}

/** A standing rule counts only for a signed app: an unsigned one is asked every session (it can't be told from an impostor). */
function ruleLevel(f: Pick<AppFacts, 'rule' | 'app'>): ComputerLevel | undefined {
  if (!f.rule || f.rule.mode !== 'allow' || !f.app.signed) return undefined;
  return f.rule.level;
}

/**
 * Whether a session grant still stands. The owner's and the phone's stand until taken back; bypass mode's only while the session is in
 * bypass mode (leaving it brings the cards back, as the CLI's own prompts come back); a rule's only while the rule for exactly this app
 * still allows at least that level. ComputerService drops a grant that no longer stands (and audits it); the guard never counts one.
 */
export function grantStands(g: ComputerGrant, f: Pick<AppFacts, 'mode' | 'rule' | 'app'>): boolean {
  if (g.by === 'bypass') return f.mode === 'bypassPermissions';
  if (g.by === 'rule') return levelAtLeast(ruleLevel(f), g.level);
  return true;
}

/** The session's grant for the app, if it still stands. */
function liveGrant(f: AppFacts): ComputerGrant | undefined {
  const g = f.grants.get(appKey(f.app.ref));
  return g && grantStands(g, f) ? g : undefined;
}

/**
 * Steps 5–7 for a tool that needs `need` of the app. Passes on the session's grant, else on a standing rule (recorded as a grant by
 * 'rule'), else in bypass mode (recorded by 'bypass'); a rule and bypass mode both lift the default ceiling (owner decision 1).
 */
export function decideUse(tool: string, need: ComputerLevel, f: AppFacts): GrantDecision {
  const checked = checkApp(f.app, f.ownerNever);
  if ('ok' in checked) return checked;
  const { policy } = checked;
  const name = f.app.ref.name;
  if (!levelAtLeast(MAX_LEVEL, need)) return refuse('LEVEL_NOT_AVAILABLE', levelNotAvailable(need));
  const have = liveGrant(f)?.level;
  if (levelAtLeast(have, need)) return { ok: true, level: have!, by: 'session', policy };
  const ruled = ruleLevel(f);
  if (levelAtLeast(ruled, need)) return { ok: true, level: minLevel(ruled!, MAX_LEVEL), by: 'rule', policy };
  if (f.mode === 'bypassPermissions' && f.app.signed) return { ok: true, level: need, by: 'bypass', policy };
  if (have) return refuse('LEVEL_TOO_LOW', levelTooLow(name, have, tool, need));
  return refuse('NOT_ALLOWED', notAllowed(name));
}

export type AccessDecision =
  | { kind: 'already'; level: ComputerLevel; policy: AppPolicy }
  | { kind: 'grant'; level: ComputerLevel; by: 'rule' | 'bypass'; policy: AppPolicy }
  | { kind: 'ask'; options: ComputerLevel[]; asked: ComputerLevel; policy: AppPolicy }
  | GuardRefusal;

/**
 * request_access {app, level}: already covered → nothing to do; a rule or bypass mode → granted with no card; else the card, which
 * offers from see up to the default ceiling. Asking above the default ceiling with no rule and no bypass is CEILING (a rule lifts it).
 */
export function decideAccess(asked: ComputerLevel, f: AppFacts): AccessDecision {
  const checked = checkApp(f.app, f.ownerNever);
  if ('ok' in checked) return checked;
  const { policy } = checked;
  if (!levelAtLeast(MAX_LEVEL, asked)) return refuse('LEVEL_NOT_AVAILABLE', levelNotAvailable(asked));
  const have = liveGrant(f)?.level;
  if (levelAtLeast(have, asked)) return { kind: 'already', level: have!, policy };
  const ruled = ruleLevel(f);
  if (levelAtLeast(ruled, asked)) return { kind: 'grant', level: minLevel(ruled!, MAX_LEVEL), by: 'rule', policy };
  if (f.mode === 'bypassPermissions' && f.app.signed) return { kind: 'grant', level: asked, by: 'bypass', policy };
  if (policy.ceiling && !levelAtLeast(policy.ceiling.level, asked)) return refuse('CEILING', ceilingReached(f.app.ref.name, policy.ceiling));
  return { kind: 'ask', options: offeredLevels(policy), asked, policy };
}
