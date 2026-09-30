// The mouse events a click, a drag or a scroll is made of (docs/ARCHITECTURE.md §5.21, Phase C; plan §3.5). THE ONLY FILE THAT MAY
// CONSTRUCT A CGEvent, and it never posts one: MuxCodeComputerHelper/Input.swift is the only file that posts, after its own checks
// (HelperCoreTests' source scan). Constructing an event touches no input, so the tests build and read them freely.
//
// An action is a plan of steps (pure data), and each step becomes at most one event:
//   click   move to the point, then down/up (clickState 1); a double click adds down/up with clickState 2
//   drag    move to `from`, left down, a few interpolated left-dragged moves ending exactly on `to`, left up at `to`
//   scroll  move to the point, then line-unit wheel events of at most `maxLinesPerEvent` lines each
// Every event carries eventSourceUserData = "MUXCC" (KeyRules.ownEventTag), so the helper's own taps (the owner-activity mouse tap,
// the Stop key's Esc watch) can tell its events from the owner's, whatever source state macOS gives them.
//
// Looking again while an action goes (the review's finding 8; plan §3.5): every press, a drag's release and each scroll event is
// checked right before it is posted (InputChecks), not only the whole action before its first event — a double click's second press
// comes 100 ms after its first, a drag's drop up to half a second after its press, and a banner, a dialog, a window the first press
// opened or the Dock the move revealed would otherwise get the rest. A drag whose drop point is no longer the target's is taken back:
// dragged back to where it started — the last point found to be the target's, right before the press — and released there once that
// point is looked at again, which apps take as no drop (InputPlan.dragBack, InputRun.letGo); releasing where it is would drop onto
// whatever came over the point. A stop mid-drag lets go there too, never on the unchecked path between the two ends. A drop and where
// a drag lets go are held to the window the shot showed in front there, whatever its frame (the drag may move or resize the target's
// windows), and a drop also to the window the drag started on once the drag has moved it there — never another window of the app
// raised over either (the final review). The press or release that opens what is at its point (a double click's second press, a
// drag's drop, and where a drag lets go at its start: another item may have come under it) is marked `opens`: in Finder the item there
// is read again right before it (Input.swift, FinderRules.lookAgain).

import CoreGraphics
import Foundation

public enum MouseButton: String, Sendable, CaseIterable {
  case left
  case right
  case middle

  public var cgButton: CGMouseButton {
    switch self {
    case .left: return .left
    case .right: return .right
    case .middle: return .center
    }
  }

  public var downType: CGEventType {
    switch self {
    case .left: return .leftMouseDown
    case .right: return .rightMouseDown
    case .middle: return .otherMouseDown
    }
  }

  public var upType: CGEventType {
    switch self {
    case .left: return .leftMouseUp
    case .right: return .rightMouseUp
    case .middle: return .otherMouseUp
    }
  }

  public var draggedType: CGEventType {
    switch self {
    case .left: return .leftMouseDragged
    case .right: return .rightMouseDragged
    case .middle: return .otherMouseDragged
    }
  }
}

/// One step of an action.
public enum InputStep: Equatable, Sendable {
  case move(CGPoint)
  case down(MouseButton, CGPoint, clickState: Int)
  case up(MouseButton, CGPoint, clickState: Int)
  /// A move with the button held.
  case dragged(MouseButton, CGPoint)
  /// Lines; positive `dy` scrolls down (towards the end), positive `dx` right.
  case scroll(CGPoint, dx: Int32, dy: Int32)
  case pause(ms: Int)
}

public enum InputPlan {
  /// Pauses long enough for apps to see a move, a press and a release as separate things, and short enough that two clicks are one
  /// double click (macOS's shortest double-click interval is well over 150 ms).
  public static let settleMs = 30
  public static let pressMs = 40
  public static let doubleGapMs = 60
  public static let dragStepMs = 16
  public static let maxLinesPerEvent: Int32 = 5
  /// A drag's moves are at most this far apart, in points, and there are at least `minDragSteps` of them.
  public static let dragStepPoints: CGFloat = 24
  public static let minDragSteps = 4
  public static let maxDragSteps = 24
  /// A drag let go where it started (InputRun.letGo) while another window lies over that point too: looked at again this often, for at
  /// most this long by the clock from the first look (and one look past it), the button still down, before it is released there all
  /// the same.
  public static let coveredRecheckMs = 100
  public static let coveredWaitMs = 500

