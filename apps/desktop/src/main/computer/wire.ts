// The MuxCode ↔ computer helper wire (docs/ARCHITECTURE.md §5.21, TF 5.17): schema v1 and its frame codec.
//
// A frame is a 4-byte big-endian length followed by that many bytes of UTF-8 JSON, which must be an object. A length over
// MAX_FRAME_BYTES, or a body that is not a JSON object, closes the connection: nothing after a broken frame can be trusted to line up.
// Inside a good frame everything is read leniently: unknown fields and unknown events are ignored.
//
//   request   {id: number, m: string, p?: object}
//   response  {id, ok: true, r?} | {id, ok: false, e: {code, message, data?}}
//   event     {ev: string, d: object}
//
// `hello` is always the first request. The Swift mirror is native/computer-helper/Sources/HelperCore/Wire.swift, and the fake helper
// (tests/fixtures/fake-computer-helper.mjs) carries its own small codec; the integration test runs the real HelperClient against it.
//
// Coordinates are CoreGraphics global points (origin at the top-left of the main display). Phase A implements hello, ping, status
// and quit; Phase B (view only) adds VIEW_FEATURES below; Phase C (click) adds CLICK_FEATURES, and MENU_FEATURES (the target app's own
// menus, the owner's decision of 2026-09-28); the rest of HelperMethods (keys, type, activate) is the contract later phases fill in,
// and `hello.features` says which ones a helper has. The protocol stays 1: every addition is a new method a helper lists in `features`,
// or a field an older reader ignores.

import type { FuseState, TccState } from '@shared/computer';

export const HELPER_PROTOCOL = 1;
export const MAX_FRAME_BYTES = 32 * 1024 * 1024;

export type Rect = { x: number; y: number; w: number; h: number };
export type Pt = { x: number; y: number };
export type Mod = 'cmd' | 'shift' | 'option' | 'ctrl' | 'fn';
/**
 * The app main's guard resolved for an action; the helper checks it again against what is really under the point or focus, right
 * before it posts anything (Targeting.swift): the window on top must be this pid's, with this bundle id, and — when `windows` is given
 * (the latest screenshot's windows of this app) — one of them, where the shot saw it (±0.5 pt), else `stale`; and — when `front` is
 * given: one window id per point of the action, in order (a click's or a scroll's one, a drag's from and to) — the very window the
 * shot showed in front at that point, else `stale` (a window raised over it since). A `front` of another length is `bad_request`, and so
 * is more than EXPECT_MAX_WINDOWS `windows` or EXPECT_MAX_FRONT `front` (HelperCore ExpectParams): main sends the windows in front at
 * the points first, then the shot's others front to back, at most EXPECT_MAX_WINDOWS (guard.ts expectedWindows; the review's finding 25).
 */
export type Expect = { pid: number; bundleId: string; windows?: { id: number; frame: Rect }[]; front?: number[] };
/** The most `expect.windows` the helper takes (HelperCore ExpectParams.maxWindows). */
export const EXPECT_MAX_WINDOWS = 64;
/** The most `expect.front` the helper takes (HelperCore ExpectParams.maxFront). */
export const EXPECT_MAX_FRONT = 8;
/**
 * An app as a grant names it (@shared/computer AppRef): its bundle id AND its signer — Apple (`platform`), a team, or, for code that is
 * neither, its cdhash. `windows`, `watch` and `screenshot` take a list of these, and the helper counts a process only when its bundle
 * id matches one AND its own signature (read by the helper, never taken from the app) is that one's signer.
 */
export type HelperAppIdentity = { bundleId: string; teamId: string | null; platform: boolean; cdhash?: string };

