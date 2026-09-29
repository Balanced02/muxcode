// The target app's own menus (docs/ARCHITECTURE.md §5.21 "Menus"; the owner's decision of 2026-09-28: "Let's allow the menu clicks
// please"). Pure: which item a path of titles names in an app's menu bar, what a list of a menu shows, and what is never chosen or
// clicked — whatever the model asks. MuxCodeComputerHelper/Menu.swift reads the target's own AXMenuBar level by level and presses the
// item this resolves (AXPress, never a pointer event); Input.swift asks `pointRefusal` about a pointer click inside a menu the target
// has open (a context menu from a right click).
//
// Never, at any depth:
//   - the Apple menu: index 0 of the menu bar's children, whatever its title (Shut Down, Restart, Log Out, Lock Screen, Force Quit,
//     System Settings, the App Store, Recent Items), and any menu named "Apple";
//   - the Services submenu and what is in it (a service hands the selection to another app — Script Editor's "Get Result of
//     AppleScript" runs it), matched by AppKit's own "Services" in every language it ships (Services.loctable, and whatever the running
//     macOS adds: Menu.swift reads it again), and Finder's Quick Actions (services from Automator workflows and shortcuts, which are
//     script hosts), matched the same way (FinderKit's own string). Such items are left out of a list too;
//   - a service by its own name (ServiceNames: the services this Mac registered, the owner's workflows, Script Editor's and Terminal's;
//     the review's finding 13) anywhere in a context menu — AppKit puts a few inline at its end — and in a submenu of the app menu (the
//     menu bar's second: the Services submenu, whatever the app calls it), left out of a list too;
//   - an item named after a password manager (PageRules.namesPasswordManager: a browser's "Google Password Manager", an extension's
//     own submenu in a context menu — the review's finding 15), left out of a list too.
// Status items and menu extras are not in an app's AXMenuBar at all (they are its extras menu bar, which Menu.swift never reads), and a
// pointer click on the menu bar strip is refused by the hit test (Targeting: `menu_bar`).
//
// A title is a label, never a value: whitespace folded, at most 60 characters in what Claude reads. A separator (no title) is skipped.

import Foundation

/// One item of a menu (or of the menu bar) as the app shows it.
public struct MenuEntry: Equatable, Sendable {
  public let title: String
  public let enabled: Bool
  /// A check mark (or another mark) is shown beside it.
  public let checked: Bool
  /// It opens a submenu (a menu bar item always does).
  public let hasSubmenu: Bool

  public init(title: String, enabled: Bool = true, checked: Bool = false, hasSubmenu: Bool = false) {
    self.title = title
    self.enabled = enabled
    self.checked = checked
    self.hasSubmenu = hasSubmenu
  }
}

public enum MenuAction: String, Sendable {
  /// The items of the menu at a path ([] is the menu bar).
  case list
  /// Press the item at a path (a menu bar item, then an item, through any submenus).
  case choose
}

/// Why a path, or a point inside an open menu, is refused.
public enum MenuRefusal: Error, Equatable, Sendable {
  case appleMenu
  /// The Services submenu, an item in it, or Finder's Quick Actions: the title that is (or leads to) one.
  case services(String)
  /// No item of that name at this level: the titles there are.
  case notFound(String, available: [String])
  /// The item is greyed out now.
  case disabled(String, available: [String])
  /// A list of, or a step into, an item that opens no submenu.
  case noSubmenu(String, available: [String])
  /// A choice of an item that only opens a submenu: its items are.
  case isSubmenu(String, available: [String])
  /// The item under a point inside an open menu could not be read (failing closed).
  case unreadable
  /// An item named after a password manager (a browser's "Password Manager", an extension's own submenu: PageRules; the review's
  /// finding 15): the title.
  case passwordManager(String)

