// Screenshots (docs/ARCHITECTURE.md §5.21, TF 5.17). THE ONLY FILE THAT MAY CAPTURE THE SCREEN (HelperCoreTests' source scan), and
// every capture goes through one door, `shareableContent`, which checks the Screen Recording PREFLIGHT first: without the grant the
// helper answers `no_screen_recording` and never reaches a ScreenCaptureKit call, which could otherwise raise the prompt itself.
//
// A picture holds only the apps main named — bundle id AND signer, the signer read from each process's own code — and never:
//   - MuxCode (the connected peer's pid is left out, whatever main asks — so Claude can't even see its own permission cards);
//   - an app the sealed policy never-lists (a request naming one is refused outright, `never_app`, and the filter drops it anyway), or
//     one whose bundle sits inside a never-listed app's bundle, or inside an app the helper cannot identify (Apps.enclosing);
//   - anything else on the screen: the filter INCLUDES apps rather than excluding some, so every other window, the desktop, the Dock
//     and the menu bar are simply not drawn (the background is black, or clear for the setup test).
// Whether ScreenCaptureKit also honours content protection on macOS 27 is still open (TF 5.17, P10); nothing here depends on it.
//
// Phase C adds `patch`: a small square around a point, at the display's own resolution, of the same apps and through the same door and
// filter, of which only a SHA-256 leaves the helper (never the pixels). Main takes one when it holds a click for the owner and another
// before it sends it: a different hash means the screen changed under Claude's target (HELD_CHANGED).

import CodeIdentity
import CoreGraphics
import Foundation
import HelperCore
import ScreenCaptureKit
import os

/// A window in the picture, as the result names it.
private struct ShotWindow: Sendable {
  let id: UInt32
  let bundleId: String
  let frame: CGRect
  /// Its window layer: main tells a pop-up, a panel or a tooltip (above the normal layer) from a document window by it.
  let layer: Int
}

enum Capture {
  typealias Reply = @Sendable (Result<[String: Any], HelperFailure>) -> Void

  /// The largest picture that still fits in a frame once base64-encoded, with room for the rest of the result.
  static let maxEncodedBytes = (Wire.maxFrameBytes - 64 * 1024) / 4 * 3

  /// `screenshot`.
  static func screenshot(_ p: ScreenshotParams, policy: Policy?, peerPid: pid_t, reply: @escaping Reply) {
    if let refusal = screenshotRefusal(p, policy: policy, screenRecording: CGPreflightScreenCaptureAccess()) {
      reply(.failure(refusal))
      return
    }
    guard let policy else { return }   // refused just above: no policy, no picture
    shareableContent { result in
      switch result {
      case .failure(let failure): reply(.failure(failure))
      case .success(let content): capture(content, p, policy: policy, peerPid: peerPid, reply: reply)
      }
    }
  }

  /// `patch`.
  static func patch(_ p: PatchParams, policy: Policy?, peerPid: pid_t, reply: @escaping Reply) {
    if let refusal = patchRefusal(p, policy: policy, screenRecording: CGPreflightScreenCaptureAccess()) {
      reply(.failure(refusal))
      return
    }
    guard let policy else { return }   // refused just above: no policy, no picture
    shareableContent { result in
      switch result {
      case .failure(let failure): reply(.failure(failure))
      case .success(let content): capturePatch(content, p, policy: policy, peerPid: peerPid, reply: reply)
      }
    }
  }

  /// The apps a picture may hold: the listed ones (bundle id AND signer), never MuxCode, the helper, a never-listed app or one inside
  /// a never-listed app's bundle.
  private static func admitted(_ content: SCShareableContent, _ scope: AppScope, policy: Policy, peerPid: pid_t) -> [SCRunningApplication] {
    let me = getpid()
    return content.applications.filter { app in
      scope.names(bundleId: app.bundleIdentifier) && app.processID != peerPid && app.processID != me
        && policy.neverReason(bundleId: app.bundleIdentifier) == nil
        && policy.enclosingReason(Apps.enclosing(pid: app.processID)) == nil   // nor anything inside a never-listed app's bundle
        && scope.admits(bundleId: app.bundleIdentifier, signer: CodeIdentity.signer(pid: app.processID))
    }
  }

