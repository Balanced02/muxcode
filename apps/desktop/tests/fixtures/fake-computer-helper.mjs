#!/usr/bin/env node
// fake-computer-helper.mjs: a dependency-free stand-in for MuxCode Computer Helper, speaking the same wire (docs/ARCHITECTURE.md
// §5.21, src/main/computer/wire.ts), so unit, integration and E2E tests never need the Swift helper, a signature or a TCC grant.
// Main SPAWNS it (MUXCODE_COMPUTER_HELPER=fake:<path>, unpackaged builds only) and skips peercheck for it.
//
// Env
//   MUXCODE_COMPUTER_SOCKET   the socket to listen on (required; a stale socket file there is replaced, as the real helper does)
//   FAKE_HELPER_WORLD         a JSON file, re-read on EVERY request, so a test can change the world while the fake runs
//   FAKE_HELPER_LOG           a JSONL file: one line per request ({t, pid, m, p}) and per lifecycle event ({t, pid, event}); the
//                             `start` line lists leakedKeys: any CLAUDE*/ANTHROPIC_*, AI_AGENT, NODE_OPTIONS or DEBUG in its env
//
// World (every key optional)
//   build 'dev' | 'release' (dev)       helperVersion (default: the appVersion hello sends)   protocol (1)
//   responsibleSelf true | false | null (true)   standalone true | false (true: false is a helper inside another app's bundle, which
//   refuses all but hello and quit, as the real one does — TF 5.17)   features (['ping', 'quit', 'status'])
//   tcc {screenRecording, accessibility} ('denied')   secureInput (false)   fuses ('open')   peerRefusals (0)
//   crashOn "<method>#<n>" (exit 1 on this process's n-th call of method; "#*" every call)
//   delay {"<method>": ms} (answer that method ms late; requests after it are answered first, as the real helper's async methods are)
//   hang "<method>" | ["<method>", …] (never answer)   oversizeOn "<method>" (answer with a frame header over the limit)
//   events [{ev, d}] (sent right after a successful hello)   emitOn {"<method>": [{ev, d}]} (sent after answering that method)
//   refuse true (close every connection unanswered, as for a peer
//   that fails the signature check, and count it in peerRefusals)   idleExitMs (30000)   exitDelayMs (0: after answering `quit`, the
//   process exits this much later, its socket still bound, as the real helper lets go of what it holds before it ends)
//   Phase B (view only):
//   displays [{id, frame, visibleFrame, scale, main}] (one 1512 × 982 display, id 1, scale 2)
//   apps [{bundleId, name, teamId, pid, category, signed, platform, cdhash, active, hidden, enclosing}] (Finder, Preview, Notes); `cdhash`
//   names an app that is neither Apple's nor a team's, as the real helper reports it; `enclosing` the bundle ids of the apps its bundle
//   sits inside, outermost first ([]) — like the real helper, `windows`, `watch` and `screenshot` leave out a process inside a
//   never-listed app, and a `null` entry (an app around it the helper could not identify) hides the app from `apps` and `resolveApp`
//   installed [{bundleId, name, teamId, category, signed, platform, regular, enclosing}] (apps resolveApp finds that are not running;
//   `regular` false for a menu bar or background app, LSUIElement / LSBackgroundOnly — a running app in `apps` is regular unless it says so)
//   windows [{id, bundleId, pid, frame, displayId, title, onScreen, layer}] (one window per running app; `pid` names the owner when
//   two apps share a bundle id, else it is the first app with that id). `windows`, `watch` and `screenshot` take `apps`
//   [{bundleId, teamId, platform, cdhash?}] and count a window only when its owner's bundle id AND signer match one of them
//   policy {never: {exact, prefix}} (the helper's sealed computer-policy.json; tests write computerPolicyDocument(); a small built-in
//   list otherwise) — the fake refuses a never-listed app in `screenshot` exactly as the real helper does, so a main-side bug that
//   forwards one shows up as a helper refusal
//   keyWatch true | false (default: whether tcc.accessibility is 'granted')   overlaySharing 0 | 1 (0: the overlays are protected)
//   `screenshot` fits the crop into `maxEdge` and, when asked, `maxTokens` visual tokens (⌈w / 28⌉ · ⌈h / 28⌉), as HelperCore
//   Geometry.fit does (the review's finding 6); ignoreMaxTokens true: an older helper that fits the edge only
//   emitNow [{id, ev, d}] (polled every 100 ms; each id is sent once — escape presses, tcc changes, windows)
//   Phase C (click; the real helper's decisions are HelperCore Targeting.swift, mirrored here in order — a point within 8 pt of a
//   display's corner is `corner`, as Targeting.isCorner has it, and so is a drag whose way there or back passes one, with
//   e.data.path, as Targeting.pathRefusal has it; a point within 2 pt of a display's outer edge is `edge`, as Targeting.isEdge has it,
//   a drag's way the same — the re-check's review):
//   untrusted true (the helper lacks Accessibility, whatever tcc says; default: tcc.accessibility isn't 'granted') — elementAt,
//   focused, click, drag and scroll then answer `no_accessibility` before anything else, and nothing is posted
//   `windows` is front to back: the first on-screen window containing a point takes a click — an overlay main named is skipped only
//   while it is MuxCode's own (its bundle id never-listed as `muxcode`), as the real helper skips only the peer's (Targeting.isOverlay)
//   covered true | {bundleId, name?, pid?} (another app's window is on top at every point: `covered`, and e.data.hit names it)
//   stale true (the window at every point moved 10 pt since the shot: `stale` when main sent expect.windows); `expect.front` (one window
//   id per point, as main sends it) must name the window on top at each point, else `stale` (a window raised over it since the shot);
//   each `stale` says what changed with e.data {hit, change: 'appeared' | 'moved' | 'resized' | 'raised'} (HelperCore StaleChange);
//   changesWhileChecked {change: 'changing' | 'slow', hit?: 'none' | {bundleId, name?, pid?}} (every point passed, then what is there
//   changed while the helper read the menu or the page there, or its look took too long — HelperCore Targeting.pointsRefusal: `stale`
//   with e.data.change, and e.data.hit what is at the first point after the second look: only the desktop ('none'), another app's
//   window, or — absent — the hit that passed);
//   an `expect` with more than 64 windows or 8 front ids is `bad_request`, as HelperCore ExpectParams parses it; expectRejected true (a
//   helper that reads the wire otherwise — older or newer: click, drag and scroll answer `bad_request`, nothing posted)
//   owner {active, mouseIdleMs?, keyIdleMs?, front?} (activity, and `owner` events while `watch {owner: true}` runs: the first reading
//   and each change of active, polled every 100 ms)   ownerButton true (the owner holds a mouse button: input is `owner_active`,
//   e.data.owner 'pressing')   ownerActiveAtPost true (the owner moved the mouse or typed after main's hold last read `activity`, which
//   still reads idle: input is `owner_active`, e.data.owner 'active' — the helper's own reading right before its first event)
//   finderItemsAt {"x,y": 'app' | 'program' | 'never' | 'unreadable'} (in Finder — or another file manager, FILE_MANAGERS below; the
//   final review's re-check —, the item a double click or a drag's drop at that exact
//   global point would open: `opens_item` with e.data.item, nothing posted — HelperCore FinderRules, the review's finding 14; at a
//   drag's start only 'unreadable' counts — an item or a control with no address among it, the re-check's review —: `opens_item`
//   with e.data {item: 'unreadable', at: 'start'} — FinderRules.startRefusal —, read before the drop's, as the real helper's step 3b
//   comes before its 3c (the fifth review); a marked point is a complete read: what the real helper refuses at a drop because its
//   read was cut short can't be told apart here)
//   finderChromeAt {"x,y": 'chrome' | 'title'} (in Finder or another file manager, the window's own chrome at that exact global point,
//   FinderRead.chrome — 'title' its title, FinderRead.title; the fourth review —: a drag starts there whatever finderItemsAt says (it
//   carries no file, and where it lets go is held to the window alone: no finderStartChangesAt); a drag from chrome may end on chrome
//   (the fifth review); chrome at a double click's point, or at the drop of a drag from anything else, is refused `opens_item`
//   'unreadable'. From 'chrome' (not the title) a drop point finderItemsAt marks isn't refused before the move: it is held to the
//   window's chrome under the pointer at the drop, which follows it — the drag goes —, unless finderChromeUnmoved is true or
//   finderChangesAt names that point: then the drop is taken back, `opens_item` with {partial, dragReturned, item} (the item it was
//   held for; FinderRules.chromeHold, FinderLookAgain.unmoved; the sixth review), logged {event: 'posted', partial: true}. From
//   'title' a marked drop point is refused before the move as any drop's)
//   finderChangesAt {"x,y": 'app' | 'program' | 'never' | 'unreadable' | 'other' | 'moving'} (in Finder, the item there changes once the
//   action has begun — the first click opened a column, the drag scrolled the view — and the helper reads it again right before the
//   press or release that opens it, HelperCore FinderRules.lookAgain: a double click's second press is refused, `opens_item` with
//   e.data.item ('other' — another item, or at a drop no item where the first read found one, FinderLookAgain.noItem —, and 'moving' —
//   the view still moving between its two reads a moment apart, the final review's re-check —: `stale`) and partial; a drag's drop is
//   taken back the same way with dragReturned — except 'unreadable', which at a drop goes on the first read — each logged
//   {event: 'posted', partial: true}; the final review)
//   finderStartChangesAt {"x,y": 'app' | 'program' | 'never' | 'unreadable' | 'other'} (in Finder, another item — or no item where the
//   drag started on one: 'other' — has come under a drag's start — the drag scrolled the view, a folder spring-loaded — or what is there
//   can't be told ('unreadable': Finder's own window or application answering there, maybe the drag's image), when the helper lets the
//   drag go there: a take-back (finderChangesAt,
//   changesMidAction) or a stop cutting it short (`delay`) answers e.data {dropCovered: true, dragReturned: false, droppedOnItem}
//   instead of dragReturned, and is logged {event: 'posted', partial: true}: HelperCore InputRun.letGo held to the item it started on,
//   FinderRules.lookAgainRefusal at letGo; the final review's re-check)
//   controlsAt {"x,y": 'AXButton' | 'AXCheckBox' | …} (in any app, the control that tracks the mouse under that exact global point, as
//   HelperCore ControlRules reads it: a drag starting there is `control` with e.data {role, at: 'start'}, nothing posted — a take-back
//   or a stop, letting go there, would press it; the re-check's review. A click there goes as ever)
//   patchChanges true (every patch hashes differently; otherwise the same world gives the same hash of what its square shows — the
//   scope's on-screen windows that reach into it, as the real patch draws only those, so a window away from the square changes nothing)
//   patchChangesAt [{x, y}] (only a patch whose square holds one of these global points hashes differently each time: the content there
//   changed, as a scrolled list)
//   elementLabels {"x,y": "Continue"} (the label elementAt and click report at that exact global point)
//   focused {pid, bundleId, role, subrole, secure}   postEvents 'granted' | 'denied' (status)
//   grantsAtLaunch true: the grants as the real helper holds them (TF 5.17, the owner's Mac, 2026-09-29; HelperCore GrantHistory) —
//   posting is what this PROCESS read at its launch (macOS answers CGPreflightPostEventAccess from a process's first reading), so with
//   tcc.accessibility denied at launch `status.postEvents` stays 'denied' and click, drag and scroll answer `no_accessibility` however
//   the world's tcc changes (world.postEvents still wins when set); the owner watch's tap is made only when a `watch {owner: true}`
//   finds Accessibility granted, and kept (activity's `source`); `status.relaunch` is true once Accessibility is granted and this
//   process read it denied at any request since its launch (`status.deniedSinceLaunch` says the latter alone); and, like the real
//   TccWatch, a `tcc` event {screenRecording, accessibility, relaunch} whenever the world's tcc changes after hello (polled every
//   100 ms; tccWatch false: none, as before the real poll's next tick). A relaunched fake reads the world anew: granted from its
//   launch, it posts, and never asks again.
//   relaunch true (with grantsAtLaunch: status.relaunch and every tcc event's `relaunch` say true whatever this process read — a faulty
//   helper that asks with Accessibility granted from its launch)
//   FAKE_HELPER_LOG gets one {event: 'posted', m, …} line per input action that went through, with its exact global points
//   (at, or from/to), button, count, mods, dx/dy and expect — what the real helper would have posted; a refused action gets none.
//   changesMidAction true | {bundleId, name?, pid?} (another app's window comes over the point once the action has begun: the helper
//   looks again before every press, a drag's drop and each scroll event — HelperCore InputRun. A click's press is refused after the
//   move: `covered`, nothing pressed; a double click's second press, or a scroll's second event: `covered` with e.data.partial, and a
//   drag's drop: taken back to where it started, `covered` with e.data.partial and dragReturned — each logged {event: 'posted',
//   partial: true, …} since part of it went); with `overStart: true` that window lies over the drag's start as well, and the drag is let
//   go there all the same: e.data {dropCovered: true, dragReturned: false, droppedOn} (HelperCore InputRun.letGo; the re-review)
//   stopLetsGoOver {bundleId, name?, pid?}: a drag a `stop` cuts short had begun (logged {event: 'posted', partial: true}) and another
//   app's window lay over its start: `stopped` with e.data {dropCovered: true, dragReturned: false, droppedOn} (InputRun.letGo)
//   stopLetsGoAtDrop true: a drag a `stop` cuts short came while its drop was looked at in Finder, and that look found an empty spot of
//   the very view the drag started in (FinderLookAgain.ownView): let go right there (logged {event: 'posted', partial: true}),
//   `stopped` with e.data {dragReturned: false, letGoAtDrop: true} (InputRun's dropInOwnView; the fifth review)
//   Like InputPoster.cancel: a `stop` (or a disconnect) cuts short every input action or menu choice still waiting on `delay` — it
//   answers `stopped`, posts and presses nothing, and logs {event: 'cut', m} — as the real helper stops one between two of its events.
//   lateAnswer {"<method>": ms}: the action is done at once (posted, or pressed) but answered ms later — an action the helper finished
//   before a `stop` reached it; the stop changes nothing then.
//   A window at layer 24 or 25 is the menu bar strip (`menu_bar`); one at layer 101 is a menu its app has open, and a click there asks
//   menuItemsAt {"x,y": {chain: [item, …submenus, menu bar item?], menuBar?, menuBarIndex?, reachedTop?} | null} about the item (null:
//   unreadable; absent: an ordinary item; menuBar true: it hangs from a menu bar menu, whose index must then be known; reachedTop false:
//   a read failed on the way up, so the walk stopped short of the top — refused as unreadable unless it already read the Apple menu)
//   exactly as HelperCore MenuRules.pointRefusal does. `windows`, `watch` and `screenshot` list only app content layers (0-19, 101).
//   pagesAt {"x,y": 'extension' | 'passwords' | 'manager' | 'unreadable'} (the review's finding 15; HelperCore PageRules): a point of a
//   browser's window (BROWSERS below, as @shared/computer's) that is a browser extension's own page, a page of saved passwords, a
//   password manager's control, or what couldn't be read there — `password_manager` with e.data {hit, page}; a menu item named after a
//   password manager (PASSWORD_MANAGER_NAMES, whole words) is `password_manager` too, in an open menu and in menuList / menuChoose.
//   Menus (the owner's decision of 2026-09-28; HelperCore MenuRules, mirrored): menus {"<bundleId>": [{title, enabled?, checked?, items?}]}
//   — the menu bar's menus, the Apple menu first (a default tree otherwise: Apple, the app's menu with Services, File, Edit, Window,
//   Help). menuList / menuChoose read and press the expected pid's tree; FAKE_HELPER_LOG gets one {event: 'pressed', m: 'menuChoose',
//   path, expect} line per choice that went through. menuHang true: the app doesn't answer (`timeout`).
//
// Like the real helper: one controller (a second connection's first request is answered `busy`, then closed); `hello` first (every
// other method but `quit` is `bad_request` before it); `responsibleSelf: false` refuses everything but hello and quit; `quit` answers
// and exits; with no controller for idleExitMs it removes its socket and exits; a frame over 32 MiB or not a JSON object closes the
// connection. Phase A's hello, ping, status and quit, Phase B's view-only methods (see VIEW_FEATURES in wire.ts) and Phase C's click
// methods (CLICK_FEATURES) and menu methods (MENU_FEATURES).