  public var failure: HelperFailure {
    switch self {
    case .appleMenu:
      return HelperFailure(.appleMenu, "The Apple menu is never used: it holds Shut Down, Restart, Log Out, Lock Screen, Force Quit and System Settings.")
    case .services(let title):
      return HelperFailure(.services, "“\(title)” is the Services menu or a service, which hands the selection to another app: never used.")
    case .notFound(let name, _):
      return HelperFailure(.notFound, "No menu item is called “\(name)” there.")
    case .disabled(let name, _):
      return HelperFailure(.disabled, "“\(name)” is disabled.")
    case .noSubmenu(let name, _):
      return HelperFailure(.notFound, "“\(name)” opens no submenu.")
    case .isSubmenu(let name, _):
      return HelperFailure(.notFound, "“\(name)” only opens a submenu: choose one of its items.")
    case .unreadable:
      return HelperFailure(.menuUnreadable, "The menu item under the point could not be read, so the helper won't click it.")
    case .passwordManager(let title):
      return HelperFailure(.passwordManager, "“\(title)” is a password manager's: never used.")
    }
  }

  /// `e.data`: which kind (`why`), the title refused (`name`) and the titles Claude may use instead (`items`, never a refused one).
  public var data: [String: Any]? {
    switch self {
    case .notFound(let name, let items): return ["why": "missing", "name": name, "items": items]
    case .disabled(let name, let items): return ["why": "disabled", "name": name, "items": items]
    case .noSubmenu(let name, let items): return ["why": "noSubmenu", "name": name, "items": items]
    case .isSubmenu(let name, let items): return ["why": "isSubmenu", "name": name, "items": items]
    case .passwordManager: return ["page": PageRefusal.manager.rawValue]
    case .appleMenu, .services, .unreadable: return nil
    }
  }
}

/// A walk that stopped: why, and the app's own titles of the path before the refused step ([]: at the menu bar).
public struct MenuStop: Error, Equatable, Sendable {
  public let refusal: MenuRefusal
  public let at: [String]

  public init(_ refusal: MenuRefusal, at: [String] = []) {
    self.refusal = refusal
    self.at = at
  }

  public var failure: HelperFailure { refusal.failure }
  /// `e.data`: the refusal's, and where (`at`, labels).
  public var data: [String: Any] {
    var out = refusal.data ?? [:]
    out["at"] = at.compactMap(MenuRules.label)
    return out
  }
}

/// One Accessibility read as a walk sees it (the review's finding 12): its value; nothing there (the element has no such attribute, or
/// it is empty); or a read that FAILED — a timeout, an app that can't answer now, an element gone —, which is never "nothing there".
public enum AXRead<Value> {
  case value(Value)
  case absent
  case failed

  /// AXError's raw values that mean nothing is there: kAXErrorNoValue (-25212) and kAXErrorAttributeUnsupported (-25205). Every other
  /// error — kAXErrorCannotComplete (a timeout), kAXErrorInvalidUIElement, kAXErrorFailure, kAXErrorAPIDisabled, … — is a failed read.
  public static var absentErrors: Set<Int32> { [-25212, -25205] }

  /// A read from an attribute read's AXError (its raw value; 0 is success) and what it returned, as `convert` reads it: a
  /// value `convert` can't read (another type) is a failed read, a success with no value is nothing there.
  public init<Raw>(error: Int32, _ value: Raw?, _ convert: (Raw) -> Value?) {
    if error == 0 {
      guard let value else { self = .absent; return }
      guard let converted = convert(value) else { self = .failed; return }
      self = .value(converted)
    } else {
      self = Self.absentErrors.contains(error) ? .absent : .failed
    }
  }
}

/// What the walk up from the element under a point inside an open menu found (MenuRules.readPoint).
public struct MenuPointRead: Equatable, Sendable {
  /// The titles from the item under the point up through the submenus holding it, and last the menu bar item it hangs from, if any.
  public var chain: [String] = []
  /// That menu bar item's place in the menu bar, when it could be read.
  public var menuBarIndex: Int?
  /// The walk reached a menu bar item.
  public var underMenuBar = false
  /// The walk reached a top it can name: a menu bar item, the application, or a context menu's root. false: it stopped short.
  public var reachedTop = false

  public init(chain: [String] = [], menuBarIndex: Int? = nil, underMenuBar: Bool = false, reachedTop: Bool = false) {
    self.chain = chain
    self.menuBarIndex = menuBarIndex
    self.underMenuBar = underMenuBar
    self.reachedTop = reachedTop
  }
}

