// Rectangles, displays and picture sizes (docs/ARCHITECTURE.md §5.21), all in CoreGraphics global points.
import XCTest
@testable import HelperCore

final class GeometryTests: XCTestCase {
  func r(_ x: CGFloat, _ y: CGFloat, _ w: CGFloat, _ h: CGFloat) -> CGRect { CGRect(x: x, y: y, width: w, height: h) }

  func testUnionAndIntersection() {
    XCTAssertEqual(Geometry.union([r(0, 0, 10, 10), r(20, 20, 10, 10)]), r(0, 0, 30, 30))
    XCTAssertEqual(Geometry.union([r(5, 5, 10, 10), .zero, .null]), r(5, 5, 10, 10))
    XCTAssertNil(Geometry.union([]))
    XCTAssertEqual(Geometry.intersection(r(0, 0, 10, 10), r(5, 5, 10, 10)), r(5, 5, 5, 5))
    XCTAssertNil(Geometry.intersection(r(0, 0, 10, 10), r(10, 0, 10, 10)))   // touching is not overlapping
    XCTAssertNil(Geometry.intersection(r(0, 0, 10, 10), r(50, 50, 10, 10)))
  }

  func testPadAndClamp() {
    XCTAssertEqual(Geometry.pad(r(10, 10, 100, 50)), r(2, 2, 116, 66))
    XCTAssertEqual(Geometry.pad(r(10, 10, 100, 50), by: 1), r(9, 9, 102, 52))
    XCTAssertEqual(Geometry.clamp(r(-5, -5, 20, 20), to: r(0, 0, 100, 100)), r(0, 0, 15, 15))
    XCTAssertEqual(Geometry.clamp(r(90, 90, 20, 20), to: r(0, 0, 100, 100)), r(90, 90, 10, 10))
    XCTAssertNil(Geometry.clamp(r(200, 200, 20, 20), to: r(0, 0, 100, 100)))
  }

  func testFitIntoTheModelsEdge() {
    // A 14" MacBook Pro's display (1512 × 982 pt at 2 px/pt) into 1372 px: the longer edge fits exactly.
    let f = Geometry.fit(sizePt: CGSize(width: 1512, height: 982), displayScale: 2, maxEdge: 1372)
    XCTAssertEqual(f.width, 1372)
    XCTAssertEqual(f.height, 891)
    XCTAssertEqual(f.scale, 1372.0 / 1512.0, accuracy: 1e-9)
    let portrait = Geometry.fit(sizePt: CGSize(width: 800, height: 1600), displayScale: 2, maxEdge: 1372)
    XCTAssertEqual([portrait.width, portrait.height], [686, 1372])
  }

  /// The review's finding 6: an edge of 1372 px caps the edge, not what the picture costs the model. A squarer crop went over the
  /// standard tier's 1568 visual tokens, the API shrank it, and the model's clicks — in the shrunk picture's pixels — landed short.
  func testFitIntoTheModelsVisualTokenBudget() {
    XCTAssertEqual(Geometry.visualTokens(width: 1372, height: 891), 49 * 32)
    XCTAssertEqual(Geometry.visualTokens(width: 1372, height: 983), 49 * 36)
    XCTAssertEqual(Geometry.visualTokens(width: 28, height: 29), 2)
    XCTAssertEqual(Geometry.visualTokens(width: 0, height: 10), 0)
    // A full display already fits: the budget changes nothing.
    let display = Geometry.fit(sizePt: CGSize(width: 1512, height: 982), displayScale: 2, maxEdge: 1372, maxTokens: 1568)
    XCTAssertEqual([display.width, display.height], [1372, 891])
    // One window of 900 × 640 pt, padded: 916 × 656 pt was 1372 × 983 (1764 tokens); now the largest size that fits, as the API's
    // own resize finds it (1290 × 924, 1551 tokens), with the scale it has.
    let window = Geometry.fit(sizePt: CGSize(width: 916, height: 656), displayScale: 2, maxEdge: 1372, maxTokens: 1568)
    XCTAssertEqual([window.width, window.height], [1290, 924])
    XCTAssertEqual(window.scale, 1290.0 / 916.0, accuracy: 1e-9)
    XCTAssertLessThanOrEqual(Geometry.visualTokens(width: window.width, height: window.height), 1568)
    XCTAssertGreaterThan(Geometry.visualTokens(width: window.width + 1, height: Int((Double(window.width + 1) * 656 / 916).rounded())), 1568)
    // Square and portrait.
    let square = Geometry.fit(sizePt: CGSize(width: 1100, height: 1100), displayScale: 2, maxEdge: 1372, maxTokens: 1568)
    XCTAssertEqual([square.width, square.height], [1092, 1092])
    let portrait = Geometry.fit(sizePt: CGSize(width: 700, height: 900), displayScale: 2, maxEdge: 1372, maxTokens: 1568)
    XCTAssertEqual(portrait.height, Int((Double(portrait.width) * 900 / 700).rounded()))
    XCTAssertLessThanOrEqual(Geometry.visualTokens(width: portrait.width, height: portrait.height), 1568)
    XCTAssertGreaterThan(portrait.height, portrait.width)
    // A small window at its display's own pixels is not touched, and no budget means the edge alone.
    let small = Geometry.fit(sizePt: CGSize(width: 300, height: 200), displayScale: 2, maxEdge: 1372, maxTokens: 1568)
    XCTAssertEqual([small.width, small.height, Int(small.scale)], [600, 400, 2])
    let unbounded = Geometry.fit(sizePt: CGSize(width: 916, height: 656), displayScale: 2, maxEdge: 1372)
    XCTAssertEqual([unbounded.width, unbounded.height], [1372, 983])
    // The plan carries it.
    let plan = Geometry.planCapture(display: r(0, 0, 1512, 982), windows: [r(120, 90, 900, 640)], crop: .apps, maxEdge: 1372, maxTokens: 1568,
                                    pointPixelScale: 2)
    XCTAssertEqual([plan?.fit.width, plan?.fit.height], [1290, 924])
  }

