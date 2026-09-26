// What the helper's sources may call (docs/ARCHITECTURE.md §5.21). Phase A has no capture, no input and no permission prompt: none of
// the calls that could raise one, post an event, capture the screen, open a window or activate an app appears anywhere in Sources/.
// Later phases move these into their one audited file each (Capture.swift, Input.swift, Activation.swift) and narrow this scan.
import XCTest

final class SourceRulesTests: XCTestCase {
  let forbidden = [
    // prompts
    "CGRequestScreenCaptureAccess", "CGRequestPostEventAccess", "CGRequestListenEventAccess", "AXIsProcessTrustedWithOptions",
    "kAXTrustedCheckOptionPrompt", "requestAccess(", "x-apple.systempreferences",
    // capture
    "SCShareableContent", "SCScreenshotManager", "SCStream", "SCContentFilter", "CGWindowListCreateImage", "CGDisplayCreateImage",
    // input and taps
    "CGEvent(", "CGEventPost", ".post(", "postToPid", "tapCreate", "CGEventTapCreate", "AXUIElementPerformAction",
    // windows, activation, scripting
    "NSWindow(", "NSPanel(", ".activate(", "openApplication(", "NSAppleScript", "OSAScript",
  ]

  func testPhaseASourcesCallNothingThatPromptsCapturesOrActs() throws {
    let sources = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("Sources")
    let files = try XCTUnwrap(FileManager.default.enumerator(at: sources, includingPropertiesForKeys: nil))
      .compactMap { $0 as? URL }.filter { $0.pathExtension == "swift" }
    XCTAssertGreaterThan(files.count, 5)
    for file in files {
      let text = try String(contentsOf: file, encoding: .utf8)
      for token in forbidden where text.contains(token) {
        XCTFail("\(file.lastPathComponent) uses \(token)")
      }
    }
  }
}