/**
 * Stable codes main maps to what the agent reads (messages.ts). Phase C's input refusals (`click`, `drag`, `scroll`), checked right
 * before anything is posted: `no_accessibility` (the helper doesn't hold Accessibility: main says the helper needs it), `off_display`,
 * `corner` (within 8 pt of a display's corner, along both edges: the move there would set off the owner's hot corner — the re-review;
 * also, with `e.data.path: true`, a point on a drag's straight way there or its take-back's way home, though neither end is in one;
 * `off_display` with `path` is such a point between two displays, on neither), `edge` (within 2 pt of a display's outer edge — one no
 * other display continues past —, where the move there brings up the Dock or a full-screen space's menu bar over what was looked at,
 * and a drag taken back or stopped would be let go onto it; with `e.data.path: true` a point on a drag's way; the re-check's
 * review),
 * `stop_bar` (on MuxCode's Stop pill or within 4 pt of it), `no_window` (only the desktop there), `muxcode` (MuxCode's or the helper's
 * own window, or MuxCode as the expected app), `menu_bar` (the menu bar strip: the menu bar, or anyone's status item on it — an app's
 * menus are chosen with `menuChoose`), `covered` (another app's window on top: `e.data.hit` names it), `never_app` (the expected app is
 * never-listed), `stale` (a window the shot didn't show, one that moved, or one other than `expect.front` names in front at the
 * point — at a drag's drop and where it lets go, the window in front there whatever its frame, or the dragged window moved there;
 * what is at a point changed while the helper read a menu item or a browser's page there; a check slower than 300 ms — `e.data.change`
 * says which: 'appeared' | 'moved' | 'resized' | 'raised' | 'changing' | 'slow', HelperCore StaleChange — main names 'appeared',
 * 'moved', 'resized' and 'raised' with the app of `e.data.hit`, and 'changing' and 'slow' with the app acted on, whatever `hit` is
 * (it is what the helper's second look found there: the desktop, another app's window); never a title; absent from an older helper, whose
 * `stale` is the bare STALE_SHOT), `apple_menu` / `services` / `menu_unreadable` (a point
 * inside a menu the target has open: the Apple menu, Services or Quick Actions, or an item the helper can't read), `password_manager`
 * (the review's finding 15: a point in a browser on a browser extension's own page, a page of saved passwords, a password manager's
 * control, or what the helper couldn't read there — `e.data.page` 'extension' | 'passwords' | 'manager' | 'unreadable'; also an item
 * named after a password manager in an open menu or the menu tool's path, 'manager'), `opens_item` (the review's finding 14: in Finder,
 * a double-click or a drag's drop on an item that would open an app, run a program or open a document a never-listed app opens, or on an
 * item the helper couldn't read — `e.data.item` 'app' | 'program' | 'never' | 'unreadable'; HelperCore FinderRules; read again right
 * before a double click's second press or a drag's drop, another item there then is `opens_item` or `stale` with `partial`, a drop
 * taken back: the final review; at a drop, no item where the first read found one — a view's own empty area, the view scrolled or a
 * folder spring-loaded — is `stale` with `partial` too, taken back (the re-check's review), but not in the very view the drag started
 * in, where the file already is: that drop goes (the fourth review); Finder's own window or application element answering there is
 * what can't be told, which a drop leaves to its first read; a drag from the window's own chrome — its toolbar's empty area, a scroll
 * bar, a divider, a slider, not its title — may end on anything a complete read finds, since what it pressed follows the pointer, and
 * a drop point that would be refused is let go only with the window's chrome under the pointer at the drop, else `opens_item` with
 * `partial`, taken back: the sixth review), `owner_active` (the
 * owner is holding a mouse button: `e.data.owner` 'pressing'; or moved the mouse or typed in the last 2 s, read right before the first
 * event: 'active'), `stopped` (a `stop` or the dead-man switch between two events). `not_authorized` also answers a
 * release helper asked to post input for a MuxCode whose Electron fuses it doesn't read as closed. An input refusal's `e.data` is
 * `{hit}` (what is at the point), plus `partial: true` when the helper refused partway through the action — it looks again before each
 * press, a drag's drop and each scroll event, and a press or a scroll event had already gone — and `dragReturned: true` when a drop
 * point that changed made it take the drag back to where it started and let go there; `owner_active`'s is `{owner}`. A drag is let go
 * only at its drop or where it started, looked at again first (the re-review): a stopped drag's `stopped` carries `{dragReturned: true}`
 * too, and either answer carries `{dropCovered: true, dragReturned: false, droppedOn: HelperHit}` instead when a window lay over the
 * start as well and was still there after the helper's half-second wait (by the clock) — it let go there all the same, never leaving a
 * button down — or, in Finder, `{dropCovered: true, dragReturned: false, droppedOnItem: 'app' | 'program' | 'never' | 'unreadable' |
 * 'other'}` when another item lay under the start (the drag scrolled the view or spring-loaded a folder; the final review's re-check):
 * 'other' is another item allowed on its own, one still moving, or no item where the drag started on one (a spring-loaded folder's
 * own empty area: the file may have gone into it; the re-check's review), 'unreadable' what couldn't be told there, Finder's own
 * window or application element answering included — the item read last once the half-second wait was up. A drag in Finder stopped
 * while its drop was looked at, when that look found an empty spot of the very view the drag started in (no item there, in the scroll
 * area the drag started in, whether or not its first read found one: the sixth review), is let go right there instead, never at its
 * start: `stopped` with `{dragReturned: false, letGoAtDrop: true}` (the fifth review; main audits where).
 * A drag in Finder whose start can't be read — an item or a control with no address among it, but not the window's own chrome, its
 * toolbar's empty area, its title, a scroll bar (the fourth review) — is refused before anything moves: `opens_item` with
 * `{item: 'unreadable', at: 'start'}`; in any app, a drag whose start is on a control that tracks the mouse (a button, a link outside a
 * web page, a checkbox, a pop-up…: a take-back or a stop, letting go there, would press it; the re-check's review, the fourth review)
 * is `control` with `{role, at: 'start'}` — before anything moves, or, for a control the move to the start revealed, before the
 * press, only that move sent (the fourth review).
 * The menu methods' refusals: `apple_menu` (the menu bar's first menu, whatever its title, or one called "Apple"), `services` (the
 * Services submenu or anything in it, or Quick Actions), `not_found` (no such item, an item that opens no submenu, a choice of one that
 * only opens a submenu, or a pid that isn't the app: `e.data.items` lists the titles there), `disabled` (greyed out: `e.data.items`),
 * `timeout` (the app didn't answer within the helper's watchdog), `stopped`.
 */
