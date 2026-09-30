// Phase C's pure parts (docs/ARCHITECTURE.md §5.21): the features and error codes against wire.ts, the gate (Accessibility first, the
// flagged peer, a release helper and its peer's fuses), the input methods' parameters, the events a click, a drag and a scroll are made
// of (constructed and read here, NEVER posted), their tag, the owner tap's rules, the hit test on fixture window lists, and the label.
import CoreGraphics
import XCTest
@testable import HelperCore

final class ClickMethodsTests: XCTestCase {
  let wireTs = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("src/main/computer/wire.ts")

  func quoted(after start: String, until end: String) throws -> [String] {
    let text = try String(contentsOf: wireTs, encoding: .utf8)
    let from = try XCTUnwrap(text.range(of: start), "wire.ts has no \(start)")
    let to = try XCTUnwrap(text.range(of: end, range: from.upperBound..<text.endIndex))
    let body = String(text[from.upperBound..<to.lowerBound])
    let regex = try NSRegularExpression(pattern: "'([A-Za-z_]+)'")
    return regex.matches(in: body, range: NSRange(body.startIndex..., in: body)).map { String(body[Range($0.range(at: 1), in: body)!]) }
  }

  func code<T>(_ r: Result<T, HelperFailure>) -> HelperErrorCode? {
    if case .failure(let f) = r { return f.code }
    return nil
  }

  // MARK: the contract

  func testClickFeaturesMatchWireTs() throws {
    XCTAssertEqual(clickFeatures, try quoted(after: "export const CLICK_FEATURES: readonly HelperMethod[] = [", until: "];"))
    XCTAssertEqual(phaseCFeatures, phaseBFeatures + clickFeatures + menuFeatures)
    XCTAssertEqual(Set(accessibilityMethods), ["elementAt", "focused", "click", "drag", "scroll", "menuList", "menuChoose"])
    XCTAssertEqual(inputMethods, ["click", "drag", "scroll", "menuChoose"])
    XCTAssertTrue(inputMethods.isSubset(of: accessibilityMethods))
    XCTAssertTrue(accessibilityMethods.isSubset(of: grantMethods))
    XCTAssertTrue(grantMethods.contains("patch"))   // Screen Recording
    XCTAssertFalse(grantMethods.contains("hitTest"))   // window frames need no grant
    XCTAssertFalse(grantMethods.contains("activity"))
    // wire.ts lists the same methods as needing Accessibility.
    XCTAssertEqual(Set(try quoted(after: "export const ACCESSIBILITY_METHODS: readonly HelperMethod[] = [", until: "];")), accessibilityMethods)
  }

  func testPhaseCErrorCodesAreStable() {
    XCTAssertEqual(HelperErrorCode.stopBar.rawValue, "stop_bar")
    XCTAssertEqual(HelperErrorCode.offDisplay.rawValue, "off_display")
    XCTAssertEqual(HelperErrorCode.stale.rawValue, "stale")
    XCTAssertEqual(HelperErrorCode.muxcode.rawValue, "muxcode")
    XCTAssertEqual(HelperErrorCode.ownerActive.rawValue, "owner_active")
    XCTAssertEqual(HelperErrorCode.noAccessibility.rawValue, "no_accessibility")
    XCTAssertEqual(HelperErrorCode.covered.rawValue, "covered")
    XCTAssertEqual(HelperErrorCode.noWindow.rawValue, "no_window")
    XCTAssertEqual(HelperErrorCode.neverApp.rawValue, "never_app")
  }

  func testARefusalCarriesWhatWasFound() throws {
    let frame = try encodeFrame(errorResponse(id: 9, failure: HelperFailure(.covered, "Notes is on top"), data: ["hit": ["kind": "window"]]))
    var decoder = FrameDecoder()
    let back = try XCTUnwrap(decoder.push(frame).first)
    let e = try XCTUnwrap(back["e"] as? [String: Any])
    XCTAssertEqual(e["code"] as? String, "covered")
    XCTAssertEqual(((e["data"] as? [String: Any])?["hit"] as? [String: Any])?["kind"] as? String, "window")
  }

  // MARK: the gate

  let features = helperFeatures(build: .dev)

  /// Without Accessibility every Accessibility method is refused before anything else about the request is read — the flagged peer
  /// and a release helper's fuses included — so an unpermitted helper never reaches the code that makes or posts an event.
  func testAnUntrustedHelperAnswersNoAccessibilityFirst() {
    for method in accessibilityMethods {
      for execScreen in [nil, "environment ELECTRON_RUN_AS_NODE"] {
        for build in [Build.dev, .release] {
          let refusal = gate(method: method, helloDone: true, responsibleSelf: true, execScreen: execScreen, features: features, build: build,
                             accessibility: false, peerFuses: .open)
          XCTAssertEqual(refusal?.0, .noAccessibility, "\(method) \(build)")
          XCTAssertEqual(refusal?.1, noAccessibilityMessage)
        }
      }
      // The default fails closed.
      XCTAssertEqual(gate(method: method, helloDone: true, responsibleSelf: true, features: features)?.0, .noAccessibility, method)
    }
    // But the handshake's own refusals still come first: no hello, a wrong launch, a nested helper, an unknown method.
    XCTAssertEqual(gate(method: "click", helloDone: false, responsibleSelf: true, features: features)?.0, .badRequest)
    XCTAssertEqual(gate(method: "click", helloDone: true, responsibleSelf: false, features: features)?.0, .notAuthorized)
    XCTAssertEqual(gate(method: "click", helloDone: true, responsibleSelf: true, standalone: false, features: features)?.0, .notAuthorized)
    XCTAssertEqual(gate(method: "click", helloDone: true, responsibleSelf: true, features: phaseBFeatures)?.0, .unknownMethod)
    // Methods that need no Accessibility don't ask for it.
    for method in ["hitTest", "activity", "patch", "watch"] {
      XCTAssertNil(gate(method: method, helloDone: true, responsibleSelf: true, features: features, accessibility: false), method)
    }
  }

  /// The preflight is read only for an Accessibility method.
  func testThePreflightIsReadOnlyWhenNeeded() {
    var reads = 0
    func trusted() -> Bool {
      reads += 1
      return true
    }
    _ = gate(method: "hitTest", helloDone: true, responsibleSelf: true, features: features, accessibility: trusted())
    _ = gate(method: "ping", helloDone: true, responsibleSelf: true, features: features, accessibility: trusted())
    XCTAssertEqual(reads, 0)
    XCTAssertNil(gate(method: "click", helloDone: true, responsibleSelf: true, features: features, accessibility: trusted()))
    XCTAssertEqual(reads, 1)
  }

  /// Owner decision 3 in the helper too: a release helper posts no input for a MuxCode whose fuses it does not read as closed. The dev
  /// Electron's are open by design, and the dev helper does not ask; nothing but input is affected.
  func testAReleaseHelperPostsNothingForAMuxCodeWhoseFusesAreNotClosed() {
    for method in inputMethods {
      for fuses in [FuseSummary.open, .unknown] {
        let refusal = gate(method: method, helloDone: true, responsibleSelf: true, features: features, build: .release, accessibility: true,
                           peerFuses: fuses)
        XCTAssertEqual(refusal?.0, .notAuthorized, "\(method) \(fuses)")
        XCTAssertEqual(refusal?.1, fusesNotClosedMessage)
      }
      XCTAssertNil(gate(method: method, helloDone: true, responsibleSelf: true, features: features, build: .release, accessibility: true,
                        peerFuses: .closed), method)
      XCTAssertNil(gate(method: method, helloDone: true, responsibleSelf: true, features: features, build: .dev, accessibility: true,
                        peerFuses: .open), method)
    }
    for method in ["elementAt", "focused", "hitTest", "patch", "screenshot"] {
      XCTAssertNil(gate(method: method, helloDone: true, responsibleSelf: true, features: features, build: .release, accessibility: true,
                        peerFuses: .open), method)
    }
  }

  // MARK: parameters

