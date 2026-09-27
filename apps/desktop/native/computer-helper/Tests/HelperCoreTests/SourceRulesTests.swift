// What the helper's sources may call, and where (docs/ARCHITECTURE.md §5.21). Each dangerous capability lives in ONE audited file:
// capture in Capture.swift; the event taps in Keys.swift (the Stop key's keyboard tap) and Activity.swift (the owner's listen-only mouse
// tap); Accessibility reads in AX.swift; event construction in HelperCore/InputEvents.swift and posting in Input.swift; the permission
// requests and System Settings in Permissions.swift. Nothing activates an app, opens a window, writes an Accessibility attribute, reads
// a field's value, moves the pointer without an event, touches a HID device or asks for Input Monitoring or event-posting access
// (only Accessibility, on the owner's click). Comments count too: a forbidden name anywhere in a file is a failure.
import XCTest

final class SourceRulesTests: XCTestCase {
  /// Nowhere in Sources/.
  let forbiddenEverywhere = [
    // prompts the helper never raises (Accessibility is asked for with AXIsProcessTrustedWithOptions, in Permissions.swift only)
    "CGRequestPostEventAccess", "CGRequestListenEventAccess", "requestAccess(", "IOHIDRequestAccess", "IOHID",
    // the old capture calls (a picture of everything, with no including-apps filter)
    "CGWindowListCreateImage", "CGDisplayCreateImage",
    // posting other than Input.swift's one door, and Phase D's keys-by-pid (not built)
    "CGEventPost", "postToPid",
    // moving the pointer, or acting through Accessibility, without an event the owner's taps can tell apart
    "CGWarpMouseCursorPosition", "CGAssociateMouseAndMouseCursorPosition", "AXUIElementPerformAction", "AXUIElementSetAttributeValue",
    // a field's value is what someone typed
    "kAXValueAttribute", "kAXSelectedTextAttribute",
    // windows, activation, scripting
    "NSWindow(", "NSPanel(", ".activate(", "openApplication(", "launchApplication", "NSAppleScript", "OSAScript",
  ]

  /// Only in the files named (paths under Sources/); `used`: one of them does use it today (so the rule is not vacuous).
  let onlyIn: [(token: String, files: [String], used: Bool)] = [
    ("CGRequestScreenCaptureAccess", ["MuxCodeComputerHelper/Permissions.swift"], true),
    ("AXIsProcessTrustedWithOptions", ["MuxCodeComputerHelper/Permissions.swift"], true),
    ("AXTrustedCheckOptionPrompt", ["MuxCodeComputerHelper/Permissions.swift"], true),
    ("Privacy_Accessibility", ["MuxCodeComputerHelper/Permissions.swift"], true),
    ("x-apple.systempreferences", ["MuxCodeComputerHelper/Permissions.swift"], true),
    ("shared.open(", ["MuxCodeComputerHelper/Permissions.swift"], true),
    ("SCShareableContent", ["MuxCodeComputerHelper/Capture.swift"], true),
    ("SCScreenshotManager", ["MuxCodeComputerHelper/Capture.swift"], true),
    ("SCContentFilter", ["MuxCodeComputerHelper/Capture.swift"], true),
    ("SCStream", ["MuxCodeComputerHelper/Capture.swift"], true),
    ("tapCreate", ["MuxCodeComputerHelper/Keys.swift", "MuxCodeComputerHelper/Activity.swift"], true),
    ("CGEventTapCreate", ["MuxCodeComputerHelper/Keys.swift"], false),   // the C spelling; Swift's is CGEvent.tapCreate
    ("CGEvent(", ["HelperCore/InputEvents.swift"], true),
    (".post(", ["MuxCodeComputerHelper/Input.swift"], true),
    ("CGEventSource(stateID", ["MuxCodeComputerHelper/Input.swift"], true),
    ("buttonState(", ["MuxCodeComputerHelper/Input.swift"], true),
    ("secondsSinceLastEventType", ["MuxCodeComputerHelper/Activity.swift"], true),
    ("AXUIElementCreateSystemWide", ["MuxCodeComputerHelper/AX.swift"], true),
    ("AXUIElementCopyElementAtPosition", ["MuxCodeComputerHelper/AX.swift"], true),
    ("AXUIElementCopyAttributeValue", ["MuxCodeComputerHelper/AX.swift"], true),
  ]

