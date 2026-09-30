// The review's finding 8 (docs/ARCHITECTURE.md §5.21): every press, a drag's drop and each scroll event is looked at again right before
// it goes, and a drop refused is taken back to where the drag started; the re-review: a drag is let go only there or at its drop, its
// start looked at again first, whatever stops it; the final review: a drop and where a drag lets go are held to the window the shot
// showed there (or the dragged window, moved), the press or release that opens is marked for Finder's second look, and the wait over a
// covered start is bounded by time. HelperCore's InputRun and InputChecks, driven with fakes: the steps are only recorded here, NEVER
// posted (no event is even constructed).
import CoreGraphics
import XCTest
@testable import HelperCore

final class InputRunTests: XCTestCase {
  let p = CGPoint(x: 686, y: 491)
  let from = CGPoint(x: 100, y: 100), to = CGPoint(x: 300, y: 100)
  let covered = HelperFailure(.covered, "com.apple.Notes is on top at (686, 491), not com.apple.Preview.")

  /// One run with fakes: what was sent (and whether as the helper's own release), which checks were asked, the pauses.
  struct Trace {
    var sent: [InputStep] = []
    var released: [InputStep] = []
    var checks: [StepCheck] = []
    var paused = 0
    /// The fake clock at the end, in ms: every pause, and `lookMs` for every look.
    var elapsed = 0.0
    /// The clock as each look at where a drag lets go began.
    var startLooks: [Double] = []
  }

  /// `stopDuring`: a stop comes while this check is being made (main's `stop` during a look that takes a while), and stays.
  /// `found`: what a refused check says is there (a window's `hit`, or in Finder an `item`).
  func run(_ steps: [InputStep], points: [CGPoint], refuse: (Int, StepCheck) -> Bool = { _, _ in false },
           found: (StepCheck) -> [String: Any] = { _ in ["hit": ["kind": "window"]] },
           stopAfterSent: Int? = nil, stopDuring: (StepCheck) -> Bool = { _ in false }, lookMs: Double = 0) -> (InputRunResult, Trace) {
    var trace = Trace()
    var stopCame = false
    let result = InputRun.run(
      steps: steps, points: points,
      stopped: { stopCame || (stopAfterSent.map { trace.sent.count >= $0 } ?? false) },
      check: { check in
        trace.checks.append(check)
        if stopDuring(check) { stopCame = true }
        if check == InputRun.startCheck { trace.startLooks.append(trace.elapsed) }
        trace.elapsed += lookMs
        return refuse(trace.checks.count, check) ? (self.covered, found(check)) : nil
      },
      send: { step, release in
        trace.sent.append(step)
        if release { trace.released.append(step) }
      },
      pause: {
        trace.paused += $0
        trace.elapsed += Double($0)
      },
      clock: { trace.elapsed })
    return (result, trace)
  }

  /// A drag's drop as InputChecks names it: the window in front there, whatever its frame, past the drag's image, and what opens.
  let dropCheck = StepCheck(points: [1], anyFrame: true, drop: true, opens: true)
  /// A drag's press as InputChecks names it: both ends, and the control at its start read again (the fourth review).
  let pressCheck = StepCheck(points: [0, 1], startsDrag: true)

  func presses(_ steps: [InputStep]) -> [InputStep] { steps.filter { if case .pause = $0 { return false } else { return true } } }

  // MARK: which steps are looked at again

  func testEveryPressADropAndEachScrollEventIsCheckedAndNothingElse() {
    let double = InputPlan.click(at: p, button: .left, count: 2)
    let checks = InputChecks.checks(double, points: [p])
    XCTAssertEqual(checks.keys.sorted().map { double[$0] }, [.down(.left, p, clickState: 1), .down(.left, p, clickState: 2)])
    // The second press is the one that opens (in Finder the item there is read again first: the final review).
    XCTAssertEqual(checks.keys.sorted().map { checks[$0]! }, [StepCheck(points: [0]), StepCheck(points: [0], opens: true)])
    XCTAssertEqual(InputChecks.checks(InputPlan.click(at: p, button: .left, count: 1), points: [p]).values.map(\.opens), [false])

    let drag = InputPlan.drag(from: from, to: to)
    let dragChecks = InputChecks.checks(drag, points: [from, to])
    XCTAssertEqual(dragChecks.keys.sorted().map { drag[$0] }, [.down(.left, from, clickState: 1), .up(.left, to, clickState: 1)])
    XCTAssertEqual(dragChecks[drag.firstIndex(of: .down(.left, from, clickState: 1))!], pressCheck)   // both ends, before committing
    // The fourth review: a drag's press, and only a drag's, reads the control at its start again.
    XCTAssertEqual(pressCheck, StepCheck(points: [0, 1], startsDrag: true))
    XCTAssertEqual(checks.values.filter(\.startsDrag).count, 0)
    XCTAssertEqual(InputChecks.checks(InputPlan.click(at: p, button: .left, count: 1), points: [p]).values.filter(\.startsDrag).count, 0)
    XCTAssertEqual(dragChecks[drag.count - 1], dropCheck)

    let scroll = InputPlan.scroll(at: p, dx: 0, dy: 12)
    let scrollChecks = InputChecks.checks(scroll, points: [p])
    XCTAssertEqual(scrollChecks.count, 3)
    XCTAssertTrue(scrollChecks.keys.allSatisfy { if case .scroll = scroll[$0] { return true } else { return false } })
  }

