// The final review's re-check (docs/ARCHITECTURE.md §5.21): a drag taken back or stopped is let go where it started, and a control
// that tracks the mouse there takes the press, the move out and back and that release as a click — a Stop pressed the button the drag
// started on, answered "taken back". HelperCore's ControlRules on fixture element chains. Pure: nothing here reads another app.
import XCTest
@testable import HelperCore

final class ControlRulesTests: XCTestCase {
  struct Node {
    var role: AXRead<String>
    var subrole: AXRead<String> = .absent
    var parent: AXRead<Int> = .absent
  }

  func control(_ nodes: [Node], maxSteps: Int = ControlRules.maxSteps) -> String? {
    ControlRules.startControl(from: 0, maxSteps: maxSteps, role: { nodes[$0].role }, subrole: { nodes[$0].subrole }, parent: { nodes[$0].parent })
  }

  /// A chain from the element under the point up to its window: `roles[0]` under the point.
  func chain(_ roles: [String], subrole: String? = nil) -> [Node] {
    roles.enumerated().map { i, r in
      Node(role: .value(r), subrole: i == 0 && subrole != nil ? .value(subrole!) : .absent,
           parent: i + 1 < roles.count ? .value(i + 1) : .absent)
    }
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
}