import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, lstatSync, readFileSync, unlinkSync } from 'node:fs';
import net from 'node:net';
import { deflateSync } from 'node:zlib';

const MAX_FRAME_BYTES = 32 * 1024 * 1024;
const socketPath = process.env.MUXCODE_COMPUTER_SOCKET;
if (!socketPath) {
  process.stderr.write('fake-computer-helper: MUXCODE_COMPUTER_SOCKET is not set\n');
  process.exit(2);
}

const log = (entry) => {
  if (!process.env.FAKE_HELPER_LOG) return;
  try {
    appendFileSync(process.env.FAKE_HELPER_LOG, `${JSON.stringify({ t: Date.now(), pid: process.pid, ...entry })}\n`);
  } catch {
    // a test that removed its temp dir
  }
};

const world = () => {
  if (!process.env.FAKE_HELPER_WORLD) return {};
  try {
    const w = JSON.parse(readFileSync(process.env.FAKE_HELPER_WORLD, 'utf8'));
    return w && typeof w === 'object' ? w : {};
  } catch {
    return {};
  }
};

const encode = (body) => {
  const json = Buffer.from(JSON.stringify(body), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32BE(json.length, 0);
  return Buffer.concat([head, json]);
};

/** Frames out of a stream of chunks; null once the stream is broken (oversize, not JSON, not an object). */
const decoder = () => {
  let buf = Buffer.alloc(0);
  return (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    const out = [];
    while (buf.length >= 4) {
      const n = buf.readUInt32BE(0);
      if (n > MAX_FRAME_BYTES) return null;
      if (buf.length < 4 + n) break;
      let value;
      try {
        value = JSON.parse(buf.subarray(4, 4 + n).toString('utf8'));
      } catch {
        return null;
      }
      buf = buf.subarray(4 + n);
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      out.push(value);
    }
    return out;
  };
};

let controller = null;
let refusals = 0;
let idleTimer = null;
const calls = new Map();

// ---- Phase B: the world the view-only methods read ------------------------------------------------------------------------------
const PHASE_A = ['ping', 'quit', 'status'];
const VIEW = ['displays', 'apps', 'resolveApp', 'icon', 'windows', 'watch', 'unwatch', 'setOverlays', 'screenshot', 'requestPermission', 'keyWatch', 'stop'];
const CLICK = ['hitTest', 'elementAt', 'focused', 'patch', 'activity', 'click', 'drag', 'scroll'];
const MENU = ['menuList', 'menuChoose'];
const ACCESSIBILITY = new Set(['elementAt', 'focused', 'click', 'drag', 'scroll', 'menuList', 'menuChoose']);
const INPUT = new Set(['click', 'drag', 'scroll', 'menuChoose']);
const DEFAULT_DISPLAYS = [{ id: 1, frame: { x: 0, y: 0, w: 1512, h: 982 }, visibleFrame: { x: 0, y: 33, w: 1512, h: 890 }, scale: 2, main: true }];
const DEFAULT_APPS = [
  { bundleId: 'com.apple.finder', name: 'Finder', teamId: null, pid: 4101, category: null, signed: true, platform: true },
  { bundleId: 'com.apple.Preview', name: 'Preview', teamId: null, pid: 4102, category: 'public.app-category.productivity', signed: true, platform: true, active: true },
  { bundleId: 'com.apple.Notes', name: 'Notes', teamId: null, pid: 4103, category: 'public.app-category.productivity', signed: true, platform: true },
];
const DEFAULT_WINDOWS = [
  { id: 201, bundleId: 'com.apple.Preview', frame: { x: 120, y: 90, w: 900, h: 640 }, displayId: 1, title: 'Report.pdf' },
  { id: 202, bundleId: 'com.apple.Notes', frame: { x: 700, y: 200, w: 600, h: 500 }, displayId: 1, title: 'Groceries' },
  { id: 203, bundleId: 'com.apple.finder', frame: { x: 40, y: 60, w: 500, h: 400 }, displayId: 1, title: 'Documents' },
];
const BUILT_IN_NEVER = { exact: { 'app.muxcode': 'muxcode', 'com.apple.passwords': 'passwords', 'com.apple.systempreferences': 'systemSettings' },
  prefix: [['app.muxcode.', 'muxcode'], ['com.anthropic.', 'anthropic'], ['com.1password.', 'passwords']] };
const lower = (x) => String(x ?? '').toLowerCase();
const view = { overlays: [], stopBar: null, watching: null, watchKey: '', keyWatch: false, sent: new Set(), owner: false, ownerLast: undefined, patches: 0,
  inputGen: 0, ownerTap: false, tccLast: undefined };
/** world.grantsAtLaunch: this process's own readings (HelperCore GrantHistory), the first taken now, at its launch. */
const grants = (() => {
  const atLaunch = world().tcc?.accessibility === 'granted';
  return { atLaunch, deniedSeen: !atLaunch };
})();
/** Every request and every poll reads Accessibility, as the real helper's gate and tcc poll do. */
const noteAccessibility = (w) => {
  if (w.tcc?.accessibility !== 'granted') grants.deniedSeen = true;
};
/** status.relaunch (world.grantsAtLaunch): granted now, read denied since this process started. */
const relaunchForGrant = (w) => w.relaunch === true || (w.tcc?.accessibility === 'granted' && grants.deniedSeen);

const displaysOf = (w) => (Array.isArray(w.displays) && w.displays.length ? w.displays : DEFAULT_DISPLAYS);
const appsOf = (w) => (Array.isArray(w.apps) ? w.apps : DEFAULT_APPS).map((a) => ({
  pid: 0, teamId: null, category: null, signed: true, platform: a.teamId == null && a.signed !== false, cdhash: null, active: false, hidden: false,
  bundlePath: `/Applications/${a.name ?? a.bundleId}.app`, name: a.bundleId, enclosing: [], ...a,
}));
/** Whether an app sits inside an app the helper could not identify (a null in `enclosing`): the real helper leaves it out. */
const hiddenNested = (a) => Array.isArray(a.enclosing) && a.enclosing.some((id) => typeof id !== 'string');
/** Whether an app sits inside a never-listed app's bundle (or one the helper could not identify): never listed or captured. */
const nestedInNever = (w, a) => Array.isArray(a.enclosing) && a.enclosing.some((id) => typeof id !== 'string' || neverOf(w, id));
const windowsOf = (w) => (Array.isArray(w.windows) ? w.windows : DEFAULT_WINDOWS);
const neverOf = (w, bundleId) => {
  const policy = w.policy?.never ?? BUILT_IN_NEVER;
  const id = lower(bundleId);
  if (policy.exact?.[id]) return policy.exact[id];
  for (const [prefix, reason] of policy.prefix ?? []) if (id.startsWith(prefix)) return reason;
  return undefined;
};
/** Who signed an app, as the real helper compares it: Apple, a (verified) team, or neither — then its cdhash. */
const signerOfApp = (a) => (a.platform ? 'apple' : a.teamId && a.signed !== false ? `team:${a.teamId}` : `unsigned:${lower(a.cdhash)}`);
const signerOfIdentity = (i) => (i.platform === true ? 'apple' : typeof i.teamId === 'string' ? `team:${i.teamId}` : `unsigned:${lower(i.cdhash)}`);
/** A request's scope: `apps` [{bundleId, teamId, platform, cdhash?}] — a window counts only when its owner's bundle id AND signer match. */
const scopeOf = (p) => {
  const apps = Array.isArray(p.apps) ? p.apps.filter((i) => i && typeof i.bundleId === 'string') : [];
  return { ids: apps.map((i) => i.bundleId), admits: (a) => apps.some((i) => lower(i.bundleId) === lower(a.bundleId) && signerOfIdentity(i) === signerOfApp(a)) };
};
/** HelperCore Geometry.isAppContentLayer: an app's own windows (0-19) and its open menus (101); never the menu bar strip or the Dock. */
const contentLayer = (layer) => (layer >= 0 && layer < 20) || layer === 101;
/** The world's on-screen windows a scope admits. A window names its owner by `pid`, else the first app with its bundle id. */
const helperWindows = (w, scope) => {
  const apps = appsOf(w);
  return windowsOf(w).flatMap((x) => {
    const owner = (x.pid ? apps.find((a) => a.pid === x.pid) : undefined) ?? apps.find((a) => lower(a.bundleId) === lower(x.bundleId));
    if (!owner || !scope.admits(owner) || view.overlays.includes(x.id) || nestedInNever(w, owner) || !contentLayer(x.layer ?? 0)) return [];
    return [{
      id: x.id, pid: owner.pid ?? 0, bundleId: x.bundleId, frame: x.frame, layer: x.layer ?? 0,
      onScreen: x.onScreen !== false, displayId: x.displayId ?? 1, sharing: 1, ...(x.title ? { title: x.title } : {}),
    }];
  });
};
const COLOURS = [[0xd9, 0x77, 0x57], [0x6a, 0x9b, 0xcc], [0x78, 0x8c, 0x5d], [0xbc, 0x8c, 0xff]];
/** A PNG of w × h pixels: black, with each rect painted in its own flat colour. */
function png(w, h, rects) {
  const row = w * 3 + 1;
  const raw = Buffer.alloc(row * h);
  rects.forEach((r, i) => {
    const [cr, cg, cb] = COLOURS[i % COLOURS.length];
    for (let y = Math.max(0, r.y); y < Math.min(h, r.y + r.h); y++) {
      for (let x = Math.max(0, r.x); x < Math.min(w, r.x + r.w); x++) {
        const o = y * row + 1 + x * 3;
        raw[o] = cr; raw[o + 1] = cg; raw[o + 2] = cb;
      }
    }
  });
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body), 0);
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const union = (rects) => {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) - x, h: Math.max(...rects.map((r) => r.y + r.h)) - y };
};
/** HelperCore Geometry.visualTokens and Geometry.fit: the edge, the display's own pixels, then the visual-token budget if asked. */
const visualTokens = (w, h) => Math.ceil(w / 28) * Math.ceil(h / 28);
function fitShot(cw, ch, native, maxEdge, maxTokens) {
  const scale = Math.min(native, maxEdge / Math.max(cw, ch));
  const width = Math.max(1, Math.round(cw * scale));
  const height = Math.max(1, Math.round(ch * scale));
  if (!(maxTokens >= 1) || visualTokens(width, height) <= maxTokens) return { width, height, scale };
  const long = Math.max(cw, ch);
  const short = Math.min(cw, ch);
  const size = (l) => {
    const s = Math.max(Math.round((l * short) / long), 1);
    return cw >= ch ? [l, s] : [s, l];
  };
  let lo = 1;
  let hi = Math.max(width, height);
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    const [a, b] = size(mid);
    if (visualTokens(a, b) <= maxTokens) lo = mid;
    else hi = mid;
  }
  const [fw, fh] = size(lo);
  return { width: fw, height: fh, scale: fw / cw };   // the real helper reports the picture's width over the crop's
}
const clampTo = (r, d) => {
  const x = Math.max(r.x, d.x);
  const y = Math.max(r.y, d.y);
  return { x, y, w: Math.max(0, Math.min(r.x + r.w, d.x + d.w) - x), h: Math.max(0, Math.min(r.y + r.h, d.y + d.h) - y) };
};