  func testACheckHoldsTheShotsWindowsAndTheWindowInFrontAndADropTheWindowInFrontAlone() {
    let windows = [ExpectedWindow(id: 201, frame: CGRect(x: 0, y: 0, width: 900, height: 640))]
    let expect = ExpectedTarget(pid: 4102, bundleId: "com.apple.Preview", windows: windows, front: [201, 210])
    XCTAssertEqual(InputChecks.expect(expect, for: StepCheck(points: [0, 1])), expect)
    XCTAssertEqual(InputChecks.expect(expect, for: StepCheck(points: [1])).front, [210])
    XCTAssertEqual(InputChecks.expect(expect, for: StepCheck(points: [1])).windows, windows)
    // The drop: the window the shot showed in front there, whatever its frame (the drag may itself have moved or resized the target's
    // windows), or the window the drag started on, found there moved (a window dragged by its title bar; the final review).
    XCTAssertEqual(InputChecks.expect(expect, for: dropCheck),
                   ExpectedTarget(pid: 4102, bundleId: "com.apple.Preview", front: [210], draggedWindow: windows[0]))
    XCTAssertEqual(InputChecks.expect(expect, for: InputRun.startCheck),
                   ExpectedTarget(pid: 4102, bundleId: "com.apple.Preview", front: [201], draggedWindow: windows[0]))
    XCTAssertEqual(InputChecks.expect(ExpectedTarget(pid: 1, bundleId: "a.b"), for: StepCheck(points: [0])).front, nil)
    XCTAssertEqual(InputChecks.expect(ExpectedTarget(pid: 1, bundleId: "a.b"), for: dropCheck), ExpectedTarget(pid: 1, bundleId: "a.b"))
  }

  // MARK: a click, a double click, a scroll

  func testAnActionThatStillStandsGoesInFull() {
    let (result, trace) = run(InputPlan.click(at: p, button: .left, count: 2), points: [p])
    XCTAssertEqual(result.kind, .done)
    XCTAssertEqual(trace.sent, presses(InputPlan.click(at: p, button: .left, count: 2)))
    XCTAssertEqual(trace.checks.count, 2)
    XCTAssertEqual(trace.paused, InputPlan.settleMs + 2 * InputPlan.pressMs + InputPlan.doubleGapMs)
    XCTAssertTrue(trace.released.isEmpty)
  }

  func testThePressRefusedAfterTheMove() {
    // Something came over the point once the pointer got there (the Dock the move revealed, a banner): nothing is pressed.
    let (result, trace) = run(InputPlan.click(at: p, button: .left, count: 1), points: [p], refuse: { _, _ in true })
    XCTAssertEqual(result.kind, .refused(covered))
    XCTAssertEqual(trace.sent, [.move(p)])
    XCTAssertNil(result.data?["partial"])
    XCTAssertNotNil(result.data?["hit"])
  }

  func testADoubleClicksSecondPressIsLookedAtAgain() {
    // The first press opened or raised something over the point: the second press never goes, and main hears part of it went.
    let (result, trace) = run(InputPlan.click(at: p, button: .left, count: 2), points: [p], refuse: { n, _ in n == 2 })
    XCTAssertEqual(result.kind, .refused(covered))
    XCTAssertEqual(trace.sent, [.move(p), .down(.left, p, clickState: 1), .up(.left, p, clickState: 1)])
    XCTAssertEqual(result.data?["partial"] as? Bool, true)
    XCTAssertNil(result.data?["dragReturned"])
    XCTAssertTrue(trace.released.isEmpty, "the first click had let go already")
  }

  func testEachScrollEventIsLookedAtAgain() {
    let (result, trace) = run(InputPlan.scroll(at: p, dx: 0, dy: 12), points: [p], refuse: { n, _ in n == 2 })
    XCTAssertEqual(result.kind, .refused(covered))
    XCTAssertEqual(trace.sent, [.move(p), .scroll(p, dx: 0, dy: 5)])
    XCTAssertEqual(result.data?["partial"] as? Bool, true)
  }

  // MARK: a drag

  func testADragWhoseDropStillStandsIsReleasedThere() {
    let (result, trace) = run(InputPlan.drag(from: from, to: to), points: [from, to])
    XCTAssertEqual(result.kind, .done)
    XCTAssertEqual(trace.sent.last, .up(.left, to, clickState: 1))
    XCTAssertEqual(trace.checks, [pressCheck, dropCheck])
  }

  func testADragWhoseDropPointChangedIsTakenBackAndReleasedWhereItStarted() {
    let (result, trace) = run(InputPlan.drag(from: from, to: to), points: [from, to], refuse: { _, check in check.drop && check.points == [1] })
    XCTAssertEqual(result.kind, .refused(covered))
    XCTAssertEqual(result.data?["partial"] as? Bool, true)
    XCTAssertEqual(result.data?["dragReturned"] as? Bool, true)
    XCTAssertNil(result.data?["dropCovered"])
    // Out to the drop point, then back along the same even steps, and let go where it started — never where it was refused.
    let out = InputPlan.dragPath(from: from, to: to).map { InputStep.dragged(.left, $0) }
    let back = InputPlan.dragPath(from: to, to: from).map { InputStep.dragged(.left, $0) }
    XCTAssertEqual(trace.sent, [.move(from), .down(.left, from, clickState: 1)] + out + back + [.up(.left, from, clickState: 1)])
    XCTAssertFalse(trace.sent.contains(.up(.left, to, clickState: 1)))
    XCTAssertEqual(trace.released, [.up(.left, from, clickState: 1)], "the helper's own release: no modifiers")
    // The way back is not looked at again, but where it lets go is: the press, the drop, then the start (as a drop is: the window in
    // front there, whatever its frame, past the drag's image — and in Finder the item there, which must be the one it started on).
    XCTAssertEqual(trace.checks, [pressCheck, dropCheck, InputRun.startCheck])
    XCTAssertEqual(InputRun.startCheck, StepCheck(points: [0], anyFrame: true, drop: true, opens: true, start: true))
    XCTAssertFalse(InputPlan.dragBack(from: to, to: from).contains { if case .up = $0 { return true } else { return false } })
  }

