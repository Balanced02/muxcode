// Where a click would land, and whether the helper may send it there (docs/ARCHITECTURE.md §5.21, Phase C; plan §3.5, §4.3).
//
// Main's guard picks the point from Claude's latest screenshot and names the app it expects there (`expect`: its pid, its bundle id,
// and the shot's windows of that app). Right before the helper posts anything, it looks again, here, from CGWindowList as it is at
// that moment (no grant needed, TF 5.17 P3d), and refuses — before a single event exists — when the point is:
//   off every display (`off_display`), within a few points of a display's corner (`corner`: moving the pointer there sets off the owner's
//   hot corner — Quick Note, Mission Control, the screen saver, locking the screen — before any press is looked at again; the
//   re-review), within a point or two of a display's outer edge (`edge`: the Dock, auto-hidden or over a full-screen space, comes up
//   when the pointer reaches the edge it sits on, and a full-screen space's menu bar at the top, over what the helper looked at — and a
//   drag taken back or stopped is let go where it started, onto what came up; the re-check's review), inside MuxCode's Stop pill
//   or a few points around it (`stop_bar`), on nothing but the desktop
//   (`no_window`), on a window of MuxCode or of this helper (`muxcode`), on another app's window (`covered`: the owner pid or its
//   bundle id is not the expected app's), on a never-listed app's window (`never_app`), or on a window of the expected app that is not
//   one of the shot's windows, or has moved or been resized since the shot, or is not the window the shot showed in front at that point
//   (`expect.front`: one of the shot's windows raised over another since, whose content Claude never saw there) (`stale`).
// Two kinds of window are click-through and skipped, each only as its owner draws it: an overlay window main names with setOverlays,
// only while MuxCode's own process owns it (main naming another app's window an overlay would otherwise hide that window, a
// never-listed one included, from every check here: the review's finding 4); and the pointer itself, which CGWindowList lists as a
// Window Server window at the cursor level, 28 x 40 pt, exactly where a click goes (TF 5.17 C-a) — only the Window Server's, and only
// pointer-sized (another app's window at that level covers the point like any other: the review's finding 18). Every other window
// counts, whatever its layer or transparency: a notification, an invisible window of another app cover the point (failing closed: a
// click the helper can't place is not sent) — except that the check of a drag's drop (HelperCore InputRun looks again right before each
// press, the drop and each scroll event) also looks past the drag's own image, a window at the dragging layer of the target's or the
// Window Server's. A window on another Space is not on screen, so it is not in the list.
// Menus (the owner's decision of 2026-09-28): the menu bar strip itself — the menu bar and the status items on it, whoever draws them,
// the target's own included — is `menu_bar`: an app's menus are chosen by name through Accessibility (Menu.swift), never clicked there.
// A menu the target has open (a context menu, at the pop-up menu layer) is the target's own window like any other, and Input.swift asks
// MenuRules about the item under the point (never the Apple menu, never Services).
// In a browser, any other point is read through Accessibility too (PageRules: never a password manager's pop-up, a browser extension's
// own page, a page of saved passwords; the review's finding 15).
// Reading that item or page through Accessibility takes time the window list doesn't (up to the messaging timeout per read), so a
// check that read one reads the window list again after it, and every point must still be on the very window it was on — a menu that closed
// while it was read, and whatever it uncovered, never gets the click on the strength of the list from before (the review's finding
// 9); and no check's verdict is older than `maxCheckMs` when it is given (`pointsRefusal`).
//
// Everything here is pure; the app reads the live window list and the owners' bundle ids (Windows.swift) and posts (Input.swift).

import CoreGraphics
import Foundation

/// A window as CGWindowList lists it, front to back.
public struct WindowEntry: Equatable, Sendable {
  public let id: UInt32
  public let pid: Int32
  public let layer: Int
  public let frame: CGRect
  public let onScreen: Bool

  public init(id: UInt32, pid: Int32, layer: Int, frame: CGRect, onScreen: Bool = true) {
    self.id = id
    self.pid = pid
    self.layer = layer
    self.frame = frame
    self.onScreen = onScreen
  }
}

