// The Phase B methods' parameters, read from a request's `p` (docs/ARCHITECTURE.md §5.21; the shapes are wire.ts HelperMethods).
//
// Read leniently like the rest of the wire — unknown fields are ignored, a missing optional takes its default, numbers are clamped
// into range — but a value of the wrong type, or a required one missing, is `bad_request`: guessing what a malformed request meant is
// how a helper ends up capturing something nobody asked for.

import CryptoKit
import Foundation

/// A JSON number that is not a boolean (JSONSerialization hands both over as NSNumber), and finite.
public func jsonNumber(_ value: Any?) -> Double? {
  guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
  let d = n.doubleValue
  return d.isFinite ? d : nil
}

/// A JSON boolean, and only that (not 0 or 1).
public func jsonBool(_ value: Any?) -> Bool? {
  guard let n = value as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { return nil }
  return n.boolValue
}

/// A whole number in 0...UInt32.max (a CGDirectDisplayID or a CGWindowID).
public func jsonUInt32(_ value: Any?) -> UInt32? {
  guard let d = jsonNumber(value), d >= 0, d <= Double(UInt32.max), d == d.rounded() else { return nil }
  return UInt32(d)
}

/// A list of bundle ids: strings of 1...255 characters.
public func jsonBundleIds(_ value: Any?) -> [String]? {
  guard let list = value as? [Any] else { return nil }
  var out: [String] = []
  for item in list {
    guard let s = item as? String, !s.isEmpty, s.count <= 255 else { return nil }
    out.append(s)
  }
  return out
}

public func jsonRect(_ value: Any?) -> CGRect? {
  guard let o = value as? [String: Any], let x = jsonNumber(o["x"]), let y = jsonNumber(o["y"]), let w = jsonNumber(o["w"]),
        let h = jsonNumber(o["h"]), w >= 0, h >= 0 else { return nil }
  return CGRect(x: x, y: y, width: w, height: h)
}

private func bad(_ message: String) -> HelperFailure { HelperFailure(.badRequest, message) }

private func requiredBundleId(_ p: [String: Any], method: String) -> Result<String, HelperFailure> {
  guard let id = p["bundleId"] as? String, !id.isEmpty, id.count <= 255 else { return .failure(bad("\(method) needs a bundleId.")) }
  return .success(id)
}

public struct ResolveParams: Equatable, Sendable {
  public let bundleId: String

  public static func parse(_ p: [String: Any]) -> Result<ResolveParams, HelperFailure> {
    requiredBundleId(p, method: "resolveApp").map { ResolveParams(bundleId: $0) }
  }
}

public struct IconParams: Equatable, Sendable {
  public static let minPx = 16, maxPx = 256, defaultPx = 64
  public let bundleId: String
  public let px: Int

  public static func parse(_ p: [String: Any]) -> Result<IconParams, HelperFailure> {
    requiredBundleId(p, method: "icon").flatMap { id in
      if p["px"] != nil && jsonNumber(p["px"]) == nil { return .failure(bad("icon's px is a number.")) }
      let px = jsonNumber(p["px"]).map { Int($0.rounded()) } ?? defaultPx
      return .success(IconParams(bundleId: id, px: min(max(px, minPx), maxPx)))
    }
  }
}

public struct WindowsParams: Equatable, Sendable {
  public let bundleIds: [String]
  public let titles: Bool

  public static func parse(_ p: [String: Any]) -> Result<WindowsParams, HelperFailure> {
    guard let ids = jsonBundleIds(p["bundleIds"]) else { return .failure(bad("windows needs bundleIds, a list of bundle ids.")) }
    if p["titles"] != nil && jsonBool(p["titles"]) == nil { return .failure(bad("windows' titles is true or false.")) }
    return .success(WindowsParams(bundleIds: ids, titles: jsonBool(p["titles"]) ?? false))
  }
}

public struct WatchParams: Equatable, Sendable {
  public static let minHz = 1.0, maxHz = 10.0, defaultHz = 4.0
  public let bundleIds: [String]
  public let hz: Double

  /// The poll interval in seconds.
  public var interval: Double { 1 / hz }

  /// `owner` (the owner-activity events) is Phase C's and is ignored here.
  public static func parse(_ p: [String: Any]) -> Result<WatchParams, HelperFailure> {
    guard let ids = jsonBundleIds(p["bundleIds"]) else { return .failure(bad("watch needs bundleIds, a list of bundle ids.")) }
    if p["maxHz"] != nil && jsonNumber(p["maxHz"]) == nil { return .failure(bad("watch's maxHz is a number.")) }
    let hz = jsonNumber(p["maxHz"]) ?? defaultHz
    return .success(WatchParams(bundleIds: ids, hz: min(max(hz, minHz), maxHz)))
  }
}

public struct OverlayParams: Equatable, Sendable {
  public let windowIds: [UInt32]
  public let stopBar: CGRect?

  public static func parse(_ p: [String: Any]) -> Result<OverlayParams, HelperFailure> {
    guard let list = p["windowIds"] as? [Any] else { return .failure(bad("setOverlays needs windowIds, a list of window numbers.")) }
    var ids: [UInt32] = []
    for item in list {
      guard let id = jsonUInt32(item) else { return .failure(bad("setOverlays' windowIds are window numbers.")) }
      ids.append(id)
    }
    var stopBar: CGRect?
    if let raw = p["stopBar"], !(raw is NSNull) {
      guard let rect = jsonRect(raw) else { return .failure(bad("setOverlays' stopBar is {x, y, w, h} or null.")) }
      stopBar = rect
    }
    return .success(OverlayParams(windowIds: ids, stopBar: stopBar))
  }
}