// ---- Phase C: what is at a point, and whether the helper would act there (Targeting.swift, in its order) ---------------------------
const inRect = (p, r) => p.x >= r.x && p.x < r.x + r.w && p.y >= r.y && p.y < r.y + r.h;
const isPoint = (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y);
const untrustedIn = (w) => w.untrusted === true || w.tcc?.accessibility !== 'granted';
/** Targeting.isCorner: within 8 pt of a display's corner, along both edges (a hot corner; the re-review). */
const isCorner = (pt, f) => Math.min(pt.x - f.x, f.x + f.w - pt.x) < 8 && Math.min(pt.y - f.y, f.y + f.h - pt.y) < 8;
/**
 * Targeting.isEdge: within 2 pt of an edge of display frame `f` past which lies no display of `w` (the Dock, a full-screen app's menu
 * bar; the re-check's review); an edge another display continues past is no edge.
 */
const isEdge = (w, pt, f) => [
  [pt.x - f.x < 2, { x: f.x - 0.5, y: pt.y }], [f.x + f.w - pt.x < 2, { x: f.x + f.w + 0.5, y: pt.y }],
  [pt.y - f.y < 2, { x: pt.x, y: f.y - 0.5 }], [f.y + f.h - pt.y < 2, { x: pt.x, y: f.y + f.h + 0.5 }],
].some(([near, past]) => near && !displaysOf(w).some((d) => inRect(past, d.frame)));
/** HelperCore InputPlan.dragPath: the points a drag moves through after `from`, at most 24 pt apart, 4-24 of them, the last `to`. */
function dragPath(from, to) {
  const count = Math.min(Math.max(Math.ceil(Math.hypot(to.x - from.x, to.y - from.y) / 24), 4), 24);
  return Array.from({ length: count }, (_, k) => (k + 1 === count ? to
    : { x: from.x + (to.x - from.x) * ((k + 1) / count), y: from.y + (to.y - from.y) * ((k + 1) / count) }));
}
/** wire.ts HelperHit for a point. */
function hitAt(w, pt) {
  const display = displaysOf(w).find((d) => inRect(pt, d.frame));
  const none = { window: null, muxcode: false, never: null };
  if (!display) return { kind: 'offDisplay', displayId: null, ...none };
  if (isCorner(pt, display.frame)) return { kind: 'corner', displayId: display.id, ...none };
  if (isEdge(w, pt, display.frame)) return { kind: 'edge', displayId: display.id, ...none };
  const bar = view.stopBar;
  if (bar && inRect(pt, { x: bar.x - 4, y: bar.y - 4, w: bar.w + 8, h: bar.h + 8 })) return { kind: 'stopBar', displayId: display.id, ...none };
  const apps = appsOf(w);
  const overlay = (x) => view.overlays.includes(x.id) && neverOf(w, x.bundleId ?? '') === 'muxcode';
  let win = windowsOf(w).find((x) => x.onScreen !== false && !overlay(x) && inRect(pt, x.frame));
  if (w.covered) {
    const c = typeof w.covered === 'object' ? w.covered : { bundleId: 'com.apple.Notes', name: 'Notes', pid: 4999 };
    win = { id: 9999, bundleId: c.bundleId, pid: c.pid ?? 4999, name: c.name, frame: { x: pt.x - 50, y: pt.y - 50, w: 100, h: 100 } };
  }
  if (!win) return { kind: 'none', displayId: display.id, ...none };
  const owner = (win.pid ? apps.find((a) => a.pid === win.pid) : undefined) ?? apps.find((a) => lower(a.bundleId) === lower(win.bundleId));
  const bundleId = owner?.bundleId ?? win.bundleId ?? null;
  const never = (bundleId && neverOf(w, bundleId)) || (owner && nestedInNever(w, owner) ? 'inside a never-listed app' : null) || null;
  const frame = w.stale ? { ...win.frame, x: win.frame.x + 10 } : win.frame;
  return {
    kind: 'window', displayId: display.id,
    window: { id: win.id, pid: owner?.pid ?? win.pid ?? 0, bundleId, name: owner?.name ?? win.name ?? null, frame, layer: win.layer ?? 0 },
    muxcode: never === 'muxcode', never,
  };
}
const sameFrame = (a, b) => ['x', 'y', 'w', 'h'].every((k) => Math.abs(a[k] - b[k]) <= 0.5);
/** wire.ts HelperHit of another app's window `c` ({bundleId, name?, pid?}) lying over `at`. */
const coveringHit = (c, at) => ({ kind: 'window', displayId: 1, window: { id: 9998, pid: c.pid ?? 4999, bundleId: c.bundleId, name: c.name ?? null,
  frame: { x: at.x - 50, y: at.y - 50, w: 100, h: 100 }, layer: 0 }, muxcode: false, never: null });