/// What a walk found: the index into each level for each path element, the app's own titles for them, and (list) the items shown.
public struct MenuWalk: Equatable, Sendable {
  public let indices: [Int]
  public let titles: [String]
  public let items: [MenuEntry]
  /// A list whose menu has no items yet (an app that fills a menu only when it opens); nothing is opened to list it.
  public var empty: Bool { items.isEmpty }
}

public enum MenuRules {
  /// A path is at most this deep (a menu bar item, then submenus).
  public static let maxDepth = 8
  /// A title in a request is at most this long.
  public static let maxRequestTitle = 200
  /// A title in what Claude reads is at most this long (AXRules' label).
  public static let maxLabel = AXRules.maxLabel
  /// A list shows at most this many items.
  public static let maxItems = 100
  /// The whole menu method is given this long (the watchdog: a hung app can't wedge the helper; main waits 5 s).
  public static let watchdogSeconds = 3.0
  /// The pop-up menu layer (kCGPopUpMenuWindowLevel): a menu an app has open.
  public static let popUpMenuLayer = 101

  /// AppKit's own "Services" in every language it ships (AppKit.framework Services.loctable, key "Services", macOS 27.0: 44 locales,
  /// these 31 strings; TF 5.17). Menu.swift adds whatever the running macOS's copy holds besides.
  public static let servicesTitles: [String] = [
    "Services", "Dienste", "Dịch vụ", "Layanan", "Palvelut", "Perkhidmatan", "Serveis", "Servicii", "Servicios", "Servisler", "Servizi",
    "Serviços", "Služby", "Storitve", "Szolgáltatások", "Tjenester", "Tjänster", "Usluge", "Usługi", "Voorzieningen", "Υπηρεσίες",
    "Служби", "Службы", "שירותים", "خدمات", "सेवाएँ", "บริการ", "サービス", "服务", "服務", "서비스",
  ]
  /// Finder's "Quick Actions" in every language (FinderKit LocalizableMerged.loctable, key N270, macOS 27.0: 35 strings; TF 5.17):
  /// services made from Automator workflows and shortcuts.
  public static let quickActionsTitles: [String] = [
    "Quick Actions", "Acciones rápidas", "Accions ràpides", "Actions rapides", "Acțiuni rapide", "Azioni rapide", "Ações Rápidas",
    "Ações rápidas", "Brzi postupci", "Gyorsműveletek", "Hitra dejanja", "Hurtige kommandoer", "Hurtighandlinger", "Hızlı Eylemler",
    "Menú de acciones rápidas", "Pikatoiminnot", "Rychlé akce", "Rýchle akcie", "Schnellaktionen", "Snabbåtgärder", "Snelle taken",
    "Szybkie czynności", "Tindakan Cepat", "Tác vụ nhanh", "Γρήγορες ενέργειες", "Быстрые действия", "Швидкі дії", "פעולות מהירות",
    "الإجراءات السريعة", "त्वरित क्रिया मेन्यू", "การทำงานด่วน", "クイックアクション", "快速動作", "快速操作", "빠른 동작",
  ]
  /// The built-in refused titles, as keys (`key`).
  public static let refusedKeys: Set<String> = Set((servicesTitles + quickActionsTitles).map(key))

  /// The strings a loctable (a binary plist of {locale: {key: string}}) holds for `key`, in every locale: how Menu.swift reads AppKit's
  /// own "Services" at run time.
  public static func localizations(inLoctable table: [String: Any], key: String) -> Set<String> {
    var out: Set<String> = []
    for (_, strings) in table {
      guard let strings = strings as? [String: Any], let value = strings[key] as? String, !fold(value).isEmpty else { continue }
      out.insert(value)
    }
    return out
  }

  /// Whitespace and line breaks folded to single spaces, trimmed.
  public static func fold(_ s: String) -> String {
    s.split(whereSeparator: { $0.isWhitespace || $0.isNewline }).joined(separator: " ")
  }

  /// How titles are compared: folded, lowercased, "..." read as "…".
  public static func key(_ s: String) -> String {
    fold(s).replacingOccurrences(of: "...", with: "…").lowercased()
  }

