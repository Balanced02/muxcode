// How an action's steps go out, one by one (docs/ARCHITECTURE.md §5.21, Phase C; the review's finding 8). Pure: Input.swift hands it
// the stop flag, the check (Targets.refusal, live), the door that posts (its own `post`) and the pause, and does nothing else between
// two events; HelperCoreTests drive it with fakes, so nothing here ever posts.
//
// In order, for each step: a stop (the generation moved: `stop`, a disconnect, the dead-man switch) ends the action, releasing any
// button it holds where it holds it (`stopped`); a pause pauses; a step InputChecks names is looked at again right before it goes —
// refused, the action ends with that refusal and what is there, `partial` when a press or a scroll already went; a drop refused is
// taken back instead: dragged back to where the drag started and released there (InputPlan.dragBack; unchecked, and still stoppable),
// then answered with its refusal, `partial` and `dragReturned`. The helper never leaves a button down.

import CoreGraphics
import Foundation

public struct InputRunResult {
  public enum Kind: Equatable, Sendable {
    case done
    case stopped
    case refused(HelperFailure)
  }

  public let kind: Kind
  /// A refusal's `e.data`: what the check found (`hit`), and `partial` / `dragReturned` when part of the action went.
  public let data: [String: Any]?

  public init(kind: Kind, data: [String: Any]? = nil) {
    self.kind = kind
    self.data = data
  }
}

public enum InputRun {
  /// Runs `steps` (an InputPlan) for the action at `points`: `stopped` is asked before every step; `check` looks again at the points
  /// of a step InputChecks names (nil: they are still the expected app's); `send` posts one step — `release` true for a release the
  /// helper makes on its own (a stop's, a refusal's), which carries none of the action's modifiers; `pause` sleeps.
  public static func run(steps: [InputStep], points: [CGPoint], stopped: () -> Bool,
                         check: (StepCheck) -> (HelperFailure, [String: Any]?)?,
                         send: (_ step: InputStep, _ release: Bool) -> Void, pause: (Int) -> Void) -> InputRunResult {
    let checks = InputChecks.checks(steps, points: points)
    var plan: [(check: StepCheck?, step: InputStep)] = steps.enumerated().map { (checks[$0.offset], $0.element) }
    var held: (button: MouseButton, at: CGPoint)?
    var acted = false
    var takenBack: (failure: HelperFailure, data: [String: Any])?
    var next = 0
    while next < plan.count {
      let (named, step) = plan[next]
      next += 1
      if stopped() {
        if let held { send(.up(held.button, held.at, clickState: 1), true) }
        return InputRunResult(kind: .stopped)
      }
      if case .pause(let ms) = step {
        pause(ms)
        continue
      }
      if let named, let (failure, found) = check(named) {
        var data = found ?? [:]
        if acted { data["partial"] = true }
        if named.drop, let drag = held, let start = points.first {
          // The drop point is no longer the target's: back to where the drag started, and let go there.
          data["partial"] = true
          data["dragReturned"] = true
          takenBack = (failure, data)
          plan = InputPlan.dragBack(from: drag.at, to: start).map { (nil, $0) }
          next = 0
          continue
        }
        if let held { send(.up(held.button, held.at, clickState: 1), true) }
        return InputRunResult(kind: .refused(failure), data: data)
      }
      switch step {
      case .down(let button, let p, _), .dragged(let button, let p):
        held = (button, p)
      case .up:
        held = nil
      case .move, .scroll, .pause:
        break
      }
      send(step, false)
      if InputChecks.acted(step) { acted = true }
    }
    if let takenBack { return InputRunResult(kind: .refused(takenBack.failure), data: takenBack.data) }
    return InputRunResult(kind: .done)
  }
}