/** HelperCore ExpectParams.parse: a pid and a bundle id, at most 64 `windows` and 8 `front` (a longer list is a bad request). */
function expectShapeOk(expect) {
  if (!expect || !Number.isInteger(expect.pid) || expect.pid < 1 || typeof expect.bundleId !== 'string' || !expect.bundleId) return false;
  if (expect.windows !== undefined && expect.windows !== null && (!Array.isArray(expect.windows) || expect.windows.length > 64)) return false;
  if (expect.front !== undefined && expect.front !== null && (!Array.isArray(expect.front) || expect.front.length > 8)) return false;
  return true;
}
/** Why the helper wouldn't act at these points for `expect`: [code, message, data?], or null. */
function inputRefusal(w, points, expect) {
  if (!expectShapeOk(expect) || w.expectRejected === true) {
    return ['bad_request', 'The input methods need expect: {pid, bundleId, windows?: [{id, frame}], front?: [id]}.'];
  }
  const expectNever = neverOf(w, expect.bundleId);
  if (expectNever === 'muxcode') return ['muxcode', 'The helper never acts on MuxCode or on itself.'];
  if (expectNever) return ['never_app', `${expect.bundleId} is on MuxCode's never list (${expectNever}), so the helper won't act in it.`];
  // expect.front: the window the shot showed in front at each point, one per point (Targeting.frontWindows).
  const front = expect.front === undefined || expect.front === null ? null : expect.front;
  if (front !== null && (!Array.isArray(front) || front.length !== points.length || !front.every((id) => Number.isInteger(id) && id >= 0))) {
    return ['bad_request', 'expect.front names one window per point of the action.'];
  }
  for (const [i, pt] of points.entries()) {
    const hit = hitAt(w, pt);
    const at = `(${pt.x}, ${pt.y})`;
    const refuse = (code, message) => [code, message, { hit }];
    if (hit.kind === 'offDisplay') return refuse('off_display', `${at} is on no display.`);
    if (hit.kind === 'corner') return refuse('corner', `${at} is in a corner of the display, where moving the pointer sets off a hot corner.`);
    if (hit.kind === 'edge') return refuse('edge', `${at} is at the edge of the display, where moving the pointer can bring up the Dock or the menu bar.`);
    if (hit.kind === 'stopBar') return refuse('stop_bar', `${at} is on MuxCode's Stop button.`);
    if (hit.kind === 'none') return refuse('no_window', `Nothing but the desktop is at ${at}.`);
    if (hit.muxcode) return refuse('muxcode', `MuxCode's own window is at ${at}.`);
    if (hit.window.layer === 24 || hit.window.layer === 25) {
      return refuse('menu_bar', `${at} is on the menu bar: an app's menus are chosen by name (menuChoose), never clicked there.`);
    }
    if (hit.window.pid !== expect.pid || lower(hit.window.bundleId) !== lower(expect.bundleId)) {
      return refuse('covered', `${hit.window.bundleId ?? 'another process'} is on top at ${at}, not ${expect.bundleId}.`);
    }
    if (hit.never) return refuse('never_app', `${hit.window.bundleId} is on MuxCode's never list (${hit.never}), so the helper won't act in it.`);
    // HelperCore Targeting.judge: a `stale` says what changed there (e.data.change, StaleChange), which main names.
    const stale = (message, change) => ['stale', message, { hit, change }];
    if (Array.isArray(expect.windows)) {
      const seen = expect.windows.find((x) => x.id === hit.window.id);
      if (!seen) return stale(`A window Claude's screenshot didn't show is at ${at}.`, 'appeared');
      if (!sameFrame(seen.frame, hit.window.frame)) {
        const sameSize = Math.abs(seen.frame.w - hit.window.frame.w) <= 0.5 && Math.abs(seen.frame.h - hit.window.frame.h) <= 0.5;
        return stale(`The window at ${at} moved or changed size since the screenshot.`, sameSize ? 'moved' : 'resized');
      }
    }
    if (front !== null && hit.window.id !== front[i]) {
      return stale(`At ${at} another window is in front of the one Claude's screenshot showed there.`, 'raised');
    }
    // A menu the target has open: the item there, as AX would read it (MenuRules.pointRefusal).
    if (hit.window.layer === 101) {
      const item = w.menuItemsAt && typeof w.menuItemsAt === 'object' ? w.menuItemsAt[`${pt.x},${pt.y}`] : undefined;
      if (item !== undefined) {
        const refusal = menuPointRefusal(item);
        if (refusal) return refusal[0] === 'password_manager' ? [...refusal, { hit, page: 'manager' }] : refuse(refusal[0], refusal[1]);
      }
    } else if (isBrowser(expect.bundleId)) {
      // Any other point of a browser: what is there, as AX would read it (PageRules; the review's finding 15).
      const page = w.pagesAt && typeof w.pagesAt === 'object' ? w.pagesAt[`${pt.x},${pt.y}`] : undefined;
      if (typeof page === 'string' && PAGE_MESSAGES[page]) return ['password_manager', PAGE_MESSAGES[page], { hit, page }];
    }
  }
  // world.changesWhileChecked: what is at the first point changed while the helper read it, or its look took too long (Targeting.pointsRefusal).
  const whileChecked = w.changesWhileChecked;
  if (whileChecked && (whileChecked.change === 'changing' || whileChecked.change === 'slow')) {
    const at = points[0];
    const hit = whileChecked.hit === 'none' ? { kind: 'none', displayId: 1, window: null, muxcode: false, never: null }
      : whileChecked.hit && typeof whileChecked.hit === 'object' ? coveringHit(whileChecked.hit, at) : hitAt(w, at);
    return ['stale', whileChecked.change === 'slow' ? `The helper took too long reading what is at (${at.x}, ${at.y}) to be sure of it now.`
      : `What is at (${at.x}, ${at.y}) changed while the helper read the menu there.`, { hit, change: whileChecked.change }];
  }
  // Targeting.pathRefusal over InputPlan.pointerPath (Input.swift step 3a): a drag's way there and the take-back's way home, every
  // point on a display and out of its corners, e.data {hit, path: true} (the re-review: a straight line can cut a corner).
  if (points.length === 2) {
    const [from, to] = points;
    for (const pt of [...dragPath(from, to), ...dragPath(to, from)]) {
      const display = displaysOf(w).find((d) => inRect(pt, d.frame));
      const none = { window: null, muxcode: false, never: null };
      const at = `(${pt.x}, ${pt.y})`;
      if (!display) return ['off_display', `The drag's path passes ${at}, on no display.`, { hit: { kind: 'offDisplay', displayId: null, ...none }, path: true }];
      if (isCorner(pt, display.frame)) {
        return ['corner', `The drag's path passes ${at}, in a corner of the display, where moving the pointer sets off a hot corner.`,
          { hit: { kind: 'corner', displayId: display.id, ...none }, path: true }];
      }
      if (isEdge(w, pt, display.frame)) {
        return ['edge', `The drag's path passes ${at}, at the edge of the display, where moving the pointer can bring up the Dock or the menu bar.`,
          { hit: { kind: 'edge', displayId: display.id, ...none }, path: true }];
      }
    }
  }
  if (w.ownerButton === true) return ['owner_active', 'The user is holding a mouse button down.', { owner: 'pressing' }];
  if (w.ownerActiveAtPost === true) {
    return ['owner_active', 'The user is using the Mac: a mouse or keyboard event of theirs in the last 2 s.', { owner: 'active' }];
  }
  return null;
}
/** wire.ts HelperOwnerActivity, from world.owner. */
function activityOf(w) {
  const active = w.owner?.active === true;
  const frontApp = appsOf(w).find((a) => a.active && a.running !== false);
  return {
    mouseIdleMs: Number(w.owner?.mouseIdleMs ?? (active ? 120 : 60_000)),
    keyIdleMs: Number(w.owner?.keyIdleMs ?? 60_000),
    active,
    front: w.owner?.front ?? (frontApp ? { bundleId: frontApp.bundleId, name: frontApp.name } : null),
    source: (w.grantsAtLaunch === true ? view.ownerTap : !untrustedIn(w)) && view.owner ? 'tap' : 'hid',
  };
}
const labelAt = (w, pt) => (w.elementLabels && typeof w.elementLabels === 'object' ? w.elementLabels[`${pt.x},${pt.y}`] : undefined);