  public static func click(at point: CGPoint, button: MouseButton, count: Int) -> [InputStep] {
    var steps: [InputStep] = [.move(point), .pause(ms: settleMs), .down(button, point, clickState: 1), .pause(ms: pressMs),
                              .up(button, point, clickState: 1)]
    if count >= 2 {
      steps += [.pause(ms: doubleGapMs), .down(button, point, clickState: 2), .pause(ms: pressMs), .up(button, point, clickState: 2)]
    }
    return steps
  }

  public static func drag(from: CGPoint, to: CGPoint) -> [InputStep] {
    var steps: [InputStep] = [.move(from), .pause(ms: settleMs), .down(.left, from, clickState: 1), .pause(ms: pressMs * 2)]
    for point in dragPath(from: from, to: to) {
      steps += [.dragged(.left, point), .pause(ms: dragStepMs)]
    }
    steps += [.pause(ms: pressMs), .up(.left, to, clickState: 1)]
    return steps
  }

  /// The points a drag moves through after `from`: evenly spaced, at most `dragStepPoints` apart, `minDragSteps`…`maxDragSteps` of
  /// them, and the last one is exactly `to`.
  public static func dragPath(from: CGPoint, to: CGPoint) -> [CGPoint] {
    let distance = hypot(to.x - from.x, to.y - from.y)
    let count = min(max(Int((distance / dragStepPoints).rounded(.up)), minDragSteps), maxDragSteps)
    return (1...count).map { i in
      if i == count { return to }
      let t = CGFloat(i) / CGFloat(count)
      return CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t)
    }
  }

  public static func scroll(at point: CGPoint, dx: Int32, dy: Int32) -> [InputStep] {
    var steps: [InputStep] = [.move(point), .pause(ms: settleMs)]
    var restX = dx, restY = dy
    while restX != 0 || restY != 0 {
      let stepX = max(min(restX, maxLinesPerEvent), -maxLinesPerEvent)
      let stepY = max(min(restY, maxLinesPerEvent), -maxLinesPerEvent)
      steps += [.scroll(point, dx: stepX, dy: stepY), .pause(ms: dragStepMs)]
      restX -= stepX
      restY -= stepY
    }
    return steps
  }

  /// A drag taken back (InputChecks): from where the pointer is (`at`, the drop point that was refused) back to where the drag started,
  /// through the same even steps — never released where it is. The button stays down: InputRun lets go at `start` once it has looked
  /// at it again (InputRun.letGo).
  public static func dragBack(from at: CGPoint, to start: CGPoint) -> [InputStep] {
    var steps: [InputStep] = []
    for point in dragPath(from: at, to: start) {
      steps += [.dragged(.left, point), .pause(ms: dragStepMs)]
    }
    steps += [.pause(ms: pressMs)]
    return steps
  }

  /// The points an action's steps put the pointer on, in order (what the helper re-hit-tests before it posts anything).
  public static func points(_ steps: [InputStep]) -> [CGPoint] {
    steps.compactMap { step in
      switch step {
      case .move(let p), .down(_, let p, _), .up(_, let p, _), .dragged(_, let p), .scroll(let p, _, _): return p
      case .pause: return nil
      }
    }
  }

  /// Every point an action may put the pointer on: its own steps' and, for a drag (`points` its from and to), the way back of a
  /// take-back (`dragBack` from the drop point) — a stop's move straight back to the start lands on the start alone. What
  /// Targeting.pathRefusal looks at before anything is posted (the re-review: a hot corner on the way).
  public static func pointerPath(_ steps: [InputStep], points: [CGPoint]) -> [CGPoint] {
    var path = self.points(steps)
    let drags = steps.contains { if case .dragged = $0 { return true } else { return false } }
    if drags, points.count == 2 { path += self.points(dragBack(from: points[1], to: points[0])) }
    return path
  }
}