public enum HitKind: String, Sendable {
  case window
  case none
  case stopBar
  case offDisplay
  /// Within `Targeting.cornerMargin` of a display's corner.
  case corner
  /// Within `Targeting.edgeMargin` of a display's outer edge (one no other display continues past).
  case edge
}

/// What is at a point.
public struct Hit: Equatable, Sendable {
  public let kind: HitKind
  /// The display the point is on; nil when it is on none.
  public let displayId: UInt32?
  /// The frontmost window that would take the click (kind `window`).
  public let window: WindowEntry?

  public init(kind: HitKind, displayId: UInt32?, window: WindowEntry?) {
    self.kind = kind
    self.displayId = displayId
    self.window = window
  }
}

/// What changed at a point since Claude's screenshot, when the helper refuses `stale` (`e.data.change`). Main names it in the audit and
/// the model's answer — `appeared`, `moved`, `resized` and `raised` with the app of `e.data.hit`, `changing` and `slow` with the app
/// acted on, whatever `hit` is (what the second look found there: the desktop, another app's window) — never a window's title or
/// anything in it.
public enum StaleChange: String, Sendable {
  /// A window of the app the shot didn't show is on top there (a new window, a sheet, a menu, a pop-up).
  case appeared
  /// The shot's window there is where it was not: the same size, somewhere else.
  case moved
  /// The shot's window there has another size (and maybe place).
  case resized
  /// Another of the shot's windows has come in front of the one it showed there.
  case raised
  /// What is there changed while the helper read the menu or the page there.
  case changing
  /// The helper's look took longer than `Targeting.maxCheckMs`.
  case slow
}

/// A refusal at one of an action's points, with what the helper found there (main names it in its message: `e.data.hit`), for a
/// point in a browser which kind of password-manager page it is (`e.data.page`), and for `stale` what changed (`e.data.change`).
public struct PointRefusal: Equatable, Sendable {
  public let failure: HelperFailure
  public let hit: Hit
  public let owner: OwnerInfo?
  public let page: PageRefusal?
  public let change: StaleChange?

  public init(failure: HelperFailure, hit: Hit, owner: OwnerInfo?, page: PageRefusal? = nil, change: StaleChange? = nil) {
    self.failure = failure
    self.hit = hit
    self.owner = owner
    self.page = page
    self.change = change
  }
}

/// What the helper read about the owner of the hit window.
public struct OwnerInfo: Equatable, Sendable {
  /// Its bundle id; nil for a process without one (Window Server's menu bar, a command-line tool).
  public let bundleId: String?
  /// Why the sealed policy never lists it (its own id, or an app its bundle sits inside); nil when it may be used.
  public let never: String?

  public init(bundleId: String?, never: String?) {
    self.bundleId = bundleId
    self.never = never
  }
}

/// A window of the expected app as Claude's latest screenshot showed it.
public struct ExpectedWindow: Equatable, Sendable {
  public let id: UInt32
  public let frame: CGRect

  public init(id: UInt32, frame: CGRect) {
    self.id = id
    self.frame = frame
  }
}

/// The app main's guard resolved for an action (wire.ts Expect).
public struct ExpectedTarget: Equatable, Sendable {
  public let pid: Int32
  public let bundleId: String
  /// The shot's windows of this app; nil when main named none (then only the owner is checked).
  public let windows: [ExpectedWindow]?
  /// The window the shot showed in front at each point of the action, in order (a click's or a scroll's one, a drag's from and to);
  /// nil when main named none.
  public let front: [UInt32]?
  /// Never on the wire: a drop's look (InputChecks.expect) — the window the drag started on, as the shot showed it. The drag itself may
  /// have moved or resized it under the drop point (a window dragged by its title bar or a corner): found there with another frame, it
  /// is the one the drop goes to; found there unmoved it was raised over the window Claude saw there, and it is `stale`.
  public let draggedWindow: ExpectedWindow?

