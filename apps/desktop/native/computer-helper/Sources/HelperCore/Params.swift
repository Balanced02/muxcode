// The Phase B and C methods' parameters, read from a request's `p` (docs/ARCHITECTURE.md §5.21; the shapes are wire.ts HelperMethods).
//
// Read leniently like the rest of the wire — unknown fields are ignored, a missing optional takes its default, numbers are clamped
// into range — but a value of the wrong type, or a required one missing, is `bad_request`: guessing what a malformed request meant is
// how a helper ends up capturing something nobody asked for.

import CoreGraphics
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

// MARK: which apps a request may see

/// Who signed an app, as main's grants name it (@shared/computer appKey) and as the helper reads it from a running process's own
/// signature (CodeIdentity), never from anything the app says about itself: Apple's platform code, a team verified against an
/// Apple-issued certificate (or a Mac App Store signature), or neither — then the code directory hash, the only thing that tells one
/// such app from another.
public enum Signer: Equatable, Hashable, Sendable {
  case apple
  case team(String)
  case unsigned(cdhash: String?)
}

/// An app a request names: its bundle id AND its signer (wire.ts HelperAppIdentity `{bundleId, teamId, platform, cdhash?}`).
public struct AppIdentity: Equatable, Sendable {
  public let bundleId: String
  public let signer: Signer

  public init(bundleId: String, signer: Signer) {
    self.bundleId = bundleId
    self.signer = signer
  }

  static func parse(_ value: Any?) -> AppIdentity? {
    guard let o = value as? [String: Any], let id = o["bundleId"] as? String, !id.isEmpty, id.count <= 255,
          let platform = jsonBool(o["platform"]) else { return nil }
    let team: String?
    switch o["teamId"] {
    case nil, is NSNull: team = nil
    case let t as String where PeerRules.isTeamID(t): team = t
    default: return nil
    }
    var cdhash: String?
    if let raw = o["cdhash"], !(raw is NSNull) {
      guard let h = raw as? String, PeerRules.isCDHash(h) else { return nil }
      cdhash = h.lowercased()
    }
    if platform {
      guard team == nil, cdhash == nil else { return nil }   // Apple's own code has no team, and a cdhash would name a build
      return AppIdentity(bundleId: id, signer: .apple)
    }
    if let team {
      guard cdhash == nil else { return nil }
      return AppIdentity(bundleId: id, signer: .team(team))
    }
    return AppIdentity(bundleId: id, signer: .unsigned(cdhash: cdhash))
  }
}

/// The apps a `windows`, `watch` or `screenshot` request may see. A process counts only when its bundle id (any case) AND its signer
/// match one entry: a grant for "Build Preview" signed ad hoc under Messages' bundle id never shows the real Messages.
public struct AppScope: Equatable, Sendable {
  public let apps: [AppIdentity]

  public init(_ apps: [AppIdentity]) {
    self.apps = apps
  }

  /// The bundle ids as main wrote them (the never check names them).
  public var bundleIds: [String] { apps.map(\.bundleId) }

  /// Whether any entry has this bundle id: the cheap test before a process's signature is read.
  public func names(bundleId: String) -> Bool {
    let id = bundleId.lowercased()
    return apps.contains { $0.bundleId.lowercased() == id }
  }

  /// Whether a process with this bundle id and signer is in scope. An unknown signer (the code could not be read) never is.
  public func admits(bundleId: String, signer: Signer?) -> Bool {
    guard let signer else { return false }
    let id = bundleId.lowercased()
    return apps.contains { $0.bundleId.lowercased() == id && $0.signer == signer }
  }

  /// `apps` from a request: a list of identities; anything malformed is nil (bad_request), never guessed.
  public static func parse(_ value: Any?) -> AppScope? {
    guard let list = value as? [Any] else { return nil }
    var out: [AppIdentity] = []
    for item in list {
      guard let identity = AppIdentity.parse(item) else { return nil }
      out.append(identity)
    }
    return AppScope(out)
  }
}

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
  public let scope: AppScope
  public let titles: Bool

  public static func parse(_ p: [String: Any]) -> Result<WindowsParams, HelperFailure> {
    guard let scope = AppScope.parse(p["apps"]) else { return .failure(bad(appsMessage("windows"))) }
    if p["titles"] != nil && jsonBool(p["titles"]) == nil { return .failure(bad("windows' titles is true or false.")) }
    return .success(WindowsParams(scope: scope, titles: jsonBool(p["titles"]) ?? false))
  }
}

func appsMessage(_ method: String) -> String {
  "\(method) needs apps, a list of {bundleId, teamId, platform, cdhash?}."
}

public struct WatchParams: Equatable, Sendable {
  public static let minHz = 1.0, maxHz = 10.0, defaultHz = 4.0
  public let scope: AppScope
  public let hz: Double
  /// Phase C: also send `owner` events (the owner turning active or idle, ActivityRules).
  public let owner: Bool

