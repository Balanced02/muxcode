// The target app's own menus (docs/ARCHITECTURE.md §5.21 "Menus"; the owner's decision of 2026-09-28): the methods against wire.ts,
// their parameters and gate, the path rules on fixture menu trees (the Apple menu by place and by name, Services and Quick Actions in
// every language AppKit and Finder ship, missing and disabled items, separators, submenus, labels), a pointer click inside an open
// menu, the menu bar strip in the hit test, and the app a menu method names. Pure: nothing here reads another app or presses anything.
import AppKit
import CoreGraphics
import XCTest
@testable import HelperCore

/// A fixture menu: an item and, for a menu bar item or a submenu, its items.
struct Node {
  let entry: MenuEntry
  let items: [Node]

  init(_ title: String, enabled: Bool = true, checked: Bool = false, _ items: [Node]? = nil) {
    entry = MenuEntry(title: title, enabled: enabled, checked: checked, hasSubmenu: items != nil)
    self.items = items ?? []
  }
}

final class MenuRulesTests: XCTestCase {
  let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

  func source(_ relative: String) throws -> String {
    try String(contentsOf: repo.appendingPathComponent(relative), encoding: .utf8)
  }

  /// Preview's menu bar, as AX would list it: the Apple menu first, the app menu with Services, File with a separator, a disabled item,
  /// a disabled submenu, an empty one and Quick Actions, Edit with a German "Dienste" submenu.
  let preview: [Node] = [
    Node("Apple", [Node("About This Mac"), Node("System Settings…"), Node("Force Quit…"), Node("Shut Down…")]),
    Node("Preview", [
      Node("About Preview"), Node(""), Node("Settings…"), Node(""),
      Node("Services", [Node("Get Result of AppleScript"), Node("New Terminal at Folder")]), Node(""),
      Node("Hide Preview"), Node("Quit Preview"),
    ]),
    Node("File", [
      Node("Open…"), Node("Open Recent", enabled: false, [Node("Report.pdf")]), Node(""), Node("Export as PDF…"),
      Node("Print…", enabled: false), Node("Quick Actions", [Node("Create PDF")]), Node("Recent Places", []),
      Node("Share", [Node("Mail"), Node("Messages")]),
    ]),
    Node("Edit", [Node("Copy"), Node("Paste"), Node("Dienste", [Node("Neue Notiz")])]),
    Node("View", [Node("Show Sidebar", checked: true), Node("Hide Toolbar")]),
    Node("Window", []),
    Node("Help", [Node("Preview Help")]),
  ]

  func level(_ tree: [Node]) -> ([Int]) -> Result<[MenuEntry], MenuRefusal> {
    { indices in
      var nodes = tree
      for i in indices {
        guard nodes.indices.contains(i) else { return .success([]) }
        nodes = nodes[i].items
      }
      return .success(nodes.map(\.entry))
    }
  }

  func walk(_ path: [String], _ action: MenuAction, _ tree: [Node]? = nil, refused: Set<String> = MenuRules.refusedKeys) -> Result<MenuWalk, MenuStop> {
    MenuRules.walk(path: path, action: action, refused: refused, level: level(tree ?? preview))
  }

  func refusal(_ r: Result<MenuWalk, MenuStop>) -> MenuRefusal? {
    if case .failure(let f) = r { return f.refusal }
    return nil
  }

  func titles(_ r: Result<MenuWalk, MenuStop>) -> [String] {
    (try? r.get().items.map(\.title)) ?? ["<refused>"]
  }

  // MARK: the contract

  func testMenuFeaturesMatchWireTs() throws {
    let wire = try source("apps/desktop/src/main/computer/wire.ts")
    let from = try XCTUnwrap(wire.range(of: "export const MENU_FEATURES: readonly HelperMethod[] = ["))
    let to = try XCTUnwrap(wire.range(of: "];", range: from.upperBound..<wire.endIndex))
    XCTAssertEqual(menuFeatures, wire[from.upperBound..<to.lowerBound].matches(of: /'([A-Za-z]+)'/).map { String($0.output.1) })
    XCTAssertEqual(phaseCFeatures.suffix(2), ["menuList", "menuChoose"])
    for method in menuFeatures {
      XCTAssertTrue(accessibilityMethods.contains(method), method)   // no_accessibility first, before anything is read
      XCTAssertTrue(grantMethods.contains(method), method)           // never for a flagged peer
    }
    XCTAssertTrue(inputMethods.contains("menuChoose"))    // a release helper presses nothing for a MuxCode with open fuses
    XCTAssertFalse(inputMethods.contains("menuList"))     // reading is not acting
    for code in ["apple_menu", "services", "disabled", "menu_bar", "menu_unreadable"] { XCTAssertNotNil(HelperErrorCode(rawValue: code), code) }
  }