  public init(pid: Int32, bundleId: String, windows: [ExpectedWindow]? = nil, front: [UInt32]? = nil, draggedWindow: ExpectedWindow? = nil) {
    self.pid = pid
    self.bundleId = bundleId
    self.windows = windows
    self.front = front
    self.draggedWindow = draggedWindow
  }
}

/// What the helper knows besides the window list: who is MuxCode, what is click-through, where the Stop pill is.
public struct TargetContext: Equatable, Sendable {
  /// The connected peer: MuxCode main.
  public let peerPid: Int32
  /// This helper.
  public let selfPid: Int32
  /// MuxCode's overlay windows (setOverlays): click-through, so skipped — while the peer owns them (`isOverlay`).
  public let overlays: Set<UInt32>
  /// MuxCode's Stop pill (setOverlays' stopBar), in global points.
  public let stopBar: CGRect?
  public let displays: [DisplayFrame]
  /// The Window Server's process (`isWindowServerProcess`), whose pointer window is skipped; nil when the helper couldn't find it, and
  /// then no window at the cursor level is skipped (failing closed).
  public let windowServerPid: Int32?

  public init(peerPid: Int32, selfPid: Int32, overlays: Set<UInt32>, stopBar: CGRect?, displays: [DisplayFrame], windowServerPid: Int32? = nil) {
    self.peerPid = peerPid
    self.selfPid = selfPid
    self.overlays = overlays
    self.stopBar = stopBar
    self.displays = displays
    self.windowServerPid = windowServerPid
  }
}

public enum Targeting {
  /// kCGCursorWindowLevel: the pointer's own window, listed by CGWindowList at the pointer (so right where a click goes).
  public static let cursorLayer = 2_147_483_630
  /// The largest the pointer's window may be, each side, in points, and still be the pointer: 28 x 40 at the standard size (TF 5.17
  /// C-a), about four times that at Accessibility's largest pointer; anything bigger at the cursor level covers the point.
  public static let maxPointerSide: CGFloat = 256
  /// Points around the Stop pill that are refused too: a click on its edge must never be read as Claude pressing Stop, nor land on it.
  public static let stopBarMargin: CGFloat = 4
  /// How close to a display's corner, in points along both edges, a point is refused (`corner`): every action begins with a move to its
  /// point, and a pointer at a corner sets off the hot corner there (the Dock watches every display's four) before the press is looked
  /// at again. Wider than a point's rounding (model pixels map to within 1/scale pt of the edge) and than a hot corner's own few pixels.
  public static let cornerMargin: CGFloat = 8

  /// Whether `point` is within `cornerMargin` of one of `frame`'s corners (both edges).
  public static func isCorner(_ point: CGPoint, of frame: CGRect) -> Bool {
    let dx = min(point.x - frame.minX, frame.maxX - point.x)
    let dy = min(point.y - frame.minY, frame.maxY - point.y)
    return dx < cornerMargin && dy < cornerMargin
  }

  /// How close to a display's outer edge, in points, a point is refused (`edge`; the re-check's review): the Dock — auto-hidden, or
  /// over a full-screen space — comes up when the pointer reaches the edge it sits on, and a full-screen space's menu bar when it reaches
  /// the top; a drag's start there, let go on a take-back or a stop, was let go onto the Dock (a file dropped on an app's tile opens in
  /// it, on the Trash is trashed) or a status item. Wider than the reveal's own few pixels (TF 5.17 "to verify live"); a shot's first
  /// row and column map onto the edge itself, its last ones 1/scale pt in (half a point at a Retina display's full scale).
  public static let edgeMargin: CGFloat = 2