  private static func withoutEllipsis(_ k: String) -> String {
    var k = k
    while k.hasSuffix("…") { k.removeLast() }
    return k.trimmingCharacters(in: .whitespaces)
  }

  /// What Claude reads for a title: folded, at most `maxLabel` characters (a longer one ends in "…"); nil for a separator.
  public static func label(_ title: String) -> String? {
    let folded = fold(title)
    if folded.isEmpty { return nil }
    return folded.count <= maxLabel ? folded : String(folded.prefix(maxLabel - 1)) + "…"
  }

  /// Whether a title is the Services submenu, a Quick Actions submenu, or one of their items' parents by name.
  public static func isRefused(_ title: String, refused: Set<String> = refusedKeys) -> Bool {
    refused.contains(key(title))
  }

  /// The items a level shows Claude, with their index: no separator, no refused item, no password manager's (PageRules), and never
  /// the menu bar's first (the Apple menu).
  public static func visible(_ level: [MenuEntry], menuBar: Bool, refused: Set<String> = refusedKeys,
                             services: ServiceNames = .none) -> [(index: Int, entry: MenuEntry)] {
    level.enumerated().compactMap { i, e in
      if menuBar && i == 0 { return nil }
      if label(e.title) == nil || isRefused(e.title, refused: refused) || PageRules.namesPasswordManager(e.title) { return nil }
      if services.matches(e.title) { return nil }
      return (i, e)
    }
  }

  private static func available(_ level: [MenuEntry], menuBar: Bool, refused: Set<String>, services: ServiceNames = .none) -> [String] {
    visible(level, menuBar: menuBar, refused: refused, services: services).prefix(maxItems).compactMap { label($0.entry.title) }
  }

  /// The app menu's place in the menu bar (after the Apple menu): AppKit puts the Services submenu in it, whatever the app calls it.
  public static let appMenuIndex = 1

  /// Where the services' own names are refused (ServiceNames; the review's finding 13): a level inside a submenu of the app menu —
  /// `indices` the path's places so far, the app menu's first.
  static func inAppMenuSubmenu(_ indices: [Int]) -> Bool {
    indices.count >= 2 && indices.first == appMenuIndex
  }

  /// Which item `name` names at this level: its index. The same title, "..." for "…" and any case; then without a trailing "…"; then,
  /// for a label that was cut to 60 characters, the one item it begins. The menu bar's first item (the Apple menu) is never named, nor
  /// is a refused one.
  public static func resolve(_ name: String, in level: [MenuEntry], menuBar: Bool, refused: Set<String> = refusedKeys,
                             services: ServiceNames = .none) -> Result<Int, MenuRefusal> {
    let want = key(name)
    if menuBar && want == "apple" { return .failure(.appleMenu) }
    if isRefused(name, refused: refused) || services.matches(name) { return .failure(.services(fold(name))) }
    if PageRules.namesPasswordManager(name) { return .failure(.passwordManager(fold(name))) }
    let titled = level.enumerated().filter { label($0.element.title) != nil }
    let exact = titled.first { key($0.element.title) == want }
    let loose = exact ?? titled.first { withoutEllipsis(key($0.element.title)) == withoutEllipsis(want) && !withoutEllipsis(want).isEmpty }
    var found = loose
    if found == nil, fold(name).count == maxLabel, want.hasSuffix("…") {
      let prefix = withoutEllipsis(want)
      let matches = titled.filter { key($0.element.title).hasPrefix(prefix) }
      if matches.count == 1 { found = matches[0] }
    }
    guard let (index, entry) = found else {
      return .failure(.notFound(fold(name), available: available(level, menuBar: menuBar, refused: refused, services: services)))
    }
    if menuBar && index == 0 { return .failure(.appleMenu) }
    if isRefused(entry.title, refused: refused) || services.matches(entry.title) { return .failure(.services(fold(entry.title))) }
    if PageRules.namesPasswordManager(entry.title) { return .failure(.passwordManager(fold(entry.title))) }
    return .success(index)
  }