  /// The re-review: a window raised over both ends (the owner Cmd-Tabs a browser over the Finder window mid-drag). The drop is refused,
  /// the drag is carried back, and its start is covered too: the button stays down while the start is looked at again, and once the
  /// wait is up it is released there all the same — and said: `dropCovered` with what is there, never "taken back".
  func testATakeBackWhoseStartIsCoveredTooWaitsAndThenSaysWhereItWasLetGo() {
    let (result, trace) = run(InputPlan.drag(from: from, to: to), points: [from, to], refuse: { _, check in check.drop })
    XCTAssertEqual(result.kind, .refused(covered))
    XCTAssertEqual(result.data?["partial"] as? Bool, true)
    XCTAssertEqual(result.data?["dragReturned"] as? Bool, false)
    XCTAssertEqual(result.data?["dropCovered"] as? Bool, true)
    XCTAssertNotNil(result.data?["droppedOn"])
    let looks = 1 + InputPlan.coveredWaitMs / InputPlan.coveredRecheckMs
    XCTAssertEqual(trace.checks.filter { $0 == InputRun.startCheck }.count, looks)
    XCTAssertEqual(trace.released, [.up(.left, from, clickState: 1)])
    XCTAssertEqual(trace.sent.last, .up(.left, from, clickState: 1))
    XCTAssertEqual(trace.sent.filter { if case .up = $0 { return true } else { return false } }.count, 1, "released once, never left down")
    // A window only passing over the start (a banner): the next look finds it the target's again, and it is released as taken back.
    var startLooks = 0
    let (passing, passingTrace) = run(InputPlan.drag(from: from, to: to), points: [from, to], refuse: { _, check in
      guard check == InputRun.startCheck else { return check.drop }
      startLooks += 1
      return startLooks == 1
    })
    XCTAssertEqual(passing.data?["dragReturned"] as? Bool, true)
    XCTAssertNil(passing.data?["dropCovered"])
    XCTAssertEqual(passingTrace.checks.filter { $0 == InputRun.startCheck }.count, 2)
    XCTAssertEqual(passingTrace.released, [.up(.left, from, clickState: 1)])
  }

  func testADragRefusedBeforeItsPressPressesNothing() {
    let (result, trace) = run(InputPlan.drag(from: from, to: to), points: [from, to], refuse: { n, _ in n == 1 })
    XCTAssertEqual(result.kind, .refused(covered))
    XCTAssertEqual(trace.sent, [.move(from)])
    XCTAssertNil(result.data?["partial"])
  }

  /// The fourth review: the control at a drag's start was read once, before any event, the pointer elsewhere; the move there can
  /// reveal one — a tab's close button where its icon was, a row's Archive and Delete icons, a card's edit pencil —, which then took
  /// the press, and a take-back's or a stop's release there after it clicked it (the tab closed, the mail archived), answered "taken
  /// back". The press's own look reads it again (`startsDrag`, Input.swift's AX.startControl): found there only now, the drag is
  /// refused before its press, nothing but the move posted, nothing to let go.
  func testAControlTheMoveRevealsAtADragsStartRefusesItsPress() {
    let control = ControlRules.failure(role: "AXButton")
    let (result, trace) = InputRunTests.runWith(InputPlan.drag(from: from, to: to), points: [from, to]) { check in
      check.startsDrag ? (control, ["role": "AXButton", "at": "start"]) : nil
    }
    XCTAssertEqual(result.kind, .refused(control))
    XCTAssertEqual(result.data?["role"] as? String, "AXButton")
    XCTAssertEqual(result.data?["at"] as? String, "start")
    XCTAssertNil(result.data?["partial"], "nothing pressed")
    XCTAssertNil(result.data?["dragReturned"])
    XCTAssertEqual(trace.sent, [.move(from)])
    XCTAssertTrue(trace.released.isEmpty, "nothing held, nothing let go")
    XCTAssertEqual(trace.checks, [pressCheck])
    // A click's press never reads it: a click on a control is what a click is for.
    let (click, _) = InputRunTests.runWith(InputPlan.click(at: p, button: .left, count: 1), points: [p]) { check in
      check.startsDrag ? (control, nil) : nil
    }
    XCTAssertEqual(click.kind, .done)
  }

  /// One run with a check of the test's own: what was sent (and released), and the checks asked.
  static func runWith(_ steps: [InputStep], points: [CGPoint], check: @escaping (StepCheck) -> (HelperFailure, [String: Any]?)?) -> (InputRunResult, Trace) {
    var trace = Trace()
    let result = InputRun.run(
      steps: steps, points: points, stopped: { false },
      check: { c in
        trace.checks.append(c)
        return check(c)
      },
      send: { step, release in
        trace.sent.append(step)
        if release { trace.released.append(step) }
      },
      pause: { trace.paused += $0 }, clock: { 0 })
    return (result, trace)
  }

  // MARK: a stop

  /// The re-review: a stop mid-drag (a Stop, a revoke, plan mode, main's timeout, the dead-man switch, the helper's exit) lets go where
  /// the drag started, straight there, once it is looked at again — never on the straight path between the two ends, which nothing
  /// checks and another app's window may lie across.
  func testAStopMidDragLetsGoWhereTheDragStartedNeverOnItsPath() {
    let path = InputPlan.dragPath(from: from, to: to)
    let (stopped, trace) = run(InputPlan.drag(from: from, to: to), points: [from, to], stopAfterSent: 4)
    XCTAssertEqual(stopped.kind, .stopped)
    XCTAssertEqual(trace.sent, [.move(from), .down(.left, from, clickState: 1), .dragged(.left, path[0]), .dragged(.left, path[1]),
                                .dragged(.left, from), .up(.left, from, clickState: 1)])
    XCTAssertEqual(trace.released, [.dragged(.left, from), .up(.left, from, clickState: 1)], "the helper's own events: no modifiers")
    XCTAssertEqual(trace.checks.last, InputRun.startCheck)
    XCTAssertEqual(stopped.data?["dragReturned"] as? Bool, true)
    XCTAssertEqual(trace.paused, InputPlan.settleMs + 2 * InputPlan.pressMs + InputPlan.dragStepMs, "no pause of its own on the way")
    // Stopped once every move went, right before the drop is looked at: one step short of `to` is never where it lets go either.
    let (atDrop, atDropTrace) = run(InputPlan.drag(from: from, to: to), points: [from, to], stopAfterSent: 2 + path.count)
    XCTAssertEqual(atDrop.kind, .stopped)
    XCTAssertEqual(atDropTrace.released, [.dragged(.left, from), .up(.left, from, clickState: 1)])
    XCTAssertFalse(atDropTrace.sent.contains(.up(.left, to, clickState: 1)))
    // Stopped on the way back from a refused drop: the same, and the answer is the stop.
    let (back, backTrace) = run(InputPlan.drag(from: from, to: to), points: [from, to], refuse: { _, check in check.drop && check.points == [1] },
                                stopAfterSent: 2 + path.count + 2)
    XCTAssertEqual(back.kind, .stopped)
    XCTAssertEqual(backTrace.released, [.dragged(.left, from), .up(.left, from, clickState: 1)])
    XCTAssertEqual(backTrace.sent.filter { if case .up = $0 { return true } else { return false } }, [.up(.left, from, clickState: 1)])
    // Stopped with the start covered too: the bounded wait, then released there, and said.
    let (covered, coveredTrace) = run(InputPlan.drag(from: from, to: to), points: [from, to], refuse: { _, check in check == InputRun.startCheck },
                                      stopAfterSent: 4)
    XCTAssertEqual(covered.kind, .stopped)
    XCTAssertEqual(covered.data?["dropCovered"] as? Bool, true)
    XCTAssertEqual(coveredTrace.released, [.dragged(.left, from), .up(.left, from, clickState: 1)])
    // Pressed but not yet moved: the pointer is where it pressed (checked then), and a release there is only a click.
    let (pressed, pressedTrace) = run(InputPlan.drag(from: from, to: to), points: [from, to], stopAfterSent: 2)
    XCTAssertEqual(pressed.kind, .stopped)
    XCTAssertEqual(pressedTrace.released, [.up(.left, from, clickState: 1)])
    XCTAssertNil(pressed.data)
    // A click's press: let go where it is, the point its press was checked at.
    let (click, clickTrace) = run(InputPlan.click(at: p, button: .right, count: 1), points: [p], stopAfterSent: 2)
    XCTAssertEqual(click.kind, .stopped)
    XCTAssertEqual(clickTrace.released, [.up(.right, p, clickState: 1)])
    // Between two clicks nothing is held: nothing to release.
    let (between, betweenTrace) = run(InputPlan.click(at: p, button: .left, count: 2), points: [p], stopAfterSent: 3)
    XCTAssertEqual(between.kind, .stopped)
    XCTAssertTrue(betweenTrace.released.isEmpty)
  }

