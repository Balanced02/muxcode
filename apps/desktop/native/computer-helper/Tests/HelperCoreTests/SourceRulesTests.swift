// What the helper's sources may call, and where (docs/ARCHITECTURE.md §5.21). Each dangerous capability lives in ONE audited file:
// capture in Capture.swift; the event taps in Keys.swift (the Stop key's keyboard tap) and Activity.swift (the owner's listen-only mouse
// tap); Accessibility reads in AX.swift (at a point, the focus) and Menu.swift (an app's own menu bar); Accessibility ACTIONS — AXPress
// and AXCancel on an app's own menus, nothing else — in Menu.swift only (the owner's decision of 2026-09-28); event construction in
// HelperCore/InputEvents.swift and posting in Input.swift; the permission requests and System Settings in Permissions.swift. Nothing
// activates an app, opens a window, writes an Accessibility attribute, reads a field's value or anyone's status items, moves the pointer
// without an event, touches a HID device or asks for Input Monitoring or event-posting access (only Accessibility, on the owner's
// click). Comments count too: a forbidden name anywhere in a file is a failure.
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
    // moving the pointer without an event the owner's taps can tell apart; writing to another app through Accessibility
    "CGWarpMouseCursorPosition", "CGAssociateMouseAndMouseCursorPosition", "AXUIElementSetAttributeValue",
    // a field's value is what someone typed; status items and menu extras are no app's own menus
    "kAXValueAttribute", "kAXSelectedTextAttribute", "kAXExtrasMenuBarAttribute", "AXExtrasMenuBar",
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
    ("AXUIElementCopyAttributeValue", ["MuxCodeComputerHelper/AX.swift", "MuxCodeComputerHelper/Menu.swift"], true),
    ("AXUIElementCopyMultipleAttributeValues", ["MuxCodeComputerHelper/Menu.swift"], false),
    // Phase C, menus: the one file that acts through Accessibility, on the one app main named, through its own menu bar
    ("AXUIElementPerformAction", ["MuxCodeComputerHelper/Menu.swift"], true),
    ("AXUIElementCreateApplication", ["MuxCodeComputerHelper/Menu.swift"], true),
    ("kAXMenuBarAttribute", ["MuxCodeComputerHelper/Menu.swift"], true),
    ("kAXPressAction", ["MuxCodeComputerHelper/Menu.swift"], true),
    ("kAXCancelAction", ["MuxCodeComputerHelper/Menu.swift"], true),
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
    // The review's finding 22: a watch asked for again keeps a running tap, and the tap's start is when it is on, with the HID state's
    // idle time then; the reading never mixes in the HID state now once the tap runs (ActivityRules.mouseIdleMs).
    let start = try XCTUnwrap(text.range(of: "func start(queue: DispatchQueue, useTap: Bool, emit: @escaping @Sendable ([String: Any]) -> Void) {"))
    let startBody = String(text[start.upperBound...].prefix(400))
    XCTAssertTrue(startBody.contains("if !ActivityRules.keepsTap(running: monitor.tapRunning, useTap: useTap) { monitor.stop() }"))
    XCTAssertFalse(startBody.contains("    stop()\n"), "a watch asked again must not stop the tap")
    let ready = try XCTUnwrap(text.range(of: "    ready.wait()\n"))
    let stamped = try XCTUnwrap(text.range(of: "    session.startedAt = ProcessInfo.processInfo.systemUptime\n    session.hidIdleAtStartMs = Self.hidMouseIdleSeconds() * 1000\n    self.session = session"))
    XCTAssertLessThan(ready.lowerBound, stamped.lowerBound)
    XCTAssertTrue(text.contains("ActivityRules.mouseIdleMs(tapStartedAt: session?.startedAt, hidIdleAtStartMs: session?.hidIdleAtStartMs ?? 0,"))
  }

  /// Phase C: posting has one door, and nothing reaches it before the preflight, the targets looked at again, and the owner's press.
  func testInputPostsOnlyAfterThePreflightAndTheChecks() throws {
    let text = try file("MuxCodeComputerHelper/Input.swift")
    let preflight = try XCTUnwrap(text.range(of: "guard AXIsProcessTrusted() && CGPreflightPostEventAccess() else {"))
    let targets = try XCTUnwrap(text.range(of: "Targets.refusal(points: points, expect: expect, context: context, policy: policy, menu:"))
    let buttonCheck = try XCTUnwrap(text.range(of: "Targeting.ownerRefusal(buttonsDown:"))
    let owner = try XCTUnwrap(text.range(of: "Targeting.ownerActivityRefusal(mouseIdleMs: idle.mouseIdleMs, keyIdleMs: idle.keyIdleMs)"))
    let source = try XCTUnwrap(text.range(of: "CGEventSource(stateID: .privateState)"))
    // The re-review: every point the pointer will be put on between them (a drag's way, a take-back's) is looked at too, after the
    // targets and before the owner and any event.
    let path = try XCTUnwrap(text.range(of: "if let (failure, hit) = Targeting.pathRefusal(InputPlan.pointerPath(steps, points: points), context: context) {"))
    XCTAssertTrue(text.contains("return reply(.failure(failure), [\"hit\": Targeting.json(hit, owner: nil, name: nil, context: context), \"path\": true])"))
    XCTAssertLessThan(preflight.lowerBound, targets.lowerBound)
    XCTAssertLessThan(targets.lowerBound, path.lowerBound)
    XCTAssertLessThan(path.lowerBound, buttonCheck.lowerBound)
    XCTAssertLessThan(targets.lowerBound, buttonCheck.lowerBound)
    XCTAssertLessThan(buttonCheck.lowerBound, owner.lowerBound)
    XCTAssertLessThan(owner.lowerBound, source.lowerBound)
    // The owner's activity is the owner watch's own reading, the one main's hold takes through `activity` (the review's finding 20).
    XCTAssertTrue(text.contains("let idle = owner.snapshot()"))
    XCTAssertTrue(try file("MuxCodeComputerHelper/Server.swift").contains("policy: policy, owner: ownerWatch.monitor) { result, data in"))
    XCTAssertTrue(text.contains("source?.userData = InputEvents.tag"))
    // Each check answers, and returns, before the next one; a point inside an open menu is asked about the item there.
    XCTAssertTrue(text.contains("""
            if let (failure, data) = Targets.refusal(points: points, expect: expect, context: context, policy: policy, menu: AX.menuItemRefusal,
                                                     page: page) {
              return reply(.failure(failure), data)
            }
      """))
    XCTAssertTrue(text.contains("""
            if let failure = Targeting.ownerRefusal(buttonsDown: buttons.map { CGEventSource.buttonState(.hidSystemState, button: $0) }) {
              return reply(.failure(failure), ["owner": Targeting.ownerPressing])
            }
      """))
    XCTAssertTrue(text.contains("""
            if let failure = Targeting.ownerActivityRefusal(mouseIdleMs: idle.mouseIdleMs, keyIdleMs: idle.keyIdleMs) {
              return reply(.failure(failure), ["owner": Targeting.ownerUsing])
            }
      """))
    XCTAssertTrue(text.contains("let buttons: [CGMouseButton] = [.left, .right, .center]"))
    // Every press, drop and scroll event is looked at again right before it goes, through the same door as the check before the first
    // event (the review's finding 8: HelperCore InputRun and InputChecks, which InputRunTests drive).
    let run = try XCTUnwrap(text.range(of: "let run = InputRun.run("))
    XCTAssertLessThan(source.lowerBound, run.lowerBound)
    XCTAssertTrue(text.contains("""
                if let refused = Targets.refusal(points: check.points.map { points[$0] }, expect: InputChecks.expect(expect, for: check),
                                                 context: context, policy: policy, menu: check.drop ? { _, _ in .unreadable } : AX.menuItemRefusal,
                                                 page: check.drop ? { _, _ in nil } : page, dragImagesOf: check.drop ? expect.pid : nil) {
                  return refused
                }
      """))
    // The wait over a covered start is bounded by a monotonic clock (the final review).
    XCTAssertTrue(text.contains("clock: { ProcessInfo.processInfo.systemUptime * 1000 })"))
    XCTAssertFalse(try file("HelperCore/InputRun.swift").contains(".post("))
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
    // A label: role, subrole, title, description; the focus; for a click inside an open menu, the parents and the menu bar's items;
    // and, in a browser, a web area's address (the review's finding 15: the page's, never a value typed in it); in Finder an item's
    // place, read with its address (the final review's re-check: a view still moving under the point).
    XCTAssertEqual(attributes, ["kAXRoleAttribute", "kAXSubroleAttribute", "kAXTitleAttribute", "kAXDescriptionAttribute",
                                "kAXFocusedUIElementAttribute", "kAXParentAttribute", "kAXChildrenAttribute", "kAXURLAttribute",
                                "kAXPositionAttribute", "kAXSizeAttribute"])
    XCTAssertFalse(text.contains("Action"), "AX.swift reads; only Menu.swift acts")
    // The menu item under a point is the expected app's, or nothing (failing closed), and MenuRules decides.
    XCTAssertTrue(text.contains("self.pid(of: start) == pid else { return .unreadable }"))
    XCTAssertTrue(text.contains("return MenuRules.pointRefusal(read, refused: Menus.refusedKeys, services: Menus.services.current())"))
    // The walk up is HelperCore's (MenuRules.readPoint, which MenuRulesTests drive), fed reads that tell a failed read from nothing
    // there (AXRead: the review's finding 12) — never a read that turns every error into nil.
    XCTAssertTrue(text.contains("let read = MenuRules.readPoint("))
    XCTAssertTrue(text.contains("return AXRead(error: error.rawValue, value, convert)"))
    XCTAssertTrue(text.contains("parent: { readElement($0, kAXParentAttribute) },"))
    XCTAssertTrue(text.contains("title: { readString($0, kAXTitleAttribute) },"))
    XCTAssertTrue(text.contains("return readString(element, kAXRoleAttribute)"))
    XCTAssertFalse(text.contains("underMenuBar = true"), "the walk lives in MenuRules.readPoint")
    XCTAssertTrue(text.contains("if pid == peerPid || pid == getpid() { return .success(nil) }"))
    XCTAssertTrue(text.contains("if Targets.owner(pid: pid, policy: policy).0.never != nil { return .success(nil) }"))
    // Every read checks the preflight first: elementAt, focused, the menu item under a point, the page under a point, Finder's item, the
    // control a drag's start is on.
    XCTAssertEqual(text.components(separatedBy: "guard AXIsProcessTrusted() else").count - 1, 6)
    // The page under a point in a browser (the review's finding 15): HelperCore's walk and rules, the same reads that tell a failed read
    // from nothing there, and another process's element there never-listed is a password manager's.
    XCTAssertTrue(text.contains("let walked = PageRules.readPoint("))
    XCTAssertTrue(text.contains("return PageRules.refusal(walked)"))
    XCTAssertTrue(text.contains("if owner != pid, Targets.owner(pid: owner, policy: policy).0.never != nil { return .manager }"))
    XCTAssertTrue(text.contains("let owner = self.pid(of: start) else { return .unreadable }"))
    // Input.swift asks about the page at every look — the first and each press, drop and scroll event's — and Targets hands it on.
    let input = try file("MuxCodeComputerHelper/Input.swift")
    XCTAssertTrue(input.contains("let page = { (point: CGPoint, pid: pid_t) in AX.pageRefusal(at: point, pid: pid, policy: policy) }"))
    XCTAssertEqual(input.components(separatedBy: "menu: AX.menuItemRefusal,").count - 1, 1)
    XCTAssertEqual(input.components(separatedBy: "menu: check.drop ? { _, _ in .unreadable } : AX.menuItemRefusal,").count - 1, 1)
    XCTAssertEqual(input.components(separatedBy: "page: page").count - 1, 1)
    XCTAssertTrue(input.contains("page: check.drop ? { _, _ in nil } : page,"))   // a drop reads no page: its press read both ends'
    let targets = try file("MuxCodeComputerHelper/Targets.swift")
    XCTAssertTrue(targets.contains("owner: { owner(pid: $0, policy: policy).0 }, menuItem: menuItem, page: page,"))
    XCTAssertTrue(targets.contains("if let kind = found.page { data[\"page\"] = kind.rawValue }"))
  }

  /// The review's finding 14: in Finder, the item a double-click or a drag's drop would open is read first (HelperCore's walk and
  /// rules, the reads that tell a failed read from nothing there, only the expected app's element), after the targets and before the
  /// owner and the events; Launch Services is asked about the address alone, and the file itself is never touched.
  func testFinderItemsAreReadBeforeADoubleClickOrADrop() throws {
    let ax = try file("MuxCodeComputerHelper/AX.swift")
    XCTAssertTrue(ax.contains("return FinderRules.readPoint("))
    XCTAssertTrue(ax.contains("return FinderRules.refusal(read, describe: Opening.describe, never: { policy.neverReason(bundleId: $0) })"))
    XCTAssertTrue(ax.contains("guard let read else { return .unreadable }"))   // nothing read is refused
    XCTAssertEqual(ax.components(separatedBy: "self.pid(of: start) == pid else { return .unreadable }").count - 1, 1)   // the menu's
    XCTAssertEqual(ax.components(separatedBy: "self.pid(of: start) == pid else { return nil }").count - 1, 2)           // Finder's, a drag's start's
    let input = try file("MuxCodeComputerHelper/Input.swift")
    let targets = try XCTUnwrap(input.range(of: "if let (failure, data) = Targets.refusal("))
    let finder = try XCTUnwrap(input.range(of: "if let at = opensAt, FinderRules.applies(expect.bundleId) {"))
    XCTAssertTrue(input.contains("let first = AX.finderRead(at: at, pid: expect.pid, knownLayout: knownLayout)\n        if let refused = AX.finderRefusal(first, policy: policy) {"))
    // Finder and the other file managers (the final review's re-check), each read with the layout rule that fits it.
    XCTAssertTrue(input.contains("let knownLayout = FinderRules.knowsLayout(expect.bundleId)"))
    XCTAssertTrue(ax.contains("from: start, knownLayout: knownLayout,"))
    // The final review: the item is read again right before the press or release that opens it — before the window list, which stays
    // the last look — and a second press goes only on the very item, a drop is taken back when another item is plainly there.
    let again = try XCTUnwrap(input.range(of: "let again = check.opens ? read.map {"))
    let recheck = try XCTUnwrap(input.range(of: "if let refused = Targets.refusal(points: check.points.map { points[$0] }"))
    XCTAssertLessThan(again.lowerBound, recheck.lowerBound)
    XCTAssertTrue(input.contains("AX.finderLookAgain($0.first, at: $0.at, pid: expect.pid, knownLayout: knownLayout, policy: policy, within: Targeting.maxCheckMs / 1000)"))
    XCTAssertTrue(input.contains("guard let again, let (failure, item) = FinderRules.lookAgainRefusal(again, at: check.finderMoment) else { return nil }"))
    // The final review's re-check: the item a drag starts on is read before the first event too (after the targets, before the owner),
    // and where the drag lets go at its start is read against it.
    let start = try XCTUnwrap(input.range(of: "if let at = startsAt, FinderRules.applies(expect.bundleId) {"))
    XCTAssertTrue(input.contains("let first = AX.finderRead(at: at, pid: expect.pid, knownLayout: knownLayout)\n        if let refused = FinderRules.startRefusal(first) {"))
    XCTAssertTrue(input.contains("return reply(.failure(refused.failure), [\"item\": refused.rawValue, \"at\": \"start\"])"))
    XCTAssertTrue(input.contains("let read = check.start ? start : opening"))
    XCTAssertLessThan(finder.lowerBound, start.lowerBound)
    // Two reads a moment apart, both within the look's time, each with the item's place (the final review's re-check).
    let look = try XCTUnwrap(ax.range(of: "static func finderLookAgain("))
    let lookBody = String(ax[look.lowerBound...].prefix(900))
    XCTAssertTrue(lookBody.contains("let now = finderRead(at: point, pid: pid, knownLayout: knownLayout, within: seconds)\n    usleep(useconds_t(FinderRules.settleMs * 1000))"))
    XCTAssertTrue(lookBody.contains("let after = finderRead(at: point, pid: pid, knownLayout: knownLayout, within: max(0, deadline - ProcessInfo.processInfo.systemUptime))"))
    XCTAssertTrue(lookBody.contains("return FinderRules.lookAgain(first: first, now: now, after: after, describe: Opening.describe,"))
    XCTAssertTrue(ax.contains("let origin = timed(element) { readPosition($0) }"))
    XCTAssertTrue(ax.contains("let size = timed(element) { readSize($0) }"))
    XCTAssertTrue(ax.contains("read(element, kAXPositionAttribute) { raw in"))
    XCTAssertTrue(ax.contains("read(element, kAXSizeAttribute) { raw in"))
    let owner = try XCTUnwrap(input.range(of: "let idle = owner.snapshot()"))
    let post = try XCTUnwrap(input.range(of: "send: { step, release in post("))
    XCTAssertLessThan(targets.lowerBound, finder.lowerBound)
    XCTAssertLessThan(finder.lowerBound, owner.lowerBound)
    XCTAssertLessThan(start.lowerBound, owner.lowerBound)
    XCTAssertLessThan(owner.lowerBound, post.lowerBound)
    // The final review's re-check: in any app, a drag's start on a control that tracks the mouse is refused before the owner and any
    // event (HelperCore ControlRules walks and decides; the expected app's element only).
    let control = try XCTUnwrap(input.range(of: "if let at = startsAt, let control = AX.startControl(at: at, pid: expect.pid) {"))
    XCTAssertTrue(input.contains("return reply(.failure(ControlRules.failure(role: control)), [\"role\": control, \"at\": \"start\"])"))
    XCTAssertLessThan(start.lowerBound, control.lowerBound)
    XCTAssertLessThan(control.lowerBound, owner.lowerBound)
    XCTAssertTrue(ax.contains("return ControlRules.startControl("))
    XCTAssertTrue(input.contains("return reply(.failure(refused.failure), [\"item\": refused.rawValue])"))
    let server = try file("MuxCodeComputerHelper/Server.swift")
    XCTAssertTrue(server.contains("$0.count == 2 ? $0.point : nil"))
    XCTAssertTrue(server.contains("CGEventFlags(), $0.expect, nil, Optional($0.to), Optional($0.from))"))
    let opening = try file("MuxCodeComputerHelper/Opening.swift")
    for token in ["FileManager", "resourceValues", "contentsOf", "fileExists", "attributesOfItem", "Data(", "open(", "stat(", "fopen"] {
      XCTAssertFalse(opening.contains(token), "Opening.swift reads the file itself: \(token)")
    }
    XCTAssertTrue(opening.contains("UTType(filenameExtension: address.ext"))
    XCTAssertTrue(opening.contains("NSWorkspace.shared.urlForApplication(toOpen: type)"))
    // The re-review: the default app's own bundle is never opened here — its id comes from Apps.bundleId, which reads an Info.plist only
    // where no folder prompt guards it (Apps.readable), and an opener it can't name refuses the item.
    for token in ["Bundle(url:", "Bundle(path:", "Bundle.init", "bundleIdentifier", "infoDictionary"] {
      XCTAssertFalse(code(opening).contains(token), "Opening.swift reads the opener's bundle itself: \(token)")
    }
    XCTAssertTrue(opening.contains("guard let opener = Apps.bundleId(ofAppAt: app.path) else { return nil }"))
    let apps = try file("MuxCodeComputerHelper/Apps.swift")
    XCTAssertTrue(apps.contains("guard readable(url), let info = NSDictionary(contentsOf: url.appendingPathComponent(\"Contents/Info.plist\")),"))
  }

  /// Every listing and every capture leaves out a process inside a never-listed app's bundle (security review CC-SEC-1), and `apps`
  /// and `resolveApp` name the apps around each app for main.
  /// A screenshot's windows go to main front to back as the screen stacks them (CGWindowList), never in ScreenCaptureKit's own order:
  /// main refuses a click where the picture showed another window in front (the review's z-order finding).
  func testAShotListsItsWindowsInTheScreensOrder() throws {
    let text = try file("MuxCodeComputerHelper/Capture.swift")
    XCTAssertTrue(text.contains("let windows = Geometry.frontToBack(listed, id: \\.id, order: Windows.entries().map(\\.id))"))
    XCTAssertTrue(text.contains("reply(encode(image, p, plan: plan, windows: windows))"))
    XCTAssertTrue(try file("MuxCodeComputerHelper/Targets.swift").contains(
      "Targeting.pointsRefusal(points: points, fronts: fronts, expect: expect, context: context, windows: Windows.entries,"))
  }

  /// The review's finding 6: a shot is sized by main's visual-token budget as well as its edge, and the picture captured is that size.
  func testAShotIsSizedByTheModelsBudget() throws {
    let text = try file("MuxCodeComputerHelper/Capture.swift")
    XCTAssertTrue(text.contains("crop: p.crop, maxEdge: p.maxEdge, maxTokens: p.maxTokens,"))
    XCTAssertTrue(text.contains("config.width = plan.fit.width"))
    XCTAssertTrue(text.contains("config.height = plan.fit.height"))
  }

  /// The review's finding 18: the hit test knows which process is the Window Server (only its pointer window is skipped), read from
  /// the kernel, never from a name an app gives itself.
  func testTheHitTestKnowsTheWindowServerFromTheKernel() throws {
    XCTAssertTrue(try file("MuxCodeComputerHelper/Targets.swift").contains("windowServerPid: WindowServerProcess.shared.pid)"))
    let windows = try file("MuxCodeComputerHelper/Windows.swift")
    XCTAssertTrue(windows.contains("Targeting.isWindowServerProcess(path: Self.path(of: pid), uid: Self.uid(of: pid), windowServerUid: serverUid)"))
    XCTAssertTrue(windows.contains("guard proc_pidpath(pid, &buffer, UInt32(buffer.count)) > 0 else { return nil }"))
    XCTAssertFalse(windows.contains("kCGWindowOwnerName"))
  }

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

  /// Phase C, menus (the owner's decision of 2026-09-28): Menu.swift acts through Accessibility, and only so: the preflight, then the
  /// target, then that pid's own menu bar, then MenuRules, then the one press — each returning; AXPress and AXCancel are its only
  /// actions, a submenu is opened only for a choice, and it reads only what a menu item's title, state and submenu need.
  func testMenusActOnlyAfterThePreflightTheTargetAndTheRules() throws {
    let text = try file("MuxCodeComputerHelper/Menu.swift")
    let preflight = try XCTUnwrap(text.range(of: "guard AXIsProcessTrusted() else { return (.failure(HelperFailure(.noAccessibility, noAccessibilityMessage)), nil) }"))
    let target = try XCTUnwrap(text.range(of: "if let failure = Targets.menuTargetRefusal(expect: p.expect, context: context, policy: policy) { return (.failure(failure), nil) }"))
    let app = try XCTUnwrap(text.range(of: "let app = AXUIElementCreateApplication(p.expect.pid)"))
    let bar = try XCTUnwrap(text.range(of: "guard let bar = reader.child(app, kAXMenuBarAttribute) else {"))
    let walk = try XCTUnwrap(text.range(of: "let walked = MenuRules.walk(path: p.path, action: p.action, refused: Menus.refusedKeys,\n                                services: Menus.services.current())"))
    let refused = try XCTUnwrap(text.range(of: "case .failure(let stop):\n      reader.closeOpened()\n      return (.failure(stop.failure), stop.data)"))
    let press = try XCTUnwrap(text.range(of: "let pressed = AXUIElementPerformAction(item, kAXPressAction as CFString)"))
    for (a, b) in [(preflight, target), (target, app), (app, bar), (bar, walk), (walk, refused), (refused, press)] {
      XCTAssertLessThan(a.lowerBound, b.lowerBound)
    }
    XCTAssertTrue(text.contains("if p.action == .list { return (.success(MenuRules.listJSON(walk)), nil) }"))
    // Its only actions, three calls: the press, opening an empty submenu (a choice only), closing what it opened.
    XCTAssertEqual(Set(text.matches(of: /kAX[A-Za-z]+Action/).map { String($0.output) }), ["kAXPressAction", "kAXCancelAction"])
    XCTAssertEqual(text.components(separatedBy: "AXUIElementPerformAction(").count - 1, 3)
    XCTAssertTrue(text.contains("if items.isEmpty && p.action == .choose, let filled = reader.open(item) {"))
    XCTAssertEqual(text.components(separatedBy: "reader.open(").count - 1, 1)
    XCTAssertFalse(text.contains("\"AX"), "no action or attribute spelled as a string")
    let attributes = Set(text.matches(of: /kAX[A-Za-z]+Attribute/).map { String($0.output) })
    XCTAssertEqual(attributes, ["kAXMenuBarAttribute", "kAXChildrenAttribute", "kAXRoleAttribute", "kAXTitleAttribute", "kAXEnabledAttribute",
                                "kAXMenuItemMarkCharAttribute"])
    // Every element gets the half-second messaging timeout before it is asked anything; the watchdog and a stop end the walk.
    XCTAssertTrue(text.contains("guard live() else { return nil }\n    AXUIElementSetMessagingTimeout(element, AX.messagingTimeout)"))
    XCTAssertTrue(text.contains("} else if ProcessInfo.processInfo.systemUptime > deadline {"))
    // A pointer click inside a menu the target has open asks about the item there before anything is posted (Targets.swift hands the
    // live list, the Accessibility read and the clock to Targeting.pointsRefusal, which MenuRulesTests drives: the list read again after).
    let targets = try file("MuxCodeComputerHelper/Targets.swift")
    XCTAssertTrue(targets.contains("owner: { owner(pid: $0, policy: policy).0 }, menuItem: menuItem,"))
    XCTAssertTrue(targets.contains("clock: { ProcessInfo.processInfo.systemUptime }, dragImagesOf: dragImagesOf) else { return nil }"))
    // The server hands it the two methods, and a stop, a disconnect, the dead-man switch and the exit cancel it.
    let server = try file("MuxCodeComputerHelper/Server.swift")
    XCTAssertTrue(server.contains("menus.perform(menu, context: targetContext(connection), policy: policy) { result, data in"))
    XCTAssertEqual(server.components(separatedBy: "menus.cancel()").count - 1, 4)
  }

  /// The dead-man switch: a disconnect, a `stop`, or 6 s without a request stop the input and the owner watch.
  func testTheDeadManSwitchLetsGoOfTheInputAndTheTap() throws {
    let server = try file("MuxCodeComputerHelper/Server.swift")
    let release = try XCTUnwrap(server.range(of: "private func releaseEverything() {"))
    let releaseBody = String(server[release.lowerBound...].prefix(400))
    XCTAssertTrue(releaseBody.contains("input.cancel()"))
    XCTAssertTrue(releaseBody.contains("ownerWatch.stop()"))
    XCTAssertTrue(releaseBody.contains("menus.cancel()"))
    let stop = try XCTUnwrap(server.range(of: "case \"stop\":"))
    XCTAssertTrue(String(server[stop.lowerBound...].prefix(300)).contains("input.cancel()"))
    XCTAssertTrue(String(server[stop.lowerBound...].prefix(300)).contains("menus.cancel()"))
    let deadMan = try XCTUnwrap(server.range(of: "private func armDeadMan() {"))
    let deadManBody = String(server[deadMan.lowerBound...].prefix(900))
    XCTAssertTrue(deadManBody.contains("self.input.cancel()"))
    XCTAssertTrue(deadManBody.contains("self.menus.cancel()"))
    XCTAssertTrue(deadManBody.contains("self.ownerWatch.stop()"))
    XCTAssertTrue(server.contains("static let deadManSeconds = 6.0"))
    // Every request re-arms it, so a second silence after a recovery stops an action again.
    XCTAssertTrue(server.contains("self.lastRequestAt = ProcessInfo.processInfo.systemUptime\n      self.deadManFired = false"))
    // A stopped action lets go of the button it holds (HelperCore InputRun, which InputRunTests drive), as the helper's own release:
    // no modifiers.
    let input = try file("MuxCodeComputerHelper/Input.swift")
    XCTAssertTrue(input.contains("steps: steps, points: points, stopped: stopped,"))
    XCTAssertTrue(input.contains("lane.run({ [self] stopped in"))
    XCTAssertTrue(try file("MuxCodeComputerHelper/Menu.swift").contains("let (result, data) = run(p, context: context, policy: policy, stopped: stopped)"))
    XCTAssertTrue(input.contains("send: { step, release in post(step, flags: release ? [] : flags, source: source) },"))
    let run = try file("HelperCore/InputRun.swift")
    XCTAssertTrue(run.contains("if let held { send(.up(held.button, held.at, clickState: 1), true) }"))
    // A drag stopped is let go where it started, looked at again first (the re-review), and its answer says how.
    XCTAssertTrue(run.contains("return InputRunResult(kind: .stopped, data: letGo(held.button, at: start, from: held.at, check: check, send: send, pause: pause, clock: clock))"))
    XCTAssertTrue(input.contains("reply(.failure(HelperFailure(.stopped, stoppedMessage)), run.data)"))
  }

  /// The review's finding 13: the services' names come from pbs's services cache and the two Services folders — nothing else, and never
  /// through a symbolic link (one could lead into a folder a privacy prompt guards) — and the helper starts reading them at launch.
  func testTheServicesNamesAreReadOnlyWhereNoPromptGuards() throws {
    let menu = try file("MuxCodeComputerHelper/Menu.swift")
    XCTAssertTrue(menu.contains("appendingPathComponent(\"Library/Caches/com.apple.nsservicescache.plist\")"))
    XCTAssertTrue(menu.contains("[(home as NSString).appendingPathComponent(\"Library/Services\"), \"/Library/Services\"]"))
    XCTAssertTrue(menu.contains("return lstat(path, &st) == 0 && (st.st_mode & S_IFMT) != S_IFLNK"))
    XCTAssertTrue(menu.contains("guard plain(path), let data = FileManager.default.contents(atPath: path) else { return nil }"))
    XCTAssertTrue(menu.contains("for folder in Self.workflowFolders where Self.plain(folder) {"))
    XCTAssertTrue(menu.contains("guard Self.plain(bundle), Self.plain(contents),"))
    // Every file the store reads goes through `plist(at:)`; it opens no other app's bundle.
    XCTAssertEqual(menu.components(separatedBy: "FileManager.default.contents(atPath:").count - 1, 1)
    XCTAssertFalse(menu.contains("Bundle(path:"))
    for folder in ["Downloads", "Documents", "Desktop", "Mobile Documents"] { XCTAssertFalse(menu.contains(folder), folder) }
    XCTAssertTrue(try file("MuxCodeComputerHelper/main.swift").contains("Menus.services.start()"))
  }

  /// The review's finding 21: the helper's exit — `quit`, SIGTERM (through the server's queue), the idle exit — stops the input and a
  /// menu choice and waits, bounded, for them to let go (HelperCore ActionLane, which ActionLaneTests drive) before `exit(0)`.
  func testTheExitLetsGoOfAHeldButtonFirst() throws {
    let server = try file("MuxCodeComputerHelper/Server.swift")
    let exitFunction = try XCTUnwrap(server.range(of: "func exitCleanly() -> Never {"))
    let body = String(server[exitFunction.lowerBound...].prefix(700))
    let drainInput = try XCTUnwrap(body.range(of: "input.cancelAndDrain(timeout: deadline - ProcessInfo.processInfo.systemUptime)"))
    let drainMenus = try XCTUnwrap(body.range(of: "menus.cancelAndDrain(timeout: deadline - ProcessInfo.processInfo.systemUptime)"))
    let exitCall = try XCTUnwrap(body.range(of: "exit(0)"))
    XCTAssertLessThan(drainInput.lowerBound, exitCall.lowerBound)
    XCTAssertLessThan(drainMenus.lowerBound, exitCall.lowerBound)
    XCTAssertTrue(server.contains("static let exitDrainSeconds = 1.5"))
    // Every way out goes through it: quit, the idle exit, SIGTERM; nothing else in the helper exits.
    XCTAssertTrue(server.contains("case \"quit\":\n        connection.send(okResponse(id: request.id))\n        self.exitCleanly()"))
    XCTAssertTrue(server.contains("func exitFromSignal() {\n    queue.async { self.exitCleanly() }"))
    XCTAssertTrue(try file("MuxCodeComputerHelper/main.swift").contains("terminate.setEventHandler { server.exitFromSignal() }"))
    for (path, text) in try sources() where path.hasPrefix("MuxCodeComputerHelper/") {
      let exits = code(text).components(separatedBy: "exit(0)").count - 1
      XCTAssertEqual(exits, path == "MuxCodeComputerHelper/Server.swift" ? 1 : 0, path)
    }
    // The lanes are HelperCore's: the input and the menus keep no queue or generation of their own.
    for path in ["MuxCodeComputerHelper/Input.swift", "MuxCodeComputerHelper/Menu.swift"] {
      let text = try file(path)
      XCTAssertTrue(text.contains("private let lane = ActionLane(label: "), path)
      XCTAssertFalse(text.contains("generation"), path)
      XCTAssertTrue(text.contains("func cancelAndDrain(timeout: Double) -> Bool {\n    lane.cancelAndDrain(timeout: timeout)"), path)
    }
  }
}