  func sources() throws -> [(path: String, text: String)] {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("Sources")
    let files = try XCTUnwrap(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
      .compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
    XCTAssertGreaterThan(files.count, 20)
    return try files.map { url in
      let path = url.path.replacingOccurrences(of: root.path + "/", with: "")
      return (path, try String(contentsOf: url, encoding: .utf8))
    }
  }

  func testNothingForbiddenAnywhere() throws {
    for (path, text) in try sources() {
      for token in forbiddenEverywhere where text.contains(token) {
        XCTFail("\(path) uses \(token)")
      }
    }
  }

  func testEachDangerousCapabilityLivesInItsOwnFiles() throws {
    let all = try sources()
    for (token, files, used) in onlyIn {
      for (path, text) in all where text.contains(token) && !files.contains(path) {
        XCTFail("\(path) uses \(token), which belongs in \(files.joined(separator: " or ")) only")
      }
      if used { XCTAssertTrue(all.contains { files.contains($0.path) && $0.text.contains(token) }, "\(files) no longer use \(token)") }
    }
  }

  /// Code lines only, so a comment cannot satisfy an ordering check.
  func code(_ text: String) -> String {
    text.split(separator: "\n", omittingEmptySubsequences: false)
      .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }.joined(separator: "\n")
  }

  func file(_ path: String) throws -> String {
    code(try XCTUnwrap(try sources().first { $0.path == path }, path).text)
  }

  func testCaptureChecksThePreflightBeforeItsOnlyContentCall() throws {
    let text = try file("MuxCodeComputerHelper/Capture.swift")
    let calls = text.components(separatedBy: "SCShareableContent.get").count - 1
    XCTAssertEqual(calls, 1, "Capture.swift must reach the content list through one door")
    let preflight = try XCTUnwrap(text.range(of: "guard CGPreflightScreenCaptureAccess() else"))
    let call = try XCTUnwrap(text.range(of: "SCShareableContent.get"))
    XCTAssertLessThan(preflight.lowerBound, call.lowerBound)
    // Every capture goes through that door, and every one starts from its answer: screenshot, patch (and the dev-only test capture).
    XCTAssertEqual(text.components(separatedBy: "shareableContent {").count - 1, text.contains("#if MUX_DEV") ? 3 : 2)
    // The patch's pixels never leave: only their hash is in its answer.
    let patch = try XCTUnwrap(text.range(of: "private static func capturePatch("))
    let patchBody = String(text[patch.lowerBound...].prefix(2_000))
    XCTAssertTrue(patchBody.contains("\"sha256\": sha256Hex(png)"))
    XCTAssertFalse(patchBody.contains("base64EncodedString"))
  }

  func testTheKeyTapNeedsAGrantAndHandsEveryKeyBack() throws {
    let text = try file("MuxCodeComputerHelper/Keys.swift")
    let guardLine = try XCTUnwrap(text.range(of: "guard accessibility || CGPreflightListenEventAccess() else { return false }"))
    let tap = try XCTUnwrap(text.range(of: "CGEvent.tapCreate("))
    XCTAssertLessThan(guardLine.lowerBound, tap.lowerBound)
    XCTAssertTrue(text.contains("let accessibility = AXIsProcessTrusted()"))
    // A callback that returns nil would swallow the key; only keyboard key-downs are asked for.
    XCTAssertFalse(text.contains("return nil"))
    XCTAssertTrue(text.contains("return Unmanaged.passUnretained(event)   // unchanged, always"))
    XCTAssertTrue(text.contains("eventsOfInterest: CGEventMask(1) << CGEventMask(CGEventType.keyDown.rawValue)"))
  }