export type HelperErrorCode = 'bad_request' | 'unknown_method' | 'version' | 'busy' | 'not_authorized' | 'no_screen_recording'
  | 'no_accessibility' | 'never_app' | 'not_found' | 'no_window' | 'covered' | 'secure_input' | 'password_field'
  | 'system_combo' | 'not_front' | 'stopped' | 'timeout' | 'internal'
  | 'stop_bar' | 'off_display' | 'stale' | 'muxcode' | 'owner_active'
  | 'apple_menu' | 'services' | 'disabled' | 'menu_bar' | 'menu_unreadable' | 'password_manager' | 'opens_item' | 'corner' | 'control'
  | 'edge';

export interface HelloResult {
  protocol: number;
  helperVersion: string;
  build: 'release' | 'dev';
  pid: number;
  bundlePath: string;
  /** Whether macOS charges the helper's permissions to the helper itself (it was launched through LaunchServices); null when the
   *  private call that answers it is gone. When false the helper refuses everything but hello and quit (TF 5.17). */
  responsibleSelf: boolean | null;
  /** The methods this helper answers besides hello, e.g. ['ping', 'quit', 'status'] in Phase A. */
  features: string[];
  /** false when the helper's bundle sits inside another app's bundle: macOS attributes such an app's permission prompts to the outer
   *  app (TF 5.17, 2026-09-27), so the helper refuses everything but hello and quit, and main stops. Absent from an older helper. */
  standalone?: boolean;
  /** What the helper's exec screen found in this connection's launch (e.g. "environment ELECTRON_RUN_AS_NODE"), null when clean. Only
   *  a dev helper accepts such a peer, and answers it no method that uses or asks for a grant (`screenshot`, `requestPermission`,
   *  `keyWatch`, `captureDisplayForTest`: `not_authorized`) and `windows` without titles (CC-SEC-2). Absent from an older helper. */
  peerScreen?: string | null;
}

