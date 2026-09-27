// The Stop key (docs/ARCHITECTURE.md §5.21; owner decision 4: a DOUBLE Esc stops Claude while it is in control). ONE OF THE TWO FILES
// THAT MAY CREATE AN EVENT TAP, and the only KEYBOARD one (HelperCoreTests' source scan; Activity.swift's is a listen-only mouse tap).
// The helper reports every Esc the owner presses and main decides what two within 400 ms mean.
//
// A keyboard tap is what macOS guards with Input Monitoring (listen only) or Accessibility, and creating one without the grant may
// itself raise the Input Monitoring prompt (TF 5.17, P3b: only a MOUSE tap was shown to be prompt-free). So a tap is created only when
// a grant is already there, read with the preflight calls — never asked for from here:
//   - Accessibility (AXIsProcessTrusted): a default tap, which macOS allows with it; the callback hands every event back unchanged;
//   - else Input Monitoring (CGPreflightListenEventAccess): a listen-only tap;
//   - neither: nothing is created and `available` is false; the owner stops with the Stop bar or the menu-bar item instead.
// It never swallows or alters a key: a single Esc still reaches the owner's app.
//
// The tap runs on its own thread with its own run loop, so a busy main thread can never hold up the owner's typing: an active tap
// that stops answering stalls the keyboard until macOS disables it.

import ApplicationServices
import CoreGraphics
import Foundation
import HelperCore
import os

/// One live tap. Owned by its thread (which holds a retain until its run loop ends), so a callback in flight never outlives it.
private final class TapSession: @unchecked Sendable {
  let onEscape: @Sendable () -> Void
  var port: CFMachPort?          // set before the thread starts
  var source: CFRunLoopSource?   // set before the thread starts
  var runLoop: CFRunLoop?        // set by the thread before `ready`

  init(onEscape: @escaping @Sendable () -> Void) {
    self.onEscape = onEscape
  }
}

private func keyTapCallback(proxy: CGEventTapProxy, type: CGEventType, event: CGEvent, userInfo: UnsafeMutableRawPointer?) -> Unmanaged<CGEvent>? {
  guard let userInfo else { return Unmanaged.passUnretained(event) }
  let session = Unmanaged<TapSession>.fromOpaque(userInfo).takeUnretainedValue()
  switch type {
  case .tapDisabledByTimeout, .tapDisabledByUserInput:
    // macOS turns a slow or interrupted tap off; the Stop key must survive that.
    if let port = session.port { CGEvent.tapEnable(tap: port, enable: true) }
  case .keyDown:
    if KeyRules.isOwnerEscape(
      keyCode: event.getIntegerValueField(.keyboardEventKeycode),
      autorepeat: event.getIntegerValueField(.keyboardEventAutorepeat),
      sourceUserData: event.getIntegerValueField(.eventSourceUserData)
    ) {
      session.onEscape()
    }
  default:
    break
  }
  return Unmanaged.passUnretained(event)   // unchanged, always
}

final class EscapeWatch: @unchecked Sendable {
  private let lock = NSLock()
  private var session: TapSession?
  private let log = Logger(subsystem: "app.muxcode.computer", category: "keys")

  /// Whether the Stop key could be watched now: a grant that allows a keyboard tap is already there (preflight only).
  static func grantAllowsTap() -> Bool {
    AXIsProcessTrusted() || CGPreflightListenEventAccess()
  }

  var isOn: Bool {
    lock.lock()
    defer { lock.unlock() }
    return session != nil
  }

  /// Starts watching Esc; true when it is being watched. Creates nothing without a grant.
  func start(onEscape: @escaping @Sendable () -> Void) -> Bool {
    lock.lock()
    defer { lock.unlock() }
    if session != nil { return true }
    let accessibility = AXIsProcessTrusted()
    guard accessibility || CGPreflightListenEventAccess() else { return false }
    let session = TapSession(onEscape: onEscape)
    let info = Unmanaged.passRetained(session).toOpaque()   // released by the tap's thread when its run loop ends
    guard let port = CGEvent.tapCreate(
      tap: .cgSessionEventTap,
      place: .tailAppendEventTap,
      options: accessibility ? .defaultTap : .listenOnly,
      eventsOfInterest: CGEventMask(1) << CGEventMask(CGEventType.keyDown.rawValue),
      callback: keyTapCallback,
      userInfo: info
    ), let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, port, 0) else {
      Unmanaged<TapSession>.fromOpaque(info).release()
      log.notice("the key tap could not be created")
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
      CFRunLoopRun()   // until the port is invalidated or the loop stopped
      if let source = session.source { CFRunLoopRemoveSource(runLoop, source, .commonModes) }
      Unmanaged.passUnretained(session).release()   // the retain taken for the tap's userInfo
    }
    thread.name = "app.muxcode.computer.keys"
    thread.start()
    ready.wait()
    self.session = session
    log.info("watching Esc (\(accessibility ? "accessibility" : "input monitoring", privacy: .public))")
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
    log.info("stopped watching Esc")
  }
}
