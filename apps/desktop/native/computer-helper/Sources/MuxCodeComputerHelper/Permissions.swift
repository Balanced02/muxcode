// Permission state, read with the PREFLIGHT calls only (TF 5.17, P3): none of them shows a prompt or adds the helper to a list in
// System Settings. Asking for a permission is Phase B, from a button the owner presses; HelperCoreTests' source scan keeps every
// prompting call out of Phase A.

import ApplicationServices
import Carbon
import CoreGraphics

enum Preflight {
  static func screenRecording() -> String { CGPreflightScreenCaptureAccess() ? "granted" : "denied" }
  static func accessibility() -> String { AXIsProcessTrusted() ? "granted" : "denied" }
  /// Another app has a password field focused (macOS secure input); no grant needed.
  static func secureInput() -> Bool { IsSecureEventInputEnabled() }
}