export interface HelperStatus {
  screenRecording: TccState;
  accessibility: TccState;
  /** Phase C: whether macOS lets the helper post events (CGPreflightPostEventAccess; the Accessibility grant should give it, TF 5.17).
   *  Absent from an older helper. */
  postEvents?: TccState;
  /** true: Accessibility came after this helper process started, so its posting and listening readings are the ones it took first,
   *  before the grant (macOS never reads them again for a process; TF 5.17, 2026-09-29): main relaunches it (HelperClient.relaunch).
   *  The `tcc` event carries it too. Absent from an older helper. */
  relaunch?: boolean;
  /** true: this helper process has read Accessibility as denied at some look since it started — at its launch or later (HelperCore
   *  GrantHistory.deniedSinceLaunch; `relaunch` is it AND Accessibility granted now). Main asks for a relaunch the 10 s gap refused
   *  again once it has passed on this reading or its own (a new helper that read it denied at its launch and granted before main's
   *  first status read sends no `tcc` event; the review of §9.47). Absent from an older helper. */
  deniedSinceLaunch?: boolean;
  secureInput: boolean;
  fuses: FuseState;
  peerRefusals: number;
}

export interface HelperWindow {
  id: number; pid: number; bundleId: string | null; title?: string; frame: Rect; layer: number;
  onScreen: boolean; displayId: number; sharing: number;
}

/**
 * What is at a point (Phase C, `hitTest`, and `e.data.hit` of an input refusal): off every display; a display's corner (`corner`:
 * within 8 pt of it along both edges, where a move sets off a hot corner); a display's outer edge (`edge`: within 2 pt of it, where a
 * move brings up the Dock or a full-screen space's menu bar; the re-check's review); MuxCode's Stop pill (with a 4 pt margin); nothing but the
 * desktop; or the frontmost window that would take a click — MuxCode's click-through overlays (while MuxCode's
 * own process owns them) and the pointer's own window (the Window Server's, pointer-sized) skipped, every other window counted, the
 * menu bar and another process's window at the cursor level included. `muxcode`: that window is MuxCode's or the helper's; `never`:
 * its app's never reason (its own bundle id, or an app its bundle sits inside; "inside an app the helper can't identify" for a process
 * it cannot place, such as the menu bar's Window Server, which has no bundle id either).
 */
export interface HelperHit {
  kind: 'window' | 'none' | 'stopBar' | 'offDisplay' | 'corner' | 'edge';
  displayId: number | null;
  window: { id: number; pid: number; bundleId: string | null; name: string | null; frame: Rect; layer: number } | null;
  muxcode: boolean;
  never: string | null;
}

/** An item of an app's menu as `menuList` reads it: its title (≤ 60 characters: a label, never a value), and its state. */
export interface HelperMenuItem { title: string; enabled: boolean; hasSubmenu: boolean; checked: boolean }

/**
 * The owner's activity now (Phase C, `activity`, and the body of an `owner` event). The mouse from a listen-only MOUSE tap while the
 * helper holds Accessibility and `watch {owner: true}` runs (`source: 'tap'`; the helper's own tagged events are not the owner's),
 * else from the HID state (`'hid'`); the keyboard from the HID state. `active`: an event of the owner's within the last 2 s.
 */
export interface HelperOwnerActivity {
  mouseIdleMs: number;
  keyIdleMs: number;
  active: boolean;
  front: { bundleId: string; name: string } | null;
  source: 'tap' | 'hid';
}

