// What a drag never starts on (docs/ARCHITECTURE.md §5.21, Phase C; the re-check's review): a control that tracks the mouse.
// A drag taken back, or stopped (the owner's Stop, a take-back, the helper's exit), is let go where it started (InputRun.letGo), and a
// control there — a button, a checkbox, a radio button, a pop-up or menu button, a disclosure triangle, a stepper, a menu item — takes
// a press, a move out and back and a release inside it as a click: AppKit's cell tracking fires the action on a mouse-up inside the
// control, a SwiftUI button does the same, and an HTML element that gets the mousedown and the mouseup gets a click. So a Stop meant to
// prevent an action pressed the control the drag started on (a reminder's completion circle, a toolbar's Back button), and main
// answered DRAG_TAKEN_BACK, "usually nothing is dropped then". Such a drag does nothing useful either: its drop is a release outside
// the control, which the control takes as no click. So the element under a drag's start and its parents, a few steps up to the window
// or the web page, are read before the first event (AX.startControl) and a drag starting on one is refused (`control`, `e.data`
// {role, at: 'start'}), nothing posted — and read again right before the drag's press (StepCheck.startsDrag; the fourth review: the
// move to the start can reveal a control there, a tab's close button, a row's Archive icon), refused the same way before the press.
// Each read comes only once the window at the start is looked at again and found the expected app's, as the shot showed it
// (`startLook`; the fifth review): another app's window raised over the start since is refused as covered, its element never read.
// A tab (subrole AXTabButton) is not refused: a tab is chosen on its press, and dragging one
// reorders it (its close button is a button of its own, under the point first). What can't be read goes as before: an app that
// answers nothing through Accessibility would otherwise take no drag at all.
// Two roles are refused only outside a web page (the fourth review), and the walk goes on past them, as far as a page's elements nest
// (`pageSteps`), to learn whether one holds them — a read that fails on the way, or a walk that runs out, refuses them:
//   - a link (AXLink): outside a page it is a text view's link (Notes, TextEdit, Mail's compose) or a SwiftUI Link, and a press and a
//     release on it — a Stop in the moment between the drag's press and its first move, or a take-back — opens it in the default
//     browser, an app the session may not be allowed; inside a page a card or a row is often a link (a board's card, an issue's row),
//     and a link the page lets drag starts a drag session, which a release where it started drops onto its own page, loading nothing;
//   - a button that says it is dragged (its role description, help or description names dragging: `saysDragged`): dnd-kit puts
//     role="button" and aria-roledescription "draggable" (or "sortable") on the whole item it drags, react-beautiful-dnd and its forks
//     role="button" and lift instructions ("Press space bar to start a drag…", aria-describedby: AXHelp) on the handle, and Chrome and
//     WebKit read them as AXButton — so every reorder of cards or blocks in such a page or Electron app was refused, though these
//     libraries swallow the click after a drag. A native button (AppKit, SwiftUI) stays refused, whatever it says.
// Left as it is: a web page's element that is no control by its role but listens for clicks itself (a `<div>` with a click handler:
// AXGroup, AXStaticText) still takes a take-back's or a stop's release at the start as a click — its role says nothing of the handler,
// and refusing every such start would refuse every drag on a page (the final verification of the re-check's review); so does a web
// page's link that the page doesn't let drag (draggable="false", a `<span role="link">`), and one pressed and released by a Stop
// before the drag's first move (the fourth review: a page's cards and rows are links too often to refuse them); and a page's button
// that says it is dragged but still acts on a click of its own. Pure: AX.swift reads.

import Foundation

public enum ControlRules {
  /// The roles that track the mouse between a press and a release, and act on a release inside them (a link: outside a web page only).
  public static let trackingRoles: Set<String> = [
    "AXButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXDisclosureTriangle", "AXIncrementor", "AXMenuItem",
    "AXMenuBarItem", linkRole,
  ]
  /// A tab: chosen on its press, never on its release (the role is AXRadioButton).
  public static let tabSubrole = "AXTabButton"
  /// Where the walk up stops: the window, the application, a web page (what is above a page's element is the browser's own frame).
  public static let stopRoles: Set<String> = ["AXWindow", "AXApplication", webAreaRole]
  public static let webAreaRole = "AXWebArea"
  public static let linkRole = "AXLink"
  public static let buttonRole = "AXButton"
  /// How far up the walk looks for a control: an HTML button's text, its span, the button; a SwiftUI button's label and the button.
  public static let maxSteps = 6
  /// How far up the walk goes past a link or a button that says it is dragged, to learn whether a web page holds it: as far as a
  /// page's own elements nest (PageRules reads as far).
  public static let pageSteps = PageRules.maxSteps
  /// What a web page says of an element it lets drag (lowercased, anywhere in its role description, help or description): dnd-kit's
  /// "draggable" and "sortable", a drag handle's label, react-beautiful-dnd's lift instructions ("…to start a drag…").
  public static let draggedWords = ["drag", "sortable"]

