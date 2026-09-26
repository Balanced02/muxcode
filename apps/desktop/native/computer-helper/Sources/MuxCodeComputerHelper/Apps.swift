// Apps: which are running, who signed them, and their icons (docs/ARCHITECTURE.md §5.21). No grant is needed. An app is named by
// its bundle id AND its signer (@shared/computer AppRef: Apple, a team verified against an Apple-issued certificate, or neither and
// then its cdhash), so an impostor re-using a bundle id is a different app to main's grants; this file reads the signer from the code's
// signature (CodeIdentity), never from anything the app says about itself.
//
// Nothing here launches, activates or hides an app: that is Phase C's one audited file.
//
// None of these methods needs a grant, so none may raise a prompt, and that includes the FOLDER prompts: an app kept in Desktop,
// Documents or Downloads, in iCloud Drive or on a removable or network volume sits where macOS asks before a process reads files. So
// the helper reads another app's bundle itself (its Info.plist, its signature on disk, its icon file) only when it is installed in
// a standard place; elsewhere it answers from LaunchServices and the running process alone (no category, the generic icon). A
// running app's signature comes from its running code, the path the peer check has always used (TF 5.17).

import AppKit
import CodeIdentity
import CoreGraphics
import Foundation
import HelperCore
import UniformTypeIdentifiers

enum Apps {
  /// `apps`: the running apps with a Dock presence (activation policy regular).
  static func list() -> [[String: Any]] {
    NSWorkspace.shared.runningApplications.compactMap { app -> [String: Any]? in
      guard app.activationPolicy == .regular, let bundleId = app.bundleIdentifier, !app.isTerminated else { return nil }
      let signature = CodeIdentity.guest(pid: app.processIdentifier).map(CodeIdentity.signature(of:)) ?? .unsigned
      return [
        "pid": Int(app.processIdentifier),
        "bundleId": bundleId,
        "name": app.localizedName ?? bundleId,
        "teamId": signature.teamId.map { $0 as Any } ?? NSNull(),
        "platform": signature.platform,
        "signed": signature.signed,
        "cdhash": signature.cdhash.map { $0 as Any } ?? NSNull(),
        "category": app.bundleURL.flatMap(category(bundleURL:)).map { $0 as Any } ?? NSNull(),   // nil unless readable
        "active": app.isActive,
        "hidden": app.isHidden,
        "bundlePath": app.bundleURL?.path ?? "",
      ]
    }
  }

