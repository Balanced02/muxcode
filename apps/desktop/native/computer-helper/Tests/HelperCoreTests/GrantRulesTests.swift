// A grant that comes while the helper runs (docs/ARCHITECTURE.md §5.21; TF 5.17, the owner's Mac, 2026-09-29): macOS kept answering
// the running helper's posting preflight with what it read first, so a helper that started without Accessibility asks main to relaunch
// it once the grant is there — and a helper that has read it granted from its launch on never asks, so a relaunch never loops.
import XCTest
@testable import HelperCore

final class GrantRulesTests: XCTestCase {
  func testAGrantThatCameAfterTheLaunchNeedsANewProcess() {
    // The live case: launched without Accessibility, the owner switched it on while it ran.
    var history = GrantHistory(accessibilityAtLaunch: false)
    XCTAssertFalse(history.needsRelaunch(accessibilityNow: false))   // nothing to take yet
    history.note(accessibility: false)
    history.note(accessibility: true)
    XCTAssertTrue(history.needsRelaunch(accessibilityNow: true))
    // Once said, it stays said while this process lives: its posting reading is still the launch's.
    history.note(accessibility: true)
    XCTAssertTrue(history.needsRelaunch(accessibilityNow: true))
    // Taken away again before main relaunched it: nothing to take (the click is refused for Accessibility itself).
    XCTAssertFalse(history.needsRelaunch(accessibilityNow: false))
  }

  func testAProcessThatHadTheGrantFromItsLaunchNeverAsks() {
    // The relaunched helper: granted at every look, whatever its posting preflight says — no second relaunch, no loop.
    var history = GrantHistory(accessibilityAtLaunch: true)
    XCTAssertFalse(history.needsRelaunch(accessibilityNow: true))
    for _ in 0..<5 { history.note(accessibility: true) }
    XCTAssertFalse(history.needsRelaunch(accessibilityNow: true))
    XCTAssertFalse(history.deniedSinceLaunch)
  }

  func testTakenAwayAndGivenBackWhileItRunsNeedsANewProcessToo() {
    // Its posting reading may have been taken in the gap: only a new process reads it as a fresh one does.
    var history = GrantHistory(accessibilityAtLaunch: true)
    history.note(accessibility: false)
    XCTAssertFalse(history.needsRelaunch(accessibilityNow: false))
    history.note(accessibility: true)
    XCTAssertTrue(history.needsRelaunch(accessibilityNow: true))
  }

  func testAProcessLaunchedInTheGapSaysItReadItDeniedThoughEveryLaterLookIsGranted() {
    // The owner switched Accessibility off and on while main relaunched the helper (the review of ARCHITECTURE §9.47): the new process
    // read it denied at its launch only, and granted from its first look on — so its tcc watch, whose first reading is granted, never
    // says a thing; `status.deniedSinceLaunch` is what tells main that its ask is the rule's, not a fault.
    var history = GrantHistory(accessibilityAtLaunch: false)
    history.note(accessibility: true)
    XCTAssertTrue(history.deniedSinceLaunch)
    XCTAssertTrue(history.needsRelaunch(accessibilityNow: true))
  }

  func testNeverGrantedNeverAsks() {
    var history = GrantHistory(accessibilityAtLaunch: false)
    for _ in 0..<3 { history.note(accessibility: false) }
    XCTAssertFalse(history.needsRelaunch(accessibilityNow: false))
    XCTAssertTrue(history.deniedSinceLaunch)
  }
}
