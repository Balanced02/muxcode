// What the helper's sources may call, and where (docs/ARCHITECTURE.md §5.21). Each dangerous capability lives in ONE audited file:
// capture in Capture.swift, the keyboard tap in Keys.swift, the permission request and System Settings in Permissions.swift. Phase B
// posts no event, activates no app, opens no window and never raises the Accessibility or Input Monitoring prompt, so those calls
// appear nowhere at all. Comments count too: a forbidden name anywhere in a file is a failure.
import XCTest

final class SourceRulesTests: XCTestCase {
  /// Nowhere in Sources/.
  let forbiddenEverywhere = [
    // prompts Phase B never raises
    "AXIsProcessTrustedWithOptions", "kAXTrustedCheckOptionPrompt", "CGRequestPostEventAccess", "CGRequestListenEventAccess", "requestAccess(",
    // the old capture calls (a picture of everything, with no including-apps filter)
    "CGWindowListCreateImage", "CGDisplayCreateImage",
    // input: no event is made or posted in Phase B
    "CGEvent(", "CGEventPost", ".post(", "postToPid", "AXUIElementPerformAction",
    // windows, activation, scripting
    "NSWindow(", "NSPanel(", ".activate(", "openApplication(", "launchApplication", "NSAppleScript", "OSAScript",
  ]

  /// Only in the one file named (MuxCodeComputerHelper/<file>); `used`: that file does use it today (so the rule is not vacuous).
  let onlyIn: [(token: String, file: String, used: Bool)] = [
    ("CGRequestScreenCaptureAccess", "Permissions.swift", true),
    ("x-apple.systempreferences", "Permissions.swift", true),
    ("shared.open(", "Permissions.swift", true),
    ("SCShareableContent", "Capture.swift", true),
    ("SCScreenshotManager", "Capture.swift", true),
    ("SCContentFilter", "Capture.swift", true),
    ("SCStream", "Capture.swift", true),
    ("tapCreate", "Keys.swift", true),
    ("CGEventTapCreate", "Keys.swift", false),   // the C spelling; Swift's is CGEvent.tapCreate
  ]

  func sources() throws -> [(path: String, text: String)] {
    let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("Sources")
    let files = try XCTUnwrap(FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
      .compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
    XCTAssertGreaterThan(files.count, 12)
    return try files.map { url in
      let path = url.path.replacingOccurrences(of: root.path + "/", with: "")
      return (path, try String(contentsOf: url, encoding: .utf8))
    }
  }

  func testNothingPromptsPostsOrActsAnywhere() throws {
    for (path, text) in try sources() {
      for token in forbiddenEverywhere where text.contains(token) {
        XCTFail("\(path) uses \(token)")
      }
    }
  }

  func testEachDangerousCapabilityLivesInItsOneFile() throws {
    let all = try sources()
    for (token, file, used) in onlyIn {
      let owner = "MuxCodeComputerHelper/\(file)"
      for (path, text) in all where text.contains(token) && path != owner {
        XCTFail("\(path) uses \(token), which belongs in \(owner) only")
      }
      if used { XCTAssertTrue(all.contains { $0.path == owner && $0.text.contains(token) }, "\(owner) no longer uses \(token)") }
    }
  }

  /// Code lines only, so a comment cannot satisfy an ordering check.
  func code(_ text: String) -> String {
    text.split(separator: "\n", omittingEmptySubsequences: false)
      .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }.joined(separator: "\n")
  }

  func testCaptureChecksThePreflightBeforeItsOnlyContentCall() throws {
    let text = code(try XCTUnwrap(try sources().first { $0.path == "MuxCodeComputerHelper/Capture.swift" }).text)
    let calls = text.components(separatedBy: "SCShareableContent.get").count - 1
    XCTAssertEqual(calls, 1, "Capture.swift must reach the content list through one door")
    let preflight = try XCTUnwrap(text.range(of: "guard CGPreflightScreenCaptureAccess() else"))
    let call = try XCTUnwrap(text.range(of: "SCShareableContent.get"))
    XCTAssertLessThan(preflight.lowerBound, call.lowerBound)
    // Every capture goes through that door, and every one starts from its answer.
    XCTAssertEqual(text.components(separatedBy: "shareableContent {").count - 1, text.contains("#if MUX_DEV") ? 2 : 1)
  }