  /// Phase C: the owner's tap listens, to the mouse only, and exists only while the helper holds Accessibility.
  func testTheOwnerTapIsAListenOnlyMouseTapMadeOnlyWithAccessibility() throws {
    let text = try file("MuxCodeComputerHelper/Activity.swift")
    let tap = try XCTUnwrap(text.range(of: "CGEvent.tapCreate("))
    let guardLine = try XCTUnwrap(text.range(of: "guard AXIsProcessTrusted() else { return false }"))
    let useTap = try XCTUnwrap(text.range(of: "guard useTap else { return false }"))
    XCTAssertLessThan(guardLine.lowerBound, tap.lowerBound)
    XCTAssertLessThan(useTap.lowerBound, tap.lowerBound)
    XCTAssertEqual(text.components(separatedBy: "CGEvent.tapCreate(").count - 1, 1)
    XCTAssertTrue(text.contains("options: .listenOnly,"))
    XCTAssertFalse(text.contains(".defaultTap"))
    XCTAssertTrue(text.contains("eventsOfInterest: ActivityRules.mouseEventMask,"))
    XCTAssertFalse(text.contains("keyDown.rawValue"))   // the keyboard is read from the HID state, never tapped here
    // The callback hands every event back (a listen-only tap cannot drop one anyway).
    let callback = try XCTUnwrap(text.range(of: "private func mouseTapCallback("))
    let end = try XCTUnwrap(text.range(of: "\n}\n", range: callback.upperBound..<text.endIndex))
    let body = String(text[callback.lowerBound..<end.lowerBound])
    XCTAssertFalse(body.contains("return nil"))
    XCTAssertTrue(body.contains("return Unmanaged.passUnretained(event)"))
    XCTAssertTrue(body.contains("ActivityRules.isOwnerEvent(sourceUserData: event.getIntegerValueField(.eventSourceUserData))"))
    // A flagged peer's owner watch gets no tap (Server.swift), and the tap starts only from the owner watch.
    let server = try file("MuxCodeComputerHelper/Server.swift")
    XCTAssertTrue(server.contains("let useTap = connection.peer.execScreen == nil"))
  }

  /// Phase C: posting has one door, and nothing reaches it before the preflight, the targets looked at again, and the owner's press.
  func testInputPostsOnlyAfterThePreflightAndTheChecks() throws {
    let text = try file("MuxCodeComputerHelper/Input.swift")
    let preflight = try XCTUnwrap(text.range(of: "guard AXIsProcessTrusted() && CGPreflightPostEventAccess() else {"))
    let targets = try XCTUnwrap(text.range(of: "Targets.refusal(points: points, expect: expect, context: context, policy: policy)"))
    let owner = try XCTUnwrap(text.range(of: "Targeting.ownerRefusal(buttonsDown:"))
    let source = try XCTUnwrap(text.range(of: "CGEventSource(stateID: .privateState)"))
    XCTAssertLessThan(preflight.lowerBound, targets.lowerBound)
    XCTAssertLessThan(targets.lowerBound, owner.lowerBound)
    XCTAssertLessThan(owner.lowerBound, source.lowerBound)
    XCTAssertTrue(text.contains("source?.userData = InputEvents.tag"))
    // Each check answers, and returns, before the next one.
    XCTAssertTrue(text.contains("""
            if let (failure, data) = Targets.refusal(points: points, expect: expect, context: context, policy: policy) {
              return reply(.failure(failure), data)
            }
      """))
    XCTAssertTrue(text.contains("""
            if let failure = Targeting.ownerRefusal(buttonsDown: buttons.map { CGEventSource.buttonState(.hidSystemState, button: $0) }) {
              return reply(.failure(failure), nil)
            }
      """))
    XCTAssertTrue(text.contains("let buttons: [CGMouseButton] = [.left, .right, .center]"))
    // One `.post(`, in the one function that posts, and every call of that function after the checks.
    XCTAssertEqual(text.components(separatedBy: ".post(").count - 1, 1)
    XCTAssertTrue(text.contains("InputEvents.event(for: step, flags: flags, source: source)?.post(tap: .cghidEventTap)"))
    let definition = try XCTUnwrap(text.range(of: "private func post("))
    var from = text.startIndex
    while let call = text.range(of: "post(", range: from..<text.endIndex) {
      from = call.upperBound
      if call.lowerBound >= definition.lowerBound { break }   // the definition itself, and the .post inside it
      XCTAssertGreaterThan(call.lowerBound, owner.lowerBound, "a post before the checks")
    }
    // InputEvents builds events and never posts one.
    let events = try file("HelperCore/InputEvents.swift")
    XCTAssertFalse(events.contains(".post("))
    XCTAssertTrue(events.contains("event.setIntegerValueField(.eventSourceUserData, value: tag)"))
    // The gate answers every Accessibility method before its handler runs (Server.swift passes the preflight to it).
    let server = try file("MuxCodeComputerHelper/Server.swift")
    XCTAssertTrue(server.contains("accessibility: Preflight.accessibilityGranted(), peerFuses: self.fuses(of: connection.peer))"))
  }