  /// Whether `point` is within `edgeMargin` of an edge of `frame` beyond which lies no display: the pointer stops there, and what the
  /// edge reveals comes up. An edge another of `displays` continues past is no edge (the pointer goes on to that display).
  public static func isEdge(_ point: CGPoint, of frame: CGRect, displays: [DisplayFrame]) -> Bool {
    let beyond: [(near: Bool, past: CGPoint)] = [
      (point.x - frame.minX < edgeMargin, CGPoint(x: frame.minX - 0.5, y: point.y)),
      (frame.maxX - point.x < edgeMargin, CGPoint(x: frame.maxX + 0.5, y: point.y)),
      (point.y - frame.minY < edgeMargin, CGPoint(x: point.x, y: frame.minY - 0.5)),
      (frame.maxY - point.y < edgeMargin, CGPoint(x: point.x, y: frame.maxY + 0.5)),
    ]
    return beyond.contains { edge in edge.near && !displays.contains { $0.frame.contains(edge.past) } }
  }

  /// Every point an action puts the pointer on (InputPlan.pointerPath: a drag's moves and the way back of a take-back, not only the
  /// points `hit` looks at), each on a display and out of its corners and off its outer edges, before anything is posted: the pointer
  /// only ever lands on the points the helper posts, and a drag's straight line between two ends clear of a corner can still cut through
  /// it — from (10, 980) to (3, 970) on a 1512 x 982 display passes (6.5, 975) — or, between two displays, leave them both or run along
  /// an outer edge (the re-review; the re-check's review). The failure is the point's (`corner`, `edge`, `off_display`) with what
  /// is there; nil when the whole path is clear.
  public static func pathRefusal(_ path: [CGPoint], context: TargetContext) -> (HelperFailure, Hit)? {
    for point in path {
      guard let display = context.displays.first(where: { $0.frame.contains(point) }) else {
        return (HelperFailure(.offDisplay, "The drag's path passes \(format(point)), on no display."), Hit(kind: .offDisplay, displayId: nil, window: nil))
      }
      if isCorner(point, of: display.frame) {
        return (HelperFailure(.corner, "The drag's path passes \(format(point)), in a corner of the display, where moving the pointer sets off a hot corner."),
                Hit(kind: .corner, displayId: display.id, window: nil))
      }
      if isEdge(point, of: display.frame, displays: context.displays) {
        return (HelperFailure(.edge, "The drag's path passes \(format(point)), at the edge of the display, where moving the pointer can bring up the Dock or the menu bar."),
                Hit(kind: .edge, displayId: display.id, window: nil))
      }
    }
    return nil
  }
  /// How far a window may have moved or grown since the shot, in points, and still be the one Claude saw (rounding only).
  public static let frameTolerance: CGFloat = 0.5
  /// kCGDraggingWindowLevel: a drag's image, under the pointer while a drag is on its way (a drop's check skips the target's and the
  /// Window Server's there: StepCheck.drop).
  public static let draggingLayer = 500
  /// kCGMainMenuWindowLevel (the menu bar, Window Server's: TF 5.17 C-a) and kCGStatusWindowLevel (status items and menu extras).
  public static let menuBarLayers: Set<Int> = [24, 25]

  /// Whether a window is the menu bar strip: the menu bar, or a status item or menu extra on it (anyone's).
  public static func isMenuBarStrip(_ window: WindowEntry) -> Bool {
    menuBarLayers.contains(window.layer)
  }

  /// Whether a window is a menu its owner has open (kCGPopUpMenuWindowLevel).
  public static func isPopUpMenu(_ window: WindowEntry) -> Bool {
    window.layer == MenuRules.popUpMenuLayer
  }

  /// A window main named with setOverlays that MuxCode's own process owns: click-through. Main has no reason to name anyone else's
  /// window, and a window of another process it names counts like any other (the review's finding 4: it would otherwise hide a
  /// never-listed app's window lying over the target from every check).
  public static func isOverlay(_ window: WindowEntry, context: TargetContext) -> Bool {
    context.overlays.contains(window.id) && window.pid == context.peerPid
  }

  /// The pointer's own window: at the cursor level, the Window Server's, and pointer-sized. Another process's window at that level, or
  /// one bigger than a pointer, covers the point (the review's finding 18).
  public static func isPointer(_ window: WindowEntry, context: TargetContext) -> Bool {
    guard window.layer == cursorLayer, let server = context.windowServerPid else { return false }
    return window.pid == server && window.frame.width <= maxPointerSide && window.frame.height <= maxPointerSide
  }