  func testFitNeverUpscalesPastTheDisplay() {
    let retina = Geometry.fit(sizePt: CGSize(width: 300, height: 200), displayScale: 2, maxEdge: 1372)
    XCTAssertEqual([retina.width, retina.height], [600, 400])
    XCTAssertEqual(retina.scale, 2)
    let standard = Geometry.fit(sizePt: CGSize(width: 300, height: 200), displayScale: 1, maxEdge: 1372)
    XCTAssertEqual([standard.width, standard.height], [300, 200])
    XCTAssertEqual(standard.scale, 1)
    let odd = Geometry.fit(sizePt: CGSize(width: 300, height: 200), displayScale: .nan, maxEdge: 1372)
    XCTAssertEqual(odd.scale, 1)
    let tiny = Geometry.fit(sizePt: CGSize(width: 4000, height: 1), displayScale: 2, maxEdge: 1372)
    XCTAssertEqual([tiny.width, tiny.height], [1372, 1])   // never a zero-pixel edge
  }

  func testTheDisplayHoldingMostOfAWindow() {
    let displays = [DisplayFrame(id: 1, frame: r(0, 0, 1512, 982)), DisplayFrame(id: 7, frame: r(1512, 0, 1920, 1080))]
    XCTAssertEqual(Geometry.displayHolding(r(100, 100, 400, 300), displays: displays), 1)
    XCTAssertEqual(Geometry.displayHolding(r(1400, 100, 400, 300), displays: displays), 7)   // 112 pt on 1, 288 on 7
    XCTAssertEqual(Geometry.displayHolding(r(1312, 100, 400, 300), displays: displays), 1)   // a tie goes to the first
    XCTAssertNil(Geometry.displayHolding(r(-900, -900, 100, 100), displays: displays))
  }

  func testCocoaFramesBecomeGlobalPoints() {
    // The main display, 900 pt high: a 25 pt menu bar at the top and a 70 pt Dock at the bottom.
    XCTAssertEqual(Geometry.cocoaToGlobal(r(0, 70, 1440, 805), primaryHeight: 900), r(0, 25, 1440, 805))
    // A display above the main one: Cocoa y grows up, CoreGraphics y grows down.
    XCTAssertEqual(Geometry.cocoaToGlobal(r(0, 900, 1920, 1080), primaryHeight: 900), r(0, -1080, 1920, 1080))
  }

  func testAppContentLayers() {
    XCTAssertTrue(Geometry.isAppContentLayer(0))
    XCTAssertTrue(Geometry.isAppContentLayer(3))      // floating panels, torn-off menus
    XCTAssertTrue(Geometry.isAppContentLayer(101))    // pop-up and context menus
    XCTAssertFalse(Geometry.isAppContentLayer(20))    // the Dock
    XCTAssertFalse(Geometry.isAppContentLayer(24))    // the menu bar
    XCTAssertFalse(Geometry.isAppContentLayer(25))    // status items
    XCTAssertFalse(Geometry.isAppContentLayer(-20))
  }