  /// Accessibility is asked for only by `requestPermission {kind: "accessibility"}`, the owner's click, and from one function.
  func testAccessibilityIsAskedForOnlyOnRequest() throws {
    let permissions = try file("MuxCodeComputerHelper/Permissions.swift")
    XCTAssertEqual(permissions.components(separatedBy: "AXIsProcessTrustedWithOptions(").count - 1, 1)
    let function = try XCTUnwrap(permissions.range(of: "static func accessibility() -> Bool {"))
    let call = try XCTUnwrap(permissions.range(of: "AXIsProcessTrustedWithOptions("))
    XCTAssertLessThan(function.lowerBound, call.lowerBound)
    let server = try file("MuxCodeComputerHelper/Server.swift")
    XCTAssertEqual(server.components(separatedBy: "PermissionRequest.accessibility()").count - 1, 1)
    XCTAssertTrue(server.contains("case .success(let permission) where permission.kind == .accessibility:"))
    for (path, text) in try sources() where path != "MuxCodeComputerHelper/Server.swift" && path != "MuxCodeComputerHelper/Permissions.swift" {
      XCTAssertFalse(code(text).contains("PermissionRequest."), "\(path) asks for a permission")
    }
  }

  /// AX.swift reads, and only an element's role, subrole, title and description; never MuxCode's, the helper's or a never-listed app's.
  func testAXReadsOnlyWhatALabelNeeds() throws {
    let text = try file("MuxCodeComputerHelper/AX.swift")
    let attributes = Set(text.matches(of: /kAX[A-Za-z]+Attribute/).map { String($0.output) })
    XCTAssertEqual(attributes, ["kAXRoleAttribute", "kAXSubroleAttribute", "kAXTitleAttribute", "kAXDescriptionAttribute",
                                "kAXFocusedUIElementAttribute"])
    XCTAssertTrue(text.contains("if pid == peerPid || pid == getpid() { return .success(nil) }"))
    XCTAssertTrue(text.contains("if Targets.owner(pid: pid, policy: policy).0.never != nil { return .success(nil) }"))
    XCTAssertEqual(text.components(separatedBy: "guard AXIsProcessTrusted() else").count - 1, 2)
  }