  /// Whether a process is the Window Server, from what the kernel says of it: its executable is WindowServer inside the system's own
  /// (sealed, SIP-protected) /System/Library, and — when the helper could read which user the Window Server runs as — it runs as that
  /// user (`_windowserver`). An app can name itself anything; it can put nothing in /System or run as another user.
  public static func isWindowServerProcess(path: String?, uid: UInt32?, windowServerUid: UInt32?) -> Bool {
    guard let path, path.hasPrefix("/System/Library/"), !path.contains("/../"), (path as NSString).lastPathComponent == "WindowServer" else {
      return false
    }
    if let windowServerUid { return uid == windowServerUid }
    return true
  }

  /// What a click at `point` would reach: off every display; in a display's corner (`cornerMargin`); at its outer edge (`edgeMargin`);
  /// inside the Stop pill (with its margin); else the frontmost on-screen window whose frame contains the point — skipping MuxCode's
  /// click-through overlays and the pointer's own window —; else nothing.
  /// `dragImagesOf`: a drop's check (StepCheck.drop) — the drag's own image, a window at the dragging layer of that pid's (the drag's
  /// source, the target) or the Window Server's, is not what takes the drop, and is skipped too.
  public static func hit(_ point: CGPoint, windows: [WindowEntry], context: TargetContext, dragImagesOf: Int32? = nil) -> Hit {
    guard let display = context.displays.first(where: { $0.frame.contains(point) }) else {
      return Hit(kind: .offDisplay, displayId: nil, window: nil)
    }
    if isCorner(point, of: display.frame) { return Hit(kind: .corner, displayId: display.id, window: nil) }
    if isEdge(point, of: display.frame, displays: context.displays) { return Hit(kind: .edge, displayId: display.id, window: nil) }
    if let bar = context.stopBar, !bar.isNull, bar.insetBy(dx: -stopBarMargin, dy: -stopBarMargin).contains(point) {
      return Hit(kind: .stopBar, displayId: display.id, window: nil)
    }
    for window in windows where window.onScreen && !isPointer(window, context: context) && !isOverlay(window, context: context)
      && !isDragImage(window, of: dragImagesOf, context: context) {
      if window.frame.contains(point) { return Hit(kind: .window, displayId: display.id, window: window) }
    }
    return Hit(kind: .none, displayId: display.id, window: nil)
  }

  /// A drag's image while a drop is checked: at the dragging layer, the drag's source's (`pid`) or the Window Server's.
  public static func isDragImage(_ window: WindowEntry, of pid: Int32?, context: TargetContext) -> Bool {
    guard let pid, window.layer == draggingLayer else { return false }
    return window.pid == pid || (context.windowServerPid != nil && window.pid == context.windowServerPid)
  }

  /// Whether a window is MuxCode's or this helper's own: by process, or by bundle id (`app.muxcode` and its family, which the sealed
  /// policy never-lists with the reason "muxcode").
  public static func isMuxCode(_ window: WindowEntry, owner: OwnerInfo?, context: TargetContext) -> Bool {
    window.pid == context.peerPid || window.pid == context.selfPid || owner?.never == muxcodeReason
  }

  public static let muxcodeReason = "muxcode"

  /// The expected app itself, before any point is looked at: MuxCode, the helper or a never-listed app is never a target.
  public static func refusal(expect: ExpectedTarget, context: TargetContext, never: String?) -> HelperFailure? {
    if expect.pid <= 0 { return HelperFailure(.badRequest, "expect needs the target app's pid.") }
    if expect.pid == context.peerPid || expect.pid == context.selfPid || never == muxcodeReason {
      return HelperFailure(.muxcode, "The helper never acts on MuxCode or on itself.")
    }
    if let never { return HelperFailure(.neverApp, Policy.neverActMessage(bundleId: expect.bundleId, reason: never)) }
    return nil
  }