  /// `resolveApp`: an app by bundle id, installed or running. Its identity comes from the running copy when there is one (what
  /// Claude would see and act on), else from the installed bundle.
  static func resolve(bundleId: String) -> Result<[String: Any], HelperFailure> {
    let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).filter { !$0.isTerminated }
    let installed = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId)
    guard let url = installed ?? running.first?.bundleURL else {
      return .failure(HelperFailure(.notFound, "No app with bundle id \(bundleId) is installed or running."))
    }
    let bundle = readable(url) ? Bundle(url: url) : nil
    let signature: AppSignature
    if let first = running.first, let code = CodeIdentity.guest(pid: first.processIdentifier) {
      signature = CodeIdentity.signature(of: code)
    } else if readable(url) {
      signature = CodeIdentity.signature(path: url.path)
    } else {
      signature = .unsigned   // not running, and not somewhere the helper reads without a prompt: unknown, so not trusted
    }
    return .success([
      "bundleId": bundle?.bundleIdentifier ?? running.first?.bundleIdentifier ?? bundleId,
      "name": running.first?.localizedName ?? displayName(bundle: bundle, url: url),
      "teamId": signature.teamId.map { $0 as Any } ?? NSNull(),
      "platform": signature.platform,
      "signed": signature.signed,
      "cdhash": signature.cdhash.map { $0 as Any } ?? NSNull(),
      "category": category(bundleURL: url).map { $0 as Any } ?? NSNull(),
      "installed": installed != nil,
      "running": !running.isEmpty,
      "pids": running.map { Int($0.processIdentifier) },
      "regular": regular(running: running, bundleURL: url).map { $0 as Any } ?? NSNull(),
    ])
  }

  /// Whether the app has a Dock presence, the only kind main lets Claude ask for (menu bar extras, agents and the system's prompt hosts
  /// do not): a running copy answers from its activation policy; otherwise its Info.plist, read only where no folder prompt guards it,
  /// answers from LSUIElement and LSBackgroundOnly; nil when neither can be read.
  static func regular(running: [NSRunningApplication], bundleURL: URL) -> Bool? {
    if !running.isEmpty { return running.contains { $0.activationPolicy == .regular } }
    guard readable(bundleURL), let info = NSDictionary(contentsOf: bundleURL.appendingPathComponent("Contents/Info.plist")) else { return nil }
    return !(plistFlag(info["LSUIElement"]) || plistFlag(info["LSBackgroundOnly"]))
  }

  /// A plist boolean as apps write it: <true/>, 1, or the string "1" / "YES" / "true".
  private static func plistFlag(_ value: Any?) -> Bool {
    if let n = value as? NSNumber { return n.boolValue }
    if let s = value as? String { return ["1", "yes", "true"].contains(s.lowercased()) }
    return false
  }

  /// `icon`: the app's Finder icon drawn at px × px, as PNG. Drawing an NSImage belongs on the main thread.
  @MainActor
  static func icon(bundleId: String, px: Int) -> Result<[String: Any], HelperFailure> {
    let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId)
      ?? NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first?.bundleURL
    guard let url else { return .failure(HelperFailure(.notFound, "No app with bundle id \(bundleId) is installed or running.")) }
    let image = readable(url) ? NSWorkspace.shared.icon(forFile: url.path) : NSWorkspace.shared.icon(for: .applicationBundle)
    guard let space = CGColorSpace(name: CGColorSpace.sRGB),
          let context = CGContext(data: nil, width: px, height: px, bitsPerComponent: 8, bytesPerRow: 0, space: space,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else {
      return .failure(HelperFailure(.internalError, "The icon could not be drawn."))
    }
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(cgContext: context, flipped: false)
    image.draw(in: NSRect(x: 0, y: 0, width: px, height: px), from: .zero, operation: .copy, fraction: 1)
    NSGraphicsContext.restoreGraphicsState()
    guard let drawn = context.makeImage(), let png = ImageEncoding.png(drawn) else {
      return .failure(HelperFailure(.internalError, "The icon could not be encoded."))
    }
    return .success(["png": png.base64EncodedString()])
  }

  /// LSApplicationCategoryType, e.g. public.app-category.finance (main warns about those, owner decision 2); nil when unknown.
  static func category(bundleURL: URL) -> String? {
    guard readable(bundleURL), let info = NSDictionary(contentsOf: bundleURL.appendingPathComponent("Contents/Info.plist")) else { return nil }
    return info["LSApplicationCategoryType"] as? String
  }

  /// Installed where no folder prompt guards it: /Applications, /System, /Library or ~/Applications on the startup disk.
  static func readable(_ bundleURL: URL) -> Bool {
    let roots = ["/Applications/", "/System/", "/Library/", (NSHomeDirectory() as NSString).appendingPathComponent("Applications") + "/"]
    let underRoot = { (path: String) in roots.contains { path.hasPrefix($0) } }
    // The path as written first, so nothing outside the standard places is even looked up; then where its links really lead.
    guard underRoot(bundleURL.standardizedFileURL.path) else { return false }
    return underRoot(bundleURL.standardizedFileURL.resolvingSymlinksInPath().path)
  }

  private static func displayName(bundle: Bundle?, url: URL) -> String {
    (bundle?.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String)
      ?? (bundle?.object(forInfoDictionaryKey: "CFBundleName") as? String)
      ?? url.deletingPathExtension().lastPathComponent
  }
}
