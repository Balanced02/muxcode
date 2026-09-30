// The re-check's review (docs/ARCHITECTURE.md §5.21): a drag taken back or stopped is let go where it started, and a control
// that tracks the mouse there takes the press, the move out and back and that release as a click — a Stop pressed the button the drag
// started on, answered "taken back". The fourth review: a link outside a web page is such a control too, and a web page's button that
// says it is dragged (dnd-kit's sortable card, a drag handle) is not. HelperCore's ControlRules on fixture element chains. Pure:
// nothing here reads another app.
import XCTest
@testable import HelperCore

final class ControlRulesTests: XCTestCase {
  struct Node {
    var role: AXRead<String>
    var subrole: AXRead<String> = .absent
    var parent: AXRead<Int> = .absent
    var roleDescription: AXRead<String> = .absent
    var help: AXRead<String> = .absent
    var description: AXRead<String> = .absent
  }

  func control(_ nodes: [Node], maxSteps: Int = ControlRules.maxSteps) -> String? {
    ControlRules.startControl(from: 0, maxSteps: maxSteps, role: { nodes[$0].role }, subrole: { nodes[$0].subrole }, parent: { nodes[$0].parent },
                              dragged: { ControlRules.saysDragged(roleDescription: nodes[$0].roleDescription, help: nodes[$0].help, description: nodes[$0].description) })
  }

  /// A chain from the element under the point up to its window: `roles[0]` under the point.
  func chain(_ roles: [String], subrole: String? = nil) -> [Node] {
    roles.enumerated().map { i, r in
      Node(role: .value(r), subrole: i == 0 && subrole != nil ? .value(subrole!) : .absent,
           parent: i + 1 < roles.count ? .value(i + 1) : .absent)
    }
  }

  /// `chain`, with node `i` saying what it is: its role description, help and description.
  func chain(_ roles: [String], at i: Int, roleDescription: String? = nil, help: String? = nil, description: String? = nil) -> [Node] {
    var nodes = chain(roles)
    nodes[i].roleDescription = roleDescription.map { .value($0) } ?? .absent
    nodes[i].help = help.map { .value($0) } ?? .absent
    nodes[i].description = description.map { .value($0) } ?? .absent
    return nodes
  }

  func testADragNeverStartsOnAControlThatTracksTheMouse() {
    // AppKit: a button, a checkbox (a reminder's completion circle), a pop-up button, a disclosure triangle, a stepper, straight under
    // the point.
    for role in ["AXButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXMenuButton", "AXDisclosureTriangle", "AXIncrementor", "AXMenuItem"] {
      XCTAssertEqual(control(chain([role, "AXGroup", "AXWindow"])), role)
    }
    // An HTML button's text: the button a few steps up, inside the page.
    XCTAssertEqual(control(chain(["AXStaticText", "AXGroup", "AXButton", "AXGroup", "AXWebArea", "AXScrollArea", "AXWindow"])), "AXButton")
    // A toolbar's Back button, and its image.
    XCTAssertEqual(control(chain(["AXImage", "AXButton", "AXToolbar", "AXWindow"])), "AXButton")
    XCTAssertEqual(ControlRules.failure(role: "AXCheckBox").code, .control)
    XCTAssertEqual(HelperErrorCode.control.rawValue, "control")
  }

  func testEverythingElseStartsAsBefore() {
    // A file, a row, a text, a card, a slider's knob, a window's frame, a page's own area: no control.
    XCTAssertNil(control(chain(["AXImage", "AXGroup", "AXList", "AXScrollArea", "AXWindow"])))
    XCTAssertNil(control(chain(["AXStaticText", "AXCell", "AXRow", "AXOutline", "AXScrollArea", "AXWindow"])))
    XCTAssertNil(control(chain(["AXTextArea", "AXScrollArea", "AXWindow"])))
    XCTAssertNil(control(chain(["AXValueIndicator", "AXSlider", "AXWindow"])))
    XCTAssertNil(control(chain(["AXWindow"])))
    XCTAssertNil(control(chain(["AXStaticText", "AXGroup", "AXGroup", "AXWebArea", "AXScrollArea", "AXButton", "AXWindow"])),
                 "above the page is the browser's own frame")
    // A tab: chosen on its press; dragging one reorders it. Its close button is a button.
    XCTAssertNil(control(chain(["AXRadioButton", "AXTabGroup", "AXWindow"], subrole: ControlRules.tabSubrole)))
    XCTAssertEqual(control(chain(["AXButton", "AXRadioButton", "AXTabGroup", "AXWindow"])), "AXButton")
    // Only a few steps up: a button far above the point is the frame around what was pressed, not what tracks it.
    XCTAssertNil(control(chain(["AXStaticText", "AXGroup", "AXGroup", "AXGroup", "AXGroup", "AXGroup", "AXButton", "AXWindow"])))
    // What can't be read goes as before (an app that answers nothing through Accessibility takes its drags).
    var failed = chain(["AXStaticText", "AXButton", "AXWindow"])
    failed[0].parent = .failed
    XCTAssertNil(control(failed))
    failed = chain(["AXButton", "AXWindow"])
    failed[0].role = .failed
    XCTAssertNil(control(failed))
  }