/** Schema v1: method -> [params, result]. */
export interface HelperMethods {
  hello: [{ protocol: number; appVersion: string }, HelloResult];
  status: [Record<string, never>, HelperStatus];
  ping: [Record<string, never>, Record<string, never>];
  quit: [Record<string, never>, Record<string, never>];
  /** Raises the macOS prompt (it names the helper) and opens the System Settings pane: Screen Recording in setup; Accessibility (Phase
   *  C) only when the owner chooses "Grant Accessibility to the helper". Nothing else in the helper ever asks. */
  requestPermission: [{ kind: 'screenRecording' | 'accessibility' }, { opened: boolean }];
  displays: [Record<string, never>, { id: number; frame: Rect; visibleFrame: Rect; scale: number; main: boolean }[]];
  /** `teamId` only when the helper verified it (an Apple-issued certificate for that team, or a Mac App Store signature); `signed` is
   *  platform or such a team; `cdhash` is the running code's. `enclosing`: the bundle ids of the apps its bundle sits inside, outermost
   *  first ([] for an app of its own); an app inside a never-listed one is never-listed too (@shared/computer enclosingNeverReason), and
   *  the helper leaves out a nested app whose surrounding app it cannot identify. An older helper omits it. */
  apps: [Record<string, never>, { pid: number; bundleId: string; name: string; teamId: string | null; platform: boolean; signed: boolean;
    cdhash: string | null; category: string | null; active: boolean; hidden: boolean; bundlePath: string; enclosing?: string[] }[]];
  /** `regular`: the app has a Dock presence (a running copy's activation policy is regular, else its Info.plist has neither
   *  LSUIElement nor LSBackgroundOnly); null when neither can be read without a prompt. Main refuses `false` (APP_BACKGROUND).
   *  `enclosing` as for `apps` (a nested app whose surrounding app the helper cannot identify is `not_found`). */
  resolveApp: [{ bundleId: string }, { bundleId: string; name: string; teamId: string | null; platform: boolean; signed: boolean;
    cdhash: string | null; category: string | null; installed: boolean; running: boolean; pids: number[]; regular: boolean | null;
    enclosing?: string[] }];
  icon: [{ bundleId: string; px: number }, { png: string }];
  windows: [{ apps: HelperAppIdentity[]; titles: boolean }, HelperWindow[]];
  /** `owner: true` (Phase C) also sends `owner` events: the first reading, then each change between active and idle. The next `watch`
   *  replaces both; `unwatch`, `stop` and a disconnect end both. */
  watch: [{ apps: HelperAppIdentity[]; maxHz: number; owner: boolean }, Record<string, never>];
  unwatch: [Record<string, never>, Record<string, never>];
  activity: [Record<string, never>, HelperOwnerActivity];
  setOverlays: [{ windowIds: number[]; stopBar: Rect | null }, Record<string, never>];
  /** `maxBytes` (Phase B): a JPEG over it is encoded again 10 quality points lower, down to 60 (the CLI's 512 KB image cap, TF 5.14);
   *  `quality` in the result is the one used. `maxTokens` (the review's finding 6): the picture costs the model at most this many
   *  visual tokens, ⌈w / 28⌉ · ⌈h / 28⌉ — the largest size within it that keeps the aspect, as the API's own resize would find it — so
   *  no model's API shrinks it and the model's pixels are the picture's (absent: the edge alone). Only the listed apps are in the
   *  picture (bundle id AND signer); a never-listed one is `never_app`. */
  screenshot: [{ apps: HelperAppIdentity[]; displayId: number; crop: 'apps' | 'display'; maxEdge: number; maxTokens?: number;
    format: 'jpeg' | 'png'; quality?: number; maxBytes?: number; background: 'black' | 'clear' }, { data: string; mediaType: string; width: number; height: number;
    displayId: number; origin: Pt; scale: number; windows: { id: number; bundleId: string; frame: Rect; layer?: number }[]; sha256: string; quality?: number }];
  /** Phase C: a square of `size` pt (16-256, default 96) around `at`, at the display's resolution, of the listed apps only (the rest
   *  black), through the screenshot's door (Screen Recording, never-listed refused); only its SHA-256 leaves the helper. */
  patch: [{ apps: HelperAppIdentity[]; at: Pt; size?: number }, { sha256: string; width: number; height: number; rect: Rect }];
  /** Phase C: what is at a point now (no grant needed). */
  hitTest: [Pt, HelperHit];
  /** Phase C, Accessibility: the element under a point — role, subrole, and a label (title or description, ≤ 60 chars) — never its
   *  value; null for MuxCode's, the helper's or a never-listed app's element, or (with `expect`) another app's. No label for a
   *  password field. */
  elementAt: [Pt & { expect?: Expect }, { pid: number; role: string; subrole?: string; label?: string } | null];
  /** Phase C, Accessibility: the focused element (pid and bundleId null when nothing has the focus). */
  focused: [Record<string, never>, { pid: number | null; bundleId: string | null; role?: string; subrole?: string; secure: boolean; secureInput: boolean }];
  activate: [{ bundleId: string }, { launched: boolean; activated: boolean }];
  /** Phase C, Accessibility: move, press, release (count 2: a double click). `label` is the element's under the point, read before
   *  the targets are checked again and the events posted. Every event is tagged "MUXCC" (eventSourceUserData 0x4D55584343). */
  click: [Pt & { button?: 'left' | 'right' | 'middle'; count?: 1 | 2; mods?: Mod[]; expect: Expect }, { label?: string }];
  /** Phase C, Accessibility: left press at `from`, a few interpolated moves (≤ 24 pt apart, 4-24 of them), release at `to`; both ends
   *  must be the expected app's. */
  drag: [{ from: Pt; to: Pt; expect: Expect }, Record<string, never>];
  /** Phase C, Accessibility: whole lines, clamped to ±15 each; positive `dy` scrolls down, positive `dx` right. */
  scroll: [Pt & { dx?: number; dy?: number; expect: Expect }, Record<string, never>];
  /**
   * Phase C, Accessibility (the owner's decision of 2026-09-28): the items of the menu at `path` in the expected app's OWN menu bar
   * ([]: the menu bar's menus), never the Apple menu, a separator, Services or Quick Actions. Nothing is opened to list a menu (a menu
   * an app fills only when it opens lists empty). `path` in the result: the app's own titles for the path.
   */
  menuList: [{ path: string[]; expect: Pick<Expect, 'pid' | 'bundleId'> }, { path: string[]; items: HelperMenuItem[] }];
  /**
   * Phase C, Accessibility: presses the item at `path` (a menu, then items through any submenus; 2-8 titles) with AXPress — never a
   * pointer event; an empty submenu on the way is opened with AXPress and closed with AXCancel if nothing is chosen. The same gate as
   * `click` (Accessibility first; a release helper, a MuxCode whose fuses it reads closed). `confirmed: false`: the app took the press
   * but did not answer in time (an item that opens a dialog).
   */
  menuChoose: [{ path: string[]; expect: Pick<Expect, 'pid' | 'bundleId'> }, { path: string[]; confirmed: boolean }];
  keys: [{ combos: { key: string; mods: Mod[] }[]; repeat: number; expect: Expect }, Record<string, never>];
  type: [{ text: string; expect: Expect }, { chars: number }];
  stop: [Record<string, never>, Record<string, never>];
  /**
   * Phase B: the Stop key (owner decision 4, a DOUBLE Esc). With `escape: true` the helper watches the keyboard and sends an `escape`
   * event for every Esc key-down (not auto-repeat, not one it posted itself); main decides what two of them within 400 ms mean. It never
   * swallows a key. It needs a keyboard event tap, which macOS allows only once the helper holds Accessibility (or Input Monitoring):
   * without either, `available` is false and nothing is asked for — the owner stops with the Stop bar or the menu-bar item instead.
   */
  keyWatch: [{ escape: boolean }, { available: boolean }];
  /** Dev helpers built with `--capture-test` only: one full-display PNG per launch, within an hour of the build (CC-SEC-2). */
  captureDisplayForTest: [{ displayId: number }, { data: string }];
}
export type HelperMethod = keyof HelperMethods;
export type ParamsOf<M extends HelperMethod> = HelperMethods[M][0];
export type ResultOf<M extends HelperMethod> = HelperMethods[M][1];