  /// The refused titles are the same in main (its belt, @shared/computer) and here (the helper's braces).
  func testTheRefusedTitlesAreTheSameInMain() throws {
    let shared = try source("packages/shared/src/computer.ts")
    func list(_ name: String) throws -> [String] {
      let from = try XCTUnwrap(shared.range(of: "export const \(name): readonly string[] = ["), name)
      let to = try XCTUnwrap(shared.range(of: "];", range: from.upperBound..<shared.endIndex))
      return shared[from.upperBound..<to.lowerBound].matches(of: /'([^']+)'/).map { String($0.output.1) }
    }
    XCTAssertEqual(try list("MENU_SERVICES_TITLES"), MenuRules.servicesTitles)
    XCTAssertEqual(try list("MENU_QUICK_ACTIONS_TITLES"), MenuRules.quickActionsTitles)
    XCTAssertEqual(MenuRules.servicesTitles.count, 31)
    XCTAssertEqual(MenuRules.quickActionsTitles.count, 35)
  }

  /// AppKit's own "Services" on this Mac (read-only: a system framework's resource). Menu.swift unions whatever the running macOS holds;
  /// this pins that the built-in list is today's whole list (a newer macOS that adds one fails here: add it to both lists).
  func testAppKitsOwnServicesStringsAreAllBuiltIn() throws {
    let url = try XCTUnwrap(Bundle(for: NSApplication.self).url(forResource: "Services", withExtension: "loctable"))
    let table = try XCTUnwrap(try PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil) as? [String: Any])
    let found = MenuRules.localizations(inLoctable: table, key: "Services")
    XCTAssertTrue(found.contains("Services"))
    XCTAssertTrue(found.contains("Dienste"))
    XCTAssertGreaterThanOrEqual(found.count, 30)
    XCTAssertEqual(found.subtracting(MenuRules.servicesTitles), [], "AppKit ships a Services title MenuRules doesn't know")
  }

  func testLocalizationsReadEveryLocaleOfOneKey() {
    let table: [String: Any] = [
      "en": ["Services": "Services", "Other": "x"], "de": ["Services": "Dienste"], "ja": ["Services": "サービス"],
      "xx": ["Other": "y"], "broken": "not a table", "blank": ["Services": "  "],
    ]
    XCTAssertEqual(MenuRules.localizations(inLoctable: table, key: "Services"), ["Services", "Dienste", "サービス"])
  }

  // MARK: parameters

  let expect: [String: Any] = ["pid": 4102, "bundleId": "com.apple.Preview"]

  func testMenuParams() throws {
    XCTAssertEqual(try MenuParams.parse(["path": [], "expect": expect], action: .list).get().path, [])
    let choose = try MenuParams.parse(["path": ["File", "Export as PDF…"], "expect": expect, "extra": 1], action: .choose).get()
    XCTAssertEqual(choose.path, ["File", "Export as PDF…"])
    XCTAssertEqual(choose.action, .choose)
    XCTAssertEqual(choose.expect, ExpectedTarget(pid: 4102, bundleId: "com.apple.Preview"))
    let deepest = Array(repeating: "A", count: MenuRules.maxDepth)
    XCTAssertNoThrow(try MenuParams.parse(["path": deepest, "expect": expect], action: .choose).get())
    for (bad, action): ([String: Any], MenuAction) in [
      (["path": ["File"], "expect": expect], .choose),                           // a menu is not an item
      (["path": [], "expect": expect], .choose),
      (["path": deepest + ["A"], "expect": expect], .list),                      // too deep
      (["path": ["File", 3], "expect": expect], .choose),
      (["path": ["File", "  "], "expect": expect], .choose),                     // a blank title
      (["path": ["File", String(repeating: "x", count: 201)], "expect": expect], .choose),
      (["path": "File", "expect": expect], .list),
      (["expect": expect], .list),
      (["path": ["File"]], .list),                                               // no expect
      (["path": ["File"], "expect": ["pid": 0, "bundleId": "a.b"]], .list),
    ] {
      if case .failure(let f) = MenuParams.parse(bad, action: action) { XCTAssertEqual(f.code, .badRequest, "\(bad)") } else { XCTFail("\(bad)") }
    }
  }

  /// menuList reads, menuChoose acts: without Accessibility both are refused first; a release helper refuses to press (not to read) for
  /// a MuxCode whose fuses aren't closed; a flagged peer gets neither.
  func testTheGate() {
    let features = helperFeatures(build: .release)
    for method in menuFeatures {
      XCTAssertEqual(gate(method: method, helloDone: true, responsibleSelf: true, features: features, build: .release, accessibility: false,
                          peerFuses: .closed)?.0, .noAccessibility, method)
      XCTAssertEqual(gate(method: method, helloDone: true, responsibleSelf: true, execScreen: "environment NODE_OPTIONS", features: features,
                          accessibility: true)?.0, .notAuthorized, method)
      XCTAssertEqual(gate(method: method, helloDone: true, responsibleSelf: true, features: phaseBFeatures + clickFeatures, accessibility: true)?.0,
                     .unknownMethod, method)   // a helper from before menus
    }
    XCTAssertEqual(gate(method: "menuChoose", helloDone: true, responsibleSelf: true, features: features, build: .release, accessibility: true,
                        peerFuses: .open)?.1, fusesNotClosedMessage)
    XCTAssertNil(gate(method: "menuList", helloDone: true, responsibleSelf: true, features: features, build: .release, accessibility: true,
                      peerFuses: .open))
    XCTAssertNil(gate(method: "menuChoose", helloDone: true, responsibleSelf: true, features: features, build: .release, accessibility: true,
                      peerFuses: .closed))
  }

  // MARK: lists

  func testTheMenuBarListsWithoutTheAppleMenu() throws {
    XCTAssertEqual(titles(walk([], .list)), ["Preview", "File", "Edit", "View", "Window", "Help"])
    // Whatever the first item is called.
    var pomme = preview
    pomme[0] = Node("Pomme", pomme[0].items)
    XCTAssertEqual(titles(walk([], .list, pomme)), ["Preview", "File", "Edit", "View", "Window", "Help"])
  }

  func testAListLeavesOutSeparatorsServicesAndQuickActions() throws {
    XCTAssertEqual(titles(walk(["Preview"], .list)), ["About Preview", "Settings…", "Hide Preview", "Quit Preview"])
    let file = try walk(["File"], .list).get()
    XCTAssertEqual(file.items.map(\.title), ["Open…", "Open Recent", "Export as PDF…", "Print…", "Recent Places", "Share"])
    XCTAssertEqual(file.titles, ["File"])
    XCTAssertEqual(file.items.map(\.enabled), [true, false, true, false, true, true])
    XCTAssertEqual(file.items.map(\.hasSubmenu), [false, true, false, false, true, true])
    XCTAssertEqual(titles(walk(["Edit"], .list)), ["Copy", "Paste"])
    XCTAssertEqual(try walk(["View"], .list).get().items.map(\.checked), [true, false])
    // A menu the app fills only when it opens lists empty (a list opens nothing).
    XCTAssertTrue(try walk(["File", "Recent Places"], .list).get().empty)
    XCTAssertEqual(titles(walk(["File", "Share"], .list)), ["Mail", "Messages"])
    // A disabled submenu can be listed (reading is harmless), not chosen from.
    XCTAssertEqual(titles(walk(["File", "Open Recent"], .list)), ["Report.pdf"])
  }

  func testAListShowsLabelsAndAtMostAHundredItems() throws {
    let long = String(repeating: "Harbor quarterly report ", count: 5)
    let many = (1...130).map { Node("Item \($0)") }
    let tree = [Node("Apple", []), Node("Lists", [Node(long)] + many)]
    let listed = try walk(["Lists"], .list, tree).get()
    XCTAssertEqual(listed.items.count, MenuRules.maxItems)
    let json = MenuRules.listJSON(listed)
    let first = try XCTUnwrap((json["items"] as? [[String: Any]])?.first)
    XCTAssertEqual((first["title"] as? String)?.count, 60)
    XCTAssertEqual((first["title"] as? String)?.last, "…")
    XCTAssertEqual(first["enabled"] as? Bool, true)
    XCTAssertEqual(first["hasSubmenu"] as? Bool, false)
    XCTAssertEqual(first["checked"] as? Bool, false)
    XCTAssertEqual(json["path"] as? [String], ["Lists"])
    // The cut label chooses the one item it begins.
    XCTAssertEqual(try walk(["Lists", first["title"] as! String], .choose, tree).get().indices, [1, 0])
  }

  // MARK: choosing

  func testAChoiceResolvesThePathOnTheAppsOwnTitles() throws {
    let chosen = try walk(["File", "Export as PDF…"], .choose).get()
    XCTAssertEqual(chosen.indices, [2, 3])
    XCTAssertEqual(chosen.titles, ["File", "Export as PDF…"])
    XCTAssertTrue(chosen.items.isEmpty)
    // Any case, "..." for "…", with or without the ellipsis, spaces folded.
    for path in [["file", "export as pdf..."], ["FILE", "Export as PDF"], [" File ", "Export  as PDF…"]] {
      XCTAssertEqual(try walk(path, .choose).get().titles, ["File", "Export as PDF…"], "\(path)")
    }
    XCTAssertEqual(try walk(["File", "Share", "Mail"], .choose).get().indices, [2, 7, 0])
  }

  func testTheAppleMenuIsNeverChosenOrListedByPlaceOrByName() {
    XCTAssertEqual(refusal(walk(["Apple", "Shut Down…"], .choose)), .appleMenu)
    XCTAssertEqual(refusal(walk(["apple", "About This Mac"], .choose)), .appleMenu)
    XCTAssertEqual(refusal(walk(["Apple"], .list)), .appleMenu)
    // By its place: the first menu, whatever it is called.
    var pomme = preview
    pomme[0] = Node("Pomme", pomme[0].items)
    XCTAssertEqual(refusal(walk(["Pomme", "Force Quit…"], .choose, pomme)), .appleMenu)
    XCTAssertEqual(refusal(walk(["Pomme"], .list, pomme)), .appleMenu)
    // By its name, wherever an app put a menu called that — here the first menu is called otherwise, so only the name refuses it.
    var odd = pomme
    odd[6] = Node("Apple", [Node("Harmless")])
    XCTAssertEqual(refusal(walk(["Apple", "Harmless"], .choose, odd)), .appleMenu)
    XCTAssertEqual(refusal(walk(["apple"], .list, odd)), .appleMenu)
    XCTAssertEqual(MenuRefusal.appleMenu.failure.code, .appleMenu)
  }

  func testServicesAndQuickActionsAreNeverChosenOrListed() {
    XCTAssertEqual(refusal(walk(["Preview", "Services", "Get Result of AppleScript"], .choose)), .services("Services"))
    XCTAssertEqual(refusal(walk(["Preview", "services"], .list)), .services("services"))
    XCTAssertEqual(refusal(walk(["Preview", "Services"], .choose)), .services("Services"))
    // In another language, in another menu.
    XCTAssertEqual(refusal(walk(["Edit", "Dienste", "Neue Notiz"], .choose)), .services("Dienste"))
    XCTAssertEqual(refusal(walk(["File", "Quick Actions", "Create PDF"], .choose)), .services("Quick Actions"))
    // A name that is no refused title itself but reaches one loosely (the ellipsis form, a cut label) is refused by what it reaches.
    XCTAssertEqual(refusal(walk(["Preview", "Services…", "Get Result of AppleScript"], .choose)), .services("Services"))
    let long = "Services " + String(repeating: "x", count: 70)
    let cut = [Node("Apple", []), Node("App", [Node(long, [Node("Run")])])]
    XCTAssertEqual(refusal(walk(["App", MenuRules.label(long)!, "Run"], .choose, cut, refused: MenuRules.refusedKeys.union([MenuRules.key(long)]))),
                   .services(long))
    // A menu bar menu of that name too.
    let tree = [Node("Apple", []), Node("Servizi", [Node("x")])]
    XCTAssertEqual(refusal(walk(["Servizi", "x"], .choose, tree)), .services("Servizi"))
    XCTAssertEqual(titles(walk([], .list, tree)), [])
    XCTAssertEqual(MenuRefusal.services("Services").failure.code, .services)
    XCTAssertNil(MenuRefusal.services("Services").data)
  }

  func testMissingDisabledAndSubmenusSayWhatIsThere() {
    let file = ["Open…", "Open Recent", "Export as PDF…", "Print…", "Recent Places", "Share"]
    XCTAssertEqual(refusal(walk(["File", "Exportt"], .choose)), .notFound("Exportt", available: file))
    XCTAssertEqual(refusal(walk(["Filez", "Open…"], .choose)), .notFound("Filez", available: ["Preview", "File", "Edit", "View", "Window", "Help"]))
    XCTAssertEqual(refusal(walk(["File", "Print…"], .choose)), .disabled("Print…", available: file))
    // A disabled submenu: nothing in it is chosen.
    XCTAssertEqual(refusal(walk(["File", "Open Recent", "Report.pdf"], .choose)), .disabled("Open Recent", available: file))
    // An item that opens no submenu is not a menu; one that opens a submenu is not an item.
    XCTAssertEqual(refusal(walk(["File", "Export as PDF…"], .list)), .noSubmenu("Export as PDF…", available: file))
    XCTAssertEqual(refusal(walk(["File", "Export as PDF…", "PDF"], .choose)), .noSubmenu("Export as PDF…", available: file))
    XCTAssertEqual(refusal(walk(["File", "Share"], .choose)), .isSubmenu("Share", available: ["Mail", "Messages"]))
    // A separator is never a name.
    XCTAssertEqual(refusal(walk(["File", ""], .choose)), .notFound("", available: file))
    let missing = MenuRefusal.notFound("Exportt", available: file)
    XCTAssertEqual(missing.failure.code, .notFound)
    XCTAssertEqual(missing.data?["items"] as? [String], file)
    XCTAssertEqual(MenuRefusal.disabled("Print…", available: []).failure.code, .disabled)
  }

  /// A refusal says where in the path it happened (the app's own titles before the refused step) and what kind it is, for main's words.
  func testARefusalSaysWhereAndWhat() throws {
    guard case .failure(let missing) = walk(["file", "Share", "Fax"], .choose) else { return XCTFail("chose a missing item") }
    XCTAssertEqual(missing.at, ["File", "Share"])
    XCTAssertEqual(missing.data["at"] as? [String], ["File", "Share"])
    XCTAssertEqual(missing.data["why"] as? String, "missing")
    XCTAssertEqual(missing.data["name"] as? String, "Fax")
    XCTAssertEqual(missing.data["items"] as? [String], ["Mail", "Messages"])
    guard case .failure(let top) = walk(["Filez"], .list) else { return XCTFail("listed a missing menu") }
    XCTAssertEqual(top.at, [])
    guard case .failure(let greyed) = walk(["File", "Print…"], .choose) else { return XCTFail("chose a disabled item") }
    XCTAssertEqual(greyed.at, ["File"])
    XCTAssertEqual(greyed.data["why"] as? String, "disabled")
    guard case .failure(let opens) = walk(["File", "Share"], .choose) else { return XCTFail("chose a submenu") }
    XCTAssertEqual(opens.at, ["File"])
    XCTAssertEqual(opens.data["why"] as? String, "isSubmenu")
    guard case .failure(let apple) = walk(["Apple", "Shut Down…"], .choose) else { return XCTFail("chose from the Apple menu") }
    XCTAssertNil(apple.data["why"])
    XCTAssertEqual(apple.failure.code, .appleMenu)
  }

  func testAnAmbiguousCutLabelIsNotGuessed() {
    let base = String(repeating: "b", count: 70)
    let tree = [Node("Apple", []), Node("Menu", [Node(base + "1"), Node(base + "2")])]
    let label = MenuRules.label(base + "1")!
    XCTAssertEqual(label.count, 60)
    if case .notFound = refusal(walk(["Menu", label], .choose, tree)) {} else { XCTFail("an ambiguous cut label chose an item") }
  }

  // MARK: a pointer click inside an open menu

  func testAPointInsideAnOpenMenu() {
    XCTAssertNil(MenuRules.pointRefusal(chain: ["Copy"], menuBarIndex: nil, underMenuBar: false, reachedTop: true))                    // a context menu's item
    XCTAssertNil(MenuRules.pointRefusal(chain: ["Mail", "Share"], menuBarIndex: nil, underMenuBar: false, reachedTop: true))
    XCTAssertNil(MenuRules.pointRefusal(chain: ["Save", "File"], menuBarIndex: 2, underMenuBar: true, reachedTop: true))              // a menu bar menu the app has open
    XCTAssertEqual(MenuRules.pointRefusal(chain: ["Get Result of AppleScript", "Services"], menuBarIndex: nil, underMenuBar: false, reachedTop: true), .services("Services"))
    XCTAssertEqual(MenuRules.pointRefusal(chain: ["Services"], menuBarIndex: nil, underMenuBar: false, reachedTop: true), .services("Services"))
    XCTAssertEqual(MenuRules.pointRefusal(chain: ["Neue Notiz", "Dienste", "Bearbeiten"], menuBarIndex: 3, underMenuBar: true, reachedTop: true), .services("Dienste"))
    XCTAssertEqual(MenuRules.pointRefusal(chain: ["Create PDF", "Quick Actions"], menuBarIndex: nil, underMenuBar: false, reachedTop: true), .services("Quick Actions"))
    XCTAssertEqual(MenuRules.pointRefusal(chain: ["Shut Down…", "Apple"], menuBarIndex: 0, underMenuBar: true, reachedTop: true), .appleMenu)
    XCTAssertEqual(MenuRules.pointRefusal(chain: ["Éteindre…", "Pomme"], menuBarIndex: 0, underMenuBar: true, reachedTop: true), .appleMenu)
    // A menu bar menu whose place in the menu bar could not be read: it could be the Apple menu — by name it is; else failing closed.
    XCTAssertEqual(MenuRules.pointRefusal(chain: ["Shut Down…", "Apple"], menuBarIndex: nil, underMenuBar: true, reachedTop: true), .appleMenu)
    XCTAssertEqual(MenuRules.pointRefusal(chain: ["Restart…", " apple "], menuBarIndex: 4, underMenuBar: true, reachedTop: true), .appleMenu)
    XCTAssertEqual(MenuRules.pointRefusal(chain: ["Éteindre…", "Pomme"], menuBarIndex: nil, underMenuBar: true, reachedTop: true), .unreadable)
    XCTAssertEqual(MenuRules.pointRefusal(chain: ["Save", "File"], menuBarIndex: nil, underMenuBar: true, reachedTop: true), .unreadable)
    // "Apple" deeper in a context menu is only an item's name.
    XCTAssertNil(MenuRules.pointRefusal(chain: ["Copy", "Apple"], menuBarIndex: nil, underMenuBar: false, reachedTop: true))
    // Nothing readable there (the menu's own padding, a separator, another process's element): failing closed.
    XCTAssertEqual(MenuRules.pointRefusal(chain: [], menuBarIndex: nil, underMenuBar: false, reachedTop: true), .unreadable)
    XCTAssertEqual(MenuRules.pointRefusal(chain: [""], menuBarIndex: nil, underMenuBar: false, reachedTop: true), .unreadable)
    XCTAssertEqual(MenuRefusal.unreadable.failure.code, .menuUnreadable)
    // A walk that stopped short of the top: whatever it read, the item could be in the Apple menu or in Services above it.
    XCTAssertEqual(MenuRules.pointRefusal(chain: ["Shut Down…"], menuBarIndex: nil, underMenuBar: false, reachedTop: false), .unreadable)
    XCTAssertEqual(MenuRules.pointRefusal(chain: ["Copy"], menuBarIndex: nil, underMenuBar: false, reachedTop: false), .unreadable)
  }

  /// An element of a menu as Accessibility would answer about it, each read on its own: the value, nothing there, or a failed read.
  struct AXNode {
    var role: AXRead<String>
    var title: AXRead<String> = .absent
    var parent: AXRead<Int> = .absent
    var place: Int? = nil
  }

  func readPoint(_ nodes: [AXNode], from start: Int = 0, maxSteps: Int = 24) -> MenuPointRead {
    MenuRules.readPoint(from: start, maxSteps: maxSteps, role: { nodes[$0].role }, title: { nodes[$0].title },
                        parent: { nodes[$0].parent }, placeInMenuBar: { nodes[$0].place })
  }

  /// The review's finding 12: the walk up from the item under a point inside an open menu reaches a top it can name, or the click is
  /// refused. A read that failed partway up (a timeout, an app that can't answer now) read like a context menu's own root, so an item of
  /// the Apple menu or a Services submenu the owner had open passed as a context menu's item.
  func testAWalkUpThatAFailedReadCutShortIsRefused() {
    let menuItem = AXRead<String>.value(MenuRules.menuItemRole)
    let menu = AXRead<String>.value(MenuRules.menuRole)
    let barItem = AXRead<String>.value(MenuRules.menuBarItemRole)
    // The Apple menu the owner has open: Shut Down… › its menu › the Apple menu bar item, first in the menu bar.
    let apple = [
      AXNode(role: menuItem, title: .value("Shut Down…"), parent: .value(1)),
      AXNode(role: menu, parent: .value(2)),
      AXNode(role: barItem, title: .value("Apple"), parent: .value(3), place: 0),
      AXNode(role: .value(MenuRules.menuBarRole)),
    ]
    XCTAssertEqual(readPoint(apple), MenuPointRead(chain: ["Shut Down…", "Apple"], menuBarIndex: 0, underMenuBar: true, reachedTop: true))
    XCTAssertEqual(MenuRules.pointRefusal(readPoint(apple)), .appleMenu)
    // Each read that can fail on the way up, failing: refused, never read as a context menu's item.
    var cut = apple
    cut[0].parent = .failed                            // the item's parent
    XCTAssertEqual(readPoint(cut), MenuPointRead(chain: ["Shut Down…"]))
    XCTAssertEqual(MenuRules.pointRefusal(readPoint(cut)), .unreadable)
    cut = apple
    cut[1].parent = .failed                            // the menu's parent
    XCTAssertEqual(MenuRules.pointRefusal(readPoint(cut)), .unreadable)
    cut = apple
    cut[2].role = .failed                              // the menu bar item's role: the walk would step past it to the menu bar
    XCTAssertEqual(MenuRules.pointRefusal(readPoint(cut)), .unreadable)
    cut = apple
    cut[1].role = .failed                              // the menu's role
    XCTAssertEqual(MenuRules.pointRefusal(readPoint(cut)), .unreadable)
    cut = apple
    cut[0].title = .failed                             // the item's own title
    XCTAssertEqual(MenuRules.pointRefusal(readPoint(cut)), .unreadable)
    cut = apple
    cut[2].title = .failed                             // the menu bar item's title
    XCTAssertEqual(MenuRules.pointRefusal(readPoint(cut)), .unreadable)
    cut = apple
    cut[2].place = nil                                 // its place in the menu bar: called "Apple", it is the Apple menu by name
    XCTAssertEqual(MenuRules.pointRefusal(readPoint(cut)), .appleMenu)
    cut[2].title = .value("Pomme")                     // and by any other name, its place unknown: it could be the Apple menu
    XCTAssertEqual(MenuRules.pointRefusal(readPoint(cut)), .unreadable)
    // A service in the Services submenu of a context menu: refused by the submenu's title, and refused when the read stops below it.
    let services = [
      AXNode(role: menuItem, title: .value("Get Result of AppleScript"), parent: .value(1)),
      AXNode(role: menu, parent: .value(2)),
      AXNode(role: menuItem, title: .value("Services"), parent: .value(3)),
      AXNode(role: menu),                              // the context menu's own root: nothing above it
    ]
    XCTAssertEqual(MenuRules.pointRefusal(readPoint(services)), .services("Services"))
    var below = services
    below[0].parent = .failed
    XCTAssertEqual(MenuRules.pointRefusal(readPoint(below)), .unreadable)
    below = services
    below[2].title = .failed                           // the submenu's title: it could be Services
    XCTAssertEqual(MenuRules.pointRefusal(readPoint(below)), .unreadable)
    // A context menu's item: its menu has nothing above it, or the application is above it — the top, and the click may go.
    let context = [AXNode(role: menuItem, title: .value("Copy"), parent: .value(1)), AXNode(role: menu)]
    XCTAssertEqual(readPoint(context), MenuPointRead(chain: ["Copy"], reachedTop: true))
    XCTAssertNil(MenuRules.pointRefusal(readPoint(context)))
    var inApp = context
    inApp[1].parent = .value(2)
    inApp.append(AXNode(role: .value(MenuRules.applicationRole)))
    XCTAssertNil(MenuRules.pointRefusal(readPoint(inApp)))
    // An untitled submenu on the way is only untitled (nothing there), not unread.
    let untitled = [
      AXNode(role: menuItem, title: .value("Copy"), parent: .value(1)), AXNode(role: menu, parent: .value(2)),
      AXNode(role: menuItem, title: .absent, parent: .value(3)), AXNode(role: menu),
    ]
    XCTAssertEqual(readPoint(untitled).chain, ["Copy", ""])
    XCTAssertNil(MenuRules.pointRefusal(readPoint(untitled)))
    // Tops that aren't: an item with nothing above it, the menu bar reached without the item a menu hangs from, a role nobody could
    // read, and a walk that runs out of steps (a parent chain that loops).
    XCTAssertEqual(MenuRules.pointRefusal(readPoint([AXNode(role: menuItem, title: .value("Copy"))])), .unreadable)
    let barWithoutItem = [AXNode(role: menuItem, title: .value("Copy"), parent: .value(1)), AXNode(role: .value(MenuRules.menuBarRole))]
    XCTAssertEqual(MenuRules.pointRefusal(readPoint(barWithoutItem)), .unreadable)
    XCTAssertEqual(MenuRules.pointRefusal(readPoint([AXNode(role: .absent, parent: .value(0))])), .unreadable)
    let loop = [AXNode(role: menuItem, title: .value("Copy"), parent: .value(1)), AXNode(role: menu, parent: .value(0))]
    XCTAssertEqual(MenuRules.pointRefusal(readPoint(loop)), .unreadable)
    XCTAssertEqual(MenuRules.pointRefusal(readPoint(context, maxSteps: 1)), .unreadable)
    XCTAssertNil(MenuRules.pointRefusal(readPoint(context, maxSteps: 2)))
  }

  /// A read's error as the walk sees it: only "no value" and "unsupported attribute" are nothing there; every other error failed.
  func testAFailedReadIsNeverNothingThere() {
    func kind(_ r: AXRead<String>) -> String {
      switch r {
      case .value(let v): return "value \(v)"
      case .absent: return "absent"
      case .failed: return "failed"
      }
    }
    let asString = { (raw: Any) in raw as? String }
    XCTAssertEqual(kind(AXRead(error: 0, "Copy" as Any, asString)), "value Copy")
    XCTAssertEqual(kind(AXRead(error: 0, nil as Any?, asString)), "absent")
    XCTAssertEqual(kind(AXRead(error: 0, 42 as Any, asString)), "failed")       // a value of another type
    XCTAssertEqual(kind(AXRead(error: -25212, nil as Any?, asString)), "absent")  // kAXErrorNoValue
    XCTAssertEqual(kind(AXRead(error: -25205, nil as Any?, asString)), "absent")  // kAXErrorAttributeUnsupported
    for error: Int32 in [-25204, -25202, -25200, -25201, -25208, -25211] {       // cannot complete (a timeout), invalid element, failure, …
      XCTAssertEqual(kind(AXRead(error: error, nil as Any?, asString)), "failed", "\(error)")
    }
  }

  // MARK: the hit test: the menu bar strip, and a menu the target has open

  let display = DisplayFrame(id: 1, frame: CGRect(x: 0, y: 0, width: 1512, height: 982))
  let preview201 = WindowEntry(id: 201, pid: 4102, layer: 0, frame: CGRect(x: 120, y: 90, width: 900, height: 640))
  var context: TargetContext { TargetContext(peerPid: 900, selfPid: 901, overlays: [], stopBar: nil, displays: [display]) }
  let previewOwner = OwnerInfo(bundleId: "com.apple.Preview", never: nil)

  func refusal(_ point: CGPoint, _ windows: [WindowEntry], owner: OwnerInfo?, shot: [WindowEntry]) -> HelperFailure? {
    let hit = Targeting.hit(point, windows: windows, context: context)
    let expect = ExpectedTarget(pid: 4102, bundleId: "com.apple.Preview", windows: shot.map { ExpectedWindow(id: $0.id, frame: $0.frame) })
    return Targeting.refusal(at: point, hit: hit, owner: owner, expect: expect, context: context)
  }

  func testTheMenuBarStripIsNeverClicked() {
    // Window Server's menu bar (layer 24), another app's status item and the target's own (layer 25): all `menu_bar`.
    let bar = WindowEntry(id: 9, pid: 150, layer: 24, frame: CGRect(x: 0, y: 0, width: 1512, height: 30))
    let wifi = WindowEntry(id: 10, pid: 330, layer: 25, frame: CGRect(x: 1300, y: 0, width: 30, height: 30))
    let own = WindowEntry(id: 11, pid: 4102, layer: 25, frame: CGRect(x: 1250, y: 0, width: 30, height: 30))
    let full = WindowEntry(id: 201, pid: 4102, layer: 0, frame: CGRect(x: 0, y: 0, width: 1512, height: 900))
    XCTAssertEqual(refusal(CGPoint(x: 300, y: 10), [bar, full], owner: OwnerInfo(bundleId: nil, never: nil), shot: [full])?.code, .menuBar)
    XCTAssertEqual(refusal(CGPoint(x: 1310, y: 10), [wifi, bar, full], owner: OwnerInfo(bundleId: "com.apple.controlcenter", never: "systemUi"),
                           shot: [full])?.code, .menuBar)
    XCTAssertEqual(refusal(CGPoint(x: 1260, y: 10), [own, bar, full], owner: previewOwner, shot: [full, own])?.code, .menuBar)
    XCTAssertTrue(Targeting.isMenuBarStrip(bar) && Targeting.isMenuBarStrip(wifi) && !Targeting.isMenuBarStrip(full))
    // MuxCode's own menu-bar item is MuxCode's first.
    let tray = WindowEntry(id: 12, pid: 900, layer: 25, frame: CGRect(x: 1200, y: 0, width: 40, height: 30))
    XCTAssertEqual(refusal(CGPoint(x: 1210, y: 10), [tray, bar, full], owner: OwnerInfo(bundleId: "com.github.Electron", never: nil), shot: [full])?.code,
                   .muxcode)
  }

  func testAMenuTheTargetHasOpenIsItsOwnWindow() {
    // A context menu of Preview's, at the pop-up menu layer, over its window.
    let menu = WindowEntry(id: 260, pid: 4102, layer: MenuRules.popUpMenuLayer, frame: CGRect(x: 300, y: 200, width: 220, height: 180))
    XCTAssertTrue(Targeting.isPopUpMenu(menu))
    XCTAssertFalse(Targeting.isPopUpMenu(preview201))
    // In a screenshot taken with it open: it takes the click (Input.swift then asks MenuRules about the item there).
    XCTAssertNil(refusal(CGPoint(x: 350, y: 250), [menu, preview201], owner: previewOwner, shot: [menu, preview201]))
    // Opened after the screenshot: the picture is old, until Claude takes a new one.
    XCTAssertEqual(refusal(CGPoint(x: 350, y: 250), [menu, preview201], owner: previewOwner, shot: [preview201])?.code, .stale)
    // Another app's menu over the point is another app.
    let other = WindowEntry(id: 261, pid: 4103, layer: MenuRules.popUpMenuLayer, frame: CGRect(x: 300, y: 200, width: 220, height: 180))
    XCTAssertEqual(refusal(CGPoint(x: 350, y: 250), [other, preview201], owner: OwnerInfo(bundleId: "com.apple.Notes", never: nil),
                           shot: [preview201])?.code, .covered)
  }

  /// The review's finding 9: the item under a point inside an open menu is read through Accessibility, which takes time the window list
  /// doesn't. The list is read again after it, and the point must still be on that very menu: one that closed while it was read (and
  /// whatever it uncovered: MuxCode's window, a never-listed app) never gets the click on the strength of the list from before. And no
  /// verdict is older than Targeting.maxCheckMs.
  func testAMenuReadThroughAccessibilityIsLookedAtAgainAfter() {
    let menu = WindowEntry(id: 260, pid: 4102, layer: MenuRules.popUpMenuLayer, frame: CGRect(x: 300, y: 200, width: 220, height: 180))
    let muxcode = WindowEntry(id: 300, pid: 900, layer: 0, frame: CGRect(x: 280, y: 180, width: 400, height: 300))
    let point = CGPoint(x: 350, y: 250)
    let expect = ExpectedTarget(pid: 4102, bundleId: "com.apple.Preview", windows: [menu, preview201].map { ExpectedWindow(id: $0.id, frame: $0.frame) },
                                front: [260])
    var lists: [[WindowEntry]] = []
    var reads = 0
    var now = 100.0
    func check(_ first: [WindowEntry], then second: [WindowEntry], menuTakes seconds: Double = 0.01, item: MenuRefusal? = nil) -> PointRefusal? {
      lists = [first, second]
      reads = 0
      now = 100
      return Targeting.pointsRefusal(points: [point], fronts: [260], expect: expect, context: context,
                                     windows: { lists.isEmpty ? [] : lists.removeFirst() },
                                     owner: { $0 == 900 ? OwnerInfo(bundleId: "com.github.Electron", never: nil) : self.previewOwner },
                                     menuItem: { _, pid in
                                       XCTAssertEqual(pid, 4102)
                                       reads += 1
                                       now += seconds
                                       return item
                                     },
                                     clock: { now })
    }
    // The menu still open after its item was read: the click goes.
    XCTAssertNil(check([menu, preview201], then: [menu, preview201]))
    XCTAssertEqual(reads, 1)
    XCTAssertTrue(lists.isEmpty, "the list was read again after the menu")
    // It closed while it was read, uncovering MuxCode's window: refused, naming what is there now.
    let closed = check([menu, muxcode, preview201], then: [muxcode, preview201])
    XCTAssertEqual(closed?.failure.code, .stale)
    XCTAssertEqual(closed?.failure.message, "What is at (350, 250) changed while the helper read the menu there.")
    XCTAssertEqual(closed?.hit.window, muxcode)
    XCTAssertEqual(closed?.change, .changing)   // main says what changed (TF 5.17, 2026-09-29)
    // It moved (another menu in its place, a submenu opened over it): refused too.
    let moved = WindowEntry(id: 260, pid: 4102, layer: MenuRules.popUpMenuLayer, frame: CGRect(x: 320, y: 200, width: 220, height: 180))
    XCTAssertEqual(check([menu, preview201], then: [moved, preview201])?.failure.code, .stale)
    // The item refused (the Apple menu, Services, unreadable): that answer, with no second look needed.
    XCTAssertEqual(check([menu, preview201], then: [], item: .appleMenu)?.failure.code, .appleMenu)
    // A read slower than the cap: refused, though the menu is still there.
    let slow = check([menu, preview201], then: [menu, preview201], menuTakes: (Targeting.maxCheckMs + 1) / 1000)
    XCTAssertEqual(slow?.failure.code, .stale)
    XCTAssertEqual(slow?.failure.message, "The helper took too long reading what is at (350, 250) to be sure of it now.")
    XCTAssertEqual(slow?.change, .slow)
    XCTAssertNil(check([menu, preview201], then: [menu, preview201], menuTakes: (Targeting.maxCheckMs - 1) / 1000))
    // No menu at the point: one look at the list, no Accessibility read.
    let plain = ExpectedTarget(pid: 4102, bundleId: "com.apple.Preview")
    lists = [[preview201], [muxcode]]
    reads = 0
    XCTAssertNil(Targeting.pointsRefusal(points: [point], fronts: [nil], expect: plain, context: context, windows: { lists.removeFirst() },
                                         owner: { _ in self.previewOwner }, menuItem: { _, _ in reads += 1; return nil }, clock: { 5 }))
    XCTAssertEqual(reads, 0)
    XCTAssertEqual(lists.count, 1)
  }

  // MARK: the app a menu method names

  func testTheAppAMenuMethodNames() {
    let expect = ExpectedTarget(pid: 4102, bundleId: "com.apple.Preview")
    XCTAssertNil(Targeting.menuTargetRefusal(expect: expect, context: context, never: nil, running: previewOwner))
    XCTAssertNil(Targeting.menuTargetRefusal(expect: expect, context: context, never: nil, running: OwnerInfo(bundleId: "COM.APPLE.PREVIEW", never: nil)))
    // Not running, or another app at that pid now.
    XCTAssertEqual(Targeting.menuTargetRefusal(expect: expect, context: context, never: nil, running: nil)?.code, .notFound)
    XCTAssertEqual(Targeting.menuTargetRefusal(expect: expect, context: context, never: nil,
                                               running: OwnerInfo(bundleId: "com.apple.Notes", never: nil))?.code, .notFound)
    XCTAssertEqual(Targeting.menuTargetRefusal(expect: expect, context: context, never: nil, running: OwnerInfo(bundleId: nil, never: nil))?.code,
                   .notFound)
    // MuxCode, the helper, a never-listed app: by pid, by the id main named, by what runs there.
    XCTAssertEqual(Targeting.menuTargetRefusal(expect: ExpectedTarget(pid: 900, bundleId: "com.github.Electron"), context: context, never: nil,
                                               running: OwnerInfo(bundleId: "com.github.Electron", never: nil))?.code, .muxcode)
    XCTAssertEqual(Targeting.menuTargetRefusal(expect: ExpectedTarget(pid: 901, bundleId: "app.muxcode.computer"), context: context,
                                               never: "muxcode", running: nil)?.code, .muxcode)
    XCTAssertEqual(Targeting.menuTargetRefusal(expect: ExpectedTarget(pid: 55, bundleId: "com.apple.systempreferences"), context: context,
                                               never: "systemSettings", running: nil)?.code, .neverApp)
    XCTAssertEqual(Targeting.menuTargetRefusal(expect: ExpectedTarget(pid: 56, bundleId: "com.example.Helper"), context: context, never: nil,
                                               running: OwnerInfo(bundleId: "com.example.Helper", never: "passwords"))?.code, .neverApp)
    XCTAssertEqual(Targeting.menuTargetRefusal(expect: ExpectedTarget(pid: 57, bundleId: "app.muxcode"), context: context, never: nil,
                                               running: OwnerInfo(bundleId: "app.muxcode", never: "muxcode"))?.code, .muxcode)
  }
}
