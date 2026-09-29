// What Launch Services says about an item Finder names, by its address alone (HelperCore FinderRules; docs/ARCHITECTURE.md §5.21, the
// review's finding 14): the type its extension gives and every type that type conforms to, and the app that opens that type by default.
// The file itself is never opened, listed or looked at — no path is read here, so no folder a privacy prompt guards is ever touched —
// only the extension, Launch Services' type registry and the default app's own bundle identifier.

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
    let opener = NSWorkspace.shared.urlForApplication(toOpen: type).flatMap { Bundle(url: $0)?.bundleIdentifier }
    return FinderOpening(types: types, opener: opener)
  }
}