/** Events: windows {windows} · owner HelperOwnerActivity (Phase C, only while `watch {owner: true}` runs) · apps {} · displays {} ·
 *  tcc {screenRecording, accessibility, relaunch?} (`relaunch` as `status.relaunch`) · overlayCheck {ok, unprotected} · escape {} (Phase
 *  B, only while keyWatch is on). */
export type HelperEventName = 'windows' | 'owner' | 'apps' | 'displays' | 'tcc' | 'overlayCheck' | 'escape';

/** The methods a helper must list in `hello.features` for main to use it at all (Phase A). */
export const REQUIRED_FEATURES: readonly HelperMethod[] = ['ping', 'status', 'quit'];

/**
 * The methods view-only computer control uses (Phase B). A helper without all of them still connects (Settings shows it), but no
 * computer tool runs on it: "The computer helper is older than this MuxCode". A release helper always matches: its version must.
 */
export const VIEW_FEATURES: readonly HelperMethod[] = [
  'displays', 'apps', 'resolveApp', 'icon', 'windows', 'watch', 'unwatch', 'setOverlays', 'screenshot', 'requestPermission', 'keyWatch', 'stop',
];

/**
 * The methods clicking uses (Phase C). A helper without them still views; main runs no click tool on it. In the helper's order
 * (HelperCore clickFeatures; the Swift tests pin the two lists together).
 */