  /// Walks `path` through the menus `level` reads — `level([])` is the menu bar, `level(indices)` the submenu of the item those indices
  /// reach — checking each step: the Apple menu and refused titles never; a step into an item that opens no submenu is refused; a choice
  /// must be enabled at every step and end on an item that opens no submenu. `list` of [] lists the menu bar (without the Apple menu).
  public static func walk(path: [String], action: MenuAction, refused: Set<String> = refusedKeys, services: ServiceNames = .none,
                          level: ([Int]) -> Result<[MenuEntry], MenuRefusal>) -> Result<MenuWalk, MenuStop> {
    var indices: [Int] = []
    var titles: [String] = []
    var entries: [MenuEntry]
    switch level([]) {
    case .failure(let refusal): return .failure(MenuStop(refusal))
    case .success(let bar): entries = bar
    }
    for (depth, name) in path.enumerated() {
      let menuBar = depth == 0
      let last = depth == path.count - 1
      let stop = { (refusal: MenuRefusal) in Result<MenuWalk, MenuStop>.failure(MenuStop(refusal, at: titles)) }
      // Inside a submenu of the app menu, the services' own names too (the Services submenu, whatever the app calls it).
      let here = inAppMenuSubmenu(indices) ? services : .none
      let index: Int
      switch resolve(name, in: entries, menuBar: menuBar, refused: refused, services: here) {
      case .failure(let refusal): return stop(refusal)
      case .success(let i): index = i
      }
      let entry = entries[index]
      let title = fold(entry.title)
      let others = available(entries, menuBar: menuBar, refused: refused, services: here)
      if action == .choose && !entry.enabled { return stop(.disabled(title, available: others)) }
      let descends = action == .list || !last
      if descends && !entry.hasSubmenu && !menuBar { return stop(.noSubmenu(title, available: others)) }
      if action == .choose && last && (entry.hasSubmenu || menuBar) {
        switch level(indices + [index]) {
        case .failure(let refusal): return stop(refusal)
        case .success(let items):
          let inside = inAppMenuSubmenu(indices + [index]) ? services : .none
          return stop(.isSubmenu(title, available: available(items, menuBar: false, refused: refused, services: inside)))
        }
      }
      indices.append(index)
      titles.append(title)
      if action == .choose && last { break }
      switch level(indices) {
      case .failure(let refusal): return .failure(MenuStop(refusal, at: Array(titles.dropLast())))
      case .success(let next): entries = next
      }
    }
    if action == .choose { return .success(MenuWalk(indices: indices, titles: titles, items: [])) }
    let shown = visible(entries, menuBar: path.isEmpty, refused: refused, services: inAppMenuSubmenu(indices) ? services : .none)
      .prefix(maxItems).map(\.entry)
    return .success(MenuWalk(indices: indices, titles: titles, items: Array(shown)))
  }

  /// A pointer click inside a menu the target has open: `chain` is the titles from the item under the point up through the submenus
  /// that hold it (empty when nothing readable is there) — and, last, the menu bar item it hangs from when `underMenuBar` (the walk up
  /// reached one) —, `menuBarIndex` that item's index in the menu bar, when it could be read, and `reachedTop` whether the walk up got
  /// to the top it can name (`readPoint`). Refused: the Apple menu (by its place, and by its name), a walk that stopped short of the top
  /// (a read that failed on the way: the item could be in the Apple menu or in Services, above where it stopped — failing closed, the
  /// review's finding 12), a menu bar menu whose place could not be read (it could be the Apple menu: failing closed), anything in
  /// Services or Quick Actions, and an item that could not be read (failing closed).
  public static func pointRefusal(chain: [String], menuBarIndex: Int?, underMenuBar: Bool, reachedTop: Bool,
                                  refused: Set<String> = refusedKeys, services: ServiceNames = .none) -> MenuRefusal? {
    if menuBarIndex == 0 { return .appleMenu }
    if underMenuBar, let top = chain.last, key(top) == "apple" { return .appleMenu }
    if !reachedTop { return .unreadable }
    if underMenuBar && menuBarIndex == nil { return .unreadable }
    guard let item = chain.first, label(item) != nil else { return .unreadable }
    if let title = chain.first(where: { isRefused($0, refused: refused) }) { return .services(fold(title)) }
    // A service by its own name (the review's finding 13): anywhere in a context menu (AppKit puts a few inline at its end), and in a
    // submenu of the app menu (the Services submenu, whatever the app calls it) — never the menu bar item's own title.
    let inServicesPlace = !underMenuBar || (menuBarIndex == appMenuIndex && chain.count >= 3)
    if inServicesPlace, let title = chain.dropLast(underMenuBar ? 1 : 0).first(where: services.matches) { return .services(fold(title)) }
    if let title = chain.first(where: PageRules.namesPasswordManager) { return .passwordManager(fold(title)) }
    return nil
  }