  /// The app a menu method names (Menu.swift), as the helper finds it running now: the expected app's own refusal first (MuxCode, the
  /// helper, a never-listed id), then its pid must be a running app with that very bundle id (`running`: what the helper read of the
  /// process), itself never MuxCode or never-listed.
  public static func menuTargetRefusal(expect: ExpectedTarget, context: TargetContext, never: String?, running: OwnerInfo?) -> HelperFailure? {
    if let failure = refusal(expect: expect, context: context, never: never) { return failure }
    guard let running, let id = running.bundleId, id.lowercased() == expect.bundleId.lowercased() else {
      return HelperFailure(.notFound, "No running app with pid \(expect.pid) is \(expect.bundleId).")
    }
    if running.never == muxcodeReason { return HelperFailure(.muxcode, "The helper never acts on MuxCode or on itself.") }
    if let never = running.never { return HelperFailure(.neverApp, Policy.neverActMessage(bundleId: id, reason: never)) }
    return nil
  }

  /// The window the shot showed in front at each of `points` points (`expect.front`), one per point; all nil when main named none. A
  /// list of another length is a malformed request: a point with no window named would go unchecked.
  public static func frontWindows(expect: ExpectedTarget, points: Int) -> Result<[UInt32?], HelperFailure> {
    guard let front = expect.front else { return .success(Array(repeating: nil, count: points)) }
    guard front.count == points else { return .failure(HelperFailure(.badRequest, "expect.front names one window per point of the action.")) }
    return .success(front.map { Optional($0) })
  }

  /// The longest a check may take, in milliseconds, from the window list its verdict rests on to the verdict: past it the check is
  /// `stale` (what is at the points may have changed since), and main's answer is to take a new screenshot.
  public static let maxCheckMs: Double = 300

  /// Why the helper won't act at `points` (one `fronts` entry each: Targeting.frontWindows), looking now: the window list
  /// (`windows`), each point's hit and its owner's process (`owner`) against `refusal(at:)`, for a point inside a menu the target
  /// has open the item there (`menuItem`: AX.menuItemRefusal, slow), and for any other point of a BROWSER's (PageRules.isBrowser) what
  /// is there (`page`: AX.pageRefusal, slow — an extension's page, a page of passwords, a password manager's control: the review's
  /// finding 15). When either was read, the list is read again after it and every point must still be on the very window it was on
  /// (`stale` otherwise: the menu closed, or something came or went, while it was read); and the whole check must end within
  /// `maxCheckMs` of the list its verdict rests on (`clock`: seconds). nil: every point is the expected app's, as Claude's screenshot
  /// showed it, now.
  public static func pointsRefusal(points: [CGPoint], fronts: [UInt32?], expect: ExpectedTarget, context: TargetContext,
                                   windows: () -> [WindowEntry], owner: (Int32) -> OwnerInfo,
                                   menuItem: (CGPoint, Int32) -> MenuRefusal?, page: (CGPoint, Int32) -> PageRefusal? = { _, _ in nil },
                                   clock: () -> Double, dragImagesOf: Int32? = nil) -> PointRefusal? {
    let started = clock()
    let list = windows()
    var hits: [Hit] = []
    var readThrough: String?
    let browser = PageRules.isBrowser(expect.bundleId)
    let look = { (point: CGPoint, list: [WindowEntry]) in hit(point, windows: list, context: context, dragImagesOf: dragImagesOf) }
    for (point, front) in zip(points, fronts) {
      let hit = look(point, list)
      let who = hit.window.map { owner($0.pid) }
      if let (failure, change) = judge(at: point, hit: hit, owner: who, expect: expect, context: context, front: front) {
        return PointRefusal(failure: failure, hit: hit, owner: who, change: change)
      }
      if let window = hit.window, isPopUpMenu(window) {
        readThrough = "the menu"
        if let refused = menuItem(point, window.pid) {
          let page: PageRefusal? = if case .passwordManager = refused { .manager } else { nil }
          return PointRefusal(failure: refused.failure, hit: hit, owner: who, page: page)
        }
      } else if browser, let window = hit.window {
        readThrough = readThrough ?? "the page"
        if let refused = page(point, window.pid) { return PointRefusal(failure: refused.failure, hit: hit, owner: who, page: refused) }
      }
      hits.append(hit)
    }
    if let readThrough {
      let again = windows()
      for (point, before) in zip(points, hits) {
        let now = look(point, again)
        if now != before {
          return PointRefusal(failure: HelperFailure(.stale, "What is at \(format(point)) changed while the helper read \(readThrough) there."),
                              hit: now, owner: now.window.map { owner($0.pid) }, change: .changing)
        }
      }
    }
    if (clock() - started) * 1000 > maxCheckMs, let point = points.first {
      return PointRefusal(failure: HelperFailure(.stale, "The helper took too long reading what is at \(format(point)) to be sure of it now."),
                          hit: hits.first ?? look(point, list), owner: hits.first?.window.map { owner($0.pid) }, change: .slow)
    }
    return nil
  }