export const CLICK_FEATURES: readonly HelperMethod[] = ['hitTest', 'elementAt', 'focused', 'patch', 'activity', 'click', 'drag', 'scroll'];

/**
 * The methods that need the helper to hold Accessibility (Phase C). Without it the helper answers each `no_accessibility` before it
 * reads anything else of the request, and posts nothing; `status.accessibility` says so beforehand. Accessibility is not part of
 * setup: the owner grants it with `requestPermission {kind: 'accessibility'}` the first time a session needs to click.
 */
export const ACCESSIBILITY_METHODS: readonly HelperMethod[] = ['elementAt', 'focused', 'click', 'drag', 'scroll', 'menuList', 'menuChoose'];

/**
 * The target app's own menus (Phase C; the owner's decision of 2026-09-28: "Let's allow the menu clicks please"). A helper without them
 * still clicks; main offers no `menu` tool call on it. In the helper's order (HelperCore menuFeatures; MenuRulesTests pins them).
 */
export const MENU_FEATURES: readonly HelperMethod[] = ['menuList', 'menuChoose'];

/** Main's per-request budgets (§5.21). Two timeouts in a row mark the helper unhealthy, and main restarts it. */
export const HELPER_TIMEOUTS_MS = {
  screenshot: 10_000,
  input: 5_000,
  requestPermission: 60_000,
  default: 3_000,
} as const;
/**
 * After main's own timeout of an action (click, drag, scroll, a menu choice) it tells the helper to stop, and still takes the helper's
 * own answer to the action for this long (HelperClient `request`'s `lateMs`; the sixth review): a stop lets a drag go within about
 * 1.5 s — a drop's look of up to 300 ms, the way back and a look at the start, the half-second wait over a covered start and one look
 * after it —, and that answer (`stopped` with `letGoAtDrop`, or `dropCovered` and what was there; done; a refusal) is what main audits
 * and answers. None within it: a bare `timeout`, `ACTION_CUT_SHORT`. Until then the session keeps the Mac.
 */
export const HELPER_LATE_ANSWER_MS = 2_000;
/** The helper gives a menu method MenuRules' 3 s watchdog; main waits the input budget. */
const INPUT_METHODS: ReadonlySet<string> = new Set(['click', 'drag', 'scroll', 'keys', 'type', 'activate', 'menuList', 'menuChoose']);