// ---- Phase C, menus: HelperCore MenuRules, mirrored in its order ---------------------------------------------------------------------
const MAX_DEPTH = 8;
const MAX_LABEL = 60;
// @shared/computer MENU_SERVICES_TITLES and MENU_QUICK_ACTIONS_TITLES (= HelperCore MenuRules; menu.test.ts pins the copy).
const SERVICES = [
  'Services', 'Dienste', 'Dịch vụ', 'Layanan', 'Palvelut', 'Perkhidmatan', 'Serveis', 'Servicii', 'Servicios', 'Servisler', 'Servizi',
  'Serviços', 'Služby', 'Storitve', 'Szolgáltatások', 'Tjenester', 'Tjänster', 'Usluge', 'Usługi', 'Voorzieningen', 'Υπηρεσίες',
  'Служби', 'Службы', 'שירותים', 'خدمات', 'सेवाएँ', 'บริการ', 'サービス', '服务', '服務', '서비스',
  'Quick Actions', 'Acciones rápidas', 'Accions ràpides', 'Actions rapides', 'Acțiuni rapide', 'Azioni rapide', 'Ações Rápidas',
  'Ações rápidas', 'Brzi postupci', 'Gyorsműveletek', 'Hitra dejanja', 'Hurtige kommandoer', 'Hurtighandlinger', 'Hızlı Eylemler',
  'Menú de acciones rápidas', 'Pikatoiminnot', 'Rychlé akce', 'Rýchle akcie', 'Schnellaktionen', 'Snabbåtgärder', 'Snelle taken',
  'Szybkie czynności', 'Tindakan Cepat', 'Tác vụ nhanh', 'Γρήγορες ενέργειες', 'Быстрые действия', 'Швидкі дії', 'פעולות מהירות',
  'الإجراءات السريعة', 'त्वरित क्रिया मेन्यू', 'การทำงานด่วน', 'クイックアクション', '快速動作', '快速操作', '빠른 동작',
];
// @shared/computer PASSWORD_MANAGER_NAMES (= HelperCore PageRules; menu.test.ts pins the copy): whole words, any case.
const PASSWORD_MANAGER_NAMES = [
  'password manager', 'passwords manager', '1password', 'bitwarden', 'lastpass', 'dashlane', 'nordpass', 'proton pass', 'roboform',
  'enpass', 'keepassxc', 'keepass', 'strongbox', 'passbolt', 'psono', 'icloud passwords', 'zoho vault', 'sticky password', 'true key',
];
const nameWords = (t) => String(t ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const namesPasswordManager = (t) => {
  const have = nameWords(t);
  return PASSWORD_MANAGER_NAMES.map(nameWords).some((want) => want.length > 0 && have.some((_, i) => want.every((x, j) => have[i + j] === x)));
};
// @shared/computer FILE_MANAGERS and FILE_MANAGER_PREFIXES (= HelperCore FinderRules; menu.test.ts pins the copy): Finder and the
// other file managers, whose double-click and drop the finderItemsAt, finderChangesAt and finderStartChangesAt worlds describe.
const FILE_MANAGERS = ['com.apple.finder', 'org.yanex.marta'];
const FILE_MANAGER_PREFIXES = [
  'com.binarynights.', 'com.cocoatech.pathfinder', 'com.eltima.cmd1', 'com.jinghaoshe.qspace', 'info.filesmanager.',
];
const isFileManager = (id) => FILE_MANAGERS.includes(lower(id)) || FILE_MANAGER_PREFIXES.some((p) => lower(id).startsWith(p));
/** In a file manager, the item that has come under a drag's start when it is let go there (`finderStartChangesAt`), or undefined. */
const finderStartChanged = (w, p) => (isPoint(p.from) && isFileManager(p.expect?.bundleId) && w.finderStartChangesAt
  ? w.finderStartChangesAt[`${p.from.x},${p.from.y}`] : undefined);
// @shared/computer BROWSERS and BROWSER_PREFIXES (= HelperCore PageRules; click.test.ts pins the copy).
const BROWSERS = [
  'com.apple.safari', 'com.google.chrome', 'org.mozilla.firefox', 'company.thebrowser.browser', 'com.brave.browser',
  'com.microsoft.edgemac', 'com.operasoftware.opera', 'com.vivaldi.vivaldi', 'com.kagi.kagimacos', 'org.chromium.chromium',
  'com.duckduckgo.macos.browser', 'app.zen-browser.zen',
];
const BROWSER_PREFIXES = ['com.google.chrome.'];
const isBrowser = (id) => BROWSERS.includes(lower(id)) || BROWSER_PREFIXES.some((p) => lower(id).startsWith(p));
/** HelperCore PageRefusal's messages. */
const PAGE_MESSAGES = {
  extension: "That point is on a browser extension's own page (a password manager's pop-up, say): never used.",
  passwords: 'That point is on a page of saved passwords, cards or passkeys: never used.',
  manager: "That point is on a password manager's control in the browser: never used.",
  unreadable: "What is at that point in the browser could not be read, so the helper won't act there.",
};
const fold = (t) => String(t ?? '').split(/\s+/u).filter(Boolean).join(' ');
const key = (t) => fold(t).replace(/\.\.\./g, '…').toLowerCase();
const bare = (k) => k.replace(/…+$/u, '').trim();
const refusedTitle = (t) => SERVICES.some((x) => key(x) === key(t));
const label = (t) => {
  const f = fold(t);
  if (!f) return null;
  return f.length <= MAX_LABEL ? f : `${f.slice(0, MAX_LABEL - 1)}…`;
};
/** The default menu bar of an app with no `menus` entry. */
const defaultMenus = (name) => [
  { title: 'Apple', items: [{ title: 'About This Mac' }, { title: 'System Settings…' }, { title: 'Force Quit…' }, { title: 'Shut Down…' }] },
  { title: name, items: [{ title: `About ${name}` }, { title: '' }, { title: 'Settings…' }, { title: '' },
    { title: 'Services', items: [{ title: 'Get Result of AppleScript' }] }, { title: '' }, { title: `Quit ${name}` }] },
  { title: 'File', items: [{ title: 'Open…' }, { title: 'Export as PDF…' }, { title: 'Print…', enabled: false }] },
  { title: 'Edit', items: [{ title: 'Copy' }, { title: 'Paste' }] },
  { title: 'Window', items: [{ title: 'Minimize' }] },
  { title: 'Help', items: [] },
];
const entryOf = (n, menuBar) => ({ title: String(n.title ?? ''), enabled: n.enabled !== false, checked: n.checked === true,
  hasSubmenu: menuBar || Array.isArray(n.items) });
const visible = (level, menuBar) => level.flatMap((n, i) => ((menuBar && i === 0) || !label(n.title) || refusedTitle(n.title)
  || namesPasswordManager(n.title) ? [] : [{ n, i }]));
const available = (level, menuBar) => visible(level, menuBar).slice(0, 100).map(({ n }) => label(n.title));
/** [refusal, why?] or the index `name` names at a level. */
function resolveMenu(name, level, menuBar) {
  const want = key(name);
  if (menuBar && want === 'apple') return { refuse: ['apple_menu'] };
  if (refusedTitle(name)) return { refuse: ['services', fold(name)] };
  if (namesPasswordManager(name)) return { refuse: ['password_manager', fold(name)] };
  const titled = level.map((n, i) => ({ n, i })).filter(({ n }) => label(n.title));
  let found = titled.find(({ n }) => key(n.title) === want)
    ?? (bare(want) ? titled.find(({ n }) => bare(key(n.title)) === bare(want)) : undefined);
  if (!found && fold(name).length === MAX_LABEL && want.endsWith('…')) {
    const matches = titled.filter(({ n }) => key(n.title).startsWith(bare(want)));
    if (matches.length === 1) found = matches[0];
  }
  if (!found) return { refuse: ['not_found', 'missing', fold(name), available(level, menuBar)] };
  if (menuBar && found.i === 0) return { refuse: ['apple_menu'] };
  if (refusedTitle(found.n.title)) return { refuse: ['services', fold(found.n.title)] };
  if (namesPasswordManager(found.n.title)) return { refuse: ['password_manager', fold(found.n.title)] };
  return { index: found.i };
}
const MENU_MESSAGES = {
  apple_menu: () => 'The Apple menu is never used: it holds Shut Down, Restart, Log Out, Lock Screen, Force Quit and System Settings.',
  services: (t) => `“${t}” is the Services menu or a service, which hands the selection to another app: never used.`,
  password_manager: (t) => `“${t}” is a password manager's: never used.`,
  missing: (t) => `No menu item is called “${t}” there.`,
  disabled: (t) => `“${t}” is disabled.`,
  noSubmenu: (t) => `“${t}” opens no submenu.`,
  isSubmenu: (t) => `“${t}” only opens a submenu: choose one of its items.`,
};
/** HelperCore MenuRules.walk over a world tree: {ok: {path, items}} or {code, message, data}. */
function walkMenus(tree, path, action) {
  let level = tree;
  const at = [];
  const stop = (code, why, name, items) => ({
    code, message: code === 'apple_menu' ? MENU_MESSAGES.apple_menu() : MENU_MESSAGES[code === 'services' || code === 'password_manager' ? code : why](name),
    ...(why ? { data: { why, name, items, at: at.map(label) } } : code === 'password_manager' ? { data: { page: 'manager', at: at.map(label) } } : {}),
  });
  for (const [depth, name] of path.entries()) {
    const menuBar = depth === 0;
    const last = depth === path.length - 1;
    const r = resolveMenu(name, level, menuBar);
    if (r.refuse) {
      const [code, a, b, c] = r.refuse;
      return code === 'not_found' ? stop('not_found', a, b, c) : stop(code, undefined, a);
    }
    const node = level[r.index];
    const entry = entryOf(node, menuBar);
    const title = fold(node.title);
    const others = available(level, menuBar);
    if (action === 'choose' && !entry.enabled) return stop('disabled', 'disabled', title, others);
    if ((action === 'list' || !last) && !entry.hasSubmenu && !menuBar) return stop('not_found', 'noSubmenu', title, others);
    if (action === 'choose' && last && entry.hasSubmenu) return stop('not_found', 'isSubmenu', title, available(node.items ?? [], false));
    at.push(title);
    if (action === 'choose' && last) return { ok: { path: at.map(label), confirmed: true } };
    level = Array.isArray(node.items) ? node.items : [];
  }
  const items = visible(level, path.length === 0).slice(0, 100).map(({ n }) => {
    const e = entryOf(n, path.length === 0);
    return { title: label(e.title), enabled: e.enabled, hasSubmenu: e.hasSubmenu, checked: e.checked };
  });
  return { ok: { path: at.map(label), items } };
}
/** HelperCore MenuRules.pointRefusal: [code, message] or null. `menuBar`: the item hangs from a menu bar menu (the chain's last title). */
function menuPointRefusal(item) {
  const unreadable = ['menu_unreadable', 'The menu item under the point could not be read, so the helper won\'t click it.'];
  if (item === null || !Array.isArray(item.chain)) return unreadable;
  const underMenuBar = item.menuBar === true || Number.isInteger(item.menuBarIndex);
  if (item.menuBarIndex === 0) return ['apple_menu', MENU_MESSAGES.apple_menu()];
  if (underMenuBar && item.chain.length && key(item.chain.at(-1)) === 'apple') return ['apple_menu', MENU_MESSAGES.apple_menu()];
  if (item.reachedTop === false) return unreadable;   // the review's finding 12: a walk a failed read cut short
  if (underMenuBar && !Number.isInteger(item.menuBarIndex)) return unreadable;
  if (!label(item.chain[0])) return unreadable;
  const refused = item.chain.find(refusedTitle);
  if (refused) return ['services', MENU_MESSAGES.services(fold(refused))];
  const manager = item.chain.find(namesPasswordManager);
  return manager ? ['password_manager', MENU_MESSAGES.password_manager(fold(manager))] : null;
}

const cleanupAndExit = (code) => {
  try {
    if (lstatSync(socketPath).isSocket()) unlinkSync(socketPath);
  } catch {
    // already gone
  }
  log({ event: 'exit', code });
  process.exit(code);
};

const armIdle = () => {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => {
    if (!controller) cleanupAndExit(0);
  }, Number(world().idleExitMs ?? 30_000));
};

