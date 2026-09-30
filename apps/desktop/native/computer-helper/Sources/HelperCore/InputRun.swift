// How an action's steps go out, one by one (docs/ARCHITECTURE.md §5.21, Phase C; the review's finding 8). Pure: Input.swift hands it
// the stop flag, the check (Targets.refusal, live), the door that posts (its own `post`) and the pause, and does nothing else between
// two events; HelperCoreTests drive it with fakes, so nothing here ever posts.
//
// In order, for each step: a stop (the generation moved: `stop`, a disconnect, the dead-man switch, the helper's exit) ends the action
// — a click's press is let go where it is (the point its press was checked at), a DRAG's button is let go where the drag started (see
// below), never on the unchecked path (`stopped`); a pause pauses; a step InputChecks names is looked at again right before it goes —
// refused, the action ends with that refusal and what is there, `partial` when a press or a scroll already went; a drop refused is
// taken back instead: dragged back to where the drag started (InputPlan.dragBack; unchecked, and still stoppable) and let go there,
// then answered with its refusal and `partial`. A stop is asked about again once a look has passed, right before its step goes: a look
// can take up to 300 ms (in Finder the item read again, then the window list), and a stop that came meanwhile stops that step — a drop
// or a double click's second press — rather than the next one (the final review's re-check); a drop whose look found a gap of the
// very view the drag started in is let go there instead, as the helper's own release (`dropInOwnView`, `letGoAtDrop`; the fifth
// review: the change under the drop point has most likely brought another item under the start). The helper never leaves a button
// down.
//
// A drag is only ever let go at its drop point, once that is looked at again (the drop), or where it started (the re-review of the
// review's fixes: a stop used to let go wherever the pointer was on the straight path between the two ends, which nothing checks — over
// another app's window lying between them, or one step short of a drop point just refused). Letting go where it started (`letGo`):
// straight there from wherever the pointer is (one move, no pause, so a Stop stays immediate), then that point looked at again as a
// drop is — the window the shot showed there, whatever its frame, past the drag's own image, and in Finder the item there, which must
// be the very one the drag started on, holding still, or no item (the final review's re-check: a drag that scrolled the view or
// spring-loaded a folder moves another item under the start as well, and a release on it moves the file into it or opens it with it)
// — and released there, which apps take as no drop (`dragReturned`). A window that came over the start as well (the owner raised one
// over both ends, or another of the app's), or another item there, is waited out, the button still down, looking again every
// `InputPlan.coveredRecheckMs` for at most `InputPlan.coveredWaitMs` BY THE CLOCK from the first look (the final review: it counted
// looks, and six slow ones could outlast the helper's exit drain; a look there is the window list, never a menu, and in Finder the item
// read again within 300 ms); still there then, it is released there all the same — the helper never leaves a button down, and knows no
// other point of that window it has read — and said: `dropCovered`, with what was there (`droppedOn`, a window; `droppedOnItem`, the
// item in Finder), never `dragReturned`.

import CoreGraphics
import Foundation

public struct InputRunResult {
  public enum Kind: Equatable, Sendable {
    case done
    case stopped
    case refused(HelperFailure)
  }

  public let kind: Kind
  /// A refusal's `e.data`: what the check found (`hit`), and `partial` / `dragReturned` / `dropCovered` + `droppedOn` when part of the
  /// action went; a stopped drag's: `dragReturned`, or `dropCovered` + `droppedOn` / `droppedOnItem`, or `letGoAtDrop` (let go at its
  /// drop point, a gap of the view it started in: `dropInOwnView`; the fifth review).
  public let data: [String: Any]?

  public init(kind: Kind, data: [String: Any]? = nil) {
    self.kind = kind
    self.data = data
  }
}