export function timeoutFor(method: string): number {
  if (method === 'screenshot' || method === 'patch' || method === 'captureDisplayForTest') return HELPER_TIMEOUTS_MS.screenshot;
  if (method === 'requestPermission') return HELPER_TIMEOUTS_MS.requestPermission;
  if (INPUT_METHODS.has(method)) return HELPER_TIMEOUTS_MS.input;
  return HELPER_TIMEOUTS_MS.default;
}

export type HelperRequest = { id: number; m: string; p?: Record<string, unknown> };
export type HelperResponse =
  | { id: number; ok: true; r?: unknown }
  | { id: number; ok: false; e: { code: string; message: string; data?: Record<string, unknown> } };
export type HelperEvent = { ev: string; d: Record<string, unknown> };
export type HelperInbound = { kind: 'response'; frame: HelperResponse } | { kind: 'event'; frame: HelperEvent } | { kind: 'other' };

/** A frame the codec cannot accept; the connection must be closed. */
export class FrameError extends Error {
  readonly code: 'oversize' | 'not_object' | 'bad_json';
  constructor(code: 'oversize' | 'not_object' | 'bad_json', message: string) {
    super(message);
    this.name = 'FrameError';
    this.code = code;
  }
}

export function encodeFrame(body: Record<string, unknown>): Buffer {
  const json = Buffer.from(JSON.stringify(body), 'utf8');
  if (json.length > MAX_FRAME_BYTES) throw new FrameError('oversize', `A ${json.length}-byte frame is over the ${MAX_FRAME_BYTES}-byte limit`);
  const head = Buffer.alloc(4);
  head.writeUInt32BE(json.length, 0);
  return Buffer.concat([head, json]);
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Reassembles frames from socket chunks. `push` returns every complete frame so far, or throws FrameError. */
export class FrameDecoder {
  private buf: Buffer = Buffer.alloc(0);
  private readonly max: number;

  constructor(max: number = MAX_FRAME_BYTES) {
    this.max = max;
  }

  push(chunk: Buffer): Record<string, unknown>[] {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    const out: Record<string, unknown>[] = [];
    for (;;) {
      if (this.buf.length < 4) return out;
      const length = this.buf.readUInt32BE(0);
      // Refused from the header alone: waiting for 4 GB to arrive before saying no would be the attack.
      if (length > this.max) throw new FrameError('oversize', `A frame of ${length} bytes is over the ${this.max}-byte limit`);
      if (this.buf.length < 4 + length) return out;
      const body = this.buf.subarray(4, 4 + length);
      this.buf = this.buf.subarray(4 + length);
      let value: unknown;
      try {
        value = JSON.parse(body.toString('utf8'));
      } catch {
        throw new FrameError('bad_json', 'A frame is not valid JSON');
      }
      if (!isObject(value)) throw new FrameError('not_object', 'A frame is not a JSON object');
      out.push(value);
    }
  }

  /** Bytes held for a frame that has not finished arriving. */
  get pending(): number {
    return this.buf.length;
  }
}

/** Classifies a decoded frame from the helper, leniently: a response needs a numeric id and a boolean ok, an event a string name. */
export function classifyInbound(frame: Record<string, unknown>): HelperInbound {
  if (typeof frame.id === 'number' && typeof frame.ok === 'boolean') {
    if (frame.ok) return { kind: 'response', frame: { id: frame.id, ok: true, r: frame.r } };
    const e = isObject(frame.e) ? frame.e : {};
    return {
      kind: 'response',
      frame: {
        id: frame.id, ok: false,
        e: {
          code: typeof e.code === 'string' ? e.code : 'internal', message: typeof e.message === 'string' ? e.message : '',
          ...(isObject(e.data) ? { data: e.data } : {}),
        },
      },
    };
  }
  if (typeof frame.ev === 'string') return { kind: 'event', frame: { ev: frame.ev, d: isObject(frame.d) ? frame.d : {} } };
  return { kind: 'other' };
}