  /// The final review's re-check: a look can take up to 300 ms (in Finder the item read again, then the window list), and `stopped` was
  /// asked only before it — so a Stop that came during the drop's look still dropped, and one during the second press's look still
  /// pressed. Now a stop that came during a look stops the step it was for.
  func testAStopThatComesDuringALookStopsTheStepItWasFor() {
    // During the drop's look: no drop; the drag is let go where it started, as any stop mid-drag is.
    let (drop, dropTrace) = run(InputPlan.drag(from: from, to: to), points: [from, to], stopDuring: { $0 == self.dropCheck })
    XCTAssertEqual(drop.kind, .stopped)
    XCTAssertFalse(dropTrace.sent.contains(.up(.left, to, clickState: 1)), "the drop never goes")
    XCTAssertEqual(dropTrace.released, [.dragged(.left, from), .up(.left, from, clickState: 1)])
    XCTAssertEqual(drop.data?["dragReturned"] as? Bool, true)
    XCTAssertEqual(dropTrace.checks, [pressCheck, dropCheck, InputRun.startCheck])
    // During a double click's second press's look: the second press never goes; the first click had let go already.
    let (double, doubleTrace) = run(InputPlan.click(at: p, button: .left, count: 2), points: [p], stopDuring: \.opens)
    XCTAssertEqual(double.kind, .stopped)
    XCTAssertEqual(doubleTrace.sent, [.move(p), .down(.left, p, clickState: 1), .up(.left, p, clickState: 1)])
    XCTAssertTrue(doubleTrace.released.isEmpty)
    XCTAssertNil(double.data)
    // During the first press's look: nothing is pressed at all.
    let (press, pressTrace) = run(InputPlan.click(at: p, button: .left, count: 1), points: [p], stopDuring: { _ in true })
    XCTAssertEqual(press.kind, .stopped)
    XCTAssertEqual(pressTrace.sent, [.move(p)])
    // During a scroll event's look: that event never goes.
    let (scroll, scrollTrace) = run(InputPlan.scroll(at: p, dx: 0, dy: 12), points: [p], stopDuring: { _ in true })
    XCTAssertEqual(scroll.kind, .stopped)
    XCTAssertEqual(scrollTrace.sent, [.move(p)])
  }

  // MARK: a drop's own image

  /// At a drop the drag's own image — a window at the dragging layer, of the drag's source (the target) or the Window Server's — sits
  /// under the pointer and is not what takes the drop; any other window there is.
  func testADropLooksPastTheDragsOwnImage() {
    let display = DisplayFrame(id: 1, frame: CGRect(x: 0, y: 0, width: 1512, height: 982))
    let context = TargetContext(peerPid: 900, selfPid: 901, overlays: [], stopBar: nil, displays: [display], windowServerPid: 150)
    let finder = WindowEntry(id: 203, pid: 4104, layer: 0, frame: CGRect(x: 40, y: 60, width: 500, height: 400))
    let image = WindowEntry(id: 900, pid: 4104, layer: Targeting.draggingLayer, frame: CGRect(x: 280, y: 80, width: 64, height: 64))
    let serverImage = WindowEntry(id: 901, pid: 150, layer: Targeting.draggingLayer, frame: CGRect(x: 280, y: 80, width: 64, height: 64))
    let other = WindowEntry(id: 902, pid: 5555, layer: Targeting.draggingLayer, frame: CGRect(x: 280, y: 80, width: 64, height: 64))
    XCTAssertEqual(Targeting.hit(to, windows: [image, finder], context: context, dragImagesOf: 4104).window, finder)
    XCTAssertEqual(Targeting.hit(to, windows: [serverImage, finder], context: context, dragImagesOf: 4104).window, finder)
    XCTAssertEqual(Targeting.hit(to, windows: [other, finder], context: context, dragImagesOf: 4104).window, other)
    // Only at a drop.
    XCTAssertEqual(Targeting.hit(to, windows: [image, finder], context: context).window, image)
    let raised = WindowEntry(id: 904, pid: 4104, layer: 3, frame: CGRect(x: 280, y: 80, width: 64, height: 64))
    XCTAssertEqual(Targeting.hit(to, windows: [raised, finder], context: context, dragImagesOf: 4104).window, raised)
  }

  // MARK: the final review