  private static func capturePatch(_ content: SCShareableContent, _ p: PatchParams, policy: Policy, peerPid: pid_t, reply: @escaping Reply) {
    guard let display = content.displays.first(where: { $0.frame.contains(p.at) }), let rect = p.rect(on: display.frame) else {
      reply(.failure(HelperFailure(.offDisplay, "(\(p.at.x), \(p.at.y)) is on no display.")))
      return
    }
    // Only the listed apps are drawn: the rest of the square is black, so a window of another app sliding over it changes the hash.
    let filter = SCContentFilter(display: display, including: admitted(content, p.scope, policy: policy, peerPid: peerPid), exceptingWindows: [])
    filter.includeMenuBar = false
    let scale = filter.pointPixelScale > 0 ? Double(filter.pointPixelScale) : Displays.nativeScale(display.displayID)
    let config = SCStreamConfiguration()
    config.sourceRect = CGRect(x: rect.minX - display.frame.minX, y: rect.minY - display.frame.minY, width: rect.width, height: rect.height)
    config.width = max(Int((rect.width * scale).rounded()), 1)
    config.height = max(Int((rect.height * scale).rounded()), 1)
    config.showsCursor = false
    config.backgroundColor = CGColor.black
    SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { image, error in
      guard let image, let png = ImageEncoding.png(image) else {
        reply(.failure(failure(from: error)))
        return
      }
      reply(.success(["sha256": sha256Hex(png), "width": image.width, "height": image.height, "rect": Geometry.json(rect)]))
    }
  }

  /// The one door to ScreenCaptureKit's content list: the preflight comes first, every time.
  private static func shareableContent(_ done: @escaping @Sendable (Result<SCShareableContent, HelperFailure>) -> Void) {
    guard CGPreflightScreenCaptureAccess() else {
      done(.failure(HelperFailure(.noScreenRecording, noScreenRecordingMessage)))
      return
    }
    SCShareableContent.getExcludingDesktopWindows(false, onScreenWindowsOnly: true) { content, error in
      if let content { done(.success(content)) } else { done(.failure(failure(from: error))) }
    }
  }

  private static func capture(_ content: SCShareableContent, _ p: ScreenshotParams, policy: Policy, peerPid: pid_t, reply: @escaping Reply) {
    guard let display = content.displays.first(where: { $0.displayID == p.displayId }) else {
      reply(.failure(HelperFailure(.notFound, "No display has id \(p.displayId).")))
      return
    }
    let apps = admitted(content, p.scope, policy: policy, peerPid: peerPid)
    let pids = Set(apps.map(\.processID))
    let listed: [ShotWindow] = content.windows.compactMap { window in
      guard let owner = window.owningApplication, pids.contains(owner.processID), window.isOnScreen,
            Geometry.isAppContentLayer(window.windowLayer), Geometry.intersection(window.frame, display.frame) != nil else { return nil }
      return ShotWindow(id: window.windowID, bundleId: owner.bundleIdentifier, frame: window.frame, layer: window.windowLayer)
    }
    // Front to back as the screen stacks them (CGWindowList's order; ScreenCaptureKit's is undocumented): main reads the first window
    // holding a point as what Claude saw there, and refuses a click where another has been raised since.
    let windows = Geometry.frontToBack(listed, id: \.id, order: Windows.entries().map(\.id))
    let filter = SCContentFilter(display: display, including: apps, exceptingWindows: [])
    filter.includeMenuBar = false
    let pointPixelScale = filter.pointPixelScale > 0 ? Double(filter.pointPixelScale) : Displays.nativeScale(display.displayID)
    guard !windows.isEmpty, let plan = Geometry.planCapture(
      display: display.frame, windows: windows.map(\.frame), crop: p.crop, maxEdge: p.maxEdge, maxTokens: p.maxTokens,
      pointPixelScale: pointPixelScale
    ) else {
      reply(.failure(HelperFailure(.noWindow, "None of those apps has a window on screen on display \(p.displayId) (minimised, hidden or on another Space).")))
      return
    }
    let config = SCStreamConfiguration()
    config.sourceRect = plan.sourceRect
    config.width = plan.fit.width
    config.height = plan.fit.height
    config.showsCursor = false
    config.backgroundColor = p.background == .clear ? CGColor.clear : CGColor.black
    SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { image, error in
      guard let image else {
        reply(.failure(failure(from: error)))
        return
      }
      reply(encode(image, p, plan: plan, windows: windows))
    }
  }