  /// The fourth review: dnd-kit puts role="button" and aria-roledescription "draggable" (useDraggable) or "sortable" (useSortable) on
  /// the whole item it drags, react-beautiful-dnd and its forks role="button" and lift instructions (aria-describedby) on the handle, and
  /// Chrome and WebKit read them as AXButton: every card or block reorder in such a page or Electron app was refused. Inside a web page,
  /// a button that says it is dragged is no control; a page's plain button, and a native button whatever it says, still are.
  func testAWebPagesButtonThatSaysItIsDraggedStartsADrag() {
    let card = ["AXButton", "AXGroup", "AXList", "AXGroup", "AXWebArea", "AXScrollArea", "AXWindow"]
    XCTAssertNil(control(chain(card, at: 0, roleDescription: "draggable")))
    XCTAssertNil(control(chain(card, at: 0, roleDescription: "sortable")))
    XCTAssertNil(control(chain(card, at: 0, roleDescription: "Sortable task")))
    // The card's text under the point, the card a step up.
    XCTAssertNil(control(chain(["AXStaticText"] + card, at: 1, roleDescription: "draggable")))
    // A drag handle: react-beautiful-dnd's lift instructions (AXHelp), or its label.
    XCTAssertNil(control(chain(card, at: 0, help: "Press space bar to start a drag. When dragging you can use the arrow keys to move the item around and escape to cancel.")))
    XCTAssertNil(control(chain(card, at: 0, description: "Drag handle")))
    // A page's element nests deep: the web area far above the card still lets it go.
    let deep = ["AXButton"] + Array(repeating: "AXGroup", count: 40) + ["AXWebArea", "AXScrollArea", "AXWindow"]
    XCTAssertNil(control(chain(deep, at: 0, roleDescription: "draggable")))
    // A page's plain button (its role description the platform's own), or one saying nothing: still a control.
    XCTAssertEqual(control(chain(card, at: 0, roleDescription: "button")), "AXButton")
    XCTAssertEqual(control(chain(card)), "AXButton")
    XCTAssertEqual(control(chain(card, at: 0, roleDescription: "button", description: "Delete")), "AXButton")
    // A native button says what it likes: outside a web page it is a control (AppKit's cell tracking, a SwiftUI button).
    XCTAssertEqual(control(chain(["AXButton", "AXGroup", "AXWindow"], at: 0, roleDescription: "draggable")), "AXButton")
    XCTAssertEqual(control(chain(["AXButton", "AXToolbar", "AXWindow"], at: 0, help: "Drag to reorder")), "AXButton")
    // A plain button a step above the card takes the click too.
    XCTAssertEqual(control(chain(["AXButton", "AXButton", "AXGroup", "AXWebArea", "AXWindow"], at: 0, roleDescription: "sortable")), "AXButton")
    // Where the walk can't tell a page holds it — a read that fails on the way, nothing above it, or a page nested past `pageSteps` —
    // it is a button: refused.
    var cut = chain(card, at: 0, roleDescription: "draggable")
    cut[2].parent = .failed
    XCTAssertEqual(control(cut), "AXButton")
    cut = chain(card, at: 0, roleDescription: "draggable")
    cut[3].role = .failed
    XCTAssertEqual(control(cut), "AXButton")
    XCTAssertEqual(control(chain(["AXButton", "AXGroup"], at: 0, roleDescription: "draggable")), "AXButton")
    let tooDeep = ["AXButton"] + Array(repeating: "AXGroup", count: ControlRules.pageSteps) + ["AXWebArea", "AXWindow"]
    XCTAssertEqual(control(chain(tooDeep, at: 0, roleDescription: "draggable")), "AXButton")
    // What it says: its role description, help or description names dragging; nothing read says nothing.
    XCTAssertTrue(ControlRules.saysDragged(roleDescription: .value("draggable"), help: .absent, description: .absent))
    XCTAssertTrue(ControlRules.saysDragged(roleDescription: .failed, help: .value("…to start a drag."), description: .absent))
    XCTAssertFalse(ControlRules.saysDragged(roleDescription: .value("button"), help: .failed, description: .value("Archive")))
    XCTAssertFalse(ControlRules.saysDragged(roleDescription: .failed, help: .failed, description: .failed))
  }

