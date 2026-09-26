// Window geometry, the window watch and the overlay self-check (docs/ARCHITECTURE.md §5.21, TF 5.17 P3d). CGWindowList needs no
// grant for frames, owners, layers and sharing state; only titles need Screen Recording, and they are returned only when main asks,
// the grant is there and the helper's policy loaded.
//
// Never in the list, whatever main asks for: MuxCode's own windows (the peer's pid, and the overlay windows main last named with
// setOverlays), the helper's own (it has none), and any app the sealed policy never-lists. Claude cannot be told about what it may not
// see.

import AppKit
import CoreGraphics
import Foundation
import HelperCore

/// Which windows a request may see.
struct WindowScope: Sendable {
  /// Lowercased: bundle ids match case-insensitively.
  let bundleIds: Set<String>
  /// Titles were asked for, Screen Recording is granted and the policy loaded.
  let titles: Bool
  let peerPid: pid_t
  let overlays: Set<UInt32>
  let policy: Policy?

  init(bundleIds: [String], titles: Bool, peerPid: pid_t, overlays: Set<UInt32>, policy: Policy?) {
    self.bundleIds = Set(bundleIds.map { $0.lowercased() })
    self.titles = titles
    self.peerPid = peerPid
    self.overlays = overlays
    self.policy = policy
  }
}

enum Windows {
  /// The on-screen windows of the scope's apps, front to back, as wire HelperWindow objects.
  static func list(_ scope: WindowScope) -> [[String: Any]] {
    guard !scope.bundleIds.isEmpty,
          let infos = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
      return []
    }
    let displays = Displays.frames()
    let me = getpid()
    var owners: [pid_t: String] = [:]
    var out: [[String: Any]] = []
    for info in infos {
      guard let number = (info[kCGWindowNumber as String] as? NSNumber)?.uint32Value,
            let pid = (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
            let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue,
            let bounds = info[kCGWindowBounds as String] as? NSDictionary,
            let frame = CGRect(dictionaryRepresentation: bounds as CFDictionary) else { continue }
      if pid == scope.peerPid || pid == me || scope.overlays.contains(number) || !Geometry.isAppContentLayer(layer) { continue }
      let bundleId: String
      if let known = owners[pid] {
        bundleId = known
      } else {
        bundleId = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier ?? ""
        owners[pid] = bundleId
      }
      guard !bundleId.isEmpty, scope.bundleIds.contains(bundleId.lowercased()) else { continue }
      if scope.policy?.neverReason(bundleId: bundleId) != nil { continue }
      var window: [String: Any] = [
        "id": Int(number),
        "pid": Int(pid),
        "bundleId": bundleId,
        "frame": Geometry.json(frame),
        "layer": layer,
        "onScreen": (info[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? true,
        "displayId": Int(Geometry.displayHolding(frame, displays: displays) ?? 0),
        "sharing": (info[kCGWindowSharingState as String] as? NSNumber)?.intValue ?? 0,
      ]
      if scope.titles, let title = info[kCGWindowName as String] as? String { window["title"] = title }
      out.append(window)
    }
    return out
  }

  /// kCGWindowSharingState of each window that still exists: 0 means nothing else can capture it (MuxCode's overlays set content
  /// protection). A window that is gone is left out; it cannot show up in anyone's picture.
  static func sharingStates(of ids: [UInt32]) -> [UInt32: Int] {
    var out: [UInt32: Int] = [:]
    for id in ids {
      guard let infos = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [[String: Any]],
            let info = infos.first(where: { ($0[kCGWindowNumber as String] as? NSNumber)?.uint32Value == id }) else { continue }
      out[id] = (info[kCGWindowSharingState as String] as? NSNumber)?.intValue ?? 0
    }
    return out
  }
}

/// `watch`: polls the window list and emits it only when it changed. Touched on the server's queue only.
final class WindowWatch: @unchecked Sendable {
  private var timer: DispatchSourceTimer?
  private var last: Data?

  var isRunning: Bool { timer != nil }

  func start(queue: DispatchQueue, interval: Double, poll: @escaping @Sendable () -> [[String: Any]],
             emit: @escaping @Sendable ([[String: Any]]) -> Void) {
    stop()
    let timer = DispatchSource.makeTimerSource(queue: queue)
    // The first tick is immediate: main's baseline is the list as it is now.
    timer.schedule(deadline: .now(), repeating: interval, leeway: .milliseconds(20))
    timer.setEventHandler { [weak self] in
      guard let self else { return }
      let windows = poll()
      let key = try? JSONSerialization.data(withJSONObject: windows, options: [.sortedKeys])
      if key != nil && key == self.last { return }
      self.last = key
      emit(windows)
    }
    timer.resume()
    self.timer = timer
  }

  func stop() {
    timer?.cancel()
    timer = nil
    last = nil
  }
}
