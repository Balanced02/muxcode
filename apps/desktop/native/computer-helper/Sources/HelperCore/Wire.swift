// The MuxCode ↔ helper wire, Swift side (docs/ARCHITECTURE.md §5.21; the TypeScript twin is apps/desktop/src/main/computer/wire.ts).
//
// A frame is a 4-byte big-endian length and that many bytes of UTF-8 JSON, which must be an object. A length over maxFrameBytes, or
// a body that is not a JSON object, ends the connection. Inside a good frame everything is read leniently.
//
//   request   {id: number, m: string, p?: object}
//   response  {id, ok: true, r?} | {id, ok: false, e: {code, message, data?}}
//   event     {ev: string, d: object}

import Foundation

public enum Wire {
  public static let protocolVersion = 1
  public static let maxFrameBytes = 32 * 1024 * 1024
}

public enum FrameError: Error, Equatable {
  case oversize(Int)
  case notObject
  case badJSON
}

/// The error codes of schema v1, every one of wire.ts HelperErrorCode (WireTests pins the two lists together).
public enum HelperErrorCode: String, Sendable, CaseIterable {
  case badRequest = "bad_request"
  case unknownMethod = "unknown_method"
  case version
  case busy
  case notAuthorized = "not_authorized"
  case noScreenRecording = "no_screen_recording"
  case noAccessibility = "no_accessibility"
  case neverApp = "never_app"
  case notFound = "not_found"
  case noWindow = "no_window"
  case covered
  case secureInput = "secure_input"
  case passwordField = "password_field"
  case systemCombo = "system_combo"
  case notFront = "not_front"
  case stopped
  case timeout
  case internalError = "internal"
  // Phase C: why the helper won't send a mouse event to a point (Targeting.swift), checked again right before it posts.
  case stopBar = "stop_bar"
  case offDisplay = "off_display"
  case stale
  case muxcode
  case ownerActive = "owner_active"
  // Phase C, menus (MenuRules.swift; the owner's decision of 2026-09-28): what is never chosen or clicked in an app's menus.
  case appleMenu = "apple_menu"
  case services
  case disabled
  case menuBar = "menu_bar"
  case menuUnreadable = "menu_unreadable"
  // Phase C (the review's finding 15): a point in a browser on a password manager — an extension's own page, a page of saved
  // passwords, a password manager's control, or what couldn't be read there (PageRules.swift; `e.data.page`).
  case passwordManager = "password_manager"
  // Phase C (the review's finding 14): a double-click or a drop in Finder that would open an app, run a program or open a document in a
  // never-listed app, or on an item the helper couldn't read (FinderRules.swift; `e.data.item`).
  case opensItem = "opens_item"
  // Phase C (the re-review of the review's fixes): a point in a display's corner, where the move there sets off the owner's hot corner
  // (Targeting.cornerMargin).
  case corner
  // Phase C (the final review's re-check): a drag's start on a control that tracks the mouse (a button, a checkbox…), which a
  // take-back or a stop, letting go there, would press (ControlRules.swift; `e.data.role`, `e.data.at: 'start'`).
  case control
  // Phase C (the final review's re-check): a point within a point or two of a display's outer edge, where the move there brings up the
  // Dock or a full-screen space's menu bar (Targeting.edgeMargin); with `e.data.path`, a point on a drag's way.
  case edge
}

/// A refusal on its way to becoming an error response.
public struct HelperFailure: Error, Sendable, Equatable {
  public let code: HelperErrorCode
  public let message: String

  public init(_ code: HelperErrorCode, _ message: String) {
    self.code = code
    self.message = message
  }
}

/// Reassembles frames from socket reads. Not thread-safe: one decoder per connection, fed by that connection's reader.
public struct FrameDecoder {
  private var buffer: [UInt8] = []
  private var start = 0
  public let max: Int

  public init(max: Int = Wire.maxFrameBytes) {
    self.max = max
  }

  /// Every complete frame so far. Throws on the first bad one; the caller must close the connection.
  public mutating func push(_ chunk: [UInt8]) throws -> [[String: Any]] {
    buffer.append(contentsOf: chunk)
    var out: [[String: Any]] = []
    while buffer.count - start >= 4 {
      let length = Int(buffer[start]) << 24 | Int(buffer[start + 1]) << 16 | Int(buffer[start + 2]) << 8 | Int(buffer[start + 3])
      // Refused from the header alone: waiting for the bytes before saying no would be the attack.
      if length > max { throw FrameError.oversize(length) }
      if buffer.count - start < 4 + length { break }
      let body = Data(buffer[(start + 4)..<(start + 4 + length)])
      start += 4 + length
      guard let value = try? JSONSerialization.jsonObject(with: body, options: [.fragmentsAllowed]) else { throw FrameError.badJSON }
      guard let object = value as? [String: Any] else { throw FrameError.notObject }
      out.append(object)
    }
    if start > 0 && start == buffer.count {
      buffer.removeAll(keepingCapacity: true)
      start = 0
    } else if start > 1 << 20 {
      buffer.removeFirst(start)
      start = 0
    }
    return out
  }

  /// Bytes held for a frame that has not finished arriving.
  public var pending: Int { buffer.count - start }
}

/// One JSON object as a frame. Throws for an object JSONSerialization cannot write, or one over the limit.
public func encodeFrame(_ object: [String: Any]) throws -> [UInt8] {
  let body = try JSONSerialization.data(withJSONObject: object, options: [])
  if body.count > Wire.maxFrameBytes { throw FrameError.oversize(body.count) }
  let n = UInt32(body.count)
  return [UInt8(n >> 24 & 0xff), UInt8(n >> 16 & 0xff), UInt8(n >> 8 & 0xff), UInt8(n & 0xff)] + [UInt8](body)
}

public struct Request: @unchecked Sendable {   // params are plain JSON values, read on one queue
  public let id: Int
  public let method: String
  public let params: [String: Any]
}

/// A request out of a frame; nil when it has no numeric id (it cannot be answered, so it is ignored like an unknown frame).
/// A request with an id but no method is still returned, with method "", so it can be answered `bad_request`.
public func parseRequest(_ frame: [String: Any]) -> Request? {
  guard let number = frame["id"] as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
  let id = number.intValue
  let method = frame["m"] as? String ?? ""
  let params = frame["p"] as? [String: Any] ?? [:]
  return Request(id: id, method: method, params: params)
}

public func okResponse(id: Int, result: [String: Any] = [:]) -> [String: Any] {
  ["id": id, "ok": true, "r": result]
}

/// A result that is a list (displays, apps, windows): `r` is an array rather than an object.
public func okResponse(id: Int, list: [[String: Any]]) -> [String: Any] {
  ["id": id, "ok": true, "r": list]
}

public func errorResponse(id: Int, failure: HelperFailure) -> [String: Any] {
  errorResponse(id: id, code: failure.code, message: failure.message)
}

public func errorResponse(id: Int, code: HelperErrorCode, message: String) -> [String: Any] {
  ["id": id, "ok": false, "e": ["code": code.rawValue, "message": message]]
}

/// A refusal with what the helper found (Phase C: `{hit}` — what is at the point), `e.data`; a reader that knows nothing of it
/// ignores it.
public func errorResponse(id: Int, failure: HelperFailure, data: [String: Any]) -> [String: Any] {
  ["id": id, "ok": false, "e": ["code": failure.code.rawValue, "message": failure.message, "data": data] as [String: Any]]
}

public func event(_ name: String, _ data: [String: Any] = [:]) -> [String: Any] {
  ["ev": name, "d": data]
}
