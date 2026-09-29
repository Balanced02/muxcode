// What Launch Services says about an item Finder names, by its address alone (HelperCore FinderRules; docs/ARCHITECTURE.md §5.21, the
// review's finding 14): the type its extension gives and every type that type conforms to, and the app that opens that type by default.
// The file itself is never opened, listed or looked at — no path is read here, so no folder a privacy prompt guards is ever touched —
// only the extension, Launch Services' type registry, and the default app's bundle identifier as Apps.bundleId finds it: from a running
// copy (Launch Services; nothing read), else from its Info.plist only where no folder prompt guards it (/Applications, /System, /Library,
// ~/Applications). A default app kept anywhere else (Downloads, Desktop, Documents, iCloud, another volume) is not read at all — reading
// its bundle could raise "MuxCode Computer Helper would like to access files…" mid-click (the re-review of the review's fixes) — and the
// item is refused as unreadable (failing closed).

import AppKit
import Foundation
import HelperCore
import UniformTypeIdentifiers

enum Opening {
  static func describe(_ address: FinderAddress) -> FinderOpening? {
    // No extension: nothing to ask (a folder goes; a file with none is refused by FinderRules as it may be an executable).
    guard !address.ext.isEmpty else { return FinderOpening(types: [], opener: nil) }
    guard let type = UTType(filenameExtension: address.ext, conformingTo: address.directory ? .directory : .data)
      ?? UTType(filenameExtension: address.ext) else { return nil }
    let types = [type.identifier] + type.supertypes.map(\.identifier)
    guard let app = NSWorkspace.shared.urlForApplication(toOpen: type) else { return FinderOpening(types: types, opener: nil) }
    // Its bundle id without reading its bundle where a folder prompt guards it; unknown, it can't be ruled out (never-listed, a runner).
    guard let opener = Apps.bundleId(ofAppAt: app.path) else { return nil }
    return FinderOpening(types: types, opener: opener)
  }
}