  /// Whether an element says it is dragged: its role description (aria-roledescription), help (aria-describedby) or description
  /// (aria-label) names dragging. What wasn't read says nothing.
  public static func saysDragged(roleDescription: AXRead<String>, help: AXRead<String>, description: AXRead<String>) -> Bool {
    [roleDescription, help, description].contains { read in
      guard case .value(let text) = read else { return false }
      let lower = text.lowercased()
      return draggedWords.contains { lower.contains($0) }
    }
  }

  /// The control a drag's start is on (its role), walking up from the element under the point (`role`, `subrole` and `parent` of each;
  /// `dragged`: whether a button says it is dragged, `saysDragged`): the first tracking control within `maxSteps`, before a stop role;
  /// nil when there is none there — or a read failed on the way, which goes as before (see the header). A link, or a button that says it
  /// is dragged, is the control only outside a web page: the walk goes on past it, up to `pageSteps`, and a web area above it lets it go;
  /// the window, the application, nothing above, a failed read or the walk running out refuse it (a control found above it within
  /// `maxSteps` refuses the drag as that control).
  public static func startControl<Element>(from start: Element, maxSteps: Int = maxSteps, pageSteps: Int = pageSteps,
                                           role: (Element) -> AXRead<String>, subrole: (Element) -> AXRead<String>,
                                           parent: (Element) -> AXRead<Element>, dragged: (Element) -> Bool) -> String? {
    var here = start
    // A link, or a button that says it is dragged, waiting to learn whether a web page holds it.
    var pending: String?
    var step = 0
    while true {
      guard case .value(let r) = role(here) else { return pending }
      if r == webAreaRole { return nil }
      if stopRoles.contains(r) { return pending }
      if step < maxSteps, trackingRoles.contains(r) {
        if case .value(let sub) = subrole(here), sub == tabSubrole {
          if pending == nil { return nil }
        } else if r == linkRole || (r == buttonRole && dragged(here)) {
          if pending == nil { pending = r }
        } else {
          return r
        }
      }
      step += 1
      if step >= (pending == nil ? maxSteps : max(maxSteps, pageSteps)) { return pending }
      guard case .value(let up) = parent(here) else { return pending }
      here = up
    }
  }

  /// The refusal of a drag that starts on `role` (`control`).
  public static func failure(role: String) -> HelperFailure {
    HelperFailure(.control, "The drag starts on a control (\(role)): let go there, as a take-back or a stop does, it would be pressed.")
  }

  /// What a drag's start is held to right before its control is read (`startLook`'s `window`): the action's first point alone, the
  /// window the shot showed in front there, as the shot showed it (InputChecks.expect).
  public static let startWindow = StepCheck(points: [0])

  /// A drag's start looked at for a control (Input.swift: before the first event, step 3d, and right before the drag's press): the
  /// window there first (`window`: Targets.refusal at the start, `startWindow`), and only once it is the expected app's, as the shot
  /// showed it, the control (`control`: AX.startControl). A window refused is the answer — covered, stale, what is there — and the
  /// control is never read then (the fifth review: AX.startControl reads another process's element too, a web page's served by
  /// WebKit's WebContent process, and only this look makes it the app's own; the press read it first, so another app's window raised
  /// over the start after step 3 — during Finder's reads, the move, the settle — had its button read and answered `control`,
  /// DRAG_FROM_CONTROL, where the window check after it would have said `covered`). Nil: no window refused, no control there.
  public static func startLook(window: () -> (HelperFailure, [String: Any]?)?, control: () -> String?) -> (HelperFailure, [String: Any]?)? {
    if let refused = window() { return refused }
    guard let role = control() else { return nil }
    return (failure(role: role), ["role": role, "at": "start"])
  }
}