  /// The press or release that opens what is at its point — a double click's second press, a drag's drop — is the check Input.swift
  /// reads Finder's item again for (FinderRules.lookAgain). Refused there: a double click stops after its first click (`partial`), a
  /// drop is taken back to where the drag started.
  func testWhatOpensIsLookedAtAgainAndARefusalThereStopsItOrTakesItBack() {
    let (double, doubleTrace) = run(InputPlan.click(at: p, button: .left, count: 2), points: [p], refuse: { _, check in check.opens })
    XCTAssertEqual(double.kind, .refused(covered))
    XCTAssertEqual(doubleTrace.sent, [.move(p), .down(.left, p, clickState: 1), .up(.left, p, clickState: 1)])
    XCTAssertEqual(double.data?["partial"] as? Bool, true)
    XCTAssertEqual(doubleTrace.checks.filter(\.opens).count, 1)
    let (drop, dropTrace) = run(InputPlan.drag(from: from, to: to), points: [from, to], refuse: { _, check in check.opens && !check.start })
    XCTAssertEqual(drop.data?["dragReturned"] as? Bool, true)
    XCTAssertFalse(dropTrace.sent.contains(.up(.left, to, clickState: 1)))
    XCTAssertEqual(dropTrace.released, [.up(.left, from, clickState: 1)])
    // Where a drag lets go at its start is an opening point too (the final review's re-check): another item may have come under it.
    XCTAssertTrue(InputRun.startCheck.opens && InputRun.startCheck.start)
    XCTAssertEqual(InputRun.startCheck.finderMoment, .letGo)
    XCTAssertEqual(dropCheck.finderMoment, .drop)
    XCTAssertEqual(StepCheck(points: [0], opens: true).finderMoment, .secondPress)
  }

  /// The final review's re-check: a drag taken back (or stopped) is let go where it started, and in Finder the drag itself can bring
  /// another item under that point too — the list autoscrolling under a drop point near its edge, a folder spring-loading while it
  /// hovered — so a release there moved the file into that folder or opened it with that app, answered "taken back". Now the start's
  /// look reads the item there (`opens`, `start`): another one is waited out like a window over the start, the button still down, and
  /// once the wait is up it is let go there all the same (the helper never leaves a button down) and said: `dropCovered` with the item
  /// (`droppedOnItem`), never `dragReturned`.
  func testWhereADragLetsGoAnotherItemInFinderIsWaitedOutAndSaid() {
    let items = { (check: StepCheck) -> [String: Any] in check.start ? ["item": "app"] : ["item": "other"] }
    // The drop point got another item (the view scrolled), and so did the start: an app's icon there now.
    let (back, backTrace) = run(InputPlan.drag(from: from, to: to), points: [from, to], refuse: { _, check in check.opens }, found: items)
    XCTAssertEqual(back.kind, .refused(covered))
    XCTAssertEqual(back.data?["partial"] as? Bool, true)
    XCTAssertEqual(back.data?["dragReturned"] as? Bool, false)
    XCTAssertEqual(back.data?["dropCovered"] as? Bool, true)
    XCTAssertEqual(back.data?["droppedOnItem"] as? String, "app")
    XCTAssertNil(back.data?["droppedOn"], "no window lay over it: an item of the target's own did")
    XCTAssertEqual(back.data?["item"] as? String, "other", "the drop's own refusal is kept")
    XCTAssertEqual(backTrace.checks.filter(\.start).count, 1 + InputPlan.coveredWaitMs / InputPlan.coveredRecheckMs, "waited out, bounded")
    XCTAssertEqual(backTrace.released, [.up(.left, from, clickState: 1)])
    XCTAssertEqual(backTrace.sent.filter { if case .up = $0 { return true } else { return false } }.count, 1, "released once, never left down")
    XCTAssertFalse(backTrace.sent.contains(.up(.left, to, clickState: 1)))
    // Another item only for a moment (the view still settling): the next look finds the very item, and it is taken back as before.
    var looks = 0
    let (settled, _) = run(InputPlan.drag(from: from, to: to), points: [from, to], refuse: { _, check in
      guard check.start else { return check.opens }
      looks += 1
      return looks == 1
    }, found: items)
    XCTAssertEqual(settled.data?["dragReturned"] as? Bool, true)
    XCTAssertNil(settled.data?["droppedOnItem"])
    // A stop mid-drag lets go there too, and says the same.
    let (stopped, stoppedTrace) = run(InputPlan.drag(from: from, to: to), points: [from, to], refuse: { _, check in check.start }, found: items,
                                      stopAfterSent: 4)
    XCTAssertEqual(stopped.kind, .stopped)
    XCTAssertEqual(stopped.data?["dropCovered"] as? Bool, true)
    XCTAssertEqual(stopped.data?["droppedOnItem"] as? String, "app")
    XCTAssertEqual(stoppedTrace.released, [.dragged(.left, from), .up(.left, from, clickState: 1)])
  }

