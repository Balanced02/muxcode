// The review's finding 21 (docs/ARCHITECTURE.md §5.21): the helper's exit — `quit`, SIGTERM, the idle exit — cancels the action in
// flight and waits, bounded, until it has let go of the button it holds, before the process ends. HelperCore's ActionLane with
// InputRun over a real drag plan (its real pauses), driven with fakes: the steps are only recorded here, NEVER posted.
import CoreGraphics
import Foundation
import XCTest
@testable import HelperCore

/// What a run sent, from the lane's thread, read from the test's.
final class SentSteps: @unchecked Sendable {
  private let lock = NSLock()
  private var steps: [(step: InputStep, release: Bool)] = []

  func append(_ step: InputStep, release: Bool) {
    lock.lock()
    steps.append((step, release))
    lock.unlock()
  }

  var all: [(step: InputStep, release: Bool)] {
    lock.lock()
    defer { lock.unlock() }
    return steps
  }
}

final class ActionLaneTests: XCTestCase {
  let from = CGPoint(x: 100, y: 100), to = CGPoint(x: 300, y: 100)

  /// A drag on a lane, as Input.swift runs one: `pressed` is signalled once its button is down (`moved`: once it has made its first
  /// move with it).
  func startDrag(on lane: ActionLane, sent: SentSteps, pressed: DispatchSemaphore, done: DispatchSemaphore, moved: Bool = false) {
    let plan = InputPlan.drag(from: from, to: to)
    let points = [from, to]
    lane.run({ stopped in
      let result = InputRun.run(steps: plan, points: points, stopped: stopped, check: { _ in nil },
                                send: { step, release in
                                  sent.append(step, release: release)
                                  if case .down = step, !moved { pressed.signal() }
                                  if case .dragged = step, moved, !release, sent.all.filter({ if case .dragged = $0.step { return true } else { return false } }).count == 1 {
                                    pressed.signal()
                                  }
                                },
                                pause: { usleep(useconds_t(max($0, 0) * 1000)) }, clock: { ProcessInfo.processInfo.systemUptime * 1000 })
      XCTAssertEqual(result.kind, .stopped)
      done.signal()
    }, cancelled: { XCTFail("the drag was asked for before the cancel") })
  }

  /// The exit's drain: the drag holding its button is stopped, and its release is sent BEFORE cancelAndDrain returns — so the
  /// `exit(0)` after it never ends the process with the button down.
  func testTheExitWaitsForAHeldButtonToBeLetGo() {
    let lane = ActionLane(label: "test.input")
    let sent = SentSteps()
    let pressed = DispatchSemaphore(value: 0)
    let done = DispatchSemaphore(value: 0)
    startDrag(on: lane, sent: sent, pressed: pressed, done: done)
    XCTAssertEqual(pressed.wait(timeout: .now() + 5), .success)
    // The drag now sleeps 80 ms after its press: a plain exit here would leave the button down.
    XCTAssertTrue(lane.cancelAndDrain(timeout: 2))
    let atReturn = sent.all
    guard case .up(.left, _, clickState: 1)? = atReturn.last?.step else { return XCTFail("the button was still down: \(atReturn.map(\.step))") }
    XCTAssertEqual(atReturn.last?.release, true)   // the helper's own release: no modifiers
    XCTAssertEqual(atReturn.filter { if case .up = $0.step { return true } else { return false } }.count, 1)
    XCTAssertEqual(done.wait(timeout: .now() + 1), .success)
  }

  /// The re-review: an exit mid-drag — the button down and the pointer on its way — lets go where the drag started, not on the path,
  /// and still before cancelAndDrain returns.
  func testTheExitMidDragLetsGoWhereTheDragStarted() {
    let lane = ActionLane(label: "test.input.moving")
    let sent = SentSteps()
    let moving = DispatchSemaphore(value: 0)
    let done = DispatchSemaphore(value: 0)
    startDrag(on: lane, sent: sent, pressed: moving, done: done, moved: true)
    XCTAssertEqual(moving.wait(timeout: .now() + 5), .success)
    XCTAssertTrue(lane.cancelAndDrain(timeout: 2))
    let atReturn = sent.all
    XCTAssertEqual(atReturn.suffix(2).map(\.step), [.dragged(.left, from), .up(.left, from, clickState: 1)])
    XCTAssertEqual(atReturn.suffix(2).map(\.release), [true, true])
    XCTAssertEqual(atReturn.filter { if case .up = $0.step { return true } else { return false } }.count, 1)
    XCTAssertEqual(done.wait(timeout: .now() + 1), .success)
  }

  /// An action asked for before a cancel that hasn't started yet answers `stopped` without running; one asked after runs.
  func testACancelledActionThatHadNotStartedNeverRuns() {
    let lane = ActionLane(label: "test.queued")
    let gate = DispatchSemaphore(value: 0)
    let ran = SentSteps()
    let answered = DispatchSemaphore(value: 0)
    let first = DispatchSemaphore(value: 0)
    lane.run({ _ in
      first.signal()
      gate.wait()
    }, cancelled: { XCTFail("the first one had started") })
    lane.run({ _ in ran.append(.move(.zero), release: false) }, cancelled: { answered.signal() })
    XCTAssertEqual(first.wait(timeout: .now() + 2), .success)
    lane.cancel()
    gate.signal()
    XCTAssertEqual(answered.wait(timeout: .now() + 2), .success)
    XCTAssertTrue(ran.all.isEmpty)
    let after = DispatchSemaphore(value: 0)
    lane.run({ stopped in
      XCTAssertFalse(stopped())
      after.signal()
    }, cancelled: { XCTFail("asked after the cancel") })
    XCTAssertEqual(after.wait(timeout: .now() + 2), .success)
  }

  /// The wait is bounded: an action that doesn't end in time (an Accessibility read of a hung app, before any press) doesn't hold
  /// the exit up past `timeout`, and nothing it held needs letting go then.
  func testTheWaitIsBounded() {
    let lane = ActionLane(label: "test.slow")
    let started = DispatchSemaphore(value: 0)
    lane.run({ _ in
      started.signal()
      usleep(1_500_000)
    }, cancelled: {})
    XCTAssertEqual(started.wait(timeout: .now() + 2), .success)
    let begun = Date()
    XCTAssertFalse(lane.cancelAndDrain(timeout: 0.1))
    XCTAssertLessThan(Date().timeIntervalSince(begun), 1.0)
    XCTAssertTrue(ActionLane(label: "test.idle").cancelAndDrain(timeout: 0.1))   // nothing running: at once
  }
}
