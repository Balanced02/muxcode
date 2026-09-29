// The owner's activity (docs/ARCHITECTURE.md §5.21, Phase C; plan §3.5; HelperCore ActivityRules). One of the two files that may
// create an event tap (the other is Keys.swift, the Stop key's; HelperCoreTests' source scan), and its tap is:
//   - LISTEN-ONLY: it sees events and changes none, and a slow callback holds up nobody's input;
//   - MOUSE ONLY (ActivityRules.mouseEventMask: moves, drags, presses, scrolls, trackpad gestures) — never a keyboard event, so it needs
//     no Input Monitoring and can raise no prompt for it;
//   - created only while the helper holds Accessibility (preflight), for a peer the exec screen passed. Without it the owner's mouse
//     comes from the HID state's idle time, which is then the owner's alone: an unpermitted helper posts nothing.
// Events that carry the helper's tag (InputEvents.tag) are its own clicks and are not the owner's. macOS turns a tap off when it is
// slow or when the user interrupts it; it is turned back on at once. The keyboard is read from the HID state (seconds since the last
// key-down or modifier change: no tap, no grant, TF 5.17 P3c).
//
// `activity` answers what it is now; `watch {owner: true}` sends an `owner` event with the first reading and whenever the owner turns
// active or idle (2 s), with the front app. Main holds a click while the owner is active (the owner's rail). A watch asked for again
// while the tap runs keeps it: only `watch {owner: false}`, `unwatch`, `stop`, a disconnect and the dead-man switch end it. Until the
// tap has seen an owner event, the mouse's idle time is the HID state's when the tap started plus the time since (never the HID state
// now, which holds the helper's own clicks: the review's finding 22).

import AppKit
import ApplicationServices
import CoreGraphics
import Foundation
import HelperCore
import os

/// The tap's shared state: written by its thread, read by the server's queue.
private final class MouseTapSession: @unchecked Sendable {
  let lock = NSLock()
  var port: CFMachPort?          // set before the thread starts
  var source: CFRunLoopSource?   // set before the thread starts
  var runLoop: CFRunLoop?        // set by the thread before `ready`
  /// When the tap started seeing events, and the HID state's mouse idle time then: both set once the tap is on, before the session is
  /// published (ActivityRules.mouseIdleMs).
  var startedAt = ProcessInfo.processInfo.systemUptime
  var hidIdleAtStartMs = 0.0
  private var lastOwnerEvent: Double?

  func ownerEvent() {
    lock.lock()
    lastOwnerEvent = ProcessInfo.processInfo.systemUptime
    lock.unlock()
  }

  var lastOwnerEventAt: Double? {
    lock.lock()
    defer { lock.unlock() }
    return lastOwnerEvent
  }
}

private func mouseTapCallback(proxy: CGEventTapProxy, type: CGEventType, event: CGEvent, userInfo: UnsafeMutableRawPointer?) -> Unmanaged<CGEvent>? {
  guard let userInfo else { return Unmanaged.passUnretained(event) }
  let session = Unmanaged<MouseTapSession>.fromOpaque(userInfo).takeUnretainedValue()
  switch type {
  case .tapDisabledByTimeout, .tapDisabledByUserInput:
    if let port = session.port { CGEvent.tapEnable(tap: port, enable: true) }
  default:
    if ActivityRules.isOwnerEvent(sourceUserData: event.getIntegerValueField(.eventSourceUserData)) { session.ownerEvent() }
  }
  return Unmanaged.passUnretained(event)   // listen only: nothing is changed
}

final class ActivityMonitor: @unchecked Sendable {
  private let lock = NSLock()
  private var session: MouseTapSession?
  private let log = Logger(subsystem: "app.muxcode.computer", category: "activity")

  private static let mouseTypes: [CGEventType] = [.mouseMoved, .leftMouseDown, .rightMouseDown, .otherMouseDown, .leftMouseDragged,
                                                   .rightMouseDragged, .otherMouseDragged, .scrollWheel]