  /// `pointRefusal` over what `readPoint` found.
  public static func pointRefusal(_ read: MenuPointRead, refused: Set<String> = refusedKeys, services: ServiceNames = .none) -> MenuRefusal? {
    pointRefusal(chain: read.chain, menuBarIndex: read.menuBarIndex, underMenuBar: read.underMenuBar, reachedTop: read.reachedTop,
                 refused: refused, services: services)
  }

  /// The Accessibility roles the walk up from a menu item knows (kAXMenuItemRole and its kin).
  public static let menuItemRole = "AXMenuItem"
  public static let menuBarItemRole = "AXMenuBarItem"
  public static let menuBarRole = "AXMenuBar"
  public static let menuRole = "AXMenu"
  public static let applicationRole = "AXApplication"

  /// The walk up from the element under a point inside an open menu (AX.menuItemRefusal hands it the live reads; MenuRulesTests a
  /// tree): each element's role, then — for a menu item or a menu bar item — its title, then its parent, at most `maxSteps` elements.
  /// It REACHES THE TOP only at a menu bar item (the menu bar menu the item hangs from: its place in the menu bar is read, and decides),
  /// at the application element, or at a menu whose parent reads as nothing there (a context menu's own root). Anything else ends it
  /// short of the top — a role, a title or a parent whose read failed (a timeout, an app that can't answer now, an element gone: never
  /// "nothing there"), an element other than a menu with nothing above it, the menu bar reached without its item, or the steps run
  /// out —, and `pointRefusal` refuses it (the review's finding 12: a walk cut short read like a context menu's item, so an item of an
  /// Apple menu or a Services submenu the owner had open passed when one read failed partway up).
  public static func readPoint<Element>(from start: Element, maxSteps: Int, role: (Element) -> AXRead<String>,
                                        title: (Element) -> AXRead<String>, parent: (Element) -> AXRead<Element>,
                                        placeInMenuBar: (Element) -> Int?) -> MenuPointRead {
    var read = MenuPointRead()
    var here = start
    for _ in 0..<maxSteps {
      guard case .value(let role) = role(here) else { return read }
      if role == menuItemRole || role == menuBarItemRole {
        switch title(here) {
        case .value(let t): read.chain.append(t)
        case .absent: read.chain.append("")
        case .failed: return read
        }
      }
      if role == menuBarItemRole {
        // A menu bar menu: its place decides (the first is the Apple menu); a place that can't be read is refused (pointRefusal).
        read.underMenuBar = true
        read.menuBarIndex = placeInMenuBar(here)
        read.reachedTop = true
        return read
      }
      if role == applicationRole {
        read.reachedTop = true
        return read
      }
      if role == menuBarRole { return read }   // the menu bar without the item the menu hangs from: its place is unknown
      switch parent(here) {
      case .value(let up):
        here = up
      case .absent:
        read.reachedTop = role == menuRole   // a context menu's root; any other element with nothing above it is not a top
        return read
      case .failed:
        return read
      }
    }
    return read
  }

  /// `menuList`'s answer: {path, items: [{title, enabled, hasSubmenu, checked}]}.
  public static func listJSON(_ walk: MenuWalk) -> [String: Any] {
    [
      "path": walk.titles.compactMap(label),
      "items": walk.items.compactMap { e -> [String: Any]? in
        guard let title = label(e.title) else { return nil }
        return ["title": title, "enabled": e.enabled, "hasSubmenu": e.hasSubmenu, "checked": e.checked]
      },
    ]
  }
}