  /// The re-check's review, the whole way through with Finder's own rules: Claude drags A.txt to a drop point near a list's edge,
  /// the list autoscrolls, the drop is taken back, and at the start the scrolled list shows folder G. The helper waits over G with the
  /// button down; G spring-loads, and the next look reads G's empty area — no item where the drag started on one. That look let the
  /// release go and answered `dragReturned` ("usually nothing is dropped then") while A.txt went into G. Now only the very item lets it
  /// go: the wait runs out, and the answer names the item read last (`dropCovered`, `droppedOnItem` 'other'). The same for Finder's own
  /// window or application answering at the start (the drag's image, maybe): what it can't tell, 'unreadable'.
  func testWhereADragLetsGoInFinderOnlyTheVeryItemLetsItGoAsTheRulesRead() {
    let file = FinderRead(url: "file:///Users/alex/Harbor/A.txt", frame: CGRect(x: 40, y: 90, width: 400, height: 20), complete: true)
    let folder = FinderRead(url: "file:///Users/alex/Harbor/G/", frame: CGRect(x: 40, y: 90, width: 400, height: 20), complete: true)
    let gEmpty = FinderRead(complete: true)                            // G's own list, spring-loaded in the same window: its empty area
    let finderItself = FinderRead(windowItself: true, complete: true)  // Finder's window or application itself under the point
    let describe = { (_: FinderAddress) in FinderOpening(types: ["public.plain-text", "public.data"], opener: "com.apple.TextEdit") }
    /// A drag taken back (its drop refused), whose start reads `atStart` look by look (the last one from then on).
    func takeBack(_ atStart: [FinderRead]) -> InputRunResult {
      var looks = 0
      return InputRun.run(
        steps: InputPlan.drag(from: from, to: to), points: [from, to], stopped: { false },
        check: { check in
          guard check.start else {
            return check.drop ? (HelperFailure(.stale, "Another item in Finder came under the drop point during the drag."), nil) : nil
          }
          let now = atStart[min(looks, atStart.count - 1)]
          looks += 1
          let look = FinderRules.lookAgain(first: file, now: now, after: now, describe: describe, never: { _ in nil })
          guard let (failure, item) = FinderRules.lookAgainRefusal(look, at: .letGo) else { return nil }
          return (failure, item.map { ["item": $0] })
        },
        send: { _, _ in }, pause: { _ in }, clock: { Double(looks) * 100 })
    }
    let spring = takeBack([folder, gEmpty])
    XCTAssertEqual(spring.data?["dragReturned"] as? Bool, false)
    XCTAssertEqual(spring.data?["dropCovered"] as? Bool, true)
    XCTAssertEqual(spring.data?["droppedOnItem"] as? String, FinderRules.otherItem)
    let image = takeBack([finderItself])
    XCTAssertEqual(image.data?["dropCovered"] as? Bool, true)
    XCTAssertEqual(image.data?["droppedOnItem"] as? String, FinderRefusal.unreadable.rawValue)
    // The very item back under the start, holding still: taken back as before.
    let settled = takeBack([folder, file])
    XCTAssertEqual(settled.data?["dragReturned"] as? Bool, true)
    XCTAssertNil(settled.data?["droppedOnItem"])
  }

  /// The fourth review, the whole way through with Finder's rules: Claude drags A.txt onto folder G in the same window; the approach
  /// autoscrolls the view and leaves a gap under the drop point, and the same scroll brings another icon under the start. The drop was
  /// taken back (no item where G was), and the take-back waited over that other icon and let go on it: the file moved into it. Now a
  /// gap of the view the drag started in lets the drop go — the file stays in its folder —, and another view's gap still takes it back.
  func testADropOntoAGapOfItsOwnViewGoesAndAnotherViewsIsTakenBack() {
    let place = CGRect(x: 20, y: 60, width: 700, height: 480), column = CGRect(x: 240, y: 60, width: 220, height: 480)
    let file = FinderRead(url: "file:///Users/alex/Harbor/A.txt", frame: CGRect(x: 40, y: 90, width: 64, height: 80), complete: true, area: place)
    let folder = FinderRead(url: "file:///Users/alex/Harbor/G/", frame: CGRect(x: 40, y: 500, width: 64, height: 80), complete: true)
    let describe = { (_: FinderAddress) in FinderOpening(types: ["public.plain-text", "public.data"], opener: "com.apple.TextEdit") }
    /// A drag whose drop point, read again, shows a gap of the view at `gapIn`; the start, read again, is the very item still.
    func drag(gapIn: CGRect) -> (InputRunResult, [InputStep]) {
      var sent: [InputStep] = []
      let result = InputRun.run(
        steps: InputPlan.drag(from: from, to: to), points: [from, to], stopped: { false },
        check: { check in
          guard check.opens else { return nil }
          let look: FinderLookAgain
          if check.start {
            look = FinderRules.lookAgain(first: file, now: file, after: file, describe: describe, never: { _ in nil })
          } else {
            let gap = FinderRead(complete: true, area: gapIn)
            look = FinderRules.lookAgain(first: folder, now: gap, after: gap, startArea: file.area, describe: describe, never: { _ in nil })
          }
          guard let (failure, item) = FinderRules.lookAgainRefusal(look, at: check.finderMoment) else { return nil }
          return (failure, item.map { ["item": $0] })
        },
        send: { step, _ in sent.append(step) }, pause: { _ in }, clock: { 0 })
      return (result, sent)
    }
    let (own, ownSent) = drag(gapIn: place)
    XCTAssertEqual(own.kind, .done)
    XCTAssertEqual(ownSent.last, .up(.left, to, clickState: 1), "dropped where it was aimed: the file stays in its folder")
    let (other, otherSent) = drag(gapIn: column)
    XCTAssertEqual(other.data?["dragReturned"] as? Bool, true, "another view's gap: taken back")
    XCTAssertFalse(otherSent.contains(.up(.left, to, clickState: 1)))
    XCTAssertEqual(otherSent.last, .up(.left, from, clickState: 1))
  }