  /// Starts the mouse tap when `useTap` and the helper holds Accessibility; true when it is running.
  @discardableResult
  func start(useTap: Bool) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    if session != nil { return true }
    guard useTap else { return false }
    guard AXIsProcessTrusted() else { return false }
    let session = MouseTapSession()
    let info = Unmanaged.passRetained(session).toOpaque()   // released by the tap's thread when its run loop ends
    guard let port = CGEvent.tapCreate(
      tap: .cgSessionEventTap,
      place: .headInsertEventTap,
      options: .listenOnly,
      eventsOfInterest: ActivityRules.mouseEventMask,
      callback: mouseTapCallback,
      userInfo: info
    ), let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, port, 0) else {
      Unmanaged<MouseTapSession>.fromOpaque(info).release()
      log.notice("the mouse tap could not be created; the owner's mouse is read from the HID state")
      return false
    }
    session.port = port
    session.source = source
    let ready = DispatchSemaphore(value: 0)
    let thread = Thread {
      let runLoop = CFRunLoopGetCurrent()
      session.runLoop = runLoop
      if let source = session.source, let port = session.port {
        CFRunLoopAddSource(runLoop, source, .commonModes)
        CGEvent.tapEnable(tap: port, enable: true)
      }
      ready.signal()
      CFRunLoopRun()
      if let source = session.source { CFRunLoopRemoveSource(runLoop, source, .commonModes) }
      Unmanaged.passUnretained(session).release()
    }
    thread.name = "app.muxcode.computer.activity"
    thread.start()
    ready.wait()
    // From now on the tap sees the owner's events; what the HID state saw before is theirs or the helper's, and counts as theirs.
    session.startedAt = ProcessInfo.processInfo.systemUptime
    session.hidIdleAtStartMs = Self.hidMouseIdleSeconds() * 1000
    self.session = session
    log.info("watching the owner's mouse (listen-only tap)")
    return true
  }

  func stop() {
    lock.lock()
    defer { lock.unlock() }
    guard let session else { return }
    self.session = nil
    if let port = session.port {
      CGEvent.tapEnable(tap: port, enable: false)
      CFMachPortInvalidate(port)
    }
    if let runLoop = session.runLoop { CFRunLoopStop(runLoop) }
  }

  var tapRunning: Bool {
    lock.lock()
    defer { lock.unlock() }
    return session != nil
  }

  /// The HID state's time since its last mouse event, in seconds (infinity: none).
  private static func hidMouseIdleSeconds() -> Double {
    mouseTypes.map { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) }.min() ?? .infinity
  }

  /// The owner's idle times now, in milliseconds.
  func snapshot() -> (mouseIdleMs: Double, keyIdleMs: Double, source: String) {
    lock.lock()
    let session = self.session
    lock.unlock()
    let hidMouse = Self.hidMouseIdleSeconds()
    let keys = [CGEventType.keyDown, .flagsChanged].map { CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) }.min() ?? .infinity
    let mouse = ActivityRules.mouseIdleMs(tapStartedAt: session?.startedAt, hidIdleAtStartMs: session?.hidIdleAtStartMs ?? 0,
                                          lastOwnerEventAt: session?.lastOwnerEventAt, now: ProcessInfo.processInfo.systemUptime,
                                          hidIdleMs: hidMouse * 1000)
    return (Self.finite(mouse), Self.finite(keys * 1000), session == nil ? "hid" : "tap")
  }

  /// A day, for "never" (JSON has no infinity).
  private static func finite(_ ms: Double) -> Double {
    ms.isFinite ? max(ms.rounded(), 0) : 86_400_000
  }

  /// The front app, or nil.
  static func front() -> [String: Any]? {
    guard let app = NSWorkspace.shared.frontmostApplication, let id = app.bundleIdentifier else { return nil }
    return ["bundleId": id, "name": app.localizedName ?? id]
  }

  /// `activity` and the `owner` event's body.
  func report() -> [String: Any] {
    let now = snapshot()
    return [
      "mouseIdleMs": now.mouseIdleMs,
      "keyIdleMs": now.keyIdleMs,
      "active": ActivityRules.isActive(mouseIdleMs: now.mouseIdleMs, keyIdleMs: now.keyIdleMs),
      "front": Self.front().map { $0 as Any } ?? NSNull(),
      "source": now.source,
    ]
  }
}

/// `watch {owner: true}`: the activity read ten times a second on the server's queue, and an `owner` event with the first reading and
/// on every change between active and idle. Touched on the server's queue only.
final class OwnerWatch: @unchecked Sendable {
  static let interval = 0.1
  let monitor = ActivityMonitor()
  private var timer: DispatchSourceTimer?
  private var last: Bool?

  var isRunning: Bool { timer != nil }

  func start(queue: DispatchQueue, useTap: Bool, emit: @escaping @Sendable ([String: Any]) -> Void) {
    // Asked again (main does whenever the apps it watches change): the readings start over, the tap goes on (ActivityRules.keepsTap).
    stopReadings()
    if !ActivityRules.keepsTap(running: monitor.tapRunning, useTap: useTap) { monitor.stop() }
    monitor.start(useTap: useTap)
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now(), repeating: Self.interval, leeway: .milliseconds(20))
    timer.setEventHandler { [weak self] in
      guard let self else { return }
      let report = self.monitor.report()
      let active = report["active"] as? Bool ?? false
      guard ActivityRules.shouldEmit(previous: self.last, now: active) else { return }
      self.last = active
      emit(report)
    }
    timer.resume()
    self.timer = timer
  }

  func stop() {
    stopReadings()
    monitor.stop()
  }

  private func stopReadings() {
    timer?.cancel()
    timer = nil
    last = nil
  }
}