/// What the helper looks at again right before one step of an action goes (the review's finding 8).
public struct StepCheck: Equatable, Sendable {
  /// The action's points (indices into its `points`) that must still be the expected app's.
  public let points: [Int]
  /// The window the shot showed in front at each point, whatever its frame now — not the screenshot's frames: the drop at the end of a
  /// drag and where a drag lets go, since the drag may itself have moved or resized the target's windows (a window dragged by its title
  /// bar or a corner); at those, the window the drag started on also counts, found moved (InputChecks.expect: `draggedWindow`). Any
  /// other window there — another app's, or another of the target's raised over the point mid-drag — refuses it (the final review:
  /// they were looked at by owner only, and a Finder window raised with an app's icon at the drop took the file).
  public let anyFrame: Bool
  /// A drop: the drag's image (a window at the dragging layer of the target's, or the Window Server's) is not what takes it, and a menu
  /// there is not read (a drop onto a menu is refused: a look there is the window list, and in Finder the item read within 300 ms, so
  /// the wait over a covered start is bounded).
  public let drop: Bool
  /// The press or release that opens what is at its point — a double click's second press, a drag's drop, where a drag lets go at
  /// its start —: in Finder the item there is read again right before it goes (Input.swift, FinderRules.lookAgain; the final review).
  public let opens: Bool
  /// Where a drag lets go at its start (InputRun.startCheck): in Finder the release there goes only on the very item the drag started
  /// on, holding still, or on no item (the final review's re-check: a drag that scrolled the view, or a folder spring-loaded while it
  /// hovered, moves another item under the start too).
  public let start: Bool
  /// A drag's press: the control at its start is read again right before it (Input.swift, AX.startControl; the fourth review). The
  /// first read came before any event, while the pointer was elsewhere, and the move to the start can reveal a control there — a tab's
  /// close button, a row's Archive and Delete icons, a card's edit pencil — which would take this press, and a take-back's or a stop's
  /// release there after it (a click).
  public let startsDrag: Bool

  public init(points: [Int], anyFrame: Bool = false, drop: Bool = false, opens: Bool = false, start: Bool = false, startsDrag: Bool = false) {
    self.points = points
    self.anyFrame = anyFrame
    self.drop = drop
    self.opens = opens
    self.start = start
    self.startsDrag = startsDrag
  }

  /// Which release or press Finder's second read is for (FinderRules.lookAgainRefusal).
  public var finderMoment: FinderMoment { start ? .letGo : drop ? .drop : .secondPress }
}

public enum InputChecks {
  /// Which steps are checked right before they go, by index into `steps`, and against which of the action's `points`: every press
  /// (all the points: a drag's press commits it to its drop, so both ends are looked at again then, and the control at its start —
  /// `startsDrag` —; a double click's second press is the one that opens), each scroll event (its point), and a release after drags —
  /// the drop — (its point, the window in front there whatever its frame, and it opens). Unchecked: the move (the whole check before
  /// the first event covered it), a click's release (it goes to the window that took the press, whatever is there then), a drag's
  /// moves (the same).
  public static func checks(_ steps: [InputStep], points: [CGPoint]) -> [Int: StepCheck] {
    var out: [Int: StepCheck] = [:]
    var dragged = false
    let all = Array(points.indices)
    let at = { (p: CGPoint) in points.indices.filter { points[$0] == p } }
    // A drag's plan: its press (the first one) starts it.
    let drags = steps.contains { if case .dragged = $0 { return true } else { return false } }
    var pressed = false
    for (i, step) in steps.enumerated() {
      switch step {
      case .down(_, _, let clickState):
        out[i] = StepCheck(points: all, opens: clickState >= 2, startsDrag: drags && !pressed)
        pressed = true
      case .scroll(let p, _, _):
        out[i] = StepCheck(points: at(p))
      case .dragged:
        dragged = true
      case .up(_, let p, _) where dragged:
        out[i] = StepCheck(points: at(p), anyFrame: true, drop: true, opens: true)
      case .up, .move, .pause:
        break
      }
    }
    return out
  }

