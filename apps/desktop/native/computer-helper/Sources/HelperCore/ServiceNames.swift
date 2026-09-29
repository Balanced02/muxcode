// The services this Mac has registered, by the names its menus show (docs/ARCHITECTURE.md §5.21 "Menus"; the review's finding 13).
// MenuRules refuses the Services submenu by its title, and that alone let three things through: a service AppKit puts INLINE at the end
// of a context menu when few apply ("New Terminal at Folder", "Search With Google", a script's "Get Result of AppleScript"), a Services
// submenu an app titles in its own language (not AppKit's), and — in either — whatever the owner's own workflows are called. So the
// helper also knows the services by name: those the system's services cache lists (pbs's ~/Library/Caches/com.apple.nsservicescache.plist,
// "ServicesCache": each provider's NSServices and their names in the owner's languages, read with no other app's bundle opened), the
// workflows in ~/Library/Services and /Library/Services (their NSServices), and a few built in (Script Editor's and Terminal's, which
// run a script or open a shell) — and refuses an item by one of those names in a context menu, and in a submenu of the app menu (where
// AppKit puts Services, whatever the app calls it), in the menu tool's lists and paths too.
//
// A name as the Services menu shows it: the NSMenuItem default, or its localization, and the part after its last "/" (the submenu path
// the Services menu flattens). An app's service whose name is ONE word ("Open", "Reveal", "Summarize") is not refused by it — too common
// to tell apart from an app's own item —, a workflow's is (a workflow is a script host). A name with a placeholder ("Search With
// %WebSearchProvider@") matches any title with its words around it. Pure: Menu.swift reads the files (Menus.services).

import Foundation

public struct ServiceNames: Equatable, Sendable {
  /// Compared as MenuRules.key compares titles.
  public private(set) var exact: Set<String> = []
  /// A name with a placeholder: the keys of what comes before and after it.
  public private(set) var patterns: [Pattern] = []

  public struct Pattern: Equatable, Sendable {
    public let prefix: String
    public let suffix: String
  }

  public init() {}

  /// No names at all (a menu the rule does not apply to).
  public static let none = ServiceNames()

  /// Services that run a script or open a shell, refused whatever the cache says (a Mac whose cache can't be read): Script Editor's and
  /// Terminal's, by their English names.
  public static let builtInNames: [String] = [
    "Get Result of AppleScript", "Run as AppleScript", "Make New AppleScript", "New Terminal at Folder", "New Terminal Tab at Folder",
    "Open man Page in Terminal", "Search man Page Index in Terminal",
  ]

  public static var builtIn: ServiceNames {
    var names = ServiceNames()
    for name in builtInNames { names.add(name, workflow: true) }
    return names
  }

  public var isEmpty: Bool { exact.isEmpty && patterns.isEmpty }

  /// A placeholder in a service's name: `%`, letters or digits, then `@` ("%WebSearchProvider@").
  static func placeholder(in name: String) -> Range<String.Index>? {
    var from = name.startIndex
    while let percent = name[from...].firstIndex(of: "%") {
      var i = name.index(after: percent)
      while i < name.endIndex, name[i].isLetter || name[i].isNumber || name[i] == "_" { i = name.index(after: i) }
      if i < name.endIndex, name[i] == "@" { return percent..<name.index(after: i) }
      from = name.index(after: percent)
    }
    return nil
  }

  /// Adds one name as a menu shows it (and the part after its last "/"): `workflow` for a workflow's (one word is enough then).
  public mutating func add(_ shown: String, workflow: Bool) {
    let full = MenuRules.fold(shown)
    guard !full.isEmpty, full != "*" else { return }
    var candidates = [full]
    if let slash = full.lastIndex(of: "/") {
      let last = MenuRules.fold(String(full[full.index(after: slash)...]))
      if !last.isEmpty { candidates.append(last) }
    }
    for (i, name) in candidates.enumerated() {
      if let range = Self.placeholder(in: name) {
        let prefix = MenuRules.key(String(name[..<range.lowerBound]))
        let suffix = MenuRules.key(String(name[range.upperBound...]))
        let pattern = Pattern(prefix: prefix, suffix: suffix)
        if !(prefix.isEmpty && suffix.isEmpty) && !patterns.contains(pattern) { patterns.append(pattern) }
        continue
      }
      let words = name.split(whereSeparator: { $0.isWhitespace }).count
      // The whole name with its submenu path is never an app's own item; its last part alone must say enough.
      if workflow || words >= 2 || (i == 0 && candidates.count > 1) { exact.insert(MenuRules.key(name)) }
    }
  }

  public mutating func formUnion(_ other: ServiceNames) {
    exact.formUnion(other.exact)
    for p in other.patterns where !patterns.contains(p) { patterns.append(p) }
  }

  /// Whether a menu item's title is one of these services' names.
  public func matches(_ title: String) -> Bool {
    let k = MenuRules.key(title)
    if k.isEmpty { return false }
    if exact.contains(k) { return true }
    return patterns.contains { k.count > $0.prefix.count + $0.suffix.count && k.hasPrefix($0.prefix) && k.hasSuffix($0.suffix) }
  }

  /// The names an Info.plist's NSServices gives (a workflow's own, read from ~/Library/Services or /Library/Services).
  public static func fromInfo(_ info: [String: Any], workflow: Bool) -> ServiceNames {
    var names = ServiceNames()
    for service in info["NSServices"] as? [[String: Any]] ?? [] {
      if let name = (service["NSMenuItem"] as? [String: Any])?["default"] as? String { names.add(name, workflow: workflow) }
    }
    return names
  }

  /// The names the system's services cache holds (its "ServicesCache": for each provider's path, its `service_dicts` — NSServices
  /// entries — and `loc_to_menu_strings`, {language: {default name: shown name}}). A provider whose path is a workflow's counts as one.
  public static func fromCache(_ cache: [String: Any]) -> ServiceNames {
    var names = ServiceNames()
    for (path, value) in cache["ServicesCache"] as? [String: Any] ?? [:] {
      guard let entry = value as? [String: Any] else { continue }
      let workflow = path.hasSuffix(".workflow") || path.hasSuffix(".workflow/")
      for service in entry["service_dicts"] as? [[String: Any]] ?? [] {
        if let name = (service["NSMenuItem"] as? [String: Any])?["default"] as? String { names.add(name, workflow: workflow) }
      }
      for (_, strings) in entry["loc_to_menu_strings"] as? [String: Any] ?? [:] {
        for (_, shown) in strings as? [String: Any] ?? [:] {
          if let shown = shown as? String { names.add(shown, workflow: workflow) }
        }
      }
    }
    return names
  }
}
