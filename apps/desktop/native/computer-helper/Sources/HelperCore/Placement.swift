// Where the helper runs from (docs/ARCHITECTURE.md §5.21, TF 5.17).
//
// Measured on macOS 27.0, 2026-09-27: a helper app at MuxCode.app/Contents/Helpers/MuxCode Computer Helper.app, launched with
// `open -g -j` (its parent launchd, its own responsible process), asked for Screen Recording and macOS showed the prompt as
// "MuxCode": TCC attributes an app NESTED inside another app's bundle to the OUTER app. A standalone copy in ~/Applications, launched the
// same way, was attributed to itself. So a helper inside another app's bundle refuses all work but hello and quit, whatever its build:
// its permissions would be asked for — and granted — in another app's name. MuxCode installs the release helper in ~/Applications; the
// dev helper runs from native/computer-helper/dist/dev, a plain folder.

import Foundation

public enum Placement {
  /// The outermost app bundle (a folder whose name ends in `.app`, any case) that CONTAINS the bundle at `bundlePath`, or nil when the
  /// bundle is not inside another app. The bundle's own folder is not counted. Symbolic links are resolved first, so a link cannot make
  /// a nested helper look standalone.
  public static func enclosingApp(ofBundleAt bundlePath: String) -> String? {
    enclosingAppPaths(inPath: URL(fileURLWithPath: bundlePath).resolvingSymlinksInPath().path).first
  }

  /// Every app bundle that contains the bundle at `bundlePath`, outermost first — `/A.app/Contents/Library/LoginItems/B.app` gives
  /// `["/A.app"]` — from the path alone: nothing is read, no link resolved (the caller resolves links where reading cannot raise a
  /// folder prompt). The bundle's own folder is not counted. Other apps' bundles use it: an app inside a never-listed app's bundle is
  /// never-listed too (Policy.enclosingReason; security review CC-SEC-1).
  public static func enclosingAppPaths(inPath bundlePath: String) -> [String] {
    var components = URL(fileURLWithPath: bundlePath).standardizedFileURL.pathComponents
    guard components.count > 1 else { return [] }
    components.removeLast()   // the bundle itself
    var path = ""
    var found: [String] = []
    for component in components {
      path = path.isEmpty ? component : (path as NSString).appendingPathComponent(component)
      if component.lowercased().hasSuffix(".app") && component.count > 4 { found.append(path) }
    }
    return found
  }

  /// true when the helper may work from here: it is not inside another app's bundle.
  public static func isStandalone(bundlePath: String) -> Bool {
    enclosingApp(ofBundleAt: bundlePath) == nil
  }
}

public let nestedMessage =
  "The helper is inside another app's bundle, so macOS would name that app in its permission prompts. MuxCode installs it in ~/Applications: set up computer control again."
