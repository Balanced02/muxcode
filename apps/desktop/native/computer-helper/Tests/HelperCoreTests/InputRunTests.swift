// The review's finding 8 (docs/ARCHITECTURE.md §5.21): every press, a drag's drop and each scroll event is looked at again right before
// it goes, and a drop refused is taken back to where the drag started. HelperCore's InputRun and InputChecks, driven with fakes: the
// steps are only recorded here, NEVER posted (no event is even constructed).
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
  }

  func run(_ steps: [InputStep], points: [CGPoint], refuse: (Int, StepCheck) -> Bool = { _, _ in false },
           stopAfterSent: Int? = nil) -> (InputRunResult, Trace) {
    var trace = Trace()
    let result = InputRun.run(
      steps: steps, points: points,
      stopped: { stopAfterSent.map { trace.sent.count >= $0 } ?? false },
      check: { check in
        trace.checks.append(check)
        return refuse(trace.checks.count, check) ? (self.covered, ["hit": ["kind": "window"]]) : nil
      },
      send: { step, release in
        trace.sent.append(step)
        if release { trace.released.append(step) }
      },
      pause: { trace.paused += $0 })
    return (result, trace)
  }

  func presses(_ steps: [InputStep]) -> [InputStep] { steps.filter { if case .pause = $0 { return false } else { return true } } }

  // MARK: which steps are looked at again

  func testEveryPressADropAndEachScrollEventIsCheckedAndNothingElse() {
    let double = InputPlan.click(at: p, button: .left, count: 2)
    let checks = InputChecks.checks(double, points: [p])
    XCTAssertEqual(checks.keys.sorted().map { double[$0] }, [.down(.left, p, clickState: 1), .down(.left, p, clickState: 2)])
    XCTAssertTrue(checks.values.allSatisfy { $0 == StepCheck(points: [0]) })

    let drag = InputPlan.drag(from: from, to: to)
    let dragChecks = InputChecks.checks(drag, points: [from, to])
    XCTAssertEqual(dragChecks.keys.sorted().map { drag[$0] }, [.down(.left, from, clickState: 1), .up(.left, to, clickState: 1)])
    XCTAssertEqual(dragChecks[drag.firstIndex(of: .down(.left, from, clickState: 1))!], StepCheck(points: [0, 1]))   // both ends, before committing
    XCTAssertEqual(dragChecks[drag.count - 1], StepCheck(points: [1], ownerOnly: true, drop: true))

    let scroll = InputPlan.scroll(at: p, dx: 0, dy: 12)
    let scrollChecks = InputChecks.checks(scroll, points: [p])
    XCTAssertEqual(scrollChecks.count, 3)
    XCTAssertTrue(scrollChecks.keys.allSatisfy { if case .scroll = scroll[$0] { return true } else { return false } })
  }

  func testACheckHoldsTheShotsWindowsAndTheWindowInFrontExceptAtADrop() {
    let windows = [ExpectedWindow(id: 201, frame: CGRect(x: 0, y: 0, width: 900, height: 640))]
    let expect = ExpectedTarget(pid: 4102, bundleId: "com.apple.Preview", windows: windows, front: [201, 210])
    XCTAssertEqual(InputChecks.expect(expect, for: StepCheck(points: [0, 1])), expect)
    XCTAssertEqual(InputChecks.expect(expect, for: StepCheck(points: [1])).front, [210])
    XCTAssertEqual(InputChecks.expect(expect, for: StepCheck(points: [1])).windows, windows)
    // The drop: whose window it is only (the drag may itself have moved the target's window, a window dragged by its title bar).
    XCTAssertEqual(InputChecks.expect(expect, for: StepCheck(points: [1], ownerOnly: true, drop: true)), ExpectedTarget(pid: 4102, bundleId: "com.apple.Preview"))
    XCTAssertEqual(InputChecks.expect(ExpectedTarget(pid: 1, bundleId: "a.b"), for: StepCheck(points: [0])).front, nil)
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
    XCTAssertEqual(trace.checks, [StepCheck(points: [0, 1]), StepCheck(points: [1], ownerOnly: true, drop: true)])
  }

  func testADragWhoseDropPointChangedIsTakenBackAndReleasedWhereItStarted() {
    let (result, trace) = run(InputPlan.drag(from: from, to: to), points: [from, to], refuse: { _, check in check.drop })
    XCTAssertEqual(result.kind, .refused(covered))
    XCTAssertEqual(result.data?["partial"] as? Bool, true)
    XCTAssertEqual(result.data?["dragReturned"] as? Bool, true)
    // Out to the drop point, then back along the same even steps, and let go where it started — never where it was refused.
    let out = InputPlan.dragPath(from: from, to: to).map { InputStep.dragged(.left, $0) }
    let back = InputPlan.dragPath(from: to, to: from).map { InputStep.dragged(.left, $0) }
    XCTAssertEqual(trace.sent, [.move(from), .down(.left, from, clickState: 1)] + out + back + [.up(.left, from, clickState: 1)])
    XCTAssertFalse(trace.sent.contains(.up(.left, to, clickState: 1)))
    XCTAssertEqual(trace.checks.count, 2, "the way back is not looked at again: it only ever lets go")
    XCTAssertEqual(InputPlan.dragBack(from: to, to: from).last, .up(.left, from, clickState: 1))
  }

  func testADragRefusedBeforeItsPressPressesNothing() {
    let (result, trace) = run(InputPlan.drag(from: from, to: to), points: [from, to], refuse: { n, _ in n == 1 })
    XCTAssertEqual(result.kind, .refused(covered))
    XCTAssertEqual(trace.sent, [.move(from)])
    XCTAssertNil(result.data?["partial"])
  }

  // MARK: a stop

  func testAStopLetsGoOfTheButtonWhereItIsHeldEvenOnTheWayBack() {
    // Mid-drag: released where the pointer is, as the helper's own release (no modifiers).
    let (stopped, trace) = run(InputPlan.drag(from: from, to: to), points: [from, to], stopAfterSent: 4)
    XCTAssertEqual(stopped.kind, .stopped)
    XCTAssertEqual(trace.released, [.up(.left, InputPlan.dragPath(from: from, to: to)[1], clickState: 1)])
    // On the way back from a refused drop: released too, and the answer is the stop.
    let outSteps = InputPlan.dragPath(from: from, to: to).count
    let (back, backTrace) = run(InputPlan.drag(from: from, to: to), points: [from, to], refuse: { _, check in check.drop },
                                stopAfterSent: 2 + outSteps + 2)
    XCTAssertEqual(back.kind, .stopped)
    XCTAssertEqual(backTrace.released, [.up(.left, InputPlan.dragPath(from: to, to: from)[1], clickState: 1)])
    // Between two clicks nothing is held: nothing to release.
    let (between, betweenTrace) = run(InputPlan.click(at: p, button: .left, count: 2), points: [p], stopAfterSent: 3)
    XCTAssertEqual(between.kind, .stopped)
    XCTAssertTrue(betweenTrace.released.isEmpty)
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
}
