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
//
// Every app is reported with `enclosing`: the bundle ids of the app bundles around it, outermost first (an app inside a never-listed
// app's bundle is never-listed too: Passwords' menu bar extra, a password manager's login items; security review CC-SEC-1). An app
// around it is identified from the running apps, else from its Info.plist where that is read without a prompt; a nested app whose
// surrounding app cannot be identified is left out of `apps`, `resolveApp` answers `not_found` for it, and Windows and Capture never
// list or draw it (fail closed).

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
      // Inside an app the helper cannot identify (or with no bundle to place): not offered.
      guard let enclosing = identified(app.bundleURL.map(enclosing(bundleURL:)) ?? [nil]) else { return nil }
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
        "enclosing": enclosing,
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
    // The apps around the copy whose identity is reported (the running one when there is one), and every other running copy's.
    let around = ([running.first?.bundleURL ?? url] + running.dropFirst().compactMap(\.bundleURL)).flatMap(enclosing(bundleURL:))
    guard let enclosing = identified(around) else {
      return .failure(HelperFailure(.notFound, "\(bundleId) sits inside an app the helper can't identify."))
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
      "enclosing": enclosing,
    ])
  }

  /// The bundle ids of the app bundles around the bundle at `bundleURL`, outermost first ([] for an app of its own); nil for one the
  /// helper could not identify. Links are resolved only where resolving reads nothing a folder prompt guards.
  static func enclosing(bundleURL: URL) -> [String?] {
    let path = readable(bundleURL) ? bundleURL.resolvingSymlinksInPath().path : bundleURL.standardizedFileURL.path
    return Placement.enclosingAppPaths(inPath: path).map(bundleId(ofAppAt:))
  }

  /// `enclosing(bundleURL:)` of a running process; `[nil]` when it has no bundle to place (it cannot be told apart, so it is refused).
  static func enclosing(pid: pid_t) -> [String?] {
    guard let url = NSRunningApplication(processIdentifier: pid)?.bundleURL else { return [nil] }
    return enclosing(bundleURL: url)
  }

  /// The ids when every one is known; nil when any app around is unidentified.
  static func identified(_ ids: [String?]) -> [String]? {
    ids.contains { $0 == nil } ? nil : ids.compactMap { $0 }
  }

  /// The bundle id of the app bundle at `path`: from a running copy of it (LaunchServices; nothing is read), else from its Info.plist
  /// where that is read without a prompt; nil otherwise.
  static func bundleId(ofAppAt path: String) -> String? {
    let target = URL(fileURLWithPath: path).standardizedFileURL.path
    if let app = NSWorkspace.shared.runningApplications.first(where: { $0.bundleURL?.standardizedFileURL.path == target }),
       let id = app.bundleIdentifier, !id.isEmpty {
      return id
    }
    let url = URL(fileURLWithPath: target)
    guard readable(url), let info = NSDictionary(contentsOf: url.appendingPathComponent("Contents/Info.plist")),
          let id = info["CFBundleIdentifier"] as? String, !id.isEmpty else { return nil }
    return id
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
