// What is at a point right now, and whether the helper may act there (docs/ARCHITECTURE.md §5.21, Phase C). The live half of
// HelperCore's Targeting: the window list as CGWindowList has it at this moment (Windows.entries, no grant), each owner's bundle id
// from its running process, and the sealed policy's never list (its own id, or an app its bundle sits inside). `hitTest` answers with
// it, Input.swift runs `refusal` for every point of an action immediately before it posts anything — and again right before each press,
// a drag's drop and each scroll event (a drop against the window the shot showed there, whatever its frame, past the drag's own
// image) —, and Menu.swift runs `menuTargetRefusal` before it reads an app's menus.

import AppKit
import CoreGraphics
import Foundation
import HelperCore

enum Targets {
  struct Found {
    let hit: Hit
    let owner: OwnerInfo?
    let name: String?
  }

  /// MuxCode's pid, the helper's own, the overlays and the Stop pill main named last, the displays as they are now, and the Window
  /// Server's pid (its pointer window is the only cursor-level window skipped).
  static func context(peerPid: pid_t, overlays: Set<UInt32>, stopBar: CGRect?) -> TargetContext {
    TargetContext(peerPid: peerPid, selfPid: getpid(), overlays: overlays, stopBar: stopBar, displays: Displays.frames(),
                  windowServerPid: WindowServerProcess.shared.pid)
  }

  /// Who owns a window's process: its bundle id, and why the policy never lists it (its own id, or the apps its bundle sits inside;
  /// a process the helper cannot place counts as never-listed, failing closed).
  static func owner(pid: pid_t, policy: Policy) -> (OwnerInfo, name: String?) {
    let app = NSRunningApplication(processIdentifier: pid)
    let bundleId = app?.bundleIdentifier
    let never = bundleId.flatMap { policy.neverReason(bundleId: $0) } ?? policy.enclosingReason(Apps.enclosing(pid: pid))
    return (OwnerInfo(bundleId: bundleId, never: never), app?.localizedName)
  }

  static func find(_ point: CGPoint, context: TargetContext, policy: Policy) -> Found {
    let hit = Targeting.hit(point, windows: Windows.entries(), context: context)
    guard let window = hit.window else { return Found(hit: hit, owner: nil, name: nil) }
    let (owner, name) = owner(pid: window.pid, policy: policy)
    return Found(hit: hit, owner: owner, name: name)
  }

  /// `hitTest`: wire.ts HelperHit.
  static func report(_ point: CGPoint, context: TargetContext, policy: Policy) -> [String: Any] {
    let found = find(point, context: context, policy: policy)
    return Targeting.json(found.hit, owner: found.owner, name: found.name, context: context)
  }

  /// Why the helper won't act at these points for the expected app, looking now: the app itself first (MuxCode, the helper, a
  /// never-listed app), then each point in order against the window list as it is at this moment — and, for a point inside a menu the
  /// target has open, `menuItem`'s verdict on the item there (AX.menuItemRefusal: never the Apple menu, never Services, never an item
  /// it can't read), for any other point of a browser `page`'s (AX.pageRefusal: never a password manager's pop-up, an extension's page,
  /// a page of passwords; the review's finding 15), after which the list is read again (Targeting.pointsRefusal decides). With the
  /// refusal, what was found at the point (`{hit}`, for main's message, and `page` for a password manager's); nil when every point is
  /// the expected app's, as Claude's screenshot showed it. A `stale` refusal says what changed there too (`change`: StaleChange).
  /// `dragImagesOf`: a drop's check (Input.swift) — the drag's own image is not what takes it (Targeting.isDragImage).
  static func refusal(points: [CGPoint], expect: ExpectedTarget, context: TargetContext, policy: Policy,
                      menu menuItem: (CGPoint, pid_t) -> MenuRefusal?, page: (CGPoint, pid_t) -> PageRefusal?,
                      dragImagesOf: pid_t? = nil) -> (HelperFailure, [String: Any]?)? {
    let expectNever = policy.neverReason(bundleId: expect.bundleId) ?? policy.enclosingReason(Apps.enclosing(pid: expect.pid))
    if let failure = Targeting.refusal(expect: expect, context: context, never: expectNever) { return (failure, nil) }
    let fronts: [UInt32?]
    switch Targeting.frontWindows(expect: expect, points: points.count) {
    case .failure(let failure): return (failure, nil)
    case .success(let list): fronts = list
    }
    guard let found = Targeting.pointsRefusal(points: points, fronts: fronts, expect: expect, context: context, windows: Windows.entries,
                                              owner: { owner(pid: $0, policy: policy).0 }, menuItem: menuItem, page: page,
                                              clock: { ProcessInfo.processInfo.systemUptime }, dragImagesOf: dragImagesOf) else { return nil }
    let name = found.hit.window.flatMap { NSRunningApplication(processIdentifier: $0.pid)?.localizedName }
    var data: [String: Any] = ["hit": Targeting.json(found.hit, owner: found.owner, name: name, context: context)]
    if let kind = found.page { data["page"] = kind.rawValue }
    // What made a `stale` refusal (main names the app and the change, never a title).
    if let change = found.change { data["change"] = change.rawValue }
    return (found.failure, data)
  }

  /// A menu method's app (Menu.swift), as it runs now: Targeting.menuTargetRefusal over the process's own bundle id.
  static func menuTargetRefusal(expect: ExpectedTarget, context: TargetContext, policy: Policy) -> HelperFailure? {
    let expectNever = policy.neverReason(bundleId: expect.bundleId) ?? policy.enclosingReason(Apps.enclosing(pid: expect.pid))
    let running = NSRunningApplication(processIdentifier: expect.pid).map { _ in owner(pid: expect.pid, policy: policy).0 }
    return Targeting.menuTargetRefusal(expect: expect, context: context, never: expectNever, running: running)
  }
}