public enum InputRun {
  /// Runs `steps` (an InputPlan) for the action at `points`: `stopped` is asked before every step; `check` looks again at the points
  /// of a step InputChecks names (nil: they are still the expected app's); `send` posts one step — `release` true for a step the
  /// helper makes on its own (a stop's, a refusal's, a drag let go where it started), which carries none of the action's modifiers;
  /// `pause` sleeps; `clock` is a monotonic clock in milliseconds (the wait over a covered start is bounded by it).
  /// `dropInOwnView`: asked when a stop came during a drop's look that passed — whether that look found no item at the drop point, in
  /// the very view the drag started in (in Finder, `FinderLookAgain.ownView`: the file is already in the folder that view shows). A
  /// stop then lets go right there, at once, as the helper's own release (`letGoAtDrop`), not where the drag started (the fifth
  /// review): the view changed under the drop point while the drag stayed in it — it scrolled, or a folder spring-loaded in place —,
  /// and the same change has most likely brought another item under the start, where a release moves the file into it or opens it.
  public static func run(steps: [InputStep], points: [CGPoint], stopped: () -> Bool,
                         check: (StepCheck) -> (HelperFailure, [String: Any]?)?,
                         send: (_ step: InputStep, _ release: Bool) -> Void, pause: (Int) -> Void, clock: () -> Double,
                         dropInOwnView: () -> Bool = { false }) -> InputRunResult {
    let checks = InputChecks.checks(steps, points: points)
    var plan: [(check: StepCheck?, step: InputStep)] = steps.enumerated().map { (checks[$0.offset], $0.element) }
    var held: (button: MouseButton, at: CGPoint)?
    // A drag's moves went with the button held: its drag may have begun, and it is let go only where it started (`letGo`).
    var dragging = false
    var acted = false
    var takenBack: (failure: HelperFailure, data: [String: Any])?
    var next = 0
    // A stop ends the action where it is: a drag's button let go where the drag started, a click's where it pressed.
    func stop() -> InputRunResult {
      guard let held else { return InputRunResult(kind: .stopped) }
      if dragging, let start = points.first {
        return InputRunResult(kind: .stopped, data: letGo(held.button, at: start, from: held.at, check: check, send: send, pause: pause, clock: clock))
      }
      send(.up(held.button, held.at, clickState: 1), true)
      return InputRunResult(kind: .stopped)
    }
    while next < plan.count {
      let (named, step) = plan[next]
      next += 1
      if stopped() { return stop() }
      if case .pause(let ms) = step {
        pause(ms)
        continue
      }
      if let named, let (failure, found) = check(named) {
        var data = found ?? [:]
        if acted { data["partial"] = true }
        if named.drop, let drag = held, let start = points.first {
          // The drop point is no longer the target's: back to where the drag started, and let go there (after the way back).
          data["partial"] = true
          takenBack = (failure, data)
          plan = InputPlan.dragBack(from: drag.at, to: start).map { (nil, $0) }
          next = 0
          continue
        }
        if let held { send(.up(held.button, held.at, clickState: 1), true) }
        return InputRunResult(kind: .refused(failure), data: data)
      }
      // A check can take a while (in Finder the item read again, up to 300 ms, then the window list): a stop that came meanwhile stops
      // the step it was for — a drop is let go where the drag started instead, a double click's second press never goes (the final
      // review's re-check) —, but a drop whose look found a gap of the very view the drag started in is let go right there: the
      // file stays in its folder, where the start most likely shows another item by now (`dropInOwnView`; the fifth review).
      if let named, stopped() {
        if named.drop, !named.start, dragging, let drag = held, case .up(_, let at, _) = step, dropInOwnView() {
          send(.up(drag.button, at, clickState: 1), true)
          return InputRunResult(kind: .stopped, data: ["dragReturned": false, "letGoAtDrop": true])
        }
        return stop()
      }
      switch step {
      case .down(let button, let p, _):
        held = (button, p)
      case .dragged(let button, let p):
        held = (button, p)
        dragging = true
      case .up:
        held = nil
        dragging = false
      case .move, .scroll, .pause:
        break
      }
      send(step, false)
      if InputChecks.acted(step) { acted = true }
    }
    if let takenBack {
      // The way back ended where the drag started, the button still down: let go there, looked at again first.
      var data = takenBack.data
      if let held, let start = points.first {
        data.merge(letGo(held.button, at: start, from: held.at, check: check, send: send, pause: pause, clock: clock)) { _, new in new }
      }
      return InputRunResult(kind: .refused(takenBack.failure), data: data)
    }
    return InputRunResult(kind: .done)
  }

  /// What a drag's start is looked at again with before its button is let go there: the drop's own check at the action's first point
  /// (`from`) — the window the shot showed there, whatever its frame, past the drag's own image — and, since a release on another item
  /// there opens it or drops into it, Finder's item there read again (`opens`, `start`: the very item the drag started on, or none).
  public static let startCheck = StepCheck(points: [0], anyFrame: true, drop: true, opens: true, start: true)

  /// The pause before the next look at a covered start: `coveredRecheckMs`, never past the wait's end (`deadline`, ms).
  public static func coveredPause(now: Double, deadline: Double) -> Int {
    max(0, min(InputPlan.coveredRecheckMs, Int((deadline - now).rounded(.up))))
  }

  /// Lets go of a drag's button where the drag started (`start`, the last point found to be the target's, right before its press):
  /// from `at`, straight there (the helper's own move, no pause), looked at again (`startCheck`), and released. Covered there too, the
  /// button stays down and the start is looked at again every `coveredRecheckMs` until `coveredWaitMs` have gone by on `clock` since
  /// the first look (no stop cuts that short: it is bounded, and a release now would drop onto what came over it) — so the button is
  /// let go at most the wait and one look after that first look, however long a look takes; still covered, it is released all the
  /// same. Answers what happened, for `e.data`: `dragReturned` — or `dropCovered` with what was there (`droppedOn`, the check's `hit`:
  /// a window; `droppedOnItem`, its `item`: another item in Finder, or one it couldn't read).
  static func letGo(_ button: MouseButton, at start: CGPoint, from at: CGPoint, check: (StepCheck) -> (HelperFailure, [String: Any]?)?,
                    send: (_ step: InputStep, _ release: Bool) -> Void, pause: (Int) -> Void, clock: () -> Double) -> [String: Any] {
    if at != start { send(.dragged(button, start), true) }
    let deadline = clock() + Double(InputPlan.coveredWaitMs)
    var found = check(startCheck)
    while found != nil && clock() < deadline {
      pause(coveredPause(now: clock(), deadline: deadline))
      found = check(startCheck)
    }
    send(.up(button, start, clickState: 1), true)
    guard let found else { return ["dragReturned": true] }
    var data: [String: Any] = ["dragReturned": false, "dropCovered": true]
    if let hit = found.1?["hit"] { data["droppedOn"] = hit }
    if let item = found.1?["item"] { data["droppedOnItem"] = item }
    return data
  }
}