  let expect: [String: Any] = ["pid": 4102, "bundleId": "com.apple.Preview"]

  func testClickParams() throws {
    let c = try ClickParams.parse(["x": 300, "y": 200.5, "expect": expect]).get()
    XCTAssertEqual(c.point, CGPoint(x: 300, y: 200.5))
    XCTAssertEqual(c.button, .left)
    XCTAssertEqual(c.count, 1)
    XCTAssertEqual(c.flags, [])
    XCTAssertEqual(c.expect, ExpectedTarget(pid: 4102, bundleId: "com.apple.Preview"))
    let d = try ClickParams.parse(["x": 1, "y": 2, "button": "right", "count": 2, "mods": ["cmd", "shift", "option", "ctrl", "fn"],
                                   "expect": ["pid": 7, "bundleId": "a.b", "windows": [["id": 201, "frame": ["x": 0, "y": 0, "w": 10, "h": 10]]]],
                                   "extra": true]).get()
    XCTAssertEqual(d.button, .right)
    XCTAssertEqual(d.count, 2)
    XCTAssertEqual(d.flags, [.maskCommand, .maskShift, .maskAlternate, .maskControl, .maskSecondaryFn])
    XCTAssertEqual(d.expect.windows, [ExpectedWindow(id: 201, frame: CGRect(x: 0, y: 0, width: 10, height: 10))])
    XCTAssertNil(d.expect.front)
    for bad: [String: Any] in [
      ["y": 2, "expect": expect], ["x": "1", "y": 2, "expect": expect], ["x": 1, "y": 2], ["x": 1, "y": 2, "expect": ["pid": 7]],
      ["x": 1, "y": 2, "expect": ["pid": 0, "bundleId": "a.b"]], ["x": 1, "y": 2, "expect": ["pid": 1.5, "bundleId": "a.b"]],
      ["x": 1, "y": 2, "expect": ["pid": true, "bundleId": "a.b"]], ["x": 1, "y": 2, "expect": ["pid": 7, "bundleId": ""]],
      ["x": 1, "y": 2, "expect": ["pid": 7, "bundleId": "a.b", "windows": [["id": 1]]]],
      ["x": 1, "y": 2, "button": "back", "expect": expect], ["x": 1, "y": 2, "count": 3, "expect": expect],
      ["x": 1, "y": 2, "count": 0, "expect": expect], ["x": 1, "y": 2, "mods": ["cmd", "hyper"], "expect": expect],
      ["x": 1, "y": 2, "mods": "cmd", "expect": expect], ["x": true, "y": 2, "expect": expect],
    ] {
      XCTAssertEqual(code(ClickParams.parse(bad)), .badRequest, "\(bad)")
    }
  }

  /// `expect.front`: the window the shot showed in front at each point, one per point; its length is held to the action's points.
  func testTheWindowInFrontAtEachPointIsRead() throws {
    let drag = try DragParams.parse(["from": ["x": 1, "y": 2], "to": ["x": 3, "y": 4],
                                     "expect": ["pid": 4102, "bundleId": "com.apple.Preview", "front": [201, 210]]]).get()
    XCTAssertEqual(drag.expect.front, [201, 210])
    XCTAssertEqual(try Targeting.frontWindows(expect: drag.expect, points: 2).get(), [201, 210])
    XCTAssertEqual(try Targeting.frontWindows(expect: ExpectedTarget(pid: 1, bundleId: "a.b"), points: 2).get(), [nil, nil])
    if case .failure(let f) = Targeting.frontWindows(expect: drag.expect, points: 1) { XCTAssertEqual(f.code, .badRequest) } else { XCTFail("a front per point") }
    if case .failure(let f) = Targeting.frontWindows(expect: ExpectedTarget(pid: 1, bundleId: "a.b", front: []), points: 1) {
      XCTAssertEqual(f.code, .badRequest)
    } else { XCTFail("an empty front leaves a point unchecked") }
    for bad: Any in ["201", [-1], [1.5], ["201"], Array(repeating: 1, count: 9)] {
      XCTAssertEqual(code(ClickParams.parse(["x": 1, "y": 2, "expect": ["pid": 7, "bundleId": "a.b", "front": bad]])), .badRequest, "\(bad)")
    }
  }

  func testDragScrollElementAndPatchParams() throws {
    let d = try DragParams.parse(["from": ["x": 10, "y": 20], "to": ["x": 110, "y": 20], "expect": expect]).get()
    XCTAssertEqual([d.from, d.to], [CGPoint(x: 10, y: 20), CGPoint(x: 110, y: 20)])
    XCTAssertEqual(code(DragParams.parse(["from": ["x": 10, "y": 20], "expect": expect])), .badRequest)
    XCTAssertEqual(code(DragParams.parse(["from": ["x": 10], "to": ["x": 1, "y": 1], "expect": expect])), .badRequest)

    let s = try ScrollParams.parse(["x": 5, "y": 6, "dy": 3, "expect": expect]).get()
    XCTAssertEqual([s.dx, s.dy], [0, 3])
    XCTAssertEqual(try ScrollParams.parse(["x": 5, "y": 6, "dx": -99, "dy": 40, "expect": expect]).get().dy, 15)   // clamped
    XCTAssertEqual(try ScrollParams.parse(["x": 5, "y": 6, "dx": -99, "expect": expect]).get().dx, -15)
    XCTAssertEqual(code(ScrollParams.parse(["x": 5, "y": 6, "expect": expect])), .badRequest)             // nothing to scroll
    XCTAssertEqual(code(ScrollParams.parse(["x": 5, "y": 6, "dy": 1.5, "expect": expect])), .badRequest)
    XCTAssertEqual(code(ScrollParams.parse(["x": 5, "y": 6, "dy": "3", "expect": expect])), .badRequest)

    XCTAssertNil(try ElementAtParams.parse(["x": 1, "y": 2]).get().expect)
    XCTAssertEqual(try ElementAtParams.parse(["x": 1, "y": 2, "expect": expect]).get().expect?.pid, 4102)
    XCTAssertEqual(code(ElementAtParams.parse(["x": 1])), .badRequest)
    XCTAssertEqual(try PointParams.parse(["x": -30000, "y": 1e6], method: "hitTest").get().point, CGPoint(x: -30000, y: 1e6))
    XCTAssertEqual(code(PointParams.parse(["x": 1, "y": NSNull()], method: "hitTest")), .badRequest)

    let preview: [String: Any] = ["bundleId": "com.apple.Preview", "platform": true]
    let p = try PatchParams.parse(["apps": [preview], "at": ["x": 100, "y": 100]]).get()
    XCTAssertEqual(p.size, 96)
    XCTAssertEqual(p.rect(on: CGRect(x: 0, y: 0, width: 1512, height: 982)), CGRect(x: 52, y: 52, width: 96, height: 96))
    // Clamped to its display at an edge; nil off it.
    XCTAssertEqual(p.rect(on: CGRect(x: 80, y: 0, width: 500, height: 500)), CGRect(x: 80, y: 52, width: 68, height: 96))
    XCTAssertNil(p.rect(on: CGRect(x: 1000, y: 1000, width: 10, height: 10)))
    XCTAssertEqual(try PatchParams.parse(["apps": [preview], "at": ["x": 1, "y": 1], "size": 9999]).get().size, 256)
    XCTAssertEqual(code(PatchParams.parse(["apps": [], "at": ["x": 1, "y": 1]])), .badRequest)
    XCTAssertEqual(code(PatchParams.parse(["apps": [preview]])), .badRequest)
    XCTAssertEqual(code(PatchParams.parse(["apps": [preview], "at": ["x": 1, "y": 1], "size": "big"])), .badRequest)

    XCTAssertTrue(try WatchParams.parse(["apps": [], "owner": true]).get().owner)
    XCTAssertFalse(try WatchParams.parse(["apps": []]).get().owner)
    XCTAssertEqual(code(WatchParams.parse(["apps": [], "owner": 1])), .badRequest)
  }

