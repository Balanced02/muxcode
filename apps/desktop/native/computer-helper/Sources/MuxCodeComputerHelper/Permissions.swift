// Permission state and the one permission request (docs/ARCHITECTURE.md §5.21, TF 5.17). THE ONLY FILE THAT MAY ASK macOS FOR A
// PERMISSION OR OPEN SYSTEM SETTINGS (HelperCoreTests' source scan).
//
// State is read with the PREFLIGHT calls only (TF 5.17, P3): none of them shows a prompt or adds the helper to a list in System
// Settings, so `status`, the tcc poll and every guard may call them freely. Asking is `requestPermission`, which main sends only
// when the owner presses a setup button, and only for Screen Recording: Phase B never asks for Accessibility, and the prompting form
// of the Accessibility check stays out of the helper altogether.

import AppKit
import ApplicationServices
import Carbon
import CoreGraphics
import Foundation

enum Preflight {
  static func screenRecordingGranted() -> Bool { CGPreflightScreenCaptureAccess() }
  static func accessibilityGranted() -> Bool { AXIsProcessTrusted() }
  static func screenRecording() -> String { screenRecordingGranted() ? "granted" : "denied" }
  static func accessibility() -> String { accessibilityGranted() ? "granted" : "denied" }
  /// Another app has a password field focused (macOS secure input); no grant needed.
  static func secureInput() -> Bool { IsSecureEventInputEnabled() }
}

enum PermissionRequest {
  /// The Screen Recording prompt (it names this helper: the helper is its own responsible process, and the gate refused this request
  /// otherwise), then the Screen & System Audio Recording pane, where the owner switches the helper on. Answers whether the pane opened.
  @MainActor
  static func screenRecording() -> Bool {
    _ = CGRequestScreenCaptureAccess()
    guard let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") else { return false }
    return NSWorkspace.shared.open(url)
  }
}

/// While a controller is connected: the two preflights once a second, and a `tcc` event when either changes, so main sees a grant
/// land (or be taken back) without asking. Touched on the server's queue only.
final class TccWatch: @unchecked Sendable {
  static let interval = 1.0
  private var timer: DispatchSourceTimer?
  private var last: (String, String)?

  func start(queue: DispatchQueue, emit: @escaping @Sendable (_ screenRecording: String, _ accessibility: String) -> Void) {
    stop()
    last = (Preflight.screenRecording(), Preflight.accessibility())   // main reads the starting state with `status`
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + Self.interval, repeating: Self.interval, leeway: .milliseconds(100))
    timer.setEventHandler { [weak self] in
      guard let self else { return }
      let now = (Preflight.screenRecording(), Preflight.accessibility())
      if let last = self.last, last == now { return }
      self.last = now
      emit(now.0, now.1)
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
