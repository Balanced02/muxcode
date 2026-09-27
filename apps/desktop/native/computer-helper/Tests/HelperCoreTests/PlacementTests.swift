// Where the helper may run from (docs/ARCHITECTURE.md §5.21, TF 5.17): never inside another app's bundle, because macOS then shows its
// permission prompts in the outer app's name (measured 2026-09-27 with MuxCode.app/Contents/Helpers). A nested copy refuses all work
// but hello and quit, whatever its build; a standalone one in ~/Applications, and the dev helper in dist/dev, work.
import XCTest
@testable import HelperCore

final class PlacementTests: XCTestCase {
  func testTheInstalledAndDevHelpersAreStandalone() {
    XCTAssertNil(Placement.enclosingApp(ofBundleAt: "/Users/alex/Applications/MuxCode Computer Helper.app"))
    XCTAssertTrue(Placement.isStandalone(bundlePath: "/Users/alex/Applications/MuxCode Computer Helper.app"))
    XCTAssertTrue(Placement.isStandalone(bundlePath: "/Applications/MuxCode Computer Helper.app"))
    XCTAssertTrue(Placement.isStandalone(
      bundlePath: "/Users/alex/muxcode/apps/desktop/native/computer-helper/dist/dev/MuxCode Computer Helper (Dev).app"))
  }

  func testAHelperInsideMuxCodeIsNested() {
    XCTAssertEqual(Placement.enclosingApp(ofBundleAt: "/Applications/MuxCode.app/Contents/Helpers/MuxCode Computer Helper.app"),
                   "/Applications/MuxCode.app")
    XCTAssertFalse(Placement.isStandalone(bundlePath: "/Applications/MuxCode.app/Contents/Helpers/MuxCode Computer Helper.app"))
    // Resources too (a payload unpacked in place), any case, and the OUTERMOST app when apps nest.
    XCTAssertFalse(Placement.isStandalone(bundlePath: "/Applications/MuxCode.app/Contents/Resources/computer-helper/MuxCode Computer Helper.app"))
    XCTAssertEqual(Placement.enclosingApp(ofBundleAt: "/Volumes/X/Outer.APP/Contents/Inner.app/Contents/Helpers/H.app"), "/Volumes/X/Outer.APP")
  }

  /// Other apps' bundles too (security review CC-SEC-1): every app around a bundle, outermost first, from the path alone — so an app
  /// inside a never-listed app's bundle can be never-listed with it.
  func testEveryAppAroundABundleOutermostFirst() {
    XCTAssertEqual(Placement.enclosingAppPaths(inPath: "/System/Applications/Passwords.app/Contents/Library/LoginItems/PasswordsMenuBarExtra.app"),
                   ["/System/Applications/Passwords.app"])
    XCTAssertEqual(Placement.enclosingAppPaths(inPath: "/Volumes/X/Outer.APP/Contents/Inner.app/Contents/Helpers/H.app"),
                   ["/Volumes/X/Outer.APP", "/Volumes/X/Outer.APP/Contents/Inner.app"])
    XCTAssertEqual(Placement.enclosingAppPaths(inPath: "/Applications/Preview.app"), [])
    XCTAssertEqual(Placement.enclosingAppPaths(inPath: "/Users/alex/.app/H.app"), [])
    XCTAssertEqual(Placement.enclosingAppPaths(inPath: "/Applications/A.app/Contents/../Contents/Helpers/B.app"), ["/Applications/A.app"])
  }

  func testAFolderNamedLikeAnAppSuffixAloneIsNotAnApp() {
    XCTAssertTrue(Placement.isStandalone(bundlePath: "/Users/alex/.app/H.app"))
    XCTAssertTrue(Placement.isStandalone(bundlePath: "/Users/alex/myapp/H.app"))
  }

  func testALinkCannotMakeANestedHelperLookStandalone() throws {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent("placement-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: root) }
    let nested = root.appendingPathComponent("Outer.app/Contents/Helpers/H.app")
    try FileManager.default.createDirectory(at: nested, withIntermediateDirectories: true)
    let link = root.appendingPathComponent("H.app")
    try FileManager.default.createSymbolicLink(at: link, withDestinationURL: nested)
    let outer = try XCTUnwrap(Placement.enclosingApp(ofBundleAt: link.path))
    XCTAssertTrue(outer.hasSuffix("/Outer.app"), outer)
    XCTAssertFalse(Placement.isStandalone(bundlePath: link.path))
  }

  func testTheGateRefusesANestedHelperEverythingButHelloAndQuit() {
    let f = phaseBFeatures
    XCTAssertNil(gate(method: "hello", helloDone: false, responsibleSelf: true, standalone: false, features: f))
    XCTAssertNil(gate(method: "quit", helloDone: true, responsibleSelf: true, standalone: false, features: f))
    for method in ["ping", "status", "requestPermission", "screenshot", "windows", "keyWatch", "stop"] {
      let refusal = gate(method: method, helloDone: true, responsibleSelf: true, standalone: false, features: f)
      XCTAssertEqual(refusal?.0, .notAuthorized, method)
      XCTAssertEqual(refusal?.1, nestedMessage, method)
    }
    XCTAssertNil(gate(method: "status", helloDone: true, responsibleSelf: true, standalone: true, features: f))
    XCTAssertNil(gate(method: "status", helloDone: true, responsibleSelf: true, features: f))   // standalone unless said otherwise
  }
}