  func testTheKeyTapNeedsAGrantAndHandsEveryKeyBack() throws {
    let text = code(try XCTUnwrap(try sources().first { $0.path == "MuxCodeComputerHelper/Keys.swift" }).text)
    let guardLine = try XCTUnwrap(text.range(of: "guard accessibility || CGPreflightListenEventAccess() else { return false }"))
    let tap = try XCTUnwrap(text.range(of: "CGEvent.tapCreate("))
    XCTAssertLessThan(guardLine.lowerBound, tap.lowerBound)
    XCTAssertTrue(text.contains("let accessibility = AXIsProcessTrusted()"))
    // A callback that returns nil would swallow the key; only keyboard key-downs are asked for.
    XCTAssertFalse(text.contains("return nil"))
    XCTAssertTrue(text.contains("return Unmanaged.passUnretained(event)   // unchanged, always"))
    XCTAssertTrue(text.contains("eventsOfInterest: CGEventMask(1) << CGEventMask(CGEventType.keyDown.rawValue)"))
  }

  /// Every listing and every capture leaves out a process inside a never-listed app's bundle (security review CC-SEC-1), and `apps`
  /// and `resolveApp` name the apps around each app for main.
  func testListingsAndCapturesLeaveOutAppsInsideNeverListedApps() throws {
    let all = try sources()
    func file(_ name: String) throws -> String { code(try XCTUnwrap(all.first { $0.path == "MuxCodeComputerHelper/\(name)" }).text) }
    XCTAssertTrue(try file("Capture.swift").contains("&& policy.enclosingReason(Apps.enclosing(pid: app.processID)) == nil"))
    XCTAssertTrue(try file("Windows.swift").contains("scope.policy?.enclosingReason(Apps.enclosing(pid: pid)) != nil"))
    let apps = try file("Apps.swift")
    XCTAssertEqual(apps.components(separatedBy: "\"enclosing\": enclosing,").count - 1, 2, "apps and resolveApp both report enclosing")
    XCTAssertEqual(apps.components(separatedBy: "guard let enclosing = identified(").count - 1, 2, "both leave out an unidentified one")
  }

  /// Security review CC-SEC-2: the dev helper screens its peer's launch too, the gate hears what the screen found, titles follow it,
  /// hello reports it, and the full-display capture checks its one-shot opt-in before it captures.
  func testTheExecScreenReachesTheGateInBothBuilds() throws {
    let all = try sources()
    func file(_ name: String) throws -> String { code(try XCTUnwrap(all.first { $0.path == "MuxCodeComputerHelper/\(name)" }).text) }
    let peer = try file("Peer.swift")
    XCTAssertFalse(peer.contains("if case .release = policy {"), "the exec screen must not be release-only")
    XCTAssertTrue(peer.contains("switch PeerRules.execScreenOutcome(build: build, finding: finding) {"))
    let server = try file("Server.swift")
    XCTAssertTrue(server.contains("execScreen: connection.peer.execScreen, features: self.identity.features)"))
    XCTAssertTrue(server.contains("let titles = windowTitlesAllowed(asked: w.titles, execScreen: connection.peer.execScreen)"))
    XCTAssertTrue(server.contains("\"peerScreen\": connection.peer.execScreen"))
    let optIn = try XCTUnwrap(server.range(of: "if let why = CaptureTestOptIn.refusal("))
    let capture = try XCTUnwrap(server.range(of: "Capture.displayForTest("))
    XCTAssertLessThan(optIn.lowerBound, capture.lowerBound)
    XCTAssertTrue(try file("main.swift").contains("features: helperFeatures(build: build, captureTest: captureTest),"))
  }

  func testAccessibilityIsNeverAskedFor() throws {
    let text = code(try XCTUnwrap(try sources().first { $0.path == "MuxCodeComputerHelper/Server.swift" }).text)
    XCTAssertTrue(text.contains("case .success(let permission) where permission.kind == .accessibility:"))
    XCTAssertTrue(text.contains("message: PermissionParams.accessibilityNotYet"))
  }
}
