// Phase B's pure parts (docs/ARCHITECTURE.md §5.21): the features list and error codes against wire.ts, the gate for the new
// methods, their parameters, the order a screenshot is refused in, the JPEG quality ladder, the picture's hash and the Stop-key rule.
import XCTest
@testable import HelperCore

final class ViewMethodsTests: XCTestCase {
  let wireTs = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("src/main/computer/wire.ts")

  /// Every single-quoted word between `start` and the next `end` in wire.ts.
  func quoted(after start: String, until end: String) throws -> [String] {
    let text = try String(contentsOf: wireTs, encoding: .utf8)
    let from = try XCTUnwrap(text.range(of: start), "wire.ts has no \(start)")
    let to = try XCTUnwrap(text.range(of: end, range: from.upperBound..<text.endIndex))
    let body = String(text[from.upperBound..<to.lowerBound])
    let regex = try NSRegularExpression(pattern: "'([A-Za-z_]+)'")
    return regex.matches(in: body, range: NSRange(body.startIndex..., in: body)).map { String(body[Range($0.range(at: 1), in: body)!]) }
  }

  func testFeaturesMatchWireTs() throws {
    XCTAssertEqual(viewFeatures, try quoted(after: "export const VIEW_FEATURES: readonly HelperMethod[] = [", until: "];"))
    XCTAssertEqual(phaseBFeatures, ["ping", "quit", "status", "displays", "apps", "resolveApp", "icon", "windows", "watch", "unwatch",
                                    "setOverlays", "screenshot", "requestPermission", "keyWatch", "stop"])
    XCTAssertEqual(helperFeatures(build: .release), phaseBFeatures)
    XCTAssertEqual(helperFeatures(build: .dev), phaseBFeatures + ["captureDisplayForTest"])
    for required in try quoted(after: "export const REQUIRED_FEATURES: readonly HelperMethod[] = [", until: "];") {
      XCTAssertTrue(phaseBFeatures.contains(required), required)
    }
    // Every advertised method is one wire.ts's HelperMethods declares.
    let text = try String(contentsOf: wireTs, encoding: .utf8)
    for method in helperFeatures(build: .dev) {
      XCTAssertTrue(text.contains("  \(method): ["), "HelperMethods has no \(method)")
    }
  }

  func testErrorCodesMatchWireTs() throws {
    XCTAssertEqual(Set(HelperErrorCode.allCases.map(\.rawValue)), Set(try quoted(after: "export type HelperErrorCode =", until: ";")))
  }

  func testTheGateLetsPhaseBMethodsThroughOnlyAfterHelloAndOnlyWhenResponsibleForItself() {
    let release = helperFeatures(build: .release)
    for method in viewFeatures {
      XCTAssertNil(gate(method: method, helloDone: true, responsibleSelf: true, features: release), method)
      XCTAssertNil(gate(method: method, helloDone: true, responsibleSelf: nil, features: release), method)
      XCTAssertEqual(gate(method: method, helloDone: false, responsibleSelf: true, features: release)?.0, .badRequest, method)
      XCTAssertEqual(gate(method: method, helloDone: true, responsibleSelf: false, features: release)?.0, .notAuthorized, method)
    }
    XCTAssertEqual(gate(method: "captureDisplayForTest", helloDone: true, responsibleSelf: true, features: release)?.0, .unknownMethod)
    XCTAssertNil(gate(method: "captureDisplayForTest", helloDone: true, responsibleSelf: true, features: helperFeatures(build: .dev)))
    XCTAssertEqual(gate(method: "click", helloDone: true, responsibleSelf: true, features: release)?.0, .unknownMethod)
  }

  // MARK: parameters

  let shot: [String: Any] = ["bundleIds": ["com.apple.finder"], "displayId": 1, "crop": "apps", "maxEdge": 1372, "format": "jpeg"]

  func with(_ base: [String: Any], _ changes: [String: Any?]) -> [String: Any] {
    var out = base
    for (k, v) in changes { out[k] = v }
    return out
  }

  func code<T>(_ r: Result<T, HelperFailure>) -> HelperErrorCode? {
    if case .failure(let f) = r { return f.code }
    return nil
  }