public struct KeyWatchParams: Equatable, Sendable {
  public let escape: Bool

  public static func parse(_ p: [String: Any]) -> Result<KeyWatchParams, HelperFailure> {
    guard let escape = jsonBool(p["escape"]) else { return .failure(bad("keyWatch needs escape: true or false.")) }
    return .success(KeyWatchParams(escape: escape))
  }
}

public enum PermissionKind: String, Sendable {
  case screenRecording
  case accessibility
}

public struct PermissionParams: Equatable, Sendable {
  public static let accessibilityNotYet = "This helper doesn't ask for Accessibility yet."
  public let kind: PermissionKind

  public static func parse(_ p: [String: Any]) -> Result<PermissionParams, HelperFailure> {
    guard let raw = p["kind"] as? String, let kind = PermissionKind(rawValue: raw) else {
      return .failure(bad("requestPermission's kind is screenRecording or accessibility."))
    }
    return .success(PermissionParams(kind: kind))
  }
}

public enum ImageFormat: String, Sendable {
  case jpeg
  case png

  public var mediaType: String { self == .jpeg ? "image/jpeg" : "image/png" }
}

public enum Background: String, Sendable {
  case black
  case clear
}

public struct ScreenshotParams: Equatable, Sendable {
  public static let defaultQuality = 80
  public static let qualityFloor = 60
  public static let minEdge = 16, maxEdgeLimit = 8192

  public let bundleIds: [String]
  public let displayId: UInt32
  public let crop: Crop
  public let maxEdge: Int
  public let format: ImageFormat
  public let quality: Int
  public let maxBytes: Int?
  public let background: Background

  public static func parse(_ p: [String: Any]) -> Result<ScreenshotParams, HelperFailure> {
    guard let ids = jsonBundleIds(p["bundleIds"]) else { return .failure(bad("screenshot needs bundleIds, a list of bundle ids.")) }
    guard !ids.isEmpty else { return .failure(bad("screenshot needs at least one app.")) }
    guard let display = jsonUInt32(p["displayId"]) else { return .failure(bad("screenshot needs a displayId.")) }
    guard let cropRaw = p["crop"] as? String, let crop = Crop(rawValue: cropRaw) else { return .failure(bad("screenshot's crop is apps or display.")) }
    guard let edge = jsonNumber(p["maxEdge"]), edge >= 1 else { return .failure(bad("screenshot needs a maxEdge in pixels.")) }
    guard let formatRaw = p["format"] as? String, let format = ImageFormat(rawValue: formatRaw) else {
      return .failure(bad("screenshot's format is jpeg or png."))
    }
    if p["quality"] != nil && jsonNumber(p["quality"]) == nil { return .failure(bad("screenshot's quality is a number.")) }
    if p["maxBytes"] != nil && jsonNumber(p["maxBytes"]) == nil { return .failure(bad("screenshot's maxBytes is a number.")) }
    let quality = jsonNumber(p["quality"]).map { Int($0.rounded()) } ?? defaultQuality
    let maxBytes = jsonNumber(p["maxBytes"]).map { Int($0) }.flatMap { $0 > 0 ? $0 : nil }
    let background: Background
    if let raw = p["background"] {
      guard let s = raw as? String, let b = Background(rawValue: s) else { return .failure(bad("screenshot's background is black or clear.")) }
      background = b
    } else {
      background = .black
    }
    return .success(ScreenshotParams(
      bundleIds: ids, displayId: display, crop: crop, maxEdge: min(max(Int(edge), minEdge), maxEdgeLimit), format: format,
      quality: min(max(quality, 1), 100), maxBytes: maxBytes, background: background
    ))
  }

  /// The JPEG qualities to try, in order: the asked one, then 10 points lower each time the picture is over maxBytes, never below 60
  /// (the CLI refuses an image over 512 KB, TF 5.14). A quality already at or under 60 is tried alone.
  public static func jpegQualities(start: Int, floor: Int = qualityFloor) -> [Int] {
    guard start > floor else { return [start] }
    var out = [start]
    var q = start - 10
    while q > floor {
      out.append(q)
      q -= 10
    }
    out.append(floor)
    return out
  }
}

/// Why a screenshot is refused before anything is captured, in the order the helper checks: no policy (fail closed), then a
/// never-listed app, then no Screen Recording. The permission comes last and is only a preflight, so an unpermitted helper answers
/// without ever reaching the capture calls that could raise a prompt.
public func screenshotRefusal(_ p: ScreenshotParams, policy: Policy?, screenRecording: Bool) -> HelperFailure? {
  guard let policy else { return HelperFailure(.internalError, Policy.missingMessage) }
  if let (id, reason) = policy.firstNeverListed(p.bundleIds) {
    return HelperFailure(.neverApp, Policy.neverAppMessage(bundleId: id, reason: reason))
  }
  if !screenRecording { return HelperFailure(.noScreenRecording, noScreenRecordingMessage) }
  return nil
}

public let noScreenRecordingMessage = "The helper doesn't have Screen Recording permission."

/// The picture's fingerprint for the audit log: SHA-256 of the encoded bytes, lowercase hex.
public func sha256Hex(_ data: Data) -> String {
  SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}