  func testAPatchIsRefusedLikeAScreenshot() throws {
    let policy = try Policy(json: Data(#"{"version": 1, "never": {"exact": {"app.muxcode": "muxcode", "com.apple.passwords": "passwords"}, "prefix": [["app.muxcode.", "muxcode"]]}, "systemCombos": []}"#.utf8))
    let fine = try PatchParams.parse(["apps": [["bundleId": "com.apple.Preview", "platform": true]], "at": ["x": 1, "y": 1]]).get()
    let never = try PatchParams.parse(["apps": [["bundleId": "com.apple.Passwords", "platform": true]], "at": ["x": 1, "y": 1]]).get()
    XCTAssertEqual(patchRefusal(fine, policy: nil, screenRecording: true)?.code, .internalError)
    XCTAssertEqual(patchRefusal(never, policy: policy, screenRecording: true)?.code, .neverApp)
    XCTAssertEqual(patchRefusal(fine, policy: policy, screenRecording: false)?.code, .noScreenRecording)
    XCTAssertNil(patchRefusal(fine, policy: policy, screenRecording: true))
  }

  // MARK: the events (constructed, never posted)

  func steps(_ steps: [InputStep]) -> [InputStep] { steps.filter { if case .pause = $0 { return false } else { return true } } }

  func testAClickIsAMoveAPressAndARelease() throws {
    let p = CGPoint(x: 300, y: 200)
    XCTAssertEqual(steps(InputPlan.click(at: p, button: .left, count: 1)),
                   [.move(p), .down(.left, p, clickState: 1), .up(.left, p, clickState: 1)])
    XCTAssertEqual(steps(InputPlan.click(at: p, button: .right, count: 2)),
                   [.move(p), .down(.right, p, clickState: 1), .up(.right, p, clickState: 1), .down(.right, p, clickState: 2), .up(.right, p, clickState: 2)])
    // A double click's two presses are closer together than any double-click interval macOS offers (the shortest is over 150 ms).
    let plan = InputPlan.click(at: p, button: .left, count: 2)
    let first = try XCTUnwrap(plan.firstIndex(of: .down(.left, p, clickState: 1)))
    let second = try XCTUnwrap(plan.firstIndex(of: .down(.left, p, clickState: 2)))
    let gap = plan[first..<second].reduce(0) { total, step in
      if case .pause(let ms) = step { return total + ms }
      return total
    }
    XCTAssertEqual(gap, InputPlan.pressMs + InputPlan.doubleGapMs)
    XCTAssertLessThan(gap, 150)
  }

  func testEveryEventIsTaggedAndWhatItSays() throws {
    let source = CGEventSource(stateID: .privateState)
    let p = CGPoint(x: 300, y: 200)
    let click = InputPlan.click(at: p, button: .left, count: 2).compactMap { InputEvents.event(for: $0, flags: [.maskCommand], source: source) }
    XCTAssertEqual(click.map(\.type), [.mouseMoved, .leftMouseDown, .leftMouseUp, .leftMouseDown, .leftMouseUp])
    XCTAssertEqual(click.dropFirst().map { $0.getIntegerValueField(.mouseEventClickState) }, [1, 1, 2, 2])
    XCTAssertEqual(click.dropFirst().map { $0.flags.contains(.maskCommand) }, [true, true, true, true])
    for event in click { XCTAssertEqual(event.location, p) }

    let middle = try XCTUnwrap(InputEvents.event(for: .down(.middle, p, clickState: 1), source: nil))
    XCTAssertEqual(middle.type, .otherMouseDown)
    XCTAssertEqual(middle.getIntegerValueField(.mouseEventButtonNumber), 2)
    XCTAssertEqual(try XCTUnwrap(InputEvents.event(for: .up(.right, p, clickState: 1), source: nil)).type, .rightMouseUp)

    let drag = InputPlan.drag(from: CGPoint(x: 10, y: 10), to: CGPoint(x: 210, y: 110)).compactMap { InputEvents.event(for: $0, source: source) }
    XCTAssertEqual(drag.first?.type, .mouseMoved)
    XCTAssertEqual(drag[1].type, .leftMouseDown)
    XCTAssertEqual(drag.last?.type, .leftMouseUp)
    XCTAssertEqual(drag.last?.location, CGPoint(x: 210, y: 110))
    XCTAssertTrue(drag.dropFirst(2).dropLast().allSatisfy { $0.type == .leftMouseDragged })

    // Down is positive dy (the wire), which CoreGraphics' wheel 1 calls negative; right is positive dx, wheel 2 negative.
    let scroll = InputPlan.scroll(at: p, dx: 2, dy: 7).compactMap { InputEvents.event(for: $0, source: source) }
    XCTAssertEqual(scroll.map(\.type), [.mouseMoved, .scrollWheel, .scrollWheel])
    XCTAssertEqual(scroll.dropFirst().map { $0.getIntegerValueField(.scrollWheelEventDeltaAxis1) }, [-5, -2])
    XCTAssertEqual(scroll.dropFirst().map { $0.getIntegerValueField(.scrollWheelEventDeltaAxis2) }, [-2, 0])
    XCTAssertEqual(scroll.dropFirst().map { $0.getIntegerValueField(.scrollWheelEventIsContinuous) }, [0, 0])   // lines, not pixels
    XCTAssertEqual(scroll.last?.location, p)

    // The tag, on every event of every kind: the owner's taps tell these apart by it.
    for event in click + drag + scroll + [middle] {
      XCTAssertEqual(event.getIntegerValueField(.eventSourceUserData), 0x4D55584343)
      XCTAssertFalse(ActivityRules.isOwnerEvent(sourceUserData: event.getIntegerValueField(.eventSourceUserData)))
    }
    XCTAssertEqual(InputEvents.tag, KeyRules.ownEventTag)
    XCTAssertNil(InputEvents.event(for: .pause(ms: 10), source: source))
  }

  func testTheModifierFlags() {
    XCTAssertEqual(InputEvents.flags([]), [])
    XCTAssertEqual(InputEvents.flags(["ctrl"]), .maskControl)
    XCTAssertNil(InputEvents.flags(["command"]))
    XCTAssertNil(InputEvents.flags(["CMD"]))
  }

  func testADragMovesThroughAFewEvenStepsAndEndsExactlyOnItsTarget() {
    let from = CGPoint(x: 10, y: 10), to = CGPoint(x: 250, y: 190)
    let path = InputPlan.dragPath(from: from, to: to)
    XCTAssertEqual(path.count, 13)   // 300 pt at ≤ 24 pt a step
    XCTAssertEqual(path.last, to)
    var previous = from
    for point in path {
      XCTAssertGreaterThan(point.x, previous.x)
      XCTAssertGreaterThan(point.y, previous.y)
      XCTAssertLessThanOrEqual(hypot(point.x - previous.x, point.y - previous.y), InputPlan.dragStepPoints + 0.001)
      previous = point
    }
    // A short drag still moves in a few steps, a long one in at most maxDragSteps; a drag to the same point still ends on it.
    XCTAssertEqual(InputPlan.dragPath(from: from, to: CGPoint(x: 12, y: 10)).count, InputPlan.minDragSteps)
    XCTAssertEqual(InputPlan.dragPath(from: from, to: CGPoint(x: 5000, y: 10)).count, InputPlan.maxDragSteps)
    XCTAssertEqual(InputPlan.dragPath(from: from, to: from), Array(repeating: from, count: InputPlan.minDragSteps))
    // The plan presses at `from`, drags through the path and releases at `to`.
    let plan = steps(InputPlan.drag(from: from, to: to))
    XCTAssertEqual(plan.first, .move(from))
    XCTAssertEqual(plan[1], .down(.left, from, clickState: 1))
    XCTAssertEqual(Array(plan[2..<(plan.count - 1)]), path.map { .dragged(.left, $0) })
    XCTAssertEqual(plan.last, .up(.left, to, clickState: 1))
    XCTAssertEqual(InputPlan.points(plan).last, to)
  }

  func testAScrollIsSplitIntoSmallSteps() {
    let p = CGPoint(x: 1, y: 1)
    XCTAssertEqual(steps(InputPlan.scroll(at: p, dx: 0, dy: -12)), [.move(p), .scroll(p, dx: 0, dy: -5), .scroll(p, dx: 0, dy: -5), .scroll(p, dx: 0, dy: -2)])
    XCTAssertEqual(steps(InputPlan.scroll(at: p, dx: 3, dy: 0)), [.move(p), .scroll(p, dx: 3, dy: 0)])
  }

  // MARK: the owner's activity

  func testTheOwnerTapIgnoresTheHelpersOwnEvents() {
    XCTAssertFalse(ActivityRules.isOwnerEvent(sourceUserData: 0x4D55584343))
    XCTAssertTrue(ActivityRules.isOwnerEvent(sourceUserData: 0))   // the owner's hardware
    XCTAssertTrue(ActivityRules.isOwnerEvent(sourceUserData: 42))  // another program's: counted as the owner, failing safe (Claude waits)
  }

  func testTheOwnerTapAsksForTheMouseOnly() {
    let mask = ActivityRules.mouseEventMask
    for type in ActivityRules.keyboardEventTypes { XCTAssertEqual(mask & (UInt64(1) << UInt64(type)), 0, "type \(type)") }
    for type: CGEventType in [.keyDown, .keyUp, .flagsChanged] { XCTAssertEqual(mask & (UInt64(1) << UInt64(type.rawValue)), 0) }
    for type: CGEventType in [.mouseMoved, .leftMouseDown, .leftMouseUp, .rightMouseDown, .leftMouseDragged, .scrollWheel, .otherMouseDown] {
      XCTAssertNotEqual(mask & (UInt64(1) << UInt64(type.rawValue)), 0, "\(type.rawValue)")
    }
    XCTAssertEqual(mask.nonzeroBitCount, ActivityRules.mouseEventTypes.count)
  }

  func testTheOwnerIsActiveUntilTwoQuietSeconds() {
    XCTAssertTrue(ActivityRules.isActive(mouseIdleMs: 1_999, keyIdleMs: 60_000))
    XCTAssertTrue(ActivityRules.isActive(mouseIdleMs: 60_000, keyIdleMs: 10))
    XCTAssertFalse(ActivityRules.isActive(mouseIdleMs: 2_000, keyIdleMs: 2_000))
    // Emitted with the first reading and on each change only.
    XCTAssertTrue(ActivityRules.shouldEmit(previous: nil, now: false))
    XCTAssertTrue(ActivityRules.shouldEmit(previous: false, now: true))
    XCTAssertFalse(ActivityRules.shouldEmit(previous: true, now: true))
  }

  func testTheOwnersMouseIdleTime() {
    // No tap: the HID state's.
    XCTAssertEqual(ActivityRules.mouseIdleMs(tapStartedAt: nil, hidIdleAtStartMs: 0, lastOwnerEventAt: nil, now: 100, hidIdleMs: 750), 750)
    // With the tap: since the owner's last event, whatever the HID state says (the helper's own clicks reset it).
    XCTAssertEqual(ActivityRules.mouseIdleMs(tapStartedAt: 90, hidIdleAtStartMs: 0, lastOwnerEventAt: 97, now: 100, hidIdleMs: 5), 3_000)
    // Before the tap saw one: the HID state's when it started, plus the time since — an owner idle for a minute when the tap started,
    // the helper clicking once a second later, is still idle (the review's finding 22: the HID state now read that click as theirs).
    XCTAssertEqual(ActivityRules.mouseIdleMs(tapStartedAt: 99, hidIdleAtStartMs: 60_000, lastOwnerEventAt: nil, now: 100, hidIdleMs: 5), 61_000)
    XCTAssertFalse(ActivityRules.isActive(mouseIdleMs: ActivityRules.mouseIdleMs(tapStartedAt: 99.95, hidIdleAtStartMs: 60_000,
                                                                                  lastOwnerEventAt: nil, now: 100, hidIdleMs: 20),
                                          keyIdleMs: 60_000))
    // An event of theirs from before the tap still counts: half a second before it started, and 1 s since, is 1.5 s — active.
    XCTAssertEqual(ActivityRules.mouseIdleMs(tapStartedAt: 99, hidIdleAtStartMs: 500, lastOwnerEventAt: nil, now: 100, hidIdleMs: 1_500), 1_500)
    XCTAssertTrue(ActivityRules.isActive(mouseIdleMs: 1_500, keyIdleMs: 60_000))
    XCTAssertEqual(ActivityRules.mouseIdleMs(tapStartedAt: 99, hidIdleAtStartMs: 29_000, lastOwnerEventAt: nil, now: 100, hidIdleMs: 30_000), 30_000)
  }

  /// A watch asked for again while the tap runs keeps it (main asks whenever the apps it watches change): a new tap would read the
  /// helper's own clicks of the last 2 s as the owner's (the review's finding 22). A peer that may not have the tap gets none.
  func testAWatchAskedAgainKeepsTheTap() {
    XCTAssertTrue(ActivityRules.keepsTap(running: true, useTap: true))
    XCTAssertFalse(ActivityRules.keepsTap(running: true, useTap: false))
    XCTAssertFalse(ActivityRules.keepsTap(running: false, useTap: true))
  }

  // MARK: the hit test (fixture window lists, front to back)

  let display = DisplayFrame(id: 1, frame: CGRect(x: 0, y: 0, width: 1512, height: 982))
  let second = DisplayFrame(id: 2, frame: CGRect(x: 1512, y: 0, width: 1920, height: 1080))
  let preview = WindowEntry(id: 201, pid: 4102, layer: 0, frame: CGRect(x: 120, y: 90, width: 900, height: 640))
  let notes = WindowEntry(id: 202, pid: 4103, layer: 0, frame: CGRect(x: 700, y: 200, width: 600, height: 500))
  let muxcode = WindowEntry(id: 300, pid: 900, layer: 0, frame: CGRect(x: 0, y: 0, width: 400, height: 300))
  let overlay = WindowEntry(id: 301, pid: 900, layer: 1000, frame: CGRect(x: 0, y: 0, width: 1512, height: 982))
  /// The pointer: the Window Server's (pid 150 here) window at the cursor level, 28 x 40 pt, where the pointer is (TF 5.17 C-a).
  let cursor = WindowEntry(id: 5, pid: 150, layer: Targeting.cursorLayer, frame: CGRect(x: 290, y: 190, width: 28, height: 40))
  var context: TargetContext {
    TargetContext(peerPid: 900, selfPid: 901, overlays: [301], stopBar: CGRect(x: 1384, y: 924, width: 112, height: 32), displays: [display, second],
                  windowServerPid: 150)
  }
  let previewExpect = ExpectedTarget(pid: 4102, bundleId: "com.apple.Preview",
                                     windows: [ExpectedWindow(id: 201, frame: CGRect(x: 120, y: 90, width: 900, height: 640))])
  let previewOwner = OwnerInfo(bundleId: "com.apple.Preview", never: nil)
  let notesOwner = OwnerInfo(bundleId: "com.apple.Notes", never: nil)

  func refusal(_ point: CGPoint, _ windows: [WindowEntry], owner: (WindowEntry) -> OwnerInfo?, expect: ExpectedTarget? = nil,
               front: UInt32? = nil) -> HelperFailure? {
    let hit = Targeting.hit(point, windows: windows, context: context)
    return Targeting.refusal(at: point, hit: hit, owner: hit.window.flatMap(owner), expect: expect ?? previewExpect, context: context, front: front)
  }

  /// Two windows the shot showed, one in front of the other at the point; the one behind is raised since (by Claude's own click, or the
  /// owner's): same frames, same app, but at that point Claude saw the other one. `stale`, before a single event exists.
  func testAWindowRaisedOverTheOneTheShotShowedInFrontIsStale() {
    let report = WindowEntry(id: 210, pid: 4102, layer: 0, frame: CGRect(x: 400, y: 150, width: 700, height: 500))
    let expect = ExpectedTarget(pid: 4102, bundleId: "com.apple.Preview",
                                windows: [preview, report].map { ExpectedWindow(id: $0.id, frame: $0.frame) })
    let point = CGPoint(x: 500, y: 300)   // inside both
    // As the shot showed it (Preview's 201 in front): the click goes.
    XCTAssertNil(refusal(point, [preview, report], owner: owners, expect: expect, front: 201))
    // 210 raised over it: refused, though both are the shot's windows where it saw them.
    let raised = refusal(point, [report, preview], owner: owners, expect: expect, front: 201)
    XCTAssertEqual(raised?.code, .stale)
    XCTAssertEqual(raised?.message, "At (500, 300) another window is in front of the one Claude's screenshot showed there.")
    // Without `front` (an older main) only membership and frames are checked, as before.
    XCTAssertNil(refusal(point, [report, preview], owner: owners, expect: expect))
  }

  func owners(_ w: WindowEntry) -> OwnerInfo? {
    switch w.pid {
    case 4102: return previewOwner
    case 4103: return notesOwner
    case 900: return OwnerInfo(bundleId: "com.github.Electron", never: nil)   // the dev Electron: MuxCode by pid
    case 777: return OwnerInfo(bundleId: "com.1password.1password", never: "passwords")
    case 778: return OwnerInfo(bundleId: "app.muxcode", never: "muxcode")
    default: return OwnerInfo(bundleId: nil, never: nil)
    }
  }

  func testTheExpectedAppsWindowAsTheShotShowedItTakesTheClick() {
    let windows = [cursor, overlay, notes, preview]
    let hit = Targeting.hit(CGPoint(x: 300, y: 200), windows: windows, context: context)
    XCTAssertEqual(hit.kind, .window)
    XCTAssertEqual(hit.window, preview)       // the pointer's own window and the click-through overlay are skipped
    XCTAssertEqual(hit.displayId, 1)
    XCTAssertNil(refusal(CGPoint(x: 300, y: 200), windows, owner: owners))
    // Without the shot's windows only the owner is checked.
    XCTAssertNil(refusal(CGPoint(x: 300, y: 200), windows, owner: owners, expect: ExpectedTarget(pid: 4102, bundleId: "COM.APPLE.PREVIEW")))
  }

  /// The review's finding 4: main names only MuxCode's own windows as overlays. A window of another process it names — a never-listed
  /// app's lying over the target, or the target's own — counts like any other: skipping it would let a compromised main click through
  /// to the never-listed window (the helper's own rails hold even then: plan §10).
  func testAnOverlayIsSkippedOnlyWhileMuxCodeOwnsIt() {
    let vault = WindowEntry(id: 400, pid: 777, layer: 3, frame: CGRect(x: 200, y: 150, width: 300, height: 300))
    let point = CGPoint(x: 300, y: 200)
    let named = TargetContext(peerPid: 900, selfPid: 901, overlays: [301, 400, 201], stopBar: nil, displays: [display], windowServerPid: 150)
    let hit = Targeting.hit(point, windows: [overlay, vault, preview], context: named)
    XCTAssertEqual(hit.window, vault)   // MuxCode's overlay 301 is skipped; the password manager's 400 is not
    XCTAssertEqual(Targeting.refusal(at: point, hit: hit, owner: owners(vault), expect: previewExpect, context: named)?.code, .covered)
    XCTAssertFalse(Targeting.isOverlay(vault, context: named))
    XCTAssertTrue(Targeting.isOverlay(overlay, context: named))
    // The target's own window named as one is still the target's window, checked as such.
    XCTAssertEqual(Targeting.hit(point, windows: [overlay, preview], context: named).window, preview)
    XCTAssertNil(Targeting.refusal(at: point, hit: Targeting.hit(point, windows: [overlay, preview], context: named), owner: previewOwner,
                                   expect: previewExpect, context: named))
  }

  /// The review's finding 18: only the Window Server's pointer-sized window at the cursor level is the pointer. Another app's window at
  /// that level, a cursor-level window bigger than any pointer, or any cursor-level window while the helper can't tell which process is
  /// the Window Server covers the point.
  func testOnlyTheWindowServersPointerIsSkipped() {
    let point = CGPoint(x: 300, y: 200)
    XCTAssertEqual(Targeting.hit(point, windows: [cursor, preview], context: context).window, preview)
    let annotate = WindowEntry(id: 6, pid: 5555, layer: Targeting.cursorLayer, frame: CGRect(x: 0, y: 0, width: 1512, height: 982))
    let covered = refusal(point, [annotate, preview], owner: { $0.pid == 5555 ? OwnerInfo(bundleId: "com.example.annotate", never: nil) : self.owners($0) })
    XCTAssertEqual(covered?.code, .covered)
    XCTAssertEqual(covered?.message, "com.example.annotate is on top at (300, 200), not com.apple.Preview.")
    let huge = WindowEntry(id: 7, pid: 150, layer: Targeting.cursorLayer, frame: CGRect(x: 0, y: 0, width: 400, height: 300))
    XCTAssertEqual(Targeting.hit(point, windows: [huge, preview], context: context).window, huge)
    let atTheLimit = WindowEntry(id: 8, pid: 150, layer: Targeting.cursorLayer, frame: CGRect(x: 250, y: 150, width: 256, height: 256))
    XCTAssertEqual(Targeting.hit(point, windows: [atTheLimit, preview], context: context).window, preview)
    let unknown = TargetContext(peerPid: 900, selfPid: 901, overlays: [], stopBar: nil, displays: [display], windowServerPid: nil)
    XCTAssertEqual(Targeting.hit(point, windows: [cursor, preview], context: unknown).window, cursor)
    // The Window Server, by what the kernel says: its executable in the system's /System/Library, run as _windowserver.
    let server = "/System/Library/PrivateFrameworks/SkyLight.framework/Versions/A/Resources/WindowServer"
    XCTAssertTrue(Targeting.isWindowServerProcess(path: server, uid: 88, windowServerUid: 88))
    XCTAssertTrue(Targeting.isWindowServerProcess(path: server, uid: nil, windowServerUid: nil))
    XCTAssertFalse(Targeting.isWindowServerProcess(path: server, uid: 501, windowServerUid: 88))
    XCTAssertFalse(Targeting.isWindowServerProcess(path: server, uid: nil, windowServerUid: 88))
    XCTAssertFalse(Targeting.isWindowServerProcess(path: "/Applications/Annotate.app/Contents/MacOS/WindowServer", uid: 88, windowServerUid: 88))
    XCTAssertFalse(Targeting.isWindowServerProcess(path: "/System/Library/../../Users/alex/WindowServer", uid: 88, windowServerUid: 88))
    XCTAssertFalse(Targeting.isWindowServerProcess(path: "/System/Library/CoreServices/Dock.app/Contents/MacOS/Dock", uid: 88, windowServerUid: 88))
    XCTAssertFalse(Targeting.isWindowServerProcess(path: nil, uid: 88, windowServerUid: 88))
  }

  func testCovered() {
    // Notes over Preview at (800, 300).
    let covered = refusal(CGPoint(x: 800, y: 300), [notes, preview], owner: owners)
    XCTAssertEqual(covered?.code, .covered)
    XCTAssertEqual(covered?.message, "com.apple.Notes is on top at (800, 300), not com.apple.Preview.")
    // A notification, an invisible window of another process: they cover the point (failing closed). The menu bar strip is refused
    // as itself (`menu_bar`, MenuRulesTests: the owner's decision of 2026-09-28 sends Claude to the menu method instead).
    let banner = WindowEntry(id: 9, pid: 150, layer: 23, frame: CGRect(x: 1100, y: 40, width: 360, height: 80))
    XCTAssertEqual(refusal(CGPoint(x: 1200, y: 60), [banner, WindowEntry(id: 201, pid: 4102, layer: 0, frame: CGRect(x: 0, y: 0, width: 1512, height: 900))],
                           owner: owners, expect: ExpectedTarget(pid: 4102, bundleId: "com.apple.Preview"))?.code, .covered)
    // A window of a never-listed app on top is "covered" (and the hit names its reason for main).
    let vault = WindowEntry(id: 400, pid: 777, layer: 3, frame: CGRect(x: 200, y: 150, width: 300, height: 300))
    XCTAssertEqual(refusal(CGPoint(x: 300, y: 200), [vault, preview], owner: owners)?.code, .covered)
    let json = Targeting.json(Targeting.hit(CGPoint(x: 300, y: 200), windows: [vault, preview], context: context),
                              owner: owners(vault), name: "1Password", context: context)
    XCTAssertEqual(json["never"] as? String, "passwords")
    XCTAssertEqual((json["window"] as? [String: Any])?["bundleId"] as? String, "com.1password.1password")
    // The right pid under another bundle id (a reused pid) is not the expected app either.
    XCTAssertEqual(refusal(CGPoint(x: 300, y: 200), [preview], owner: { _ in self.notesOwner })?.code, .covered)
  }

  func testMuxCodesOwnWindowsAreNeverTargets() {
    // By pid (the peer; the dev Electron's bundle id says nothing), by the helper's own pid, and by bundle id.
    XCTAssertEqual(refusal(CGPoint(x: 100, y: 100), [muxcode, preview], owner: owners)?.code, .muxcode)
    let helper = WindowEntry(id: 302, pid: 901, layer: 0, frame: CGRect(x: 0, y: 0, width: 400, height: 300))
    XCTAssertEqual(refusal(CGPoint(x: 100, y: 100), [helper, preview], owner: owners)?.code, .muxcode)
    let packaged = WindowEntry(id: 303, pid: 778, layer: 0, frame: CGRect(x: 0, y: 0, width: 400, height: 300))
    XCTAssertEqual(refusal(CGPoint(x: 100, y: 100), [packaged, preview], owner: owners)?.code, .muxcode)
    // And MuxCode is never the expected app.
    XCTAssertEqual(Targeting.refusal(expect: ExpectedTarget(pid: 900, bundleId: "com.github.Electron"), context: context, never: nil)?.code, .muxcode)
    XCTAssertEqual(Targeting.refusal(expect: ExpectedTarget(pid: 901, bundleId: "x"), context: context, never: nil)?.code, .muxcode)
    XCTAssertEqual(Targeting.refusal(expect: ExpectedTarget(pid: 55, bundleId: "app.muxcode"), context: context, never: "muxcode")?.code, .muxcode)
    XCTAssertEqual(Targeting.refusal(expect: ExpectedTarget(pid: 777, bundleId: "com.1password.1password"), context: context, never: "passwords")?.code,
                   .neverApp)
    XCTAssertNil(Targeting.refusal(expect: previewExpect, context: context, never: nil))
    XCTAssertEqual(Targeting.json(Targeting.hit(CGPoint(x: 100, y: 100), windows: [muxcode], context: context), owner: owners(muxcode),
                                  name: "Electron", context: context)["muxcode"] as? Bool, true)
  }

  func testTheStopPillAndAMarginAroundIt() {
    let windows = [WindowEntry(id: 201, pid: 4102, layer: 0, frame: CGRect(x: 0, y: 0, width: 1512, height: 982))]
    let expect = ExpectedTarget(pid: 4102, bundleId: "com.apple.Preview")
    XCTAssertEqual(refusal(CGPoint(x: 1440, y: 940), windows, owner: owners, expect: expect)?.code, .stopBar)
    XCTAssertEqual(refusal(CGPoint(x: 1381, y: 921), windows, owner: owners, expect: expect)?.code, .stopBar)   // within 4 pt
    XCTAssertNil(refusal(CGPoint(x: 1378, y: 918), windows, owner: owners, expect: expect))
    // Without a pill (no overlay showing) there is nothing to avoid.
    let noPill = TargetContext(peerPid: 900, selfPid: 901, overlays: [], stopBar: nil, displays: [display])
    XCTAssertEqual(Targeting.hit(CGPoint(x: 1440, y: 940), windows: windows, context: noPill).kind, .window)
  }

  func testOffEveryDisplay() {
    XCTAssertEqual(refusal(CGPoint(x: -5, y: 100), [preview], owner: owners)?.code, .offDisplay)
    XCTAssertEqual(refusal(CGPoint(x: 1600, y: 1200), [preview], owner: owners)?.code, .offDisplay)   // below the second display
    XCTAssertEqual(refusal(CGPoint(x: -30_000, y: -30_000), [preview], owner: owners)?.code, .offDisplay)
    // On the second display it is a display, and there only the desktop.
    let hit = Targeting.hit(CGPoint(x: 1600, y: 100), windows: [preview], context: context)
    XCTAssertEqual(hit.kind, .none)
    XCTAssertEqual(hit.displayId, 2)
    XCTAssertEqual(refusal(CGPoint(x: 1600, y: 100), [preview], owner: owners)?.code, .noWindow)
  }

  /// The re-review: every action begins with a move to its point, and a pointer at a display's corner sets off the owner's hot corner
  /// (Quick Note, Mission Control, the screen saver, the lock screen) before the press is looked at again — so a point within
  /// `cornerMargin` of any display's corner is refused before anything is posted, whatever window reaches it (a full-screen one here).
  func testADisplaysCornersAreRefused() {
    let full = WindowEntry(id: 201, pid: 4102, layer: 0, frame: CGRect(x: 0, y: 0, width: 1512, height: 982))
    let wide = WindowEntry(id: 220, pid: 4102, layer: 0, frame: CGRect(x: 1512, y: 0, width: 1920, height: 1080))
    let expect = ExpectedTarget(pid: 4102, bundleId: "com.apple.Preview")
    XCTAssertEqual(Targeting.cornerMargin, 8)
    for point in [CGPoint(x: 0, y: 0), CGPoint(x: 7.5, y: 7.9), CGPoint(x: 1511.5, y: 0), CGPoint(x: 1505, y: 981),
                  CGPoint(x: 0, y: 981.9), CGPoint(x: 3, y: 976)] {
      let hit = Targeting.hit(point, windows: [full], context: context)
      XCTAssertEqual(hit.kind, .corner, "\(point)")
      XCTAssertEqual(hit.displayId, 1)
      XCTAssertEqual(refusal(point, [full], owner: owners, expect: expect)?.code, .corner, "\(point)")
    }
    // The second display's corners too, the one it shares an edge with the first's included.
    for point in [CGPoint(x: 1512, y: 0), CGPoint(x: 3431, y: 1079), CGPoint(x: 1515, y: 1075)] {
      XCTAssertEqual(refusal(point, [wide], owner: owners, expect: expect)?.code, .corner, "\(point)")
    }
    // Along an edge but out of the corner: the edge's own rule (below); a little further in: the window.
    for point in [CGPoint(x: 8, y: 0), CGPoint(x: 0, y: 8), CGPoint(x: 756, y: 0)] {
      XCTAssertEqual(Targeting.hit(point, windows: [full], context: context).kind, .edge, "\(point)")
    }
    for point in [CGPoint(x: 8, y: 2), CGPoint(x: 2, y: 8), CGPoint(x: 1503.9, y: 973.9), CGPoint(x: 20, y: 20)] {
      XCTAssertEqual(Targeting.hit(point, windows: [full], context: context).kind, .window, "\(point)")
      XCTAssertNil(refusal(point, [full], owner: owners, expect: expect), "\(point)")
    }
    XCTAssertEqual(Targeting.json(Targeting.hit(.zero, windows: [full], context: context), owner: nil, name: nil, context: context)["kind"] as? String, "corner")
    XCTAssertEqual(HelperErrorCode.corner.rawValue, "corner")
  }

  /// The re-check's review: the Dock — auto-hidden, or over a full-screen space — comes up when the pointer reaches the edge it
  /// sits on, and a full-screen space's menu bar at the top. A drag whose start was in the last point row of a zoomed window pressed there
  /// before the Dock came, and when it was taken back or stopped the pointer went back to that edge, the Dock came up over the start, and
  /// the release there — after the half-second wait over a covered start — dropped the file on a Dock tile (opened with that app) or
  /// the Trash. So a point within `edgeMargin` of a display's outer edge is refused before anything moves, as a corner is; an edge
  /// another display continues past is no edge (the pointer goes on to that display), and a drag's way is held to the same.
  func testADisplaysOuterEdgesAreRefused() throws {
    let full = WindowEntry(id: 201, pid: 4102, layer: 0, frame: CGRect(x: 0, y: 0, width: 1512, height: 982))
    let wide = WindowEntry(id: 220, pid: 4102, layer: 0, frame: CGRect(x: 1512, y: 0, width: 1920, height: 1080))
    let expect = ExpectedTarget(pid: 4102, bundleId: "com.apple.Preview")
    XCTAssertEqual(Targeting.edgeMargin, 2)
    // Display 1's bottom, top and left edges; display 2's right, top and bottom (and its bottom where display 1 ends above it).
    for (point, windows) in [(CGPoint(x: 756, y: 981.5), [full]), (CGPoint(x: 756, y: 980.1), [full]), (CGPoint(x: 400, y: 0.5), [full]),
                             (CGPoint(x: 1.9, y: 500), [full]), (CGPoint(x: 3431, y: 500), [wide]), (CGPoint(x: 2000, y: 1079), [wide]),
                             (CGPoint(x: 2000, y: 1), [wide])] {
      let hit = Targeting.hit(point, windows: windows, context: context)
      XCTAssertEqual(hit.kind, .edge, "\(point)")
      XCTAssertEqual(refusal(point, windows, owner: owners, expect: expect)?.code, .edge, "\(point)")
    }
    // Where the two displays meet, the pointer goes on to the other one: no edge there, either side.
    for (point, windows) in [(CGPoint(x: 1511, y: 500), [full]), (CGPoint(x: 1512.5, y: 500), [wide])] {
      XCTAssertEqual(Targeting.hit(point, windows: windows, context: context).kind, .window, "\(point)")
    }
    // Two points in, it is the window's.
    for point in [CGPoint(x: 756, y: 980), CGPoint(x: 2, y: 500), CGPoint(x: 400, y: 2)] {
      XCTAssertNil(refusal(point, [full], owner: owners, expect: expect), "\(point)")
    }
    XCTAssertEqual(Targeting.json(Targeting.hit(CGPoint(x: 756, y: 981), windows: [full], context: context), owner: nil, name: nil,
                                  context: context)["kind"] as? String, "edge")
    XCTAssertEqual(HelperErrorCode.edge.rawValue, "edge")
    // A drag along display 1's bottom, its ends two points in: the way stays two points in.
    let along = [CGPoint(x: 100, y: 980), CGPoint(x: 700, y: 980)]
    XCTAssertNil(Targeting.pathRefusal(InputPlan.pointerPath(InputPlan.drag(from: along[0], to: along[1]), points: along), context: context))
    // Down to a display below display 1's right-hand part: the way runs along display 1's bottom edge within a point or two where
    // nothing lies below it (x < 500) — no corner there, and on a display all the way — before it crosses where the two meet.
    let below = DisplayFrame(id: 4, frame: CGRect(x: 500, y: 982, width: 1920, height: 1080))
    let stacked = TargetContext(peerPid: 900, selfPid: 901, overlays: [], stopBar: nil, displays: [display, below])
    let across = [CGPoint(x: 100, y: 979), CGPoint(x: 1200, y: 983)]
    let lower = WindowEntry(id: 221, pid: 4102, layer: 0, frame: below.frame)
    XCTAssertEqual(Targeting.hit(across[0], windows: [full], context: stacked).kind, .window)
    XCTAssertEqual(Targeting.hit(across[1], windows: [lower], context: stacked).kind, .window)   // display 1 continues above it
    let way = InputPlan.pointerPath(InputPlan.drag(from: across[0], to: across[1]), points: across)
    XCTAssertTrue(way.allSatisfy { point in stacked.displays.contains { $0.frame.contains(point) } }, "on a display all the way")
    XCTAssertFalse(way.contains { point in stacked.displays.contains { $0.frame.contains(point) && Targeting.isCorner(point, of: $0.frame) } })
    let (failure, hit) = try XCTUnwrap(Targeting.pathRefusal(way, context: stacked))
    XCTAssertEqual(failure.code, .edge)
    XCTAssertTrue(failure.message.hasPrefix("The drag's path passes ("), failure.message)
    XCTAssertEqual(hit, Hit(kind: .edge, displayId: 1, window: nil))
    // Across where the two displays meet, level: the way crosses no outer edge.
    let level = [CGPoint(x: 1400, y: 500), CGPoint(x: 1700, y: 500)]
    XCTAssertNil(Targeting.pathRefusal(InputPlan.pointerPath(InputPlan.drag(from: level[0], to: level[1]), points: level), context: context))
  }

  /// The re-review: a drag's straight line can cut through a display's corner though neither end is in one — the pointer is posted at
  /// every point on the way, and a take-back comes back along the same line —, so every point the pointer will be put on is looked at
  /// before anything is posted (Input.swift step 3a), and a line that leaves every display between two of them is refused too.
  func testADragWhoseWayCutsACornerIsRefusedBeforeAnythingIsPosted() throws {
    let full = WindowEntry(id: 201, pid: 4102, layer: 0, frame: CGRect(x: 0, y: 0, width: 1512, height: 982))
    let from = CGPoint(x: 10, y: 980), to = CGPoint(x: 3, y: 970)   // two points or more off every edge (the re-check's review)
    XCTAssertEqual(Targeting.hit(from, windows: [full], context: context).kind, .window)
    XCTAssertEqual(Targeting.hit(to, windows: [full], context: context).kind, .window)
    let steps = InputPlan.drag(from: from, to: to)
    let path = InputPlan.pointerPath(steps, points: [from, to])
    let (failure, hit) = try XCTUnwrap(Targeting.pathRefusal(path, context: context))
    XCTAssertEqual(failure.code, .corner)
    XCTAssertTrue(failure.message.hasPrefix("The drag's path passes ("), failure.message)
    XCTAssertEqual(hit, Hit(kind: .corner, displayId: 1, window: nil))
    // What the path is: every point the steps post, then the take-back's way from the drop point to the start (the same line).
    XCTAssertEqual(path, InputPlan.points(steps) + InputPlan.dragPath(from: to, to: from))
    XCTAssertEqual(path.first, from)
    XCTAssertEqual(path.last, from)
    // A drag clear of the corners, a click and a scroll go: a click's and a scroll's path is their own point.
    let a = CGPoint(x: 200, y: 200), b = CGPoint(x: 700, y: 500)
    XCTAssertNil(Targeting.pathRefusal(InputPlan.pointerPath(InputPlan.drag(from: a, to: b), points: [a, b]), context: context))
    XCTAssertEqual(Set(InputPlan.pointerPath(InputPlan.click(at: a, button: .left, count: 2), points: [a]).map { "\($0)" }), ["\(a)"])
    XCTAssertEqual(Set(InputPlan.pointerPath(InputPlan.scroll(at: a, dx: 0, dy: 12), points: [a]).map { "\($0)" }), ["\(a)"])
    // Along the bottom edge, a few points in from the corner: clear.
    let edge = [CGPoint(x: 9, y: 980), CGPoint(x: 60, y: 980)]
    XCTAssertNil(Targeting.pathRefusal(InputPlan.pointerPath(InputPlan.drag(from: edge[0], to: edge[1]), points: edge), context: context))
    // Two displays touching only at a corner: a line from one to the other passes the gap between them, on no display.
    let diagonal = TargetContext(peerPid: 900, selfPid: 901, overlays: [], stopBar: nil,
                                 displays: [display, DisplayFrame(id: 3, frame: CGRect(x: 1512, y: 1000, width: 1000, height: 800))])
    let across = [CGPoint(x: 1400, y: 900), CGPoint(x: 1600, y: 1100)]
    let (gap, gapHit) = try XCTUnwrap(Targeting.pathRefusal(InputPlan.pointerPath(InputPlan.drag(from: across[0], to: across[1]), points: across),
                                                            context: diagonal))
    XCTAssertEqual(gap.code, .offDisplay)
    XCTAssertEqual(gapHit.kind, .offDisplay)
  }

  func testAnotherSpaceIsNotOnScreen() {
    // CGWindowList lists on-screen windows only; one marked off screen (another Space, minimised) never takes a click.
    let elsewhere = WindowEntry(id: 201, pid: 4102, layer: 0, frame: CGRect(x: 120, y: 90, width: 900, height: 640), onScreen: false)
    XCTAssertEqual(refusal(CGPoint(x: 300, y: 200), [elsewhere], owner: owners)?.code, .noWindow)
    XCTAssertEqual(refusal(CGPoint(x: 300, y: 200), [elsewhere, notes], owner: owners)?.code, .noWindow)
  }

  func testStale() {
    // Preview moved 10 pt since the shot.
    let moved = WindowEntry(id: 201, pid: 4102, layer: 0, frame: CGRect(x: 130, y: 90, width: 900, height: 640))
    XCTAssertEqual(refusal(CGPoint(x: 300, y: 200), [moved], owner: owners)?.code, .stale)
    // Rounding is not moving.
    let rounded = WindowEntry(id: 201, pid: 4102, layer: 0, frame: CGRect(x: 120.4, y: 90, width: 900, height: 640))
    XCTAssertNil(refusal(CGPoint(x: 300, y: 200), [rounded], owner: owners))
    // A window of Preview the shot didn't show (a sheet, a new document) is on top.
    let sheet = WindowEntry(id: 250, pid: 4102, layer: 0, frame: CGRect(x: 200, y: 150, width: 300, height: 200))
    XCTAssertEqual(refusal(CGPoint(x: 300, y: 200), [sheet, preview], owner: owners)?.code, .stale)
  }

  /// The live refusal of 2026-09-29 (TF 5.17) said nothing of which window made the shot stale: each `stale` now says what changed at
  /// the point (`e.data.change`), which main names with the app of `e.data.hit` — never a title.
  func testAStaleRefusalSaysWhatChangedThere() {
    let point = CGPoint(x: 300, y: 200)
    let judge = { (windows: [WindowEntry], expect: ExpectedTarget, front: UInt32?) in
      let hit = Targeting.hit(point, windows: windows, context: self.context)
      return Targeting.judge(at: point, hit: hit, owner: hit.window.flatMap(self.owners), expect: expect, context: self.context, front: front)
    }
    let moved = WindowEntry(id: 201, pid: 4102, layer: 0, frame: CGRect(x: 130, y: 95, width: 900, height: 640))
    XCTAssertEqual(judge([moved], previewExpect, nil)?.change, .moved)
    let resized = WindowEntry(id: 201, pid: 4102, layer: 0, frame: CGRect(x: 120, y: 90, width: 700, height: 640))
    XCTAssertEqual(judge([resized], previewExpect, nil)?.change, .resized)
    let movedAndResized = WindowEntry(id: 201, pid: 4102, layer: 0, frame: CGRect(x: 140, y: 90, width: 700, height: 600))
    XCTAssertEqual(judge([movedAndResized], previewExpect, nil)?.change, .resized)
    // A completion list or a pop-up of Preview's over the point, which the shot didn't show.
    let popUp = WindowEntry(id: 250, pid: 4102, layer: 101, frame: CGRect(x: 280, y: 190, width: 180, height: 120))
    XCTAssertEqual(judge([popUp, preview], previewExpect, nil)?.change, .appeared)
    // Another of the shot's windows raised over the one it showed in front there.
    let report = WindowEntry(id: 210, pid: 4102, layer: 0, frame: CGRect(x: 200, y: 150, width: 700, height: 500))
    let both = ExpectedTarget(pid: 4102, bundleId: "com.apple.Preview", windows: [preview, report].map { ExpectedWindow(id: $0.id, frame: $0.frame) })
    XCTAssertEqual(judge([report, preview], both, 201)?.change, .raised)
    // Every other refusal says none, and `refusal(at:)` is the same verdict.
    let other = WindowEntry(id: 202, pid: 4103, layer: 0, frame: CGRect(x: 250, y: 150, width: 600, height: 500))
    XCTAssertEqual(judge([other, preview], previewExpect, nil)?.failure.code, .covered)
    XCTAssertNil(judge([other, preview], previewExpect, nil)?.change)
    XCTAssertNil(judge([preview], previewExpect, 201))
    for windows in [[moved], [resized], [popUp, preview], [other, preview]] {
      let hit = Targeting.hit(point, windows: windows, context: context)
      XCTAssertEqual(Targeting.refusal(at: point, hit: hit, owner: hit.window.flatMap(owners), expect: previewExpect, context: context),
                     judge(windows, previewExpect, nil)?.failure)
    }
  }

  func testTheOwnersPress() {
    XCTAssertNil(Targeting.ownerRefusal(buttonsDown: [false, false, false]))
    XCTAssertEqual(Targeting.ownerRefusal(buttonsDown: [true, false, false])?.code, .ownerActive)
    XCTAssertEqual(Targeting.ownerRefusal(buttonsDown: [false, false, true])?.code, .ownerActive)
  }

  /// The review's finding 20: right before the first event the owner's rail is read again — a mouse or keyboard event of theirs in the
  /// last 2 s (the reading main's hold takes) since main last looked, and nothing is sent. Two quiet seconds on both, and it goes.
  func testTheOwnerStartingToUseTheMacJustBeforeTheFirstEvent() {
    XCTAssertNil(Targeting.ownerActivityRefusal(mouseIdleMs: 2_000, keyIdleMs: 60_000))
    XCTAssertNil(Targeting.ownerActivityRefusal(mouseIdleMs: 86_400_000, keyIdleMs: 2_000))
    let moved = Targeting.ownerActivityRefusal(mouseIdleMs: 40, keyIdleMs: 60_000)
    XCTAssertEqual(moved?.code, .ownerActive)
    XCTAssertEqual(moved?.message, "The user is using the Mac: a mouse or keyboard event of theirs in the last 2 s.")
    XCTAssertEqual(Targeting.ownerActivityRefusal(mouseIdleMs: 60_000, keyIdleMs: 1_999)?.code, .ownerActive)
    // The same line as main's hold (ActivityRules.idleAfterMs) — a click main let go is not refused unless the owner moved since.
    XCTAssertEqual(ActivityRules.idleAfterMs, 2_000)
    XCTAssertEqual([Targeting.ownerPressing, Targeting.ownerUsing], ["pressing", "active"])
  }

  // MARK: the label

  func testTheLabel() {
    XCTAssertEqual(AXRules.label(title: "Continue", description: nil, role: "AXButton", subrole: nil), "Continue")
    XCTAssertEqual(AXRules.label(title: "  ", description: "Close\n window", role: "AXButton", subrole: nil), "Close window")
    XCTAssertNil(AXRules.label(title: nil, description: nil, role: "AXGroup", subrole: nil))
    let long = String(repeating: "word ", count: 30)
    let label = AXRules.label(title: long, description: nil, role: "AXStaticText", subrole: nil)
    XCTAssertEqual(label?.count, 60)
    XCTAssertEqual(label?.last, "…")
    XCTAssertEqual(AXRules.label(title: String(repeating: "a", count: 60), description: nil, role: nil, subrole: nil)?.count, 60)
    // A password field says nothing about itself, in either attribute.
    XCTAssertNil(AXRules.label(title: "Password", description: nil, role: "AXTextField", subrole: "AXSecureTextField"))
    XCTAssertNil(AXRules.label(title: "Password", description: nil, role: "AXSecureTextField", subrole: nil))
    XCTAssertTrue(AXRules.isSecure(role: "AXTextField", subrole: "AXSecureTextField"))
    XCTAssertFalse(AXRules.isSecure(role: "AXTextField", subrole: nil))
  }
}