  /// The fifth review: the fourth review let a drop onto a gap of the drag's own view go, but a stop that came during that very look
  /// (the owner's Stop, plan mode, main's timeout, the dead-man switch) still went back to the start — where the same autoscroll had
  /// brought another icon: held there half a second (a folder spring-loads) and released onto it all the same, the file moved into an
  /// unrelated folder or opened with an app, answered `stopped` {dropCovered, droppedOnItem}. Now such a stop lets go at the drop
  /// point at once, the helper's own release (no modifiers: never an option-drag's copy): the file stays in its folder. A stop during
  /// any other drop's look — the aimed item still there, another app's drop — still lets go at the start, and the drop never goes.
  /// The sixth review: a drop aimed at a gap of the drag's own view (no item there before the move) was `same`, never `ownView`, and
  /// such a stop went back to the start all the same; now it lets go at the drop too.
  func testAStopDuringADropsLookThatFoundItsOwnViewLetsGoThere() {
    let place = CGRect(x: 20, y: 60, width: 700, height: 480)
    let file = FinderRead(url: "file:///Users/alex/Harbor/A.txt", frame: CGRect(x: 40, y: 90, width: 64, height: 80), complete: true, area: place)
    let folder = FinderRead(url: "file:///Users/alex/Harbor/G/", frame: CGRect(x: 40, y: 500, width: 64, height: 80), complete: true)
    let app = FinderRead(url: "file:///Users/alex/Harbor/Tempo.app/", frame: CGRect(x: 40, y: 90, width: 64, height: 80), complete: true)
    let describe = { (address: FinderAddress) in
      address.ext == "txt" ? FinderOpening(types: ["public.plain-text", "public.data"], opener: "com.apple.TextEdit") : nil
    }
    /// A drag whose drop point, read again, shows `atDrop`, and whose start shows the app's icon the autoscroll brought there; a stop
    /// comes during the drop's look. What was sent (and released), the answer, and whether the start was looked at.
    func stoppedDrag(aimed: FinderRead? = nil, atDrop: FinderRead) -> (InputRunResult, sent: [InputStep], released: [InputStep], startLooked: Bool) {
      var sent: [InputStep] = [], released: [InputStep] = []
      var stopCame = false, ownView = false, startLooked = false, elapsed = 0.0
      let result = InputRun.run(
        steps: InputPlan.drag(from: from, to: to), points: [from, to], stopped: { stopCame },
        check: { check in
          ownView = false
          guard check.opens else { return nil }
          if check.start {
            startLooked = true
            let look = FinderRules.lookAgain(first: file, now: app, after: app, describe: describe, never: { _ in nil })
            guard let (failure, item) = FinderRules.lookAgainRefusal(look, at: .letGo) else { return nil }
            return (failure, item.map { ["item": $0] })
          }
          stopCame = true   // the Stop reaches the helper while the drop is looked at
          let look = FinderRules.lookAgain(first: aimed ?? folder, now: atDrop, after: atDrop, startArea: file.area, describe: describe,
                                           never: { _ in nil })
          ownView = look == .ownView
          guard let (failure, item) = FinderRules.lookAgainRefusal(look, at: .drop) else { return nil }
          return (failure, item.map { ["item": $0] })
        },
        send: { step, release in
          sent.append(step)
          if release { released.append(step) }
        },
        pause: { elapsed += Double($0) }, clock: { elapsed }, dropInOwnView: { ownView })
      return (result, sent, released, startLooked)
    }
    // A gap of the view the drag started in: let go right there, never back over the app's icon.
    let (own, ownSent, ownReleased, ownStartLooked) = stoppedDrag(atDrop: FinderRead(complete: true, area: place))
    XCTAssertEqual(own.kind, .stopped)
    XCTAssertEqual(own.data?["letGoAtDrop"] as? Bool, true)
    XCTAssertEqual(own.data?["dragReturned"] as? Bool, false)
    XCTAssertNil(own.data?["dropCovered"])
    XCTAssertNil(own.data?["droppedOnItem"])
    XCTAssertEqual(ownReleased, [.up(.left, to, clickState: 1)], "the helper's own release, at the drop point")
    XCTAssertEqual(ownSent.last, .up(.left, to, clickState: 1))
    XCTAssertFalse(ownSent.contains(.dragged(.left, from)), "never back to the start")
    XCTAssertFalse(ownStartLooked)
    // The aimed folder still there: no drop; let go at the start, as any stop mid-drag (here over the app's icon, waited out and said).
    let (aimed, aimedSent, _, aimedStartLooked) = stoppedDrag(atDrop: folder)
    XCTAssertEqual(aimed.kind, .stopped)
    XCTAssertNil(aimed.data?["letGoAtDrop"])
    XCTAssertEqual(aimed.data?["droppedOnItem"] as? String, "app")
    XCTAssertFalse(aimedSent.contains(.up(.left, to, clickState: 1)), "the drop never goes")
    XCTAssertEqual(aimedSent.last, .up(.left, from, clickState: 1))
    XCTAssertTrue(aimedStartLooked)
    // Outside Finder (no look says so): a stop during the drop's look lets go at the start, as before.
    let (_, plainTrace) = run(InputPlan.drag(from: from, to: to), points: [from, to], stopDuring: { $0 == self.dropCheck })
    XCTAssertEqual(plainTrace.released, [.dragged(.left, from), .up(.left, from, clickState: 1)])
    // The sixth review: a drop aimed at a gap of the drag's own view (no item there before the move), still a gap of it at the look —
    // the same autoscroll having brought the app's icon under the start: let go right there too, never back over the app's icon.
    let gap = FinderRead(complete: true)
    let (gapRun, gapSent, gapReleased, gapStartLooked) = stoppedDrag(aimed: gap, atDrop: FinderRead(complete: true, area: place))
    XCTAssertEqual(gapRun.kind, .stopped)
    XCTAssertEqual(gapRun.data?["letGoAtDrop"] as? Bool, true)
    XCTAssertEqual(gapRun.data?["dragReturned"] as? Bool, false)
    XCTAssertNil(gapRun.data?["droppedOnItem"])
    XCTAssertEqual(gapReleased, [.up(.left, to, clickState: 1)], "the helper's own release, at the drop point")
    XCTAssertFalse(gapSent.contains(.dragged(.left, from)), "never back to the start")
    XCTAssertFalse(gapSent.contains(.up(.left, from, clickState: 1)))
    XCTAssertFalse(gapStartLooked)
    // Aimed at a gap of another view (another window, another column), a gap of it still: let go at the start, as before.
    let column = CGRect(x: 740, y: 60, width: 220, height: 480)
    let (elsewhere, elsewhereSent, _, _) = stoppedDrag(aimed: gap, atDrop: FinderRead(complete: true, area: column))
    XCTAssertNil(elsewhere.data?["letGoAtDrop"])
    XCTAssertEqual(elsewhere.data?["droppedOnItem"] as? String, "app")
    XCTAssertFalse(elsewhereSent.contains(.up(.left, to, clickState: 1)), "the drop never goes")
  }

