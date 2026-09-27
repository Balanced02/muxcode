// The helper's own copy of MuxCode's never list (docs/ARCHITECTURE.md §5.21): `Contents/Resources/computer-policy.json`, written at
// build time from @shared/computer's computerPolicyDocument() and sealed by the helper's signature. Main's guard refuses a never-listed
// app first; the helper refuses it again, so a confused or compromised MuxCode still cannot put, say, System Settings or a password
// manager into a picture.
//
//   {version: 1, never: {exact: {id: reason}, prefix: [[prefix, reason]]}, systemCombos: [{mods, key, what}]}
//
// The rule is @shared/computer's neverReason() without the owner's own entries (main applies those): the id lowercased, an exact match
// first, then the prefixes in order; and an app inside a never-listed app's bundle is never-listed too (enclosingReason, as
// @shared/computer's enclosingNeverReason). A prefix is raw: `app.muxcode.` catches app.muxcode.computer and not app.muxcodex.tool. Keys and
// prefixes are lowercased on load, so an entry written with capitals still matches the way the TypeScript comment promises.
//
// No policy (missing, unreadable, garbled, or one that does not even name MuxCode) means FAIL CLOSED: the helper refuses every capture
// and every window title rather than capture without its second line.

import Foundation

public enum PolicyError: Error, Equatable, Sendable {
  case missing
  case notJSON
  case wrongVersion
  case malformed(String)
  case withoutMuxCode
}

/// A system shortcut Claude never presses (Phase D enforces it; Phases B and C only carry it).
public struct SystemCombo: Equatable, Sendable {
  public let mods: [String]
  public let key: String
  public let what: String
}

public struct Policy: Sendable {
  public static let fileName = "computer-policy"
  public static let missingMessage = "The helper's policy file is missing, so it refuses to capture anything."

  /// Lowercased bundle id -> reason.
  public let exact: [String: String]
  /// Lowercased raw prefixes and their reasons, in the document's order.
  public let prefixes: [Prefix]
  public let systemCombos: [SystemCombo]

  public struct Prefix: Equatable, Sendable {
    public let prefix: String
    public let reason: String
  }

  public init(json data: Data) throws(PolicyError) {
    guard let value = try? JSONSerialization.jsonObject(with: data), let root = value as? [String: Any] else { throw .notJSON }
    guard let version = jsonNumber(root["version"]), version == 1 else { throw .wrongVersion }
    guard let never = root["never"] as? [String: Any] else { throw .malformed("never") }
    guard let exactRaw = never["exact"] as? [String: Any] else { throw .malformed("never.exact") }
    var exact: [String: String] = [:]
    for (id, reason) in exactRaw {
      guard let reason = reason as? String, !reason.isEmpty, !id.isEmpty else { throw .malformed("never.exact.\(id)") }
      exact[id.lowercased()] = reason
    }
    guard let prefixRaw = never["prefix"] as? [Any] else { throw .malformed("never.prefix") }
    var prefixes: [Prefix] = []
    for entry in prefixRaw {
      guard let pair = entry as? [Any], pair.count == 2, let prefix = pair[0] as? String, let reason = pair[1] as? String,
            !prefix.isEmpty, !reason.isEmpty else { throw .malformed("never.prefix") }
      prefixes.append(Prefix(prefix: prefix.lowercased(), reason: reason))
    }
    guard let combosRaw = root["systemCombos"] as? [Any] else { throw .malformed("systemCombos") }
    var combos: [SystemCombo] = []
    for entry in combosRaw {
      guard let combo = entry as? [String: Any], let mods = combo["mods"] as? [String], let key = combo["key"] as? String,
            let what = combo["what"] as? String else { throw .malformed("systemCombos") }
      combos.append(SystemCombo(mods: mods, key: key, what: what))
    }
    self.exact = exact
    self.prefixes = prefixes
    self.systemCombos = combos
    // A document that lets MuxCode itself through is not MuxCode's policy, whatever else it says.
    guard neverReason(bundleId: PeerRules.muxcodeIdentifier) != nil, neverReason(bundleId: "\(PeerRules.muxcodeIdentifier).computer") != nil else {
      throw .withoutMuxCode
    }
  }

  /// The policy at `url` (the bundle's Resources), or why there is none.
  public static func load(url: URL?) -> Result<Policy, PolicyError> {
    guard let url, let data = try? Data(contentsOf: url) else { return .failure(.missing) }
    do {
      return .success(try Policy(json: data))
    } catch {
      return .failure(error)
    }
  }

  /// Why this app is never available, or nil. @shared/computer neverReason(), minus the owner's own entries.
  public func neverReason(bundleId: String) -> String? {
    let id = bundleId.lowercased()
    if let reason = exact[id] { return reason }
    for entry in prefixes where id.hasPrefix(entry.prefix) { return entry.reason }
    return nil
  }

  /// Why an app is never available because of the apps its bundle sits inside (outermost first, as Apps.enclosing reads them): the
  /// reason of the first never-listed one — Passwords' menu bar extra lives in Passwords.app, a password manager's autofill helper in its
  /// LoginItems, whatever their own bundle ids — or `unidentifiedEnclosing` for one the helper could not identify (nil: neither running
  /// nor installed where it reads without a prompt), failing closed. nil when the app sits in no app, or only in ordinary ones.
  public func enclosingReason(_ enclosing: [String?]) -> String? {
    for id in enclosing {
      guard let id else { return Self.unidentifiedEnclosing }
      if let reason = neverReason(bundleId: id) { return reason }
    }
    return nil
  }

  public static let unidentifiedEnclosing = "inside an app the helper can't identify"

  /// The first never-listed id of a request, in the request's order.
  public func firstNeverListed(_ bundleIds: [String]) -> (bundleId: String, reason: String)? {
    for id in bundleIds {
      if let reason = neverReason(bundleId: id) { return (id, reason) }
    }
    return nil
  }

  public static func neverAppMessage(bundleId: String, reason: String) -> String {
    "\(bundleId) is on MuxCode's never list (\(reason)), so the helper won't capture it."
  }

  /// Phase C: the helper won't click, drag or scroll in a never-listed app, or read what is under the pointer there.
  public static func neverActMessage(bundleId: String, reason: String) -> String {
    "\(bundleId) is on MuxCode's never list (\(reason)), so the helper won't act in it."
  }

  public static let missingForInputMessage = "The helper's policy file is missing, so it refuses to act."
}