  private static func encode(_ image: CGImage, _ p: ScreenshotParams, plan: CapturePlan, windows: [ShotWindow]) -> Result<[String: Any], HelperFailure> {
    var data: Data?
    var quality: Int?
    switch p.format {
    case .png:
      data = ImageEncoding.png(image)
    case .jpeg:
      // Over maxBytes, 10 quality points lower each time, never below 60; the last one is sent even if still over, and main decides.
      for q in ScreenshotParams.jpegQualities(start: p.quality) {
        data = ImageEncoding.jpeg(image, quality: q)
        quality = q
        guard let maxBytes = p.maxBytes, let bytes = data?.count, bytes > maxBytes else { break }
      }
    }
    guard let data else { return .failure(HelperFailure(.internalError, "The screenshot could not be encoded.")) }
    guard data.count <= maxEncodedBytes else {
      return .failure(HelperFailure(.internalError, "The screenshot is too large to send; ask for a smaller maxEdge."))
    }
    var result: [String: Any] = [
      "data": data.base64EncodedString(),
      "mediaType": p.format.mediaType,
      "width": image.width,
      "height": image.height,
      "displayId": Int(p.displayId),
      "origin": ["x": Double(plan.rect.origin.x), "y": Double(plan.rect.origin.y)],
      "scale": plan.rect.width > 0 ? Double(image.width) / Double(plan.rect.width) : plan.fit.scale,
      "windows": windows.map { ["id": Int($0.id), "bundleId": $0.bundleId, "frame": Geometry.json($0.frame), "layer": $0.layer] as [String: Any] },
      "sha256": sha256Hex(data),
    ]
    if let quality { result["quality"] = quality }
    return .success(result)
  }

  private static func failure(from error: (any Error)?) -> HelperFailure {
    if let error = error as? SCStreamError, error.code == .userDeclined {
      return HelperFailure(.noScreenRecording, noScreenRecordingMessage)
    }
    return HelperFailure(.internalError, "The capture failed: \(error?.localizedDescription ?? "no picture came back").")
  }

  #if MUX_DEV
  /// `captureDisplayForTest` (dev builds only): the whole display with NOTHING left out, as PNG — the owner's manual check of
  /// whether MuxCode's content-protected overlays show up in a capture (TF 5.17, open). Same preflight door as every capture.
  static func displayForTest(displayId: UInt32, reply: @escaping Reply) {
    shareableContent { result in
      switch result {
      case .failure(let failure):
        reply(.failure(failure))
      case .success(let content):
        guard let display = content.displays.first(where: { $0.displayID == displayId }) else {
          reply(.failure(HelperFailure(.notFound, "No display has id \(displayId).")))
          return
        }
        let filter = SCContentFilter(display: display, excludingWindows: [])
        let scale = filter.pointPixelScale > 0 ? Double(filter.pointPixelScale) : Displays.nativeScale(display.displayID)
        let fit = Geometry.fit(sizePt: display.frame.size, displayScale: scale, maxEdge: 3072)
        let config = SCStreamConfiguration()
        config.width = fit.width
        config.height = fit.height
        config.showsCursor = false
        SCScreenshotManager.captureImage(contentFilter: filter, configuration: config) { image, error in
          guard let image, let png = ImageEncoding.png(image) else {
            reply(.failure(failure(from: error)))
            return
          }
          reply(.success(["data": png.base64EncodedString()]))
        }
      }
    }
  }
  #endif
}