const listsMethod = (value, method) => value === method || (Array.isArray(value) && value.includes(method));

function answer(socket, state, frame) {
  if (typeof frame.id !== 'number') return;
  const id = frame.id;
  const m = typeof frame.m === 'string' ? frame.m : '';
  const p = frame.p && typeof frame.p === 'object' ? frame.p : {};
  const w = world();
  if (!frame.delayed) log({ m, p });
  noteAccessibility(w);

  const count = frame.delayed ? calls.get(m) ?? 1 : (calls.get(m) ?? 0) + 1;
  calls.set(m, count);
  if (typeof w.crashOn === 'string' && !frame.delayed) {
    const [method, nth] = w.crashOn.split('#');
    if (method === m && (nth === '*' || Number(nth) === count)) {
      log({ event: 'crash', m, count });
      process.exit(1);   // no cleanup: a crash leaves its socket file behind, like the real thing
    }
  }
  if (listsMethod(w.hang, m) && !frame.delayed) return;
  // world.delay {"<method>": ms}: answer that method late, as the real helper answers displays, icon and screenshot off its queue — a
  // later request (a `stop`) is answered first. The world is read again when the answer is made.
  const delay = Number(w.delay?.[m]);
  if (delay > 0 && !frame.delayed) {
    const later = { ...frame, delayed: true, inputGen: view.inputGen };   // a `stop` before it is answered cuts an action short
    setTimeout(() => answer(socket, state, later), delay);
    return;
  }
  if (w.oversizeOn === m) {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(MAX_FRAME_BYTES + 1, 0);
    socket.write(head);
    return;
  }

  const ok = (r = {}) => {
    socket.write(encode({ id, ok: true, r }));
    const after = w.emitOn && typeof w.emitOn === 'object' ? w.emitOn[m] : undefined;
    for (const e of Array.isArray(after) ? after : []) socket.write(encode({ ev: e.ev, d: e.d ?? {} }));
  };
  const fail = (code, message) => socket.write(encode({ id, ok: false, e: { code, message } }));
  // An action still waiting when a `stop` came (InputPoster.cancel, MenuActor.cancel): cut short, nothing posted or pressed.
  if (frame.delayed && INPUT.has(m) && frame.inputGen !== view.inputGen) {
    log({ event: 'cut', m });
    if (m === 'drag' && w.stopLetsGoAtDrop === true && isPoint(p.from)) {
      // A drag stopped during its drop's look, which found an empty spot of its own view in Finder: let go there (the fifth review).
      log({ event: 'posted', m, from: p.from, to: p.to, expect: p.expect, partial: true });
      const data = { dragReturned: false, letGoAtDrop: true };
      return socket.write(encode({ id, ok: false, e: { code: 'stopped', message: 'Stopped: MuxCode told the helper to stop.', data } }));
    }
    // A drag from the window's chrome is let go at its start held to the window alone (FinderRules.heldAtStart): no item read there.
    const fromChrome = m === 'drag' && isPoint(p.from) && isFileManager(p.expect?.bundleId) && w.finderChromeAt?.[`${p.from.x},${p.from.y}`];
    const startItem = m === 'drag' && !fromChrome ? finderStartChanged(w, p) : undefined;
    if (startItem && isPoint(p.from)) {
      // A drag cut short on its way, let go where it started with another item of Finder's there (HelperCore InputRun.letGo).
      log({ event: 'posted', m, from: p.from, to: p.to, expect: p.expect, partial: true });
      const data = { dropCovered: true, dragReturned: false, droppedOnItem: startItem };
      return socket.write(encode({ id, ok: false, e: { code: 'stopped', message: 'Stopped: MuxCode told the helper to stop.', data } }));
    }
    const over = m === 'drag' && w.stopLetsGoOver && typeof w.stopLetsGoOver === 'object' ? w.stopLetsGoOver : undefined;
    if (over && isPoint(p.from)) {
      // A drag cut short on its way, let go where it started with another app's window there (HelperCore InputRun.letGo).
      log({ event: 'posted', m, from: p.from, to: p.to, expect: p.expect, partial: true });
      const data = { dropCovered: true, dragReturned: false, droppedOn: coveringHit(over, p.from) };
      return socket.write(encode({ id, ok: false, e: { code: 'stopped', message: 'Stopped: MuxCode told the helper to stop.', data } }));
    }
    return fail('stopped', 'Stopped: MuxCode told the helper to stop.');
  }
  /** The answer of an action already done: at once, or world.lateAnswer[m] ms later (a `stop` meanwhile changes nothing). */
  const late = Number(w.lateAnswer?.[m]);
  const done = (r) => (late > 0 ? setTimeout(() => ok(r), late) : ok(r));
  const features = Array.isArray(w.features) ? w.features : [...PHASE_A, ...VIEW, ...CLICK, ...MENU];
  const responsibleSelf = w.responsibleSelf === undefined ? true : w.responsibleSelf;
  const standalone = w.standalone !== false;

  if (m !== 'hello' && m !== 'quit') {
    if (!m) return fail('bad_request', 'A request needs a method.');
    if (!state.helloDone) return fail('bad_request', 'Send hello first.');
    if (!standalone) {
      return fail('not_authorized', "The helper is inside another app's bundle, so macOS would name that app in its permission prompts. MuxCode installs it in ~/Applications: set up computer control again.");
    }
    if (responsibleSelf === false) {
      return fail('not_authorized', 'The helper was started the wrong way, so macOS would charge its permissions to another app. MuxCode restarts it.');
    }
    if (!features.includes(m)) return fail('unknown_method', `This helper has no method ${m}.`);
    // Phase C, as the real gate: without Accessibility first, then (release) a MuxCode whose fuses aren't closed gets no input.
    if (ACCESSIBILITY.has(m) && untrustedIn(w)) {
      return fail('no_accessibility', "The helper doesn't have Accessibility permission, so it can't click, drag, scroll, use an app's menus or read what is under the pointer.");
    }
    // Input.swift's own preflight, Accessibility AND posting: with world.grantsAtLaunch posting is this process's launch reading.
    if (['click', 'drag', 'scroll'].includes(m) && w.grantsAtLaunch === true && (w.postEvents ?? (grants.atLaunch ? 'granted' : 'denied')) !== 'granted') {
      return fail('no_accessibility', "The helper doesn't have Accessibility permission, so it can't click, drag, scroll, use an app's menus or read what is under the pointer.");
    }
    if (INPUT.has(m) && w.build === 'release' && (w.fuses ?? 'open') !== 'closed') {
      return fail('not_authorized', "MuxCode's Electron fuses aren't closed, so another program could pose as MuxCode: the helper won't click or type for it.");
    }
  }

  switch (m) {
    case 'hello': {
      if (typeof p.protocol !== 'number' || !Number.isInteger(p.protocol)) return fail('bad_request', 'hello needs a numeric protocol.');
      if (typeof p.appVersion !== 'string' || !p.appVersion) return fail('bad_request', 'hello needs appVersion.');
      const helperVersion = typeof w.helperVersion === 'string' ? w.helperVersion : p.appVersion;
      const build = w.build === 'release' ? 'release' : 'dev';
      if (p.protocol !== 1) return fail('version', `MuxCode speaks helper protocol ${p.protocol}; this helper speaks 1.`);
      if (build === 'release' && p.appVersion !== helperVersion) {
        return fail('version', `This helper is version ${helperVersion} and MuxCode is ${p.appVersion}.`);
      }
      state.helloDone = true;
      view.tccLast = JSON.stringify([w.tcc?.screenRecording ?? 'denied', w.tcc?.accessibility ?? 'denied']);   // the tcc poll's baseline
      ok({
        protocol: typeof w.protocol === 'number' ? w.protocol : 1,
        helperVersion, build, pid: process.pid, bundlePath: standalone ? '/Users/alex/Applications/MuxCode Computer Helper.app'
          : '/Applications/MuxCode.app/Contents/Helpers/MuxCode Computer Helper.app',
        responsibleSelf, standalone, features,
      });
      for (const e of Array.isArray(w.events) ? w.events : []) socket.write(encode({ ev: e.ev, d: e.d ?? {} }));
      return;
    }
    case 'ping':
      return ok();
    case 'status':
      return ok({
        screenRecording: w.tcc?.screenRecording ?? 'denied',
        accessibility: w.tcc?.accessibility ?? 'denied',
        postEvents: w.postEvents ?? ((w.grantsAtLaunch === true ? grants.atLaunch : w.tcc?.accessibility === 'granted') ? 'granted' : 'denied'),
        ...(w.grantsAtLaunch === true ? { relaunch: relaunchForGrant(w), deniedSinceLaunch: grants.deniedSeen } : {}),
        secureInput: w.secureInput === true,
        fuses: w.fuses ?? 'open',
        peerRefusals: (Number(w.peerRefusals) || 0) + refusals,
      });
    case 'quit': {
      ok();
      // world.exitDelayMs: the process lives on that long after answering (the real helper lets go of what it holds first).
      const linger = Number(w.exitDelayMs) || 0;
      socket.end(() => (linger > 0 ? setTimeout(() => cleanupAndExit(0), linger) : cleanupAndExit(0)));
      return;
    }
    case 'displays':
      return ok(displaysOf(w));
    case 'apps':
      return ok(appsOf(w).filter((a) => a.running !== false && a.regular !== false && !hiddenNested(a)));   // like the real one: Dock apps only
    case 'resolveApp': {
      const id = lower(p.bundleId);
      const running = appsOf(w).filter((a) => lower(a.bundleId) === id && a.running !== false);
      const installed = (Array.isArray(w.installed) ? w.installed : []).find((a) => lower(a.bundleId) === id);
      const a = running[0] ?? installed;
      if (!a) return fail('not_found', `No app ${p.bundleId} is installed.`);
      if (hiddenNested(a)) return fail('not_found', `${p.bundleId} sits inside an app the helper can't identify.`);
      return ok({ bundleId: a.bundleId, name: a.name ?? a.bundleId, teamId: a.teamId ?? null, platform: a.platform ?? a.teamId == null,
        signed: a.signed !== false, cdhash: a.cdhash ?? null, category: a.category ?? null, installed: true, running: running.length > 0,
        pids: running.map((r) => r.pid),
        regular: typeof a.regular === 'boolean' ? a.regular : true, enclosing: Array.isArray(a.enclosing) ? a.enclosing : [] });
    }
    case 'icon':
      return ok({ png: png(2, 2, [{ x: 0, y: 0, w: 2, h: 2 }]).toString('base64') });
    case 'windows': {
      const titles = p.titles === true && w.tcc?.screenRecording === 'granted';
      return ok(helperWindows(w, scopeOf(p)).map((x) => (titles ? x : (({ title: _t, ...rest }) => rest)(x))));
    }
    case 'watch':
      view.watching = scopeOf(p);
      view.watchKey = '';
      view.owner = p.owner === true;
      // OwnerWatch: the tap is made when Accessibility is granted now, and a watch asked again keeps it (ActivityRules.keepsTap).
      view.ownerTap = view.owner && (view.ownerTap || !untrustedIn(w));
      view.ownerLast = undefined;
      ok();
      sendWatch(socket);
      sendOwner(socket, w);
      return;
    case 'unwatch':
      view.watching = null;
      view.owner = false;
      view.ownerTap = false;
      return ok();
    case 'setOverlays': {
      view.overlays = Array.isArray(p.windowIds) ? p.windowIds.filter((n) => typeof n === 'number') : [];
      view.stopBar = p.stopBar ?? null;
      ok();
      const unprotected = w.overlaySharing === 1 ? view.overlays : [];
      socket.write(encode({ ev: 'overlayCheck', d: { ok: unprotected.length === 0, unprotected } }));
      return;
    }
    case 'keyWatch': {
      const available = w.keyWatch === undefined ? w.tcc?.accessibility === 'granted' : w.keyWatch === true;
      view.keyWatch = p.escape === true && available;
      return ok({ available: p.escape === true && available });
    }
    case 'requestPermission':
      if (p.kind !== 'screenRecording' && p.kind !== 'accessibility') return fail('bad_request', "requestPermission's kind is screenRecording or accessibility.");
      return ok({ opened: true });
    case 'stop':
      view.watching = null;
      view.owner = false;
      view.ownerTap = false;
      view.inputGen += 1;
      return ok();
    case 'hitTest':
      if (!isPoint(p)) return fail('bad_request', 'hitTest needs x and y, numbers in global points.');
      return ok(hitAt(w, p));
    case 'activity':
      return ok(activityOf(w));
    case 'elementAt': {
      if (!isPoint(p)) return fail('bad_request', 'elementAt needs x and y, numbers in global points.');
      if (p.expect !== undefined && p.expect !== null && !expectShapeOk(p.expect)) return fail('bad_request', 'elementAt needs expect: {pid, bundleId, windows?: [{id, frame}], front?: [id]}.');
      const hit = hitAt(w, p);
      const label = labelAt(w, p);
      if (hit.kind !== 'window' || hit.muxcode || hit.never || (p.expect && p.expect.pid !== hit.window.pid)) return ok(null);
      return ok({ pid: hit.window.pid, role: 'AXButton', ...(label ? { label } : {}) });
    }
    case 'focused':
      return ok({ pid: null, bundleId: null, secure: false, ...(w.focused ?? {}), secureInput: w.secureInput === true });
    case 'patch': {
      if (w.tcc?.screenRecording !== 'granted') return fail('no_screen_recording', "The helper doesn't have Screen Recording permission.");
      const scope = scopeOf(p);
      if (!scope.ids.length) return fail('bad_request', 'patch needs at least one app.');
      const never = scope.ids.find((id) => neverOf(w, id));
      if (never) return fail('never_app', `${never} is never available.`);
      if (!isPoint(p.at)) return fail('bad_request', 'patch needs at, {x, y} in global points.');
      const size = Math.min(Math.max(Number(p.size) || 96, 16), 256);
      view.patches += 1;
      const changingHere = Array.isArray(w.patchChangesAt)
        && w.patchChangesAt.some((pt) => Math.abs(pt.x - p.at.x) <= size / 2 && Math.abs(pt.y - p.at.y) <= size / 2);
      const rect = { x: Math.round(p.at.x - size / 2), y: Math.round(p.at.y - size / 2), w: size, h: size };
      // Only what the square shows, as Capture.capturePatch draws it: the scope's on-screen windows that reach into it, front to back
      // (a window of the target's own that comes or goes elsewhere leaves the hash as it was — the review of ARCHITECTURE §9.47).
      const inSquare = helperWindows(w, scope).filter((x) => x.onScreen && x.frame.x < rect.x + rect.w && rect.x < x.frame.x + x.frame.w
        && x.frame.y < rect.y + rect.h && rect.y < x.frame.y + x.frame.h);
      const basis = JSON.stringify({ windows: inSquare, at: p.at, size, n: w.patchChanges === true || changingHere ? view.patches : 0 });
      return ok({ sha256: createHash('sha256').update(basis).digest('hex'), width: size * 2, height: size * 2, rect });
    }
    case 'click':
    case 'drag':
    case 'scroll': {
      const points = m === 'drag' ? [p.from, p.to] : [p];
      if (!points.every(isPoint)) return fail('bad_request', `${m} needs its points, {x, y} in global points.`);
      if (m === 'scroll' && !(Number(p.dx) || Number(p.dy))) return fail('bad_request', 'scroll needs dx or dy.');
      const refusal = inputRefusal(w, points, p.expect);
      if (refusal) {
        const [code, message, data] = refusal;
        return socket.write(encode({ id, ok: false, e: { code, message, ...(data ? { data } : {}) } }));
      }
      const inFileManager = isFileManager(p.expect.bundleId);
      /** The window's own chrome at a point in a file manager (world.finderChromeAt: 'chrome', or 'title' for its title), if any. */
      const chromeAt = (pt) => (inFileManager && w.finderChromeAt ? w.finderChromeAt[`${pt.x},${pt.y}`] : undefined);
      // FinderRules.startRefusal (the final review's re-check): the item a drag starts on, where a take-back or a stop lets it go — read
      // first, as Input.swift's step 3b is (the fifth review: what a drag carries decides what its drop may land on). The window's own
      // chrome carries no file, and starts one.
      const startChrome = m === 'drag' ? chromeAt(p.from) : undefined;
      if (m === 'drag' && inFileManager && !startChrome && w.finderItemsAt?.[`${p.from.x},${p.from.y}`] === 'unreadable') {
        const message = 'What is at that point in the file manager could not be read, so the helper won\'t open it.';
        return socket.write(encode({ id, ok: false, e: { code: 'opens_item', message, data: { item: 'unreadable', at: 'start' } } }));
      }
      // HelperCore FinderRules (the review's finding 14): in Finder, the item a double click or a drag's drop would open (step 3c). The
      // window's chrome there is no item for a drag from chrome (the fifth review), and one with no address for anything else; from
      // chrome other than the title a marked point isn't refused before the move but held to the chrome at the drop (the sixth review).
      const opensAt = m === 'drag' ? p.to : m === 'click' && Number(p.count ?? 1) === 2 ? p : null;
      const endChrome = opensAt ? chromeAt(opensAt) : undefined;
      const marked = opensAt && inFileManager && w.finderItemsAt ? w.finderItemsAt[`${opensAt.x},${opensAt.y}`] : undefined;
      const item = endChrome ? (startChrome ? undefined : 'unreadable') : startChrome === 'chrome' ? undefined : marked;
      const heldToChrome = startChrome === 'chrome' && !endChrome ? marked : undefined;
      if (item) {
        const message = item === 'unreadable' ? 'What is at that point in the file manager could not be read, so the helper won\'t open it.'
          : `That would open ${item === 'app' ? 'an application' : item === 'program' ? 'a program' : 'the item in a never-listed app'} from a file manager: never done.`;
        return socket.write(encode({ id, ok: false, e: { code: 'opens_item', message, data: { item } } }));
      }
      // HelperCore ControlRules (the re-check's review): in any app, a drag whose start is on a control that tracks the mouse.
      const control = m === 'drag' && w.controlsAt && typeof w.controlsAt === 'object' ? w.controlsAt[`${p.from.x},${p.from.y}`] : undefined;
      if (typeof control === 'string') {
        const message = `The drag starts on a control (${control}): let go there, as a take-back or a stop does, it would be pressed.`;
        return socket.write(encode({ id, ok: false, e: { code: 'control', message, data: { role: control, at: 'start' } } }));
      }
      // Where a drag is let go if it is taken back: in Finder, another item under its start is said (InputRun.letGo) — but a drag from
      // the window's chrome is held to the window alone there (FinderRules.heldAtStart), no item read.
      const startItem = m === 'drag' && !startChrome ? finderStartChanged(w, p) : undefined;
      const letGoStart = startItem ? { dragReturned: false, dropCovered: true, droppedOnItem: startItem } : { dragReturned: true };
      const posted = m === 'drag' ? { from: p.from, to: p.to }
        : m === 'scroll' ? { at: { x: p.x, y: p.y }, dx: Number(p.dx) || 0, dy: Number(p.dy) || 0 }
          : { at: { x: p.x, y: p.y }, button: p.button ?? 'left', count: p.count ?? 1, mods: p.mods ?? [] };
      // HelperCore FinderRules.lookAgain (the final review): the item read again right before the press or release that opens it.
      const changed = opensAt && isFileManager(p.expect.bundleId) && w.finderChangesAt ? w.finderChangesAt[`${opensAt.x},${opensAt.y}`] : undefined;
      if (heldToChrome && (w.finderChromeUnmoved === true || changed)) {
        // The sixth review (FinderRules.chromeHold, FinderLookAgain.unmoved): no chrome under the pointer at the drop — what the drag
        // pressed didn't follow it —, so the drop is taken back, named with why its point would be refused.
        log({ event: 'posted', m, ...posted, expect: p.expect, partial: true });
        const message = "What the drag started on in the file manager didn't move with the pointer, and the drop would land on what lay there.";
        return socket.write(encode({ id, ok: false, e: { code: 'opens_item', message, data: { partial: true, ...letGoStart, item: heldToChrome } } }));
      }
      if (changed && !heldToChrome && !(m === 'drag' && changed === 'unreadable')) {
        log({ event: 'posted', m, ...posted, expect: p.expect, partial: true });
        const stale = changed === 'other' || changed === 'moving';
        const data = { partial: true, ...(m === 'drag' ? letGoStart : {}), ...(stale ? {} : { item: changed }) };
        const message = changed === 'moving' ? 'The view in Finder was still moving under the point after the first click.'
          : changed === 'other' ? 'Another item in Finder came under the point after the first click.' : 'That would open it from a file manager: never done.';
        return socket.write(encode({ id, ok: false, e: { code: stale ? 'stale' : 'opens_item', message, data } }));
      }
      if (w.changesMidAction) {
        // HelperCore InputRun: refused at the first step looked at again once the action began; partial when a press or a scroll
        // event had already gone; a drop refused is taken back.
        const c = typeof w.changesMidAction === 'object' ? w.changesMidAction : { bundleId: 'com.apple.Notes', name: 'Notes', pid: 4999 };
        const at = m === 'drag' ? p.to : p;
        const hit = coveringHit(c, at);
        const scrollEvents = Math.ceil(Math.max(Math.abs(Number(p.dx) || 0), Math.abs(Number(p.dy) || 0)) / 5);
        const partial = m === 'drag' || (m === 'click' && (p.count ?? 1) >= 2) || (m === 'scroll' && scrollEvents > 1);
        // A drag taken back is let go where it started, looked at again first (InputRun.letGo): over the start too, it says so.
        const letGo = m !== 'drag' ? {} : c.overStart === true
          ? { dragReturned: false, dropCovered: true, droppedOn: coveringHit(c, p.from) } : letGoStart;
        const data = { hit, ...(partial ? { partial: true } : {}), ...letGo };
        if (partial) log({ event: 'posted', m, ...posted, expect: p.expect, partial: true });
        const message = `${c.bundleId} is on top at (${at.x}, ${at.y}), not ${p.expect.bundleId}.`;
        return socket.write(encode({ id, ok: false, e: { code: 'covered', message, data } }));
      }
      log({ event: 'posted', m, ...posted, expect: p.expect });
      const label = m === 'click' ? labelAt(w, p) : undefined;
      return done(label ? { label } : {});
    }
    case 'menuList':
    case 'menuChoose': {
      const action = m === 'menuList' ? 'list' : 'choose';
      const path = p.path;
      const least = action === 'list' ? 0 : 2;
      if (!Array.isArray(path) || path.length < least || path.length > MAX_DEPTH || path.some((t) => typeof t !== 'string' || !fold(t) || t.length > 200)) {
        return fail('bad_request', `${m} needs path, a list of ${least}-${MAX_DEPTH} menu titles of 1-200 characters.`);
      }
      const expect = p.expect;
      if (!expect || !Number.isInteger(expect.pid) || expect.pid < 1 || typeof expect.bundleId !== 'string' || !expect.bundleId) {
        return fail('bad_request', `${m} needs expect: {pid, bundleId, windows?: [{id, frame}]}.`);
      }
      // The app itself (Targeting.menuTargetRefusal): never MuxCode or never-listed; the pid running with that very bundle id.
      const expectNever = neverOf(w, expect.bundleId);
      if (expectNever === 'muxcode') return fail('muxcode', 'The helper never acts on MuxCode or on itself.');
      if (expectNever) return fail('never_app', `${expect.bundleId} is on MuxCode's never list (${expectNever}), so the helper won't act in it.`);
      const running = appsOf(w).find((a) => a.pid === expect.pid && a.running !== false);
      if (!running || lower(running.bundleId) !== lower(expect.bundleId)) {
        return fail('not_found', `No running app with pid ${expect.pid} is ${expect.bundleId}.`);
      }
      if (w.menuHang === true) return fail('timeout', `${running.name} didn't answer about its menus in time.`);
      const tree = (w.menus && typeof w.menus === 'object' && Array.isArray(w.menus[running.bundleId]) ? w.menus[running.bundleId] : null)
        ?? defaultMenus(running.name ?? running.bundleId);
      const walked = walkMenus(tree, path, action);
      if (!walked.ok) return socket.write(encode({ id, ok: false, e: { code: walked.code, message: walked.message, ...(walked.data ? { data: walked.data } : {}) } }));
      if (action === 'choose') {
        log({ event: 'pressed', m, path: walked.ok.path, expect });
        return done(walked.ok);
      }
      return ok(walked.ok);
    }
    case 'screenshot': {
      if (w.tcc?.screenRecording !== 'granted') return fail('no_screen_recording', "The helper doesn't have Screen Recording permission.");
      const scope = scopeOf(p);
      const ids = scope.ids;
      if (!ids.length) return fail('bad_request', 'screenshot needs apps.');
      const never = ids.find((id) => neverOf(w, id));
      if (never) return fail('never_app', `${never} is never available.`);
      const display = displaysOf(w).find((d) => d.id === p.displayId);
      if (!display) return fail('not_found', `No display ${p.displayId}.`);
      const wins = helperWindows(w, scope).filter((x) => x.onScreen && x.displayId === display.id);
      if (!wins.length) return fail('no_window', 'None of those apps has a window on that display.');
      const crop = p.crop === 'display' ? display.frame
        : clampTo((({ x, y, w: cw, h: ch }) => ({ x: x - 8, y: y - 8, w: cw + 16, h: ch + 16 }))(union(wins.map((x) => x.frame))), display.frame);
      const maxEdge = Number(p.maxEdge) || 1372;
      const { width, height, scale } = fitShot(crop.w, crop.h, display.scale ?? 1, maxEdge, w.ignoreMaxTokens === true ? undefined : Number(p.maxTokens));
      const rects = wins.map((x) => ({ x: Math.round((x.frame.x - crop.x) * scale), y: Math.round((x.frame.y - crop.y) * scale), w: Math.round(x.frame.w * scale), h: Math.round(x.frame.h * scale) }));
      const bytes = png(width, height, rects);
      return ok({
        data: bytes.toString('base64'), mediaType: 'image/png', width, height, displayId: display.id, origin: { x: crop.x, y: crop.y }, scale,
        windows: wins.map((x) => ({ id: x.id, bundleId: x.bundleId, frame: x.frame, layer: x.layer })), sha256: createHash('sha256').update(bytes).digest('hex'),
        ...(p.format === 'jpeg' ? { quality: Number(p.quality) || 80 } : {}),
      });
    }
    default:
      return fail('unknown_method', `This helper has no method ${m}.`);
  }
}