  func testPlanAnAppsCrop() throws {
    let display = r(0, 0, 1512, 982)
    let plan = try XCTUnwrap(Geometry.planCapture(display: display, windows: [r(100, 100, 400, 300), r(600, 200, 300, 300)],
                                                  crop: .apps, maxEdge: 1372, pointPixelScale: 2))
    XCTAssertEqual(plan.rect, r(92, 92, 816, 416))       // the union, padded by 8
    XCTAssertEqual(plan.sourceRect, plan.rect)           // the main display's own points are global points
    XCTAssertEqual([plan.fit.width, plan.fit.height], [1372, 699])
    // Padding never leaves the display.
    let edge = try XCTUnwrap(Geometry.planCapture(display: display, windows: [r(0, 0, 200, 200)], crop: .apps, maxEdge: 1372, pointPixelScale: 2))
    XCTAssertEqual(edge.rect, r(0, 0, 208, 208))
    XCTAssertEqual([edge.fit.width, edge.fit.height], [416, 416])
    // Only the part of a window on this display counts.
    let straddle = try XCTUnwrap(Geometry.planCapture(display: display, windows: [r(1400, 100, 400, 300)], crop: .apps, maxEdge: 1372, pointPixelScale: 2))
    XCTAssertEqual(straddle.rect, r(1392, 92, 120, 316))
  }

  func testPlanOnASecondDisplayUsesItsOwnPoints() throws {
    let display = r(1512, -98, 1920, 1080)
    let plan = try XCTUnwrap(Geometry.planCapture(display: display, windows: [r(1600, 50, 200.5, 200)], crop: .apps, maxEdge: 1372, pointPixelScale: 1))
    XCTAssertEqual(plan.rect, r(1592, 42, 217, 216))     // whole points, rounded outward
    XCTAssertEqual(plan.sourceRect, r(80, 140, 217, 216))
    XCTAssertEqual([plan.fit.width, plan.fit.height], [217, 216])
    XCTAssertEqual(plan.fit.scale, 1)
  }

  func testPlanWithNoWindowOnTheDisplay() {
    XCTAssertNil(Geometry.planCapture(display: r(0, 0, 1512, 982), windows: [], crop: .apps, maxEdge: 1372, pointPixelScale: 2))
    XCTAssertNil(Geometry.planCapture(display: r(0, 0, 1512, 982), windows: [r(2000, 0, 100, 100)], crop: .apps, maxEdge: 1372, pointPixelScale: 2))
  }

  func testPlanTheWholeDisplay() throws {
    let plan = try XCTUnwrap(Geometry.planCapture(display: r(1512, 0, 1920, 1080), windows: [r(1600, 50, 200, 200)], crop: .display,
                                                  maxEdge: 1372, pointPixelScale: 2))
    XCTAssertEqual(plan.rect, r(1512, 0, 1920, 1080))
    XCTAssertEqual(plan.sourceRect, r(0, 0, 1920, 1080))
    XCTAssertEqual([plan.fit.width, plan.fit.height], [1372, 772])
  }

  /// A screenshot's windows are listed as the screen stacks them (CGWindowList, front to back), whatever order ScreenCaptureKit gave:
  /// main reads the first one holding a point as what Claude saw there.
  func testAShotsWindowsGoFrontToBackAsTheScreenStacksThem() {
    struct W: Equatable { let id: UInt32; let name: String }
    let fromCapture = [W(id: 201, name: "Preview"), W(id: 202, name: "Notes"), W(id: 210, name: "Preview 2"), W(id: 999, name: "gone")]
    // The screen: Notes in front, then Preview's second window, then its first (other apps' windows between them don't matter).
    let screen: [UInt32] = [5, 202, 77, 210, 201, 3]
    XCTAssertEqual(Geometry.frontToBack(fromCapture, id: \.id, order: screen).map(\.id), [202, 210, 201, 999])
    // A window the screen no longer lists goes last, in the order it came; nothing is dropped.
    XCTAssertEqual(Geometry.frontToBack([W(id: 8, name: "a"), W(id: 9, name: "b"), W(id: 201, name: "c")], id: \.id, order: [201]).map(\.id), [201, 8, 9])
    XCTAssertEqual(Geometry.frontToBack([W](), id: \.id, order: screen), [])
  }

  func testRectJSON() {
    let json = Geometry.json(r(1, 2, 3, 4))
    XCTAssertEqual(json["x"] as? Double, 1)
    XCTAssertEqual(json["h"] as? Double, 4)
    XCTAssertEqual(Set(json.keys), ["x", "y", "w", "h"])
  }
}
