// The handshake and the method gate (docs/ARCHITECTURE.md §5.21, TF 5.17): which request the helper answers, and when.
//
// `hello` comes first on every connection. A different protocol, or (release) a MuxCode of another version, is a `version` error:
// main answers it by quitting this helper and installing its own (a MuxCode of another version never drives this one). Until hello
// succeeds everything but quit is `bad_request`. A helper that is not its own responsible process — started directly by another
// process instead of through LaunchServices, so macOS would charge its permissions to that process — refuses every method but hello
// and quit; so does a helper inside another app's bundle, whose prompts macOS would show in that app's name (Placement.swift).
// hello reports both (`responsibleSelf`, `standalone`) so main can say why. A peer the exec screen flagged (only a dev helper accepts one,
// PeerRules.execScreenOutcome) gets no method that uses or asks for a grant (`grantMethods`); hello reports that too (`peerScreen`).
// Phase C: a method that needs Accessibility (`accessibilityMethods`: reading an element, clicking, dragging, scrolling, reading or
// choosing in an app's menus) is answered `no_accessibility` whenever the helper does not hold it, read with the preflight — first, for
// every peer, before anything else about the request is looked at, so an unpermitted helper never reaches the code that makes or posts
// an event or presses a menu item. A release helper also refuses the input methods (`menuChoose` among them) to a MuxCode whose Electron
// fuses it does not read as closed (owner decision 3: click and type never run while another program could pose as MuxCode); the dev
// Electron's are open by design, and the dev helper does not ask.

import Foundation

public enum Build: String, Sendable {
  case release
  case dev
}

/// The methods Phase A answers besides hello (hello.features). Later phases add to it; main checks it before calling anything.
public let phaseAFeatures = ["ping", "quit", "status"]

/// wire.ts VIEW_FEATURES, in its order: what view-only computer control needs (Phase B). Main runs no computer tool on a helper that
/// lacks any of them. WireTests reads wire.ts and pins the two lists together.
public let viewFeatures = [
  "displays", "apps", "resolveApp", "icon", "windows", "watch", "unwatch", "setOverlays", "screenshot", "requestPermission", "keyWatch", "stop",
]

/// What a Phase B helper answers besides hello.
public let phaseBFeatures = phaseAFeatures + viewFeatures

/// wire.ts CLICK_FEATURES, in its order: what clicking needs (Phase C). WireTests pins the two lists together.
public let clickFeatures = ["hitTest", "elementAt", "focused", "patch", "activity", "click", "drag", "scroll"]

/// wire.ts MENU_FEATURES, in its order: the target app's own menus through Accessibility (Phase C; the owner's decision of 2026-09-28).
/// WireTests pins the two lists together.
public let menuFeatures = ["menuList", "menuChoose"]

/// What a Phase C helper answers besides hello.
public let phaseCFeatures = phaseBFeatures + clickFeatures + menuFeatures

/// hello.features for this build. Only a dev helper built for the owner's content-protection check (`npm run helper:dev --
/// --capture-test`, and only until the deadline sealed into it: CaptureTestOptIn) also has captureDisplayForTest — a capture of the
/// whole display that leaves nothing out, TF 5.17's open question; the everyday dev helper and every release helper do not, so the gate
/// calls it unknown (security review CC-SEC-2).
public func helperFeatures(build: Build, captureTest: Bool = false) -> [String] {
  build == .dev && captureTest ? phaseCFeatures + ["captureDisplayForTest"] : phaseCFeatures
}

/// The methods that use one of the helper's grants, or ask for one: a picture (Screen Recording: `screenshot`, `patch`), the Esc watch
/// (Accessibility or Input Monitoring), the permission request itself (it raises the prompt), the dev-only full-display capture, and
/// every Accessibility method (reading an element, the focus, and posting input). A peer the exec screen flagged (only a dev helper
/// accepts one: PeerRules.execScreenOutcome) gets none of them, `windows` answers it without titles, and its owner watch reads the HID
/// state only (no event tap).
public let grantMethods: Set<String> = [
  "screenshot", "requestPermission", "keyWatch", "captureDisplayForTest", "patch", "elementAt", "focused", "click", "drag", "scroll",
  "menuList", "menuChoose",
]

/// The methods that need Accessibility (Phase C): answered `no_accessibility`, before anything else about the request is read, while the
/// helper does not hold it (preflight). Reading an app's menus is one of them, and choosing an item.
public let accessibilityMethods: Set<String> = ["elementAt", "focused", "click", "drag", "scroll", "menuList", "menuChoose"]

/// The methods that act on an app: they post events (Input.swift) or press a menu item (Menu.swift). A release helper does neither for
/// a MuxCode whose fuses it does not read as closed.
public let inputMethods: Set<String> = ["click", "drag", "scroll", "menuChoose"]

public let noAccessibilityMessage =
  "The helper doesn't have Accessibility permission, so it can't click, drag, scroll, use an app's menus or read what is under the pointer."