/** While watching: a `windows` event now and whenever the world's windows of the watched apps change (polled). */
function sendWatch(socket) {
  if (!view.watching) return;
  const list = helperWindows(world(), view.watching);
  const key = JSON.stringify(list);
  if (key === view.watchKey) return;
  view.watchKey = key;
  socket.write(encode({ ev: 'windows', d: { windows: list } }));
}

/** Phase C: while `watch {owner: true}` runs, an `owner` event with its first reading and whenever world.owner.active changes. */
function sendOwner(socket, w) {
  if (!view.owner) return;
  const now = activityOf(w);
  if (view.ownerLast === now.active) return;
  view.ownerLast = now.active;
  socket.write(encode({ ev: 'owner', d: now }));
}

/** world.grantsAtLaunch: the real TccWatch — a `tcc` event whenever the world's grants change after hello, with `relaunch`. */
function sendTcc(socket, w) {
  if (w.grantsAtLaunch !== true || w.tccWatch === false || view.tccLast === undefined) return;
  const now = [w.tcc?.screenRecording ?? 'denied', w.tcc?.accessibility ?? 'denied'];
  const key = JSON.stringify(now);
  if (key === view.tccLast) return;
  view.tccLast = key;
  socket.write(encode({ ev: 'tcc', d: { screenRecording: now[0], accessibility: now[1], relaunch: relaunchForGrant(w) } }));
}