  /// The re-review's wait over a covered start counted its looks, not time: six looks, each of which may read the window list — and a
  /// menu the target opened there — could outlast the helper's exit drain. Now it is bounded by the clock: at most `coveredWaitMs` from
  /// the first look, plus one look, whatever each look takes.
  func testTheWaitOverACoveredStartIsBoundedByTimeNotLooks() {
    let covered = { (_: Int, check: StepCheck) in check.drop }
    // Instant looks: every 100 ms for 0.5 s, as before.
    let (_, fast) = run(InputPlan.drag(from: from, to: to), points: [from, to], refuse: covered)
    XCTAssertEqual(fast.checks.filter { $0 == InputRun.startCheck }.count, 1 + InputPlan.coveredWaitMs / InputPlan.coveredRecheckMs)
    // Slow looks (400 ms each): two, not six — 0.5 s of waiting past the first look, never six looks' worth.
    let (slowResult, slow) = run(InputPlan.drag(from: from, to: to), points: [from, to], refuse: covered, lookMs: 400)
    XCTAssertEqual(slow.checks.filter { $0 == InputRun.startCheck }.count, 2)
    XCTAssertEqual(slowResult.data?["dropCovered"] as? Bool, true)
    XCTAssertEqual(slow.released, [.up(.left, from, clickState: 1)])
    // From the first look at the start to the release: the wait and at most one look past it.
    XCTAssertEqual(slow.elapsed - slow.startLooks[0], Double(InputPlan.coveredWaitMs) + 400)
    XCTAssertEqual(fast.elapsed - fast.startLooks[0], Double(InputPlan.coveredWaitMs))
    // A look that takes longer than the whole wait: one look, then released there, and said.
    let (_, stuck) = run(InputPlan.drag(from: from, to: to), points: [from, to], refuse: covered, lookMs: 900)
    XCTAssertEqual(stuck.checks.filter { $0 == InputRun.startCheck }.count, 1)
    XCTAssertEqual(stuck.released, [.up(.left, from, clickState: 1)])
    // The pause before a look never runs past the wait's end.
    XCTAssertEqual(InputRun.coveredPause(now: 450, deadline: 500), 50)
    XCTAssertEqual(InputRun.coveredPause(now: 0, deadline: 500), InputPlan.coveredRecheckMs)
  }

  /// The re-review left a drop and where a drag lets go looked at by owner only, so another window of the target app raised over either
  /// mid-drag — in Finder, one with an app's icon at the drop — took the release. Now both are held to the window the shot showed in
  /// front there, whatever its frame (the drag may resize it), and a drop also to the window the drag started on once the drag has moved
  /// it there (a window dragged by its title bar); any other window of the app there is `stale`: a drop is taken back.
  func testADropGoesOnlyOnTheWindowTheShotShowedThereOrTheDraggedWindowMovedThere() {
    let display = DisplayFrame(id: 1, frame: CGRect(x: 0, y: 0, width: 1512, height: 982))
    let context = TargetContext(peerPid: 900, selfPid: 901, overlays: [], stopBar: nil, displays: [display], windowServerPid: 150)
    let a = WindowEntry(id: 203, pid: 4104, layer: 0, frame: CGRect(x: 40, y: 60, width: 300, height: 400))
    let b = WindowEntry(id: 204, pid: 4104, layer: 0, frame: CGRect(x: 250, y: 60, width: 400, height: 400))
    let start = CGPoint(x: 100, y: 200), drop = CGPoint(x: 300, y: 200)   // the drop is where A and B overlap: the shot showed B in front
    let expect = ExpectedTarget(pid: 4104, bundleId: "com.apple.finder", windows: [a, b].map { ExpectedWindow(id: $0.id, frame: $0.frame) },
                                front: [203, 204])
    let finder = OwnerInfo(bundleId: "com.apple.finder", never: nil)
    func look(_ check: StepCheck, _ windows: [WindowEntry]) -> HelperFailure? {
      let points = check.points.map { [start, drop][$0] }
      let checked = InputChecks.expect(expect, for: check)
      guard case .success(let fronts) = Targeting.frontWindows(expect: checked, points: points.count) else { return HelperFailure(.badRequest, "") }
      return Targeting.pointsRefusal(points: points, fronts: fronts, expect: checked, context: context, windows: { windows },
                                     owner: { _ in finder }, menuItem: { _, _ in nil }, clock: { 0 }, dragImagesOf: 4104)?.failure
    }
    // As the shot showed it, and B moved or resized meanwhile: the drop goes on B.
    XCTAssertNil(look(dropCheck, [b, a]))
    XCTAssertNil(look(dropCheck, [WindowEntry(id: 204, pid: 4104, layer: 0, frame: CGRect(x: 240, y: 50, width: 500, height: 500)), a]))
    // Another Finder window raised over the drop point mid-drag: stale, taken back.
    let c = WindowEntry(id: 205, pid: 4104, layer: 0, frame: CGRect(x: 280, y: 150, width: 200, height: 200))
    XCTAssertEqual(look(dropCheck, [c, b, a])?.code, .stale)
    // The drag's own window raised over the drop point where it was (the press raised it): stale — Claude saw B there.
    XCTAssertEqual(look(dropCheck, [a, b])?.code, .stale)
    // The drag's own window moved there by the drag (a window dragged by its title bar): the drop is its own.
    let moved = WindowEntry(id: 203, pid: 4104, layer: 0, frame: a.frame.offsetBy(dx: 200, dy: 0))
    XCTAssertNil(look(dropCheck, [moved, b]))
    // Where it lets go: the window the shot showed there, whatever its frame; another window of the app over it is covered.
    XCTAssertNil(look(InputRun.startCheck, [a, b]))
    XCTAssertNil(look(InputRun.startCheck, [WindowEntry(id: 203, pid: 4104, layer: 0, frame: a.frame.offsetBy(dx: 1, dy: 1)), b]))
    XCTAssertEqual(look(InputRun.startCheck, [WindowEntry(id: 205, pid: 4104, layer: 0, frame: CGRect(x: 60, y: 150, width: 200, height: 200)), a, b])?.code, .stale)
    // Another app over it: covered, as before.
    let notes = WindowEntry(id: 202, pid: 4103, layer: 0, frame: CGRect(x: 280, y: 150, width: 200, height: 200))
    XCTAssertEqual(Targeting.pointsRefusal(points: [drop], fronts: [204], expect: InputChecks.expect(expect, for: dropCheck), context: context,
                                           windows: { [notes, b, a] }, owner: { $0 == 4103 ? OwnerInfo(bundleId: "com.apple.Notes", never: nil) : finder },
                                           menuItem: { _, _ in nil }, clock: { 0 }, dragImagesOf: 4104)?.failure.code, .covered)
  }
}