public let fusesNotClosedMessage =
  "MuxCode's Electron fuses aren't closed, so another program could pose as MuxCode: the helper won't click or type for it."

public func screenedPeerMessage(_ finding: String) -> String {
  "This connection was started with \(finding), so the helper lends it none of its permissions. Start MuxCode without it."
}

/// Whether `windows` may carry titles for this peer (Screen Recording and the policy are checked besides).
public func windowTitlesAllowed(asked: Bool, execScreen: String?) -> Bool {
  asked && execScreen == nil
}

/// captureDisplayForTest's opt-in (security review CC-SEC-2). The dev helper would otherwise lend any process running the dev Electron a
/// picture of the whole screen once the owner granted it Screen Recording for the manual checks. So the method exists only in a dev
/// helper built with `--capture-test`, which seals `MuxCaptureTestUntil` (epoch ms, an hour after the build) into its Info.plist; it
/// answers ONE capture per launch, before that deadline, to a peer the exec screen passed. Anyone who can rebuild the dev helper can opt
/// in again, which is why the checklist also takes the dev helper's grant away after the checks.
public enum CaptureTestOptIn {
  public static let infoKey = "MuxCaptureTestUntil"
  public static let windowMs: Double = 3_600_000

  /// The sealed deadline of a dev helper built for the check; nil for any other build, or a value that is not a positive number.
  public static func deadline(infoValue: Any?, build: Build) -> Double? {
    guard build == .dev, let n = infoValue as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(), n.doubleValue > 0 else { return nil }
    return n.doubleValue
  }

  /// nil when the one capture may run now; else why not.
  public static func refusal(deadline: Double?, nowMs: Double, used: Bool) -> String? {
    guard let deadline else { return "This helper wasn't built for the capture test (npm run helper:dev -- --capture-test)." }
    if nowMs >= deadline { return "This helper's capture test has expired; build it again for the check (npm run helper:dev -- --capture-test)." }
    if used { return "This helper already took its one test capture; quit it to take another." }
    return nil
  }
}

public let wrongLaunchMessage =
  "The helper was started the wrong way, so macOS would charge its permissions to another app. MuxCode restarts it."

/// nil when hello may proceed; else the error to answer it with.
public func checkHello(_ params: [String: Any], helperVersion: String, build: Build) -> (HelperErrorCode, String)? {
  guard let proto = params["protocol"] as? NSNumber, CFGetTypeID(proto) != CFBooleanGetTypeID(),
        proto.doubleValue == Double(proto.intValue) else {
    return (.badRequest, "hello needs a numeric protocol.")
  }
  guard let appVersion = params["appVersion"] as? String, !appVersion.isEmpty else {
    return (.badRequest, "hello needs appVersion.")
  }
  if proto.intValue != Wire.protocolVersion {
    return (.version, "MuxCode speaks helper protocol \(proto.intValue); this helper speaks \(Wire.protocolVersion).")
  }
  if build == .release && appVersion != helperVersion {
    return (.version, "This helper is version \(helperVersion) and MuxCode is \(appVersion).")
  }
  return nil
}

/// nil when `method` may run now; else the error to answer it with. `hello` and `quit` always pass: a verified MuxCode whose hello
/// was refused (another version) must still be able to tell this helper to go, so the right one can start. `execScreen` is what the
/// exec screen found in this peer's launch (a dev helper accepts such a peer): no grant method for it. `accessibility` is the
/// Accessibility preflight, read only for an Accessibility method (it fails closed: false unless the caller says otherwise);
/// `peerFuses` is the peer's Electron fuses, read only for an input method in a release build.
public func gate(method: String, helloDone: Bool, responsibleSelf: Bool?, standalone: Bool = true, execScreen: String? = nil,
                 features: [String], build: Build = .dev, accessibility: @autoclosure () -> Bool = false,
                 peerFuses: @autoclosure () -> FuseSummary = .unknown) -> (HelperErrorCode, String)? {
  if method == "hello" || method == "quit" { return nil }
  if method.isEmpty { return (.badRequest, "A request needs a method.") }
  if !helloDone { return (.badRequest, "Send hello first.") }
  // Inside another app's bundle, macOS would name that app in this helper's prompts (TF 5.17, 2026-09-27): no work at all.
  if !standalone { return (.notAuthorized, nestedMessage) }
  // null means the private call is gone on this macOS: reported in hello, not refused (TF 5.17).
  if responsibleSelf == false { return (.notAuthorized, wrongLaunchMessage) }
  if !features.contains(method) { return (.unknownMethod, "This helper has no method \(method).") }
  // Before the peer's own standing: a fact about this helper, the same answer for everyone, and nothing below it runs without it.
  if accessibilityMethods.contains(method) && !accessibility() { return (.noAccessibility, noAccessibilityMessage) }
  if let finding = execScreen, grantMethods.contains(method) { return (.notAuthorized, screenedPeerMessage(finding)) }
  if build == .release && inputMethods.contains(method) && peerFuses() != .closed { return (.notAuthorized, fusesNotClosedMessage) }
  return nil
}
