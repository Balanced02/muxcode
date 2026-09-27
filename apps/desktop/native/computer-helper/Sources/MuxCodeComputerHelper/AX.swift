// Accessibility reads (docs/ARCHITECTURE.md §5.21, Phase C). THE ONLY FILE THAT MAY READ ANOTHER APP'S ACCESSIBILITY ELEMENTS
// (HelperCoreTests' source scan). It reads, and only reads: no attribute is ever set, no action performed, and no element's VALUE is
// ever read (a field's value is what someone typed; AXRules).
//
//   elementAt  the element under a point: its role, subrole and a short label (title or description, ≤ 60 characters) for main's
//              action line, "click “Continue”". Nothing (null) for an element of MuxCode, of this helper, of a never-listed app, or —
//              when main names the app it expects — of any other app. A password field gets no label.
//   focused    the focused element's process and role, whether it is a secure (password) field, and whether secure input is on.
// Both need Accessibility; the gate answers `no_accessibility` without it, and each read checks the preflight again first. An
// unresponsive app is given half a second (the messaging timeout), and the reads run on their own queue, never the server's.

import AppKit
import ApplicationServices
import Carbon
import CoreGraphics
import Foundation
import HelperCore

enum AX {
  static let queue = DispatchQueue(label: "app.muxcode.computer.ax")
  static let messagingTimeout: Float = 0.5

  private static func systemWide() -> AXUIElement {
    let element = AXUIElementCreateSystemWide()
    AXUIElementSetMessagingTimeout(element, messagingTimeout)
    return element
  }

  private static func string(_ element: AXUIElement, _ attribute: String) -> String? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else { return nil }
    return value as? String
  }

  private static func pid(of element: AXUIElement) -> pid_t? {
    var pid: pid_t = 0
    return AXUIElementGetPid(element, &pid) == .success && pid > 0 ? pid : nil
  }

  /// `elementAt`: `{pid, role, subrole?, label?}`, or nil.
  static func element(at point: CGPoint, expect: ExpectedTarget?, peerPid: pid_t, policy: Policy) -> Result<[String: Any]?, HelperFailure> {
    guard AXIsProcessTrusted() else { return .failure(HelperFailure(.noAccessibility, noAccessibilityMessage)) }
    var found: AXUIElement?
    guard AXUIElementCopyElementAtPosition(systemWide(), Float(point.x), Float(point.y), &found) == .success, let element = found,
          let pid = pid(of: element) else { return .success(nil) }
    // Never MuxCode's own UI (its cards, its Stop pill), the helper, or a never-listed app — and only the expected app when named.
    if pid == peerPid || pid == getpid() { return .success(nil) }
    if let expect, expect.pid != pid { return .success(nil) }
    if Targets.owner(pid: pid, policy: policy).0.never != nil { return .success(nil) }
    let role = string(element, kAXRoleAttribute)
    let subrole = string(element, kAXSubroleAttribute)
    var out: [String: Any] = ["pid": Int(pid), "role": role ?? ""]
    if let subrole { out["subrole"] = subrole }
    if let label = AXRules.label(title: string(element, kAXTitleAttribute), description: string(element, kAXDescriptionAttribute),
                                 role: role, subrole: subrole) {
      out["label"] = label
    }
    return .success(out)
  }

  /// `focused`: `{pid, bundleId, role?, subrole?, secure, secureInput}` (pid and bundleId null when nothing has the focus).
  static func focused() -> Result<[String: Any], HelperFailure> {
    guard AXIsProcessTrusted() else { return .failure(HelperFailure(.noAccessibility, noAccessibilityMessage)) }
    var out: [String: Any] = ["pid": NSNull(), "bundleId": NSNull(), "secure": false, "secureInput": IsSecureEventInputEnabled()]
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(systemWide(), kAXFocusedUIElementAttribute as CFString, &value) == .success, let value,
          CFGetTypeID(value) == AXUIElementGetTypeID() else { return .success(out) }
    let element = unsafeDowncast(value, to: AXUIElement.self)
    if let pid = pid(of: element) {
      out["pid"] = Int(pid)
      out["bundleId"] = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier.map { $0 as Any } ?? NSNull()
    }
    let role = string(element, kAXRoleAttribute)
    let subrole = string(element, kAXSubroleAttribute)
    if let role { out["role"] = role }
    if let subrole { out["subrole"] = subrole }
    out["secure"] = AXRules.isSecure(role: role, subrole: subrole)
    return .success(out)
  }
}