  /// The fourth review: a link tracks the mouse too — a press and a release on it (a Stop in the moment between the drag's press and
  /// its first move, a take-back) opens it. Outside a web page (a text view's link in Notes, TextEdit or Mail's compose; a SwiftUI
  /// Link) it opens in the default browser, an app the session may not be allowed: refused. Inside a page it is left as it is — a
  /// board's card or an issue's row is often a link, and a link the page lets drag starts a drag session, dropped onto its own page.
  func testALinkOutsideAWebPageIsAControl() {
    XCTAssertEqual(control(chain(["AXStaticText", "AXLink", "AXTextArea", "AXScrollArea", "AXWindow"])), "AXLink")
    XCTAssertEqual(control(chain(["AXLink", "AXTextArea", "AXScrollArea", "AXSplitGroup", "AXWindow"])), "AXLink")
    XCTAssertEqual(control(chain(["AXLink", "AXGroup", "AXApplication"])), "AXLink")   // a SwiftUI Link in a popover
    // A web page's link, and its text: left as it is.
    XCTAssertNil(control(chain(["AXStaticText", "AXLink", "AXGroup", "AXWebArea", "AXScrollArea", "AXWindow"])))
    XCTAssertNil(control(chain(["AXLink"] + Array(repeating: "AXGroup", count: 20) + ["AXWebArea", "AXWindow"])))
    // A plain button above a page's link within a few steps takes the click: refused as that button.
    XCTAssertEqual(control(chain(["AXLink", "AXButton", "AXWebArea", "AXWindow"])), "AXButton")
    // A link far above the point (past `maxSteps`) is the frame around it, as a button is.
    XCTAssertNil(control(chain(["AXStaticText", "AXGroup", "AXGroup", "AXGroup", "AXGroup", "AXGroup", "AXLink", "AXTextArea", "AXWindow"])))
    // Where the walk can't tell a page holds it, it is refused.
    var cut = chain(["AXStaticText", "AXLink", "AXGroup", "AXWebArea", "AXWindow"])
    cut[2].parent = .failed
    XCTAssertEqual(control(cut), "AXLink")
    XCTAssertTrue(ControlRules.trackingRoles.contains("AXLink"))
  }

  /// The fifth review: the drag's press read the control at its start first, and AX.startControl reads another process's element too
  /// (a web page's, served by WebKit's WebContent process), on the word of step 3's window check — which Finder's reads, the move and
  /// the settle had left behind. Another app's window raised over the start meanwhile (Messages, a floating panel of an app the session
  /// may not use) had its button read, and the press answered `control` (DRAG_FROM_CONTROL, "press it by clicking it") where the
  /// window check after it would have said `covered`. Now the window at the start is looked at first, and the control is read only
  /// once it is the expected app's, as the shot showed it: step 3d and the press both.
  func testADragsStartIsLookedAtForItsWindowBeforeItsControlIsRead() {
    let covered = HelperFailure(.covered, "com.apple.MobileSMS is on top at (100, 100), not com.apple.Safari.")
    var reads = 0
    let button = { () -> String? in
      reads += 1
      return "AXButton"
    }
    // Another app's window over the start: covered, with what is there, and its element never read.
    let over = ControlRules.startLook(window: { (covered, ["hit": ["kind": "window"]]) }, control: button)
    XCTAssertEqual(over?.0, covered)
    XCTAssertNotNil(over?.1?["hit"])
    XCTAssertNil(over?.1?["role"])
    XCTAssertEqual(reads, 0, "another app's element is never read")
    // Another window of the app itself raised there (stale): the same.
    let stale = HelperFailure(.stale, "A window in Claude's screenshot moved, resized or closed.")
    XCTAssertEqual(ControlRules.startLook(window: { (stale, nil) }, control: button)?.0, stale)
    XCTAssertEqual(reads, 0)
    // The window is the app's, as the shot showed it: the control is read, and refuses the drag as before.
    let control = ControlRules.startLook(window: { nil }, control: button)
    XCTAssertEqual(reads, 1)
    XCTAssertEqual(control?.0, ControlRules.failure(role: "AXButton"))
    XCTAssertEqual(control?.1?["role"] as? String, "AXButton")
    XCTAssertEqual(control?.1?["at"] as? String, "start")
    XCTAssertNil(ControlRules.startLook(window: { nil }, control: { nil }))
    // The window look holds the action's first point alone, to the window the shot showed in front there, at its frame.
    XCTAssertEqual(ControlRules.startWindow, StepCheck(points: [0]))
    let a = ExpectedWindow(id: 203, frame: CGRect(x: 40, y: 60, width: 300, height: 400))
    let b = ExpectedWindow(id: 204, frame: CGRect(x: 250, y: 60, width: 400, height: 400))
    let held = InputChecks.expect(ExpectedTarget(pid: 4104, bundleId: "com.apple.Safari", windows: [a, b], front: [203, 204]),
                                  for: ControlRules.startWindow)
    XCTAssertEqual(held.front, [203])
    XCTAssertEqual(held.windows, [a, b])
    XCTAssertNil(held.draggedWindow)
  }
}
