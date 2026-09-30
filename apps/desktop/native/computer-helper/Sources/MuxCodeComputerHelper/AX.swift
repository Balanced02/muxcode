// Accessibility reads at a point or of the focus (docs/ARCHITECTURE.md §5.21, Phase C). With Menu.swift (an app's own menu bar), THE
// ONLY FILES THAT MAY READ ANOTHER APP'S ACCESSIBILITY ELEMENTS (HelperCoreTests' source scan). This one reads, and only reads: no
// attribute is ever set, no action performed, and no element's VALUE is ever read (a field's value is what someone typed; AXRules).
//
//   elementAt  the element under a point: its role, subrole and a short label (title or description, ≤ 60 characters) for main's
//              action line, "click “Continue”". Nothing (null) for an element of MuxCode, of this helper, of a never-listed app, or —
//              when main names the app it expects — of any other app. A password field gets no label.
//   focused    the focused element's process and role, whether it is a secure (password) field, and whether secure input is on.
//   the menu item under a point, for a click inside a menu the target has open (Input.swift, through Targets.refusal): its title and
//              those of the submenus holding it, up to the menu bar item it hangs from and that item's place — MenuRules refuses the
//              Apple menu, Services and Quick Actions, an item it can't read, and a walk up that a failed read cut short of the top
//              (a failed read is never "nothing there": HelperCore AXRead).
//   what is under a point in a browser, before a click, a drag or a scroll there (Input.swift, through Targets.refusal): the element,
//              its parents up to its window, each web area's address (AXURL: the page's, never what is typed in it) and, outside any
//              web area, the first few elements' titles and descriptions — PageRules refuses a browser extension's own page, a page of
//              saved passwords, a password manager's control, and what it can't read (the review's finding 15).
//   the item under a point in Finder (or another file manager: FinderRules.applies), before a double-click or a drag's drop there
//              (Input.swift), and a drag's start: the element, its parents up to its
//              window, and the first address among them (AXURL: the item's file) with that element's place (AXPosition, AXSize) —
//              FinderRules refuses an app, a program, a document a never-listed app opens, and an item it can't read (the review's
//              finding 14) —; and again, within 300 ms, right before the press or release that opens it (a double click's second
//              press, a drag's drop: FinderRules.lookAgain; the final review), as two reads 20 ms apart, so a view still moving
//              under the point is told from a settled one (the final review's re-check).
//   the control a drag's start is on (Input.swift, before the first event): the element there — another process's too (a web page's,
//              served by WebKit's WebContent process), never MuxCode's, the helper's or a never-listed app's — and its parents' roles and subroles,
//              a few steps up, and a button's role description, help and description (whether it says it is dragged), on past a link
//              or such a button up to a web page or the window — ControlRules refuses a drag that starts on a button, a checkbox, a
//              pop-up, a link outside a web page…, which a take-back or a stop, letting go there, would press (the re-check's review;
//              the fourth review).
// They need Accessibility; the gate answers `no_accessibility` without it, and each read checks the preflight again first. An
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

  private static func children(_ element: AXUIElement) -> [AXUIElement] {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &value) == .success else { return [] }
    return value as? [AXUIElement] ?? []
  }

  /// How far up from the item under a point the menu read goes (items and the submenus holding them).
  static let maxMenuWalk = 24

  /// One read as a walk sees it (HelperCore AXRead): a failed read — a timeout, an app that can't answer now — is never "nothing there".
  private static func read<Value>(_ element: AXUIElement, _ attribute: String, _ convert: (CFTypeRef) -> Value?) -> AXRead<Value> {
    var value: CFTypeRef?
    let error = AXUIElementCopyAttributeValue(element, attribute as CFString, &value)
    return AXRead(error: error.rawValue, value, convert)
  }

  private static func readString(_ element: AXUIElement, _ attribute: String) -> AXRead<String> {
    read(element, attribute) { $0 as? String }
  }

  private static func readElement(_ element: AXUIElement, _ attribute: String) -> AXRead<AXUIElement> {
    read(element, attribute) { CFGetTypeID($0) == AXUIElementGetTypeID() ? unsafeDowncast($0, to: AXUIElement.self) : nil }
  }

  /// An element's position (AXPosition: an AXValue holding a CGPoint).
  private static func readPosition(_ element: AXUIElement) -> AXRead<CGPoint> {
    read(element, kAXPositionAttribute) { raw in
      guard CFGetTypeID(raw) == AXValueGetTypeID() else { return nil }
      var point = CGPoint.zero
      return AXValueGetValue(unsafeDowncast(raw, to: AXValue.self), .cgPoint, &point) ? point : nil
    }
  }

  /// An element's size (AXSize: an AXValue holding a CGSize).
  private static func readSize(_ element: AXUIElement) -> AXRead<CGSize> {
    read(element, kAXSizeAttribute) { raw in
      guard CFGetTypeID(raw) == AXValueGetTypeID() else { return nil }
      var size = CGSize.zero
      return AXValueGetValue(unsafeDowncast(raw, to: AXValue.self), .cgSize, &size) ? size : nil
    }
  }

  /// A pointer click inside a menu `pid` has open (Targets.refusal, for a point on its pop-up menu window): the item under the point
  /// and the submenus that hold it, read up to the menu bar item the menu hangs from, if any, and that item's place in the menu bar;
  /// MenuRules.readPoint walks, MenuRules.pointRefusal decides. Nothing readable there, another process's element, or a walk that
  /// stopped short of the top (a read that failed on the way) is refused (failing closed).
  static func menuItemRefusal(at point: CGPoint, pid: pid_t) -> MenuRefusal? {
    guard AXIsProcessTrusted() else { return .unreadable }
    var found: AXUIElement?
    guard AXUIElementCopyElementAtPosition(systemWide(), Float(point.x), Float(point.y), &found) == .success, let start = found,
          self.pid(of: start) == pid else { return .unreadable }
    let read = MenuRules.readPoint(
      from: start, maxSteps: maxMenuWalk,
      role: { element in
        AXUIElementSetMessagingTimeout(element, messagingTimeout)
        return readString(element, kAXRoleAttribute)
      },
      title: { readString($0, kAXTitleAttribute) },
      parent: { readElement($0, kAXParentAttribute) },
      placeInMenuBar: { item in
        guard case .value(let bar) = readElement(item, kAXParentAttribute) else { return nil }
        return children(bar).firstIndex { CFEqual($0, item) }
      })
    return MenuRules.pointRefusal(read, refused: Menus.refusedKeys, services: Menus.services.current())
  }

  /// A point in a browser (Targeting.pointsRefusal asks only for one; the review's finding 15): the element under it, then its parents
  /// up to its window (PageRules.readPoint), each web area's address, and — outside any web area — the first few elements' titles and
  /// descriptions; PageRules.refusal decides. An element there of another process that the never list names is a password manager's
  /// (a Safari app extension's own pop-up). Nothing readable there, or a read that failed on the way up, is refused (failing closed).
  static func pageRefusal(at point: CGPoint, pid: pid_t, policy: Policy) -> PageRefusal? {
    guard AXIsProcessTrusted() else { return .unreadable }
    var found: AXUIElement?
    guard AXUIElementCopyElementAtPosition(systemWide(), Float(point.x), Float(point.y), &found) == .success, let start = found,
          let owner = self.pid(of: start) else { return .unreadable }
    if owner != pid, Targets.owner(pid: owner, policy: policy).0.never != nil { return .manager }
    let walked = PageRules.readPoint(
      from: start,
      role: { element in
        AXUIElementSetMessagingTimeout(element, messagingTimeout)
        return readString(element, kAXRoleAttribute)
      },
      url: { read($0, kAXURLAttribute) { ($0 as? URL)?.absoluteString ?? ($0 as? String) } },
      title: { readString($0, kAXTitleAttribute) },
      description: { readString($0, kAXDescriptionAttribute) },
      parent: { readElement($0, kAXParentAttribute) })
    return PageRules.refusal(walked)
  }

  /// The item at a point in Finder, for a double-click or a drag's drop there (Input.swift; the review's finding 14): the element under
  /// the point, then its parents up to its window, for the first address (AXURL: the item's) and that element's frame (AXPosition and
  /// AXSize: the item's place); FinderRules.readPoint walks. nil: no grant, nothing there, or another process's element there. `within`: the seconds the whole read may take (the second read, right
  /// before the press or release that opens: each read gets what is left as its messaging timeout, and one past it fails, ending the
  /// walk incomplete); nil, each read has the messaging timeout. `knownLayout`: Finder's (FinderRules.knowsLayout); in another file
  /// manager a group is an item wherever it is. `area`: the scroll area holding the point too (FinderRead.area: a drag's start, and its
  /// drop's second read; the fourth review).
  static func finderRead(at point: CGPoint, pid: pid_t, knownLayout: Bool, area: Bool = false, within seconds: Double? = nil) -> FinderRead? {
    guard AXIsProcessTrusted() else { return nil }
    let deadline = seconds.map { ProcessInfo.processInfo.systemUptime + $0 }
    let timeout = { () -> Float? in
      guard let deadline else { return messagingTimeout }
      let left = Float(deadline - ProcessInfo.processInfo.systemUptime)
      return left > 0 ? min(left, messagingTimeout) : nil
    }
    // Each read with what is left of the time; once it is spent, a failed read.
    func timed<Value>(_ element: AXUIElement, _ attribute: (AXUIElement) -> AXRead<Value>) -> AXRead<Value> {
      guard let left = timeout() else { return .failed }
      AXUIElementSetMessagingTimeout(element, left)
      return attribute(element)
    }
    let wide = systemWide()
    guard let left = timeout() else { return nil }
    AXUIElementSetMessagingTimeout(wide, left)
    var found: AXUIElement?
    guard AXUIElementCopyElementAtPosition(wide, Float(point.x), Float(point.y), &found) == .success, let start = found,
          self.pid(of: start) == pid else { return nil }
    return FinderRules.readPoint(
      from: start, knownLayout: knownLayout, area: area,
      role: { timed($0) { readString($0, kAXRoleAttribute) } },
      url: { timed($0) { read($0, kAXURLAttribute) { ($0 as? URL)?.absoluteString ?? ($0 as? String) } } },
      frame: { element in
        let origin = timed(element) { readPosition($0) }
        let size = timed(element) { readSize($0) }
        switch (origin, size) {
        case (.value(let o), .value(let s)): return .value(CGRect(origin: o, size: s))
        case (.failed, _), (_, .failed): return .failed
        default: return .absent
        }
      },
      parent: { timed($0) { readElement($0, kAXParentAttribute) } })
  }

  /// Why a double-click or a drag's drop in Finder is refused (Input.swift; the review's finding 14): FinderRules.refusal over the walk
  /// (`finderRead`), with Launch Services' word on that address alone (Opening.describe: never the file). Nothing read — another
  /// process's element there, nothing readable — or a read that failed on the way up is refused (failing closed). `from`: a drag's
  /// start, read first — from the window's own chrome, its drop on chrome is no item (the fifth review).
  static func finderRefusal(_ read: FinderRead?, from start: FinderRead?, policy: Policy) -> FinderRefusal? {
    guard let read else { return .unreadable }
    return FinderRules.refusal(read, from: start, describe: Opening.describe, never: { policy.neverReason(bundleId: $0) })
  }

  /// What the drop of a drag from the window's own chrome other than its title holds to its look (Input.swift; the sixth review):
  /// FinderRules.chromeHold over the drop's first read, with Launch Services' word on its address alone. nil: nothing held.
  static func finderChromeHold(_ read: FinderRead?, from start: FinderRead?, policy: Policy) -> FinderRefusal? {
    guard let read else { return nil }
    return FinderRules.chromeHold(read, from: start, describe: Opening.describe, never: { policy.neverReason(bundleId: $0) })
  }

  /// The item at an action's opening point in Finder read again right before the press or release that opens it (a double click's
  /// second press, a drag's drop; the final review), against the first read: FinderRules.lookAgain. Two reads `FinderRules.settleMs`
  /// apart, both within `seconds` (the final review's re-check: one read can't tell a view still moving from a settled one).
  /// `startArea`: at a drop, the scroll area the drag started in — both reads read theirs, and no item there in that very one is
  /// `ownView` (the fourth review). `heldToChrome`: at the drop of a drag from the window's own chrome other than its title, why its
  /// point would be refused (`finderChromeHold`): both reads must find the window's chrome under the pointer (the sixth review).
  static func finderLookAgain(_ first: FinderRead, at point: CGPoint, pid: pid_t, knownLayout: Bool, policy: Policy, startArea: CGRect?,
                              heldToChrome: FinderRefusal?, within seconds: Double) -> FinderLookAgain {
    let deadline = ProcessInfo.processInfo.systemUptime + seconds
    let area = startArea != nil
    let now = finderRead(at: point, pid: pid, knownLayout: knownLayout, area: area, within: seconds)
    usleep(useconds_t(FinderRules.settleMs * 1000))
    let after = finderRead(at: point, pid: pid, knownLayout: knownLayout, area: area, within: max(0, deadline - ProcessInfo.processInfo.systemUptime))
    return FinderRules.lookAgain(first: first, now: now, after: after, startArea: startArea, heldToChrome: heldToChrome,
                                 describe: Opening.describe, never: { policy.neverReason(bundleId: $0) })
  }

  /// The control a drag's start is on, if any (Input.swift, before the first event; the re-check's review): the element under the
  /// point and its parents a few steps up — their roles and subroles, and a button's role description, help and description (whether it
  /// says it is dragged; the fourth review) —, on past a link or such a button to learn whether a web page holds it; HelperCore
  /// ControlRules walks and decides. The element may be another process's (the fourth review): the window list, looked at right before
  /// this read (ControlRules.startLook; the fifth review — step 3's look alone left Finder's reads, the move and the settle between it
  /// and the press's read, and another app's window raised over the start meanwhile had its button read), found the start on the
  /// expected app's window, and a web page there in Safari or an app showing one in a WKWebView is served by WebKit's WebContent
  /// process, as pageRefusal allows for — never MuxCode's, the helper's or a never-listed app's (nil: not read). Nothing read, or a
  /// read that failed: nil (what can't be read goes as before: ControlRules).
  static func startControl(at point: CGPoint, pid: pid_t, peerPid: pid_t, policy: Policy) -> String? {
    guard AXIsProcessTrusted() else { return nil }
    var found: AXUIElement?
    guard AXUIElementCopyElementAtPosition(systemWide(), Float(point.x), Float(point.y), &found) == .success, let start = found,
          let owner = self.pid(of: start) else { return nil }
    if owner != pid, owner == peerPid || owner == getpid() || Targets.owner(pid: owner, policy: policy).0.never != nil { return nil }
    return ControlRules.startControl(
      from: start,
      role: { element in
        AXUIElementSetMessagingTimeout(element, messagingTimeout)
        return readString(element, kAXRoleAttribute)
      },
      subrole: { readString($0, kAXSubroleAttribute) },
      parent: { readElement($0, kAXParentAttribute) },
      dragged: {
        ControlRules.saysDragged(roleDescription: readString($0, kAXRoleDescriptionAttribute), help: readString($0, kAXHelpAttribute),
                                 description: readString($0, kAXDescriptionAttribute))
      })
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