  /// Why the helper won't send an event to `point`, from what is there now; nil when the expected app's window, as the shot showed it,
  /// takes it — with `front`, the very window the shot showed in front there. `owner` describes `hit.window`'s process.
  public static func refusal(at point: CGPoint, hit: Hit, owner: OwnerInfo?, expect: ExpectedTarget, context: TargetContext,
                             front: UInt32? = nil) -> HelperFailure? {
    judge(at: point, hit: hit, owner: owner, expect: expect, context: context, front: front)?.failure
  }

  /// `refusal(at:)` with, for `stale`, what changed there since the shot (`StaleChange`: main names it, never a title).
  public static func judge(at point: CGPoint, hit: Hit, owner: OwnerInfo?, expect: ExpectedTarget, context: TargetContext,
                           front: UInt32? = nil) -> (failure: HelperFailure, change: StaleChange?)? {
    let failure = { (f: HelperFailure) -> (failure: HelperFailure, change: StaleChange?)? in (f, nil) }
    let at = "(\(format(point.x)), \(format(point.y)))"
    switch hit.kind {
    case .offDisplay:
      return failure(HelperFailure(.offDisplay, "\(at) is on no display."))
    case .corner:
      return failure(HelperFailure(.corner, "\(at) is in a corner of the display, where moving the pointer sets off a hot corner."))
    case .edge:
      return failure(HelperFailure(.edge, "\(at) is at the edge of the display, where moving the pointer can bring up the Dock or the menu bar."))
    case .stopBar:
      return failure(HelperFailure(.stopBar, "\(at) is on MuxCode's Stop button."))
    case .none:
      return failure(HelperFailure(.noWindow, "Nothing but the desktop is at \(at)."))
    case .window:
      break
    }
    guard let window = hit.window else { return failure(HelperFailure(.noWindow, "Nothing but the desktop is at \(at).")) }
    if isMuxCode(window, owner: owner, context: context) {
      return failure(HelperFailure(.muxcode, "MuxCode's own window is at \(at)."))
    }
    if isMenuBarStrip(window) {
      return failure(HelperFailure(.menuBar, "\(at) is on the menu bar: an app's menus are chosen by name (menuChoose), never clicked there."))
    }
    let ownerId = owner?.bundleId ?? ""
    if window.pid != expect.pid || ownerId.lowercased() != expect.bundleId.lowercased() {
      let who = owner?.bundleId ?? "another process"
      return failure(HelperFailure(.covered, "\(who) is on top at \(at), not \(expect.bundleId)."))
    }
    if let never = owner?.never {
      return failure(HelperFailure(.neverApp, Policy.neverActMessage(bundleId: ownerId, reason: never)))
    }
    if let expected = expect.windows {
      guard let seen = expected.first(where: { $0.id == window.id }) else {
        return (HelperFailure(.stale, "A window Claude's screenshot didn't show is at \(at)."), .appeared)
      }
      if !sameFrame(seen.frame, window.frame) {
        return (HelperFailure(.stale, "The window at \(at) moved or changed size since the screenshot."), sameSize(seen.frame, window.frame) ? .moved : .resized)
      }
    }
    // One of the shot's windows raised over the one it showed in front here: its frame is the same, its content at this point is not.
    // At a drop, the window the drag started on, moved there by the drag itself, is the drop's own (`draggedWindow`).
    if let front, window.id != front {
      if let dragged = expect.draggedWindow, window.id == dragged.id, !sameFrame(dragged.frame, window.frame) { return nil }
      return (HelperFailure(.stale, "At \(at) another window is in front of the one Claude's screenshot showed there."), .raised)
    }
    return nil
  }