  func testScreenshotParams() throws {
    let p = try ScreenshotParams.parse(shot).get()
    XCTAssertEqual(p.bundleIds, ["com.apple.finder"])
    XCTAssertEqual(p.displayId, 1)
    XCTAssertEqual(p.crop, .apps)
    XCTAssertEqual(p.maxEdge, 1372)
    XCTAssertEqual(p.format, .jpeg)
    XCTAssertEqual(p.quality, 80)
    XCTAssertNil(p.maxBytes)
    XCTAssertEqual(p.background, .black)
    let q = try ScreenshotParams.parse(with(shot, ["quality": 250, "maxBytes": 400_000, "background": "clear", "maxEdge": 99_999, "extra": 1])).get()
    XCTAssertEqual([q.quality, q.maxBytes, q.maxEdge], [100, 400_000, 8192])
    XCTAssertEqual(q.background, .clear)
    XCTAssertEqual(try ScreenshotParams.parse(with(shot, ["maxEdge": 2, "maxBytes": 0])).get().maxEdge, 16)
    XCTAssertNil(try ScreenshotParams.parse(with(shot, ["maxBytes": 0])).get().maxBytes)
    XCTAssertEqual(try ScreenshotParams.parse(with(shot, ["displayId": 4_294_967_295])).get().displayId, UInt32.max)

    XCTAssertEqual(ScreenshotParams.parse(with(shot, ["bundleIds": []])), .failure(HelperFailure(.badRequest, "screenshot needs at least one app.")))
    for bad: [String: Any?] in [
      ["bundleIds": nil], ["bundleIds": "com.apple.finder"], ["bundleIds": [1]], ["bundleIds": [""]],
      ["displayId": nil], ["displayId": true], ["displayId": -1], ["displayId": 1.5], ["displayId": "1"],
      ["crop": "window"], ["crop": nil], ["maxEdge": 0], ["maxEdge": nil], ["format": "gif"], ["format": nil],
      ["quality": "high"], ["maxBytes": true], ["background": "white"], ["background": NSNull()],
    ] {
      XCTAssertEqual(code(ScreenshotParams.parse(with(shot, bad))), .badRequest, "\(bad)")
    }
  }