  /// Every listing and every capture leaves out a process inside a never-listed app's bundle (security review CC-SEC-1), and `apps`
  /// and `resolveApp` name the apps around each app for main.
  func testListingsAndCapturesLeaveOutAppsInsideNeverListedApps() throws {
    XCTAssertTrue(try file("MuxCodeComputerHelper/Capture.swift").contains("&& policy.enclosingReason(Apps.enclosing(pid: app.processID)) == nil"))
    XCTAssertTrue(try file("MuxCodeComputerHelper/Windows.swift").contains("scope.policy?.enclosingReason(Apps.enclosing(pid: pid)) != nil"))
    // Phase C: a window's owner, the expected app and an element's app are judged the same way.
    XCTAssertTrue(try file("MuxCodeComputerHelper/Targets.swift").contains(
      "let never = bundleId.flatMap { policy.neverReason(bundleId: $0) } ?? policy.enclosingReason(Apps.enclosing(pid: pid))"))
    let apps = try file("MuxCodeComputerHelper/Apps.swift")
    XCTAssertEqual(apps.components(separatedBy: "\"enclosing\": enclosing,").count - 1, 2, "apps and resolveApp both report enclosing")
    XCTAssertEqual(apps.components(separatedBy: "guard let enclosing = identified(").count - 1, 2, "both leave out an unidentified one")
  }

  /// Security review CC-SEC-2: the dev helper screens its peer's launch too, the gate hears what the screen found, titles follow it,
  /// hello reports it, and the full-display capture checks its one-shot opt-in before it captures.
  func testTheExecScreenReachesTheGateInBothBuilds() throws {
    let peer = try file("MuxCodeComputerHelper/Peer.swift")
    XCTAssertFalse(peer.contains("if case .release = policy {"), "the exec screen must not be release-only")
    XCTAssertTrue(peer.contains("switch PeerRules.execScreenOutcome(build: build, finding: finding) {"))
    let server = try file("MuxCodeComputerHelper/Server.swift")
    XCTAssertTrue(server.contains("execScreen: connection.peer.execScreen, features: self.identity.features, build: self.identity.build,"))
    XCTAssertTrue(server.contains("let titles = windowTitlesAllowed(asked: w.titles, execScreen: connection.peer.execScreen)"))
    XCTAssertTrue(server.contains("\"peerScreen\": connection.peer.execScreen"))
    let optIn = try XCTUnwrap(server.range(of: "if let why = CaptureTestOptIn.refusal("))
    let capture = try XCTUnwrap(server.range(of: "Capture.displayForTest("))
    XCTAssertLessThan(optIn.lowerBound, capture.lowerBound)
    XCTAssertTrue(try file("MuxCodeComputerHelper/main.swift").contains("features: helperFeatures(build: build, captureTest: captureTest),"))
  }

  /// The dead-man switch: a disconnect, a `stop`, or 6 s without a request stop the input and the owner watch.
  func testTheDeadManSwitchLetsGoOfTheInputAndTheTap() throws {
    let server = try file("MuxCodeComputerHelper/Server.swift")
    let release = try XCTUnwrap(server.range(of: "private func releaseEverything() {"))
    let releaseBody = String(server[release.lowerBound...].prefix(400))
    XCTAssertTrue(releaseBody.contains("input.cancel()"))
    XCTAssertTrue(releaseBody.contains("ownerWatch.stop()"))
    let stop = try XCTUnwrap(server.range(of: "case \"stop\":"))
    XCTAssertTrue(String(server[stop.lowerBound...].prefix(300)).contains("input.cancel()"))
    let deadMan = try XCTUnwrap(server.range(of: "private func armDeadMan() {"))
    let deadManBody = String(server[deadMan.lowerBound...].prefix(900))
    XCTAssertTrue(deadManBody.contains("self.input.cancel()"))
    XCTAssertTrue(deadManBody.contains("self.ownerWatch.stop()"))
    XCTAssertTrue(server.contains("static let deadManSeconds = 6.0"))
    // Every request re-arms it, so a second silence after a recovery stops an action again.
    XCTAssertTrue(server.contains("self.lastRequestAt = ProcessInfo.processInfo.systemUptime\n      self.deadManFired = false"))
    // A stopped action lets go of the button it holds.
    XCTAssertTrue(try file("MuxCodeComputerHelper/Input.swift").contains(
      "if let held { post(.up(held.button, held.at, clickState: 1), flags: [], source: source) }"))
  }
}