/** world.emitNow: each {id, ev, d} is sent once (an Esc press, a tcc change), then the watch is checked again. */
function pollWorld(socket) {
  const w = world();
  noteAccessibility(w);
  sendOwner(socket, w);
  sendTcc(socket, w);
  for (const e of Array.isArray(w.emitNow) ? w.emitNow : []) {
    if (!e || view.sent.has(e.id)) continue;
    view.sent.add(e.id);
    // Like the real helper, an Esc is only ever reported while main has the key watch on (a press before that is simply not seen).
    if (e.ev === 'escape' && !view.keyWatch) continue;
    socket.write(encode({ ev: e.ev, d: e.d ?? {} }));
  }
  sendWatch(socket);
}

function busy(socket) {
  log({ event: 'busy' });
  const push = decoder();
  const timer = setTimeout(() => socket.destroy(), 2_000);
  socket.on('data', (chunk) => {
    const frames = push(chunk);
    const first = frames?.find((f) => typeof f.id === 'number');
    if (frames === null || first) {
      clearTimeout(timer);
      if (first) socket.write(encode({ id: first.id, ok: false, e: { code: 'busy', message: 'Another MuxCode is already connected to this helper.' } }));
      socket.end();
    }
  });
  socket.on('error', () => undefined);
}

const server = net.createServer((socket) => {
  if (world().refuse === true) {
    refusals += 1;
    log({ event: 'refused' });
    socket.destroy();
    return;
  }
  if (controller) return busy(socket);
  controller = socket;
  clearTimeout(idleTimer);
  log({ event: 'connect' });
  const state = { helloDone: false };
  const push = decoder();
  const poll = setInterval(() => {
    if (state.helloDone && !socket.destroyed) pollWorld(socket);
  }, 100);
  socket.on('data', (chunk) => {
    const frames = push(chunk);
    if (frames === null) {
      log({ event: 'bad_frame' });
      socket.destroy();
      return;
    }
    for (const frame of frames) answer(socket, state, frame);
  });
  socket.on('error', () => undefined);
  socket.on('close', () => {
    clearInterval(poll);
    if (controller !== socket) return;
    controller = null;
    // The dead-man switch: nothing watched survives the controller, and no action waiting goes.
    view.watching = null;
    view.keyWatch = false;
    view.owner = false;
    view.ownerTap = false;
    view.tccLast = undefined;
    view.inputGen += 1;
    log({ event: 'disconnect' });
    armIdle();
  });
});

try {
  if (lstatSync(socketPath).isSocket()) unlinkSync(socketPath);
} catch {
  // nothing there
}
server.listen(socketPath, () => {
  try {
    chmodSync(socketPath, 0o600);
  } catch {
    // best effort
  }
  // What reached this process's env that should not have (ARCHITECTURE §0 rule 3): main builds it with helperChildEnv(), which is
  // buildChildEnv() without the keys it adds for the CLI (CLI_ONLY_KEYS) — the helper is not a CLI, so no CLAUDE* key at all belongs here.
  const leakedKeys = Object.keys(process.env).filter((k) => /^(CLAUDE|ANTHROPIC_)/.test(k) || ['AI_AGENT', 'NODE_OPTIONS', 'DEBUG'].includes(k));
  log({ event: 'start', leakedKeys });
  armIdle();
});
server.on('error', (e) => {
  process.stderr.write(`fake-computer-helper: ${e.message}\n`);
  process.exit(3);
});
process.on('SIGTERM', () => cleanupAndExit(0));