  func testTheOrderAScreenshotIsRefusedIn() throws {
    let policy = try Policy(json: Data(#"{"version": 1, "never": {"exact": {"app.muxcode": "muxcode", "com.apple.systempreferences": "systemSettings"}, "prefix": [["app.muxcode.", "muxcode"]]}, "systemCombos": []}"#.utf8))
    let fine = try ScreenshotParams.parse(shot).get()
    let never = try ScreenshotParams.parse(with(shot, ["bundleIds": ["com.apple.finder", "com.apple.SystemPreferences", "app.muxcode"]])).get()
    // No policy: refused before anything else is looked at.
    XCTAssertEqual(screenshotRefusal(never, policy: nil, screenRecording: false)?.code, .internalError)
    // A never-listed app is named, whatever the permission.
    XCTAssertEqual(screenshotRefusal(never, policy: policy, screenRecording: false),
                   HelperFailure(.neverApp, "com.apple.SystemPreferences is on MuxCode's never list (systemSettings), so the helper won't capture it."))
    XCTAssertEqual(screenshotRefusal(never, policy: policy, screenRecording: true)?.code, .neverApp)
    // Then the permission.
    XCTAssertEqual(screenshotRefusal(fine, policy: policy, screenRecording: false),
                   HelperFailure(.noScreenRecording, "The helper doesn't have Screen Recording permission."))
    XCTAssertNil(screenshotRefusal(fine, policy: policy, screenRecording: true))
  }

  func testJpegQualityLadder() {
    XCTAssertEqual(ScreenshotParams.jpegQualities(start: 80), [80, 70, 60])
    XCTAssertEqual(ScreenshotParams.jpegQualities(start: 85), [85, 75, 65, 60])
    XCTAssertEqual(ScreenshotParams.jpegQualities(start: 100), [100, 90, 80, 70, 60])
    XCTAssertEqual(ScreenshotParams.jpegQualities(start: 61), [61, 60])
    XCTAssertEqual(ScreenshotParams.jpegQualities(start: 60), [60])
    XCTAssertEqual(ScreenshotParams.jpegQualities(start: 40), [40])   // never raised
  }

  func testWindowsAndWatchParams() throws {
    XCTAssertEqual(try WindowsParams.parse(["bundleIds": ["a.b"]]).get(), WindowsParams(bundleIds: ["a.b"], titles: false))
    XCTAssertEqual(try WindowsParams.parse(["bundleIds": [], "titles": true]).get(), WindowsParams(bundleIds: [], titles: true))
    XCTAssertEqual(code(WindowsParams.parse(["bundleIds": ["a.b"], "titles": 1])), .badRequest)
    XCTAssertEqual(code(WindowsParams.parse([:])), .badRequest)

    XCTAssertEqual(try WatchParams.parse(["bundleIds": ["a.b"], "maxHz": 4, "owner": true]).get().hz, 4)
    XCTAssertEqual(try WatchParams.parse(["bundleIds": ["a.b"], "maxHz": 0.2]).get().hz, 1)
    XCTAssertEqual(try WatchParams.parse(["bundleIds": ["a.b"], "maxHz": 60]).get().hz, 10)
    XCTAssertEqual(try WatchParams.parse(["bundleIds": ["a.b"], "maxHz": 10]).get().interval, 0.1, accuracy: 1e-9)
    XCTAssertEqual(try WatchParams.parse(["bundleIds": ["a.b"]]).get().hz, WatchParams.defaultHz)
    XCTAssertEqual(code(WatchParams.parse(["bundleIds": ["a.b"], "maxHz": "fast"])), .badRequest)
  }

  func testOverlayParams() throws {
    let o = try OverlayParams.parse(["windowIds": [12, 4_000_000], "stopBar": ["x": 10, "y": 0, "w": 300, "h": 36]]).get()
    XCTAssertEqual(o.windowIds, [12, 4_000_000])
    XCTAssertEqual(o.stopBar, CGRect(x: 10, y: 0, width: 300, height: 36))
    XCTAssertNil(try OverlayParams.parse(["windowIds": [], "stopBar": NSNull()]).get().stopBar)
    XCTAssertNil(try OverlayParams.parse(["windowIds": []]).get().stopBar)
    for bad: [String: Any] in [[:], ["windowIds": [-1]], ["windowIds": [1.5]], ["windowIds": [true]], ["windowIds": [1], "stopBar": ["x": 1]]] {
      XCTAssertEqual(code(OverlayParams.parse(bad)), .badRequest, "\(bad)")
    }
  }

  func testSmallParams() throws {
    XCTAssertEqual(try IconParams.parse(["bundleId": "com.apple.finder", "px": 8]).get().px, 16)
    XCTAssertEqual(try IconParams.parse(["bundleId": "com.apple.finder", "px": 4096]).get().px, 256)
    XCTAssertEqual(try IconParams.parse(["bundleId": "com.apple.finder"]).get().px, 64)
    XCTAssertEqual(code(IconParams.parse(["px": 64])), .badRequest)
    XCTAssertEqual(try ResolveParams.parse(["bundleId": "com.apple.finder"]).get().bundleId, "com.apple.finder")
    XCTAssertEqual(code(ResolveParams.parse(["bundleId": ""])), .badRequest)
    XCTAssertEqual(try KeyWatchParams.parse(["escape": true]).get().escape, true)
    XCTAssertEqual(try KeyWatchParams.parse(["escape": false]).get().escape, false)
    XCTAssertEqual(code(KeyWatchParams.parse(["escape": 1])), .badRequest)
    XCTAssertEqual(code(KeyWatchParams.parse([:])), .badRequest)
    XCTAssertEqual(try PermissionParams.parse(["kind": "screenRecording"]).get().kind, .screenRecording)
    XCTAssertEqual(try PermissionParams.parse(["kind": "accessibility"]).get().kind, .accessibility)
    XCTAssertEqual(code(PermissionParams.parse(["kind": "camera"])), .badRequest)
    XCTAssertEqual(PermissionParams.accessibilityNotYet, "This helper doesn't ask for Accessibility yet.")
  }

  func testListResponses() throws {
    let frame = try encodeFrame(okResponse(id: 3, list: [["id": 1]]))
    var decoder = FrameDecoder()
    let back = try XCTUnwrap(decoder.push(frame).first)
    XCTAssertEqual((back["r"] as? [[String: Any]])?.first?["id"] as? Int, 1)
    let failure = errorResponse(id: 4, failure: HelperFailure(.neverApp, "no"))
    XCTAssertEqual((failure["e"] as? [String: String])?["code"], "never_app")
  }

  // MARK: the picture's hash and the Stop key

  func testSha256Hex() {
    XCTAssertEqual(sha256Hex(Data("abc".utf8)), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
    XCTAssertEqual(sha256Hex(Data()), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
  }

  func testOnlyTheOwnersFreshEscIsReported() {
    XCTAssertTrue(KeyRules.isOwnerEscape(keyCode: 53, autorepeat: 0, sourceUserData: 0))
    XCTAssertFalse(KeyRules.isOwnerEscape(keyCode: 53, autorepeat: 1, sourceUserData: 0))              // held down
    XCTAssertFalse(KeyRules.isOwnerEscape(keyCode: 53, autorepeat: 0, sourceUserData: 0x4D55584343))   // the helper's own
    XCTAssertFalse(KeyRules.isOwnerEscape(keyCode: 36, autorepeat: 0, sourceUserData: 0))              // Return
    XCTAssertTrue(KeyRules.isOwnerEscape(keyCode: 53, autorepeat: 0, sourceUserData: 7))               // another app's tag
  }
}