  /// The same size, within the tolerance (a window that moved, not one that was resized).
  public static func sameSize(_ a: CGRect, _ b: CGRect) -> Bool {
    abs(a.width - b.width) <= frameTolerance && abs(a.height - b.height) <= frameTolerance
  }

  public static func sameFrame(_ a: CGRect, _ b: CGRect) -> Bool {
    abs(a.minX - b.minX) <= frameTolerance && abs(a.minY - b.minY) <= frameTolerance
      && abs(a.width - b.width) <= frameTolerance && abs(a.height - b.height) <= frameTolerance
  }

  /// A mouse button already down means the owner is pressing it (the helper releases every button it presses before an action ends):
  /// the helper does not click into the middle of the owner's drag.
  public static func ownerRefusal(buttonsDown: [Bool]) -> HelperFailure? {
    buttonsDown.contains(true) ? HelperFailure(.ownerActive, "The user is holding a mouse button down.") : nil
  }

  /// The owner's rail, read once more right before the first event (the review's finding 20): a mouse or keyboard event of theirs in
  /// the last 2 s (ActivityRules.isActive, over the same reading main's hold takes) means they started using the Mac after main's last
  /// look, and nothing is sent — the pointer is not pulled from under their hand, nor the focus from their typing.
  public static func ownerActivityRefusal(mouseIdleMs: Double, keyIdleMs: Double) -> HelperFailure? {
    ActivityRules.isActive(mouseIdleMs: mouseIdleMs, keyIdleMs: keyIdleMs)
      ? HelperFailure(.ownerActive, "The user is using the Mac: a mouse or keyboard event of theirs in the last 2 s.") : nil
  }

  /// `owner_active`'s `e.data.owner`: what the owner was doing — holding a button, or using the Mac (wire.ts).
  public static let ownerPressing = "pressing"
  public static let ownerUsing = "active"

  private static func format(_ v: CGFloat) -> String {
    v == v.rounded() ? String(Int(v)) : String(format: "%.1f", Double(v))
  }

  private static func format(_ p: CGPoint) -> String { "(\(format(p.x)), \(format(p.y)))" }

  /// {kind, displayId, window: {id, pid, bundleId, name, frame, layer} | null, muxcode, never}: wire.ts HelperHit.
  public static func json(_ hit: Hit, owner: OwnerInfo?, name: String?, context: TargetContext) -> [String: Any] {
    var out: [String: Any] = [
      "kind": hit.kind.rawValue,
      "displayId": hit.displayId.map { Int($0) as Any } ?? NSNull(),
      "window": NSNull(),
      "muxcode": false,
      "never": NSNull(),
    ]
    if let window = hit.window {
      out["window"] = [
        "id": Int(window.id),
        "pid": Int(window.pid),
        "bundleId": owner?.bundleId.map { $0 as Any } ?? NSNull(),
        "name": name.map { $0 as Any } ?? NSNull(),
        "frame": Geometry.json(window.frame),
        "layer": window.layer,
      ] as [String: Any]
      out["muxcode"] = isMuxCode(window, owner: owner, context: context)
      out["never"] = owner?.never.map { $0 as Any } ?? NSNull()
    }
    return out
  }
}
