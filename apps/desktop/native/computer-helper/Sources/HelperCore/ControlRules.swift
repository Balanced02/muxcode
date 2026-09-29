// What a drag never starts on (docs/ARCHITECTURE.md §5.21, Phase C; the re-check's review): a control that tracks the mouse.
// A drag taken back, or stopped (the owner's Stop, a take-back, the helper's exit), is let go where it started (InputRun.letGo), and a
// control there — a button, a checkbox, a radio button, a pop-up or menu button, a disclosure triangle, a stepper, a menu item — takes
// a press, a move out and back and a release inside it as a click: AppKit's cell tracking fires the action on a mouse-up inside the
// control, a SwiftUI button does the same, and an HTML element that gets the mousedown and the mouseup gets a click. So a Stop meant to
// prevent an action pressed the control the drag started on (a reminder's completion circle, a toolbar's Back button), and main
// answered DRAG_TAKEN_BACK, "usually nothing is dropped then". Such a drag does nothing useful either: its drop is a release outside
// the control, which the control takes as no click. So the element under a drag's start and its parents, a few steps up to the window
// or the web page, are read before the first event (AX.startControl) and a drag starting on one is refused (`control`, `e.data`
// {role, at: 'start'}), nothing posted. A tab (subrole AXTabButton) is not refused: a tab is chosen on its press, and dragging one
// reorders it (its close button is a button of its own, under the point first). What can't be read goes as before: an app that
// answers nothing through Accessibility would otherwise take no drag at all. Left as it is: a web page's element that is no control by
// its role but listens for clicks itself (a `<div>` with a click handler: AXGroup, AXStaticText) still takes a take-back's or a stop's
// release at the start as a click — its role says nothing of the handler, and refusing every such start would refuse every drag on a
// page (the final verification of the re-check's review). Pure: AX.swift reads.

import Foundation

public enum ControlRules {
  /// The roles that track the mouse between a press and a release, and act on a release inside them.
  public static let trackingRoles: Set<String> = [
    "AXButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXDisclosureTriangle", "AXIncrementor", "AXMenuItem",
    "AXMenuBarItem",
  ]
  /// A tab: chosen on its press, never on its release (the role is AXRadioButton).
  public static let tabSubrole = "AXTabButton"
  /// Where the walk up stops: the window, the application, a web page (what is above a page's element is the browser's own frame).
  public static let stopRoles: Set<String> = ["AXWindow", "AXApplication", "AXWebArea"]
  /// How far up the walk goes: an HTML button's text, its span, the button; a SwiftUI button's label and the button.
  public static let maxSteps = 6

  /// The control a drag's start is on (its role), walking up from the element under the point (`role`, `subrole` and `parent` of each):
  /// the first tracking control within `maxSteps`, before a stop role; nil when there is none there — or a read failed on the way,
  /// which goes as before (see the header).
  public static func startControl<Element>(from start: Element, maxSteps: Int = maxSteps, role: (Element) -> AXRead<String>,
                                           subrole: (Element) -> AXRead<String>, parent: (Element) -> AXRead<Element>) -> String? {
    var here = start
    for _ in 0..<maxSteps {
      guard case .value(let r) = role(here) else { return nil }
      if stopRoles.contains(r) { return nil }
      if trackingRoles.contains(r) {
        if case .value(let sub) = subrole(here), sub == tabSubrole { return nil }
        return r
      }
      guard case .value(let up) = parent(here) else { return nil }
      here = up
    }
    return nil
  }

  /// The refusal of a drag that starts on `role` (`control`).
  public static func failure(role: String) -> HelperFailure {
    HelperFailure(.control, "The drag starts on a control (\(role)): let go there, as a take-back or a stop does, it would be pressed.")
  }
}