  public init(scope: AppScope, hz: Double, owner: Bool = false) {
    self.scope = scope
    self.hz = hz
    self.owner = owner
  }

  /// The poll interval in seconds.
  public var interval: Double { 1 / hz }

  public static func parse(_ p: [String: Any]) -> Result<WatchParams, HelperFailure> {
    guard let scope = AppScope.parse(p["apps"]) else { return .failure(bad(appsMessage("watch"))) }
    if p["maxHz"] != nil && jsonNumber(p["maxHz"]) == nil { return .failure(bad("watch's maxHz is a number.")) }
    if p["owner"] != nil && jsonBool(p["owner"]) == nil { return .failure(bad("watch's owner is true or false.")) }
    let hz = jsonNumber(p["maxHz"]) ?? defaultHz
    return .success(WatchParams(scope: scope, hz: min(max(hz, minHz), maxHz), owner: jsonBool(p["owner"]) ?? false))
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

/// `requestPermission`: the one path that raises a macOS permission prompt (Permissions.swift). Main sends it only when the owner
/// presses a button for it — Screen Recording in setup; Accessibility ("Grant Accessibility to the helper") the first time a session
/// needs to click.
public struct PermissionParams: Equatable, Sendable {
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
  /// A picture of 8192 × 8192 pixels, the most `maxEdge` allows, costs 293 · 293 visual tokens: no budget above that bounds anything.
  public static let maxTokensLimit = 293 * 293

  public let scope: AppScope
  public let displayId: UInt32
  public let crop: Crop
  public let maxEdge: Int
  /// The most visual tokens the picture may cost the model (Geometry.fit); nil: the edge alone bounds it.
  public let maxTokens: Int?
  public let format: ImageFormat
  public let quality: Int
  public let maxBytes: Int?
  public let background: Background

  public static func parse(_ p: [String: Any]) -> Result<ScreenshotParams, HelperFailure> {
    guard let scope = AppScope.parse(p["apps"]) else { return .failure(bad(appsMessage("screenshot"))) }
    guard !scope.apps.isEmpty else { return .failure(bad("screenshot needs at least one app.")) }
    guard let display = jsonUInt32(p["displayId"]) else { return .failure(bad("screenshot needs a displayId.")) }
    guard let cropRaw = p["crop"] as? String, let crop = Crop(rawValue: cropRaw) else { return .failure(bad("screenshot's crop is apps or display.")) }
    guard let edge = jsonNumber(p["maxEdge"]), edge >= 1 else { return .failure(bad("screenshot needs a maxEdge in pixels.")) }
    guard let formatRaw = p["format"] as? String, let format = ImageFormat(rawValue: formatRaw) else {
      return .failure(bad("screenshot's format is jpeg or png."))
    }
    if p["quality"] != nil && jsonNumber(p["quality"]) == nil { return .failure(bad("screenshot's quality is a number.")) }
    if p["maxBytes"] != nil && jsonNumber(p["maxBytes"]) == nil { return .failure(bad("screenshot's maxBytes is a number.")) }
    if p["maxTokens"] != nil && !(p["maxTokens"] is NSNull) && (jsonNumber(p["maxTokens"]).map { $0 < 1 } ?? true) {
      return .failure(bad("screenshot's maxTokens is a number of visual tokens, at least 1."))
    }
    let maxTokens = jsonNumber(p["maxTokens"]).map { Int(min($0, Double(maxTokensLimit))) }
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
      scope: scope, displayId: display, crop: crop, maxEdge: min(max(Int(edge), minEdge), maxEdgeLimit), maxTokens: maxTokens, format: format,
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
  if let (id, reason) = policy.firstNeverListed(p.scope.bundleIds) {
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

// MARK: Phase C: points, the expected app, and the input methods

/// {x, y} in global points: finite numbers. The display check comes later (Targeting): a point on no display is `off_display`, not a
/// malformed request.
public func jsonPoint(_ value: Any?) -> CGPoint? {
  guard let o = value as? [String: Any], let x = jsonNumber(o["x"]), let y = jsonNumber(o["y"]) else { return nil }
  return CGPoint(x: x, y: y)
}

/// A pid: a whole number in 1...Int32.max.
public func jsonPid(_ value: Any?) -> Int32? {
  guard let d = jsonNumber(value), d >= 1, d <= Double(Int32.max), d == d.rounded() else { return nil }
  return Int32(d)
}

/// `hitTest`, `elementAt`: a point, as the request's own x and y.
public struct PointParams: Equatable, Sendable {
  public let point: CGPoint

  public static func parse(_ p: [String: Any], method: String) -> Result<PointParams, HelperFailure> {
    guard let point = jsonPoint(p) else { return .failure(bad("\(method) needs x and y, numbers in global points.")) }
    return .success(PointParams(point: point))
  }
}

/// wire.ts Expect: `{pid, bundleId, windows?: [{id, frame}], front?: [id]}` — the app main's guard resolved, checked again by the helper
/// against what is really under the point right before it posts (Targeting). `front`: the window the shot showed in front at each
/// point of the action (Targeting.frontWindows holds its length to the action's points).
public enum ExpectParams {
  public static let maxWindows = 64
  public static let maxFront = 8

  public static func parse(_ value: Any?, method: String) -> Result<ExpectedTarget, HelperFailure> {
    let message = "\(method) needs expect: {pid, bundleId, windows?: [{id, frame}], front?: [id]}."
    guard let o = value as? [String: Any], let pid = jsonPid(o["pid"]), let bundleId = o["bundleId"] as? String, !bundleId.isEmpty,
          bundleId.count <= 255 else { return .failure(bad(message)) }
    var windows: [ExpectedWindow]?
    if let raw = o["windows"], !(raw is NSNull) {
      guard let list = raw as? [Any], list.count <= maxWindows else { return .failure(bad(message)) }
      var out: [ExpectedWindow] = []
      for item in list {
        guard let w = item as? [String: Any], let id = jsonUInt32(w["id"]), let frame = jsonRect(w["frame"]) else { return .failure(bad(message)) }
        out.append(ExpectedWindow(id: id, frame: frame))
      }
      windows = out
    }
    var front: [UInt32]?
    if let raw = o["front"], !(raw is NSNull) {
      guard let list = raw as? [Any], list.count <= maxFront else { return .failure(bad(message)) }
      var out: [UInt32] = []
      for item in list {
        guard let id = jsonUInt32(item) else { return .failure(bad(message)) }
        out.append(id)
      }
      front = out
    }
    return .success(ExpectedTarget(pid: pid, bundleId: bundleId, windows: windows, front: front))
  }
}

public struct ClickParams: Equatable, Sendable {
  public let point: CGPoint
  public let button: MouseButton
  public let count: Int
  public let mods: [String]
  public let flags: CGEventFlags
  public let expect: ExpectedTarget

  public static func parse(_ p: [String: Any]) -> Result<ClickParams, HelperFailure> {
    guard let point = jsonPoint(p) else { return .failure(bad("click needs x and y, numbers in global points.")) }
    var button = MouseButton.left
    if let raw = p["button"] {
      guard let s = raw as? String, let b = MouseButton(rawValue: s) else { return .failure(bad("click's button is left, right or middle.")) }
      button = b
    }
    var count = 1
    if let raw = p["count"] {
      guard let n = jsonNumber(raw), n == 1 || n == 2 else { return .failure(bad("click's count is 1 or 2.")) }
      count = Int(n)
    }
    var mods: [String] = []
    if let raw = p["mods"] {
      guard let list = raw as? [String] else { return .failure(bad("click's mods is a list of cmd, shift, option, ctrl, fn.")) }
      mods = list
    }
    guard let flags = InputEvents.flags(mods) else { return .failure(bad("click's mods is a list of cmd, shift, option, ctrl, fn.")) }
    return ExpectParams.parse(p["expect"], method: "click").map {
      ClickParams(point: point, button: button, count: count, mods: mods, flags: flags, expect: $0)
    }
  }

  public var steps: [InputStep] { InputPlan.click(at: point, button: button, count: count) }
}

public struct DragParams: Equatable, Sendable {
  public let from: CGPoint
  public let to: CGPoint
  public let expect: ExpectedTarget

  public static func parse(_ p: [String: Any]) -> Result<DragParams, HelperFailure> {
    guard let from = jsonPoint(p["from"]), let to = jsonPoint(p["to"]) else {
      return .failure(bad("drag needs from and to, {x, y} in global points."))
    }
    return ExpectParams.parse(p["expect"], method: "drag").map { DragParams(from: from, to: to, expect: $0) }
  }

  public var steps: [InputStep] { InputPlan.drag(from: from, to: to) }
}

public struct ScrollParams: Equatable, Sendable {
  /// The most lines one scroll moves on either axis (the tool's amount is 1-15); more is clamped.
  public static let maxLines: Int32 = 15
  public let point: CGPoint
  /// Lines: positive `dy` scrolls down, positive `dx` right.
  public let dx: Int32
  public let dy: Int32
  public let expect: ExpectedTarget

  public static func parse(_ p: [String: Any]) -> Result<ScrollParams, HelperFailure> {
    guard let point = jsonPoint(p) else { return .failure(bad("scroll needs x and y, numbers in global points.")) }
    var lines: [Int32] = []
    for key in ["dx", "dy"] {
      guard let raw = p[key] else {
        lines.append(0)
        continue
      }
      guard let n = jsonNumber(raw), n == n.rounded() else { return .failure(bad("scroll's dx and dy are whole numbers of lines.")) }
      lines.append(Int32(min(max(n, -Double(maxLines)), Double(maxLines))))
    }
    let dx = lines[0], dy = lines[1]
    if dx == 0 && dy == 0 { return .failure(bad("scroll needs dx or dy.")) }
    return ExpectParams.parse(p["expect"], method: "scroll").map { ScrollParams(point: point, dx: dx, dy: dy, expect: $0) }
  }

  public var steps: [InputStep] { InputPlan.scroll(at: point, dx: dx, dy: dy) }
}

/// `elementAt`: a point, and (optional) the app whose element it must be.
public struct ElementAtParams: Equatable, Sendable {
  public let point: CGPoint
  public let expect: ExpectedTarget?

  public static func parse(_ p: [String: Any]) -> Result<ElementAtParams, HelperFailure> {
    guard let point = jsonPoint(p) else { return .failure(bad("elementAt needs x and y, numbers in global points.")) }
    guard let raw = p["expect"], !(raw is NSNull) else { return .success(ElementAtParams(point: point, expect: nil)) }
    return ExpectParams.parse(raw, method: "elementAt").map { ElementAtParams(point: point, expect: $0) }
  }
}

/// `patch`: a small picture around a point (Capture.swift), for main's held-click re-check; only its hash leaves the helper.
public struct PatchParams: Equatable, Sendable {
  public static let minSize = 16.0, maxSize = 256.0, defaultSize = 96.0
  public let scope: AppScope
  public let at: CGPoint
  /// The square's side, in points.
  public let size: Double

  public static func parse(_ p: [String: Any]) -> Result<PatchParams, HelperFailure> {
    guard let scope = AppScope.parse(p["apps"]) else { return .failure(bad(appsMessage("patch"))) }
    guard !scope.apps.isEmpty else { return .failure(bad("patch needs at least one app.")) }
    guard let at = jsonPoint(p["at"]) else { return .failure(bad("patch needs at, {x, y} in global points.")) }
    if p["size"] != nil && jsonNumber(p["size"]) == nil { return .failure(bad("patch's size is a number of points.")) }
    let size = min(max(jsonNumber(p["size"]) ?? defaultSize, minSize), maxSize)
    return .success(PatchParams(scope: scope, at: at, size: size))
  }

  /// The square around `at`, clamped to the display it is on (global points, whole points).
  public func rect(on display: CGRect) -> CGRect? {
    let square = CGRect(x: at.x - size / 2, y: at.y - size / 2, width: size, height: size).integral
    return Geometry.clamp(square, to: display)
  }
}

/// Why a patch is refused before anything is captured: no policy, a never-listed app, then no Screen Recording (preflight), as for a
/// screenshot.
public func patchRefusal(_ p: PatchParams, policy: Policy?, screenRecording: Bool) -> HelperFailure? {
  guard let policy else { return HelperFailure(.internalError, Policy.missingMessage) }
  if let (id, reason) = policy.firstNeverListed(p.scope.bundleIds) {
    return HelperFailure(.neverApp, Policy.neverAppMessage(bundleId: id, reason: reason))
  }
  if !screenRecording { return HelperFailure(.noScreenRecording, noScreenRecordingMessage) }
  return nil
}

/// `menuList` / `menuChoose` (Phase C, the owner's decision of 2026-09-28): a path of titles in the target app's own menu bar and the app
/// main's guard resolved, `{path, expect: {pid, bundleId}}` (`expect.windows` is not read: a menu is named, not pointed at). A list takes
/// 0...8 titles ([] is the menu bar); a choice 2...8 (a menu, then an item, through any submenus). Each title is 1...200 characters.
public struct MenuParams: Equatable, Sendable {
  public let action: MenuAction
  public let path: [String]
  public let expect: ExpectedTarget

  public static func parse(_ p: [String: Any], action: MenuAction) -> Result<MenuParams, HelperFailure> {
    let method = action == .list ? "menuList" : "menuChoose"
    let least = action == .list ? 0 : 2
    let message = "\(method) needs path, a list of \(least)-\(MenuRules.maxDepth) menu titles of 1-\(MenuRules.maxRequestTitle) characters."
    guard let raw = p["path"] as? [Any], raw.count >= least, raw.count <= MenuRules.maxDepth else { return .failure(bad(message)) }
    var path: [String] = []
    for item in raw {
      guard let title = item as? String, !MenuRules.fold(title).isEmpty, title.count <= MenuRules.maxRequestTitle else {
        return .failure(bad(message))
      }
      path.append(title)
    }
    return ExpectParams.parse(p["expect"], method: method).map { MenuParams(action: action, path: path, expect: $0) }
  }
}