  /// The expected target for a check: the action's own, held to the check's points (`front` one per point, in order); at a drop and
  /// where a drag lets go (`anyFrame`), the window in front at each point without the shot's frames, and the window the drag started on
  /// (the shot's front window at the action's first point, with its frame then: `draggedWindow`), which takes the drop only once the
  /// drag has moved or resized it. Main named no front windows: the owner alone, as before.
  public static func expect(_ expect: ExpectedTarget, for check: StepCheck) -> ExpectedTarget {
    let front = expect.front.map { front in check.points.compactMap { $0 < front.count ? front[$0] : nil } }
    guard check.anyFrame else { return ExpectedTarget(pid: expect.pid, bundleId: expect.bundleId, windows: expect.windows, front: front) }
    let started = expect.front?.first.flatMap { id in expect.windows?.first { $0.id == id } }
    return ExpectedTarget(pid: expect.pid, bundleId: expect.bundleId, front: front, draggedWindow: started)
  }

  /// Whether a step that already went did something beyond moving the pointer (a press, a scroll): a refusal after it is partial, and
  /// main says part of the action may have happened (`e.data.partial`).
  public static func acted(_ step: InputStep) -> Bool {
    switch step {
    case .down, .scroll: return true
    case .up, .dragged, .move, .pause: return false
    }
  }
}

public enum InputEvents {
  /// "MUXCC", on every event the helper makes.
  public static let tag: Int64 = KeyRules.ownEventTag

  /// The modifier flags a click holds: cmd, shift, option, ctrl, fn. nil for anything else (bad_request).
  public static func flags(_ mods: [String]) -> CGEventFlags? {
    var flags: CGEventFlags = []
    for mod in mods {
      switch mod {
      case "cmd": flags.insert(.maskCommand)
      case "shift": flags.insert(.maskShift)
      case "option": flags.insert(.maskAlternate)
      case "ctrl": flags.insert(.maskControl)
      case "fn": flags.insert(.maskSecondaryFn)
      default: return nil
      }
    }
    return flags
  }

  /// The event for one step, tagged; nil for a pause (or if CoreGraphics makes none). `flags` go on presses, releases and drags.
  /// Never posts.
  public static func event(for step: InputStep, flags: CGEventFlags = [], source: CGEventSource?) -> CGEvent? {
    let event: CGEvent?
    switch step {
    case .pause:
      return nil
    case .move(let p):
      event = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: p, mouseButton: .left)
    case .down(let button, let p, let clickState), .up(let button, let p, let clickState):
      let isDown: Bool
      if case .down = step { isDown = true } else { isDown = false }
      event = CGEvent(mouseEventSource: source, mouseType: isDown ? button.downType : button.upType, mouseCursorPosition: p,
                      mouseButton: button.cgButton)
      event?.setIntegerValueField(.mouseEventClickState, value: Int64(clickState))
      event?.flags = flags
    case .dragged(let button, let p):
      event = CGEvent(mouseEventSource: source, mouseType: button.draggedType, mouseCursorPosition: p, mouseButton: button.cgButton)
      event?.flags = flags
    case .scroll(let p, let dx, let dy):
      // CoreGraphics' wheel 1 is vertical with positive UP, wheel 2 horizontal with positive LEFT: the wire's down/right are negative.
      event = CGEvent(scrollWheelEvent2Source: source, units: .line, wheelCount: 2, wheel1: -dy, wheel2: -dx, wheel3: 0)
      event?.location = p
    }
    guard let event else { return nil }
    if case .middle = buttonOf(step) { event.setIntegerValueField(.mouseEventButtonNumber, value: 2) }
    event.setIntegerValueField(.eventSourceUserData, value: tag)
    return event
  }

  private static func buttonOf(_ step: InputStep) -> MouseButton? {
    switch step {
    case .down(let b, _, _), .up(let b, _, _), .dragged(let b, _): return b
    default: return nil
    }
  }
}
