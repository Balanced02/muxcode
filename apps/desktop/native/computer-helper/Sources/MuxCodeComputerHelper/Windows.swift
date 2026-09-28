// Window geometry, the window watch and the overlay self-check (docs/ARCHITECTURE.md §5.21, TF 5.17 P3d). CGWindowList needs no
// grant for frames, owners, layers and sharing state; only titles need Screen Recording, and they are returned only when main asks,
// the grant is there and the helper's policy loaded.
//
// Never in the list, whatever main asks for: MuxCode's own windows (the peer's pid, and the overlay windows main last named with
// setOverlays), the helper's own (it has none), any app the sealed policy never-lists or whose bundle sits inside a never-listed (or an
// unidentified) app's bundle, and any process whose signer is not the one main named for its bundle id (an impostor using a granted
// app's bundle id, or the real app behind a grant for an impostor). Claude cannot be told about what it may not see.

import AppKit
import CodeIdentity
import CoreGraphics
import Foundation
import HelperCore

/// Which windows a request may see.
struct WindowScope: Sendable {
  /// The apps named: bundle id (any case) AND signer.
  let apps: AppScope
  /// Titles were asked for, Screen Recording is granted and the policy loaded.
  let titles: Bool
  let peerPid: pid_t
  let overlays: Set<UInt32>
  let policy: Policy?
}

enum Windows {
  /// The on-screen windows of the scope's apps, front to back, as wire HelperWindow objects.
  static func list(_ scope: WindowScope) -> [[String: Any]] {
    guard !scope.apps.apps.isEmpty,
          let infos = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
      return []
    }
    let displays = Displays.frames()
    let me = getpid()
    var owners: [pid_t: String] = [:]
    var admitted: [pid_t: Bool] = [:]   // per listing only: a pid is never trusted across calls
    var inside: [pid_t: Bool] = [:]     // per listing: sits inside a never-listed (or unidentified) app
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
      guard !bundleId.isEmpty, scope.apps.names(bundleId: bundleId) else { continue }
      if scope.policy?.neverReason(bundleId: bundleId) != nil { continue }
      // Nor a process inside a never-listed app's bundle (or one the helper cannot identify): Passwords' menu bar extra, say.
      let nested = inside[pid] ?? (scope.policy?.enclosingReason(Apps.enclosing(pid: pid)) != nil)
      inside[pid] = nested
      if nested { continue }
      // The bundle id is the app's own claim; its signer is what the helper reads from its code.
      let ok = admitted[pid] ?? scope.apps.admits(bundleId: bundleId, signer: CodeIdentity.signer(pid: pid))
      admitted[pid] = ok
      if !ok { continue }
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

  /// Every on-screen window, front to back, as the hit test reads it (Targeting): number, owner pid, layer, frame. No grant is needed.
  static func entries() -> [WindowEntry] {
    guard let infos = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else {
      return []
    }
    return infos.compactMap { info in
      guard let number = (info[kCGWindowNumber as String] as? NSNumber)?.uint32Value,
            let pid = (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value,
            let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue,
            let bounds = info[kCGWindowBounds as String] as? NSDictionary,
            let frame = CGRect(dictionaryRepresentation: bounds as CFDictionary) else { return nil }
      return WindowEntry(id: number, pid: pid, layer: layer, frame: frame,
                         onScreen: (info[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? true)
    }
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

/// The Window Server's process, for the hit test's pointer (Targeting.isPointer: only its cursor-level window is the pointer). Found
/// once over every process from what the kernel says of each (its executable path, the user it runs as: Targeting
/// .isWindowServerProcess) and kept while that pid still is it — a Window Server that restarts ends the login session, and the helper
/// with it. Not found: nil, and no cursor-level window is skipped (failing closed).
final class WindowServerProcess: @unchecked Sendable {
  static let shared = WindowServerProcess()
  private let lock = NSLock()
  private var known: pid_t?
  /// `_windowserver`'s uid, read once; nil when there is no such user to read (then the path alone decides).
  private lazy var serverUid: UInt32? = getpwnam("_windowserver").map { $0.pointee.pw_uid }

  var pid: pid_t? {
    lock.lock()
    defer { lock.unlock() }
    if let known, isServer(known) { return known }
    known = allPids().first(where: isServer)
    return known
  }

  private func isServer(_ pid: pid_t) -> Bool {
    Targeting.isWindowServerProcess(path: Self.path(of: pid), uid: Self.uid(of: pid), windowServerUid: serverUid)
  }

  private func allPids() -> [pid_t] {
    let count = proc_listallpids(nil, 0)
    guard count > 0 else { return [] }
    var pids = [pid_t](repeating: 0, count: Int(count) + 64)
    let got = pids.withUnsafeMutableBytes { proc_listallpids($0.baseAddress, Int32($0.count)) }
    return got > 0 ? Array(pids.prefix(Int(got))).filter { $0 > 0 } : []
  }

  private static func path(of pid: pid_t) -> String? {
    var buffer = [CChar](repeating: 0, count: 4 * Int(MAXPATHLEN))
    guard proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 else { return nil }
    return String(cString: buffer)
  }

  private static func uid(of pid: pid_t) -> UInt32? {
    var info = kinfo_proc()
    var size = MemoryLayout<kinfo_proc>.stride
    var mib: [Int32] = [CTL_KERN, KERN_PROC, KERN_PROC_PID, pid]
    guard sysctl(&mib, 4, &info, &size, nil, 0) == 0, size > 0 else { return nil }
    return info.kp_eproc.e_ucred.cr_uid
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
