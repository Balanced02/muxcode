// The review's finding 13 (docs/ARCHITECTURE.md §5.21 "Menus"): a service is refused by its own name too — inline at the end of a
// context menu, and in a submenu of the app menu that the app titles in its own language — not only by the Services submenu's title.
// HelperCore's ServiceNames over a fixture of the system's services cache and a workflow's Info.plist, and MenuRules using them. Pure:
// nothing here reads this Mac's cache or its Services folders.
import XCTest
@testable import HelperCore

final class ServiceNamesTests: XCTestCase {
  /// The shape of pbs's ~/Library/Caches/com.apple.nsservicescache.plist "ServicesCache" (placeholder paths and names).
  let cache: [String: Any] = [
    "NSServicesBuildVersion": "27A1",
    "ServicesCache": [
      "/System/Applications/Utilities/Script Editor.app": [
        "service_dicts": [
          ["NSMenuItem": ["default": "Script Editor/Get Result of AppleScript"], "NSSendTypes": ["NSStringPboardType"]],
          ["NSMenuItem": ["default": "Script Editor/Run as AppleScript"]],
        ],
        "loc_to_menu_strings": ["de": ["Script Editor/Get Result of AppleScript": "Skripteditor/Ergebnis aus AppleScript"]],
      ],
      "/System/Volumes/Preboot/Cryptexes/App/System/Applications/Safari.app": [
        "service_dicts": [["NSMenuItem": ["default": "Search With %WebSearchProvider@"]], ["NSMenuItem": ["default": "Add to Reading List"]]],
        "loc_to_menu_strings": ["en": ["Search With %WebSearchProvider@": "Search With %WebSearchProvider@"]],
      ],
      "/System/Library/CoreServices/Finder.app": [
        "service_dicts": [["NSMenuItem": ["default": "Finder/Open"]], ["NSMenuItem": ["default": "Finder/Show Info"]]],
      ],
      "/System/Library/Services/Summary Service.app": ["service_dicts": [["NSMenuItem": ["default": "Summarize"]]]],
      "/System/Library/Services/Spotlight.service": [
        "service_dicts": [["NSMenuItem": ["default": "SEARCH_WITH_SPOTLIGHT"]]],
        "loc_to_menu_strings": ["en": ["SEARCH_WITH_SPOTLIGHT": "Search With Spotlight"]],
      ],
      "/Users/alex/Library/Services/Deploy.workflow": ["service_dicts": [["NSMenuItem": ["default": "Deploy"]]], "loc_to_menu_strings": ["en": [:]]],
      "/Users/alex/Library/Services/Broken.workflow": "not an entry",
    ] as [String: Any],
  ]

  func testTheNamesTheServicesCacheHolds() {
    let names = ServiceNames.fromCache(cache)
    // Shown as the Services menu flattens it (after the last "/"), in any case and with "..." for "…", and in the owner's languages.
    for title in ["Get Result of AppleScript", "get result of applescript", "Run as AppleScript", "Ergebnis aus AppleScript",
                  "Add to Reading List", "Search With Spotlight", "Show Info", "Script Editor/Get Result of AppleScript", "Finder/Open"] {
      XCTAssertTrue(names.matches(title), title)
    }
    // A placeholder: any provider's name in its place.
    XCTAssertTrue(names.matches("Search With Google"))
    XCTAssertTrue(names.matches("Search With DuckDuckGo"))
    XCTAssertFalse(names.matches("Search With"))
    // One word: an app's service is too common a name to refuse ("Open", "Summarize"); a workflow's is refused whatever it is called.
    XCTAssertFalse(names.matches("Open"))
    XCTAssertFalse(names.matches("Summarize"))
    XCTAssertFalse(names.matches("SEARCH_WITH_SPOTLIGHT"))
    XCTAssertTrue(names.matches("Deploy"))
    // Ordinary items.
    for title in ["Copy", "Paste", "Look Up “word”", "Get Info", "Services", ""] { XCTAssertFalse(names.matches(title), title) }
    XCTAssertTrue(ServiceNames.fromCache([:]).isEmpty)
    XCTAssertTrue(ServiceNames.fromCache(["ServicesCache": "garbled"]).isEmpty)
  }

  func testAWorkflowsOwnInfoAndTheBuiltInNames() {
    let info: [String: Any] = ["NSServices": [["NSMenuItem": ["default": "Ship"], "NSMessage": "runWorkflowAsService"]]]
    XCTAssertTrue(ServiceNames.fromInfo(info, workflow: true).matches("Ship"))
    XCTAssertTrue(ServiceNames.fromInfo(["NSServices": "garbled"], workflow: true).isEmpty)
    // Refused whatever the cache says: the ones that run a script or open a shell.
    for title in ["Get Result of AppleScript", "Run as AppleScript", "New Terminal at Folder", "Open man Page in Terminal"] {
      XCTAssertTrue(ServiceNames.builtIn.matches(title), title)
    }
    var union = ServiceNames.builtIn
    union.formUnion(ServiceNames.fromInfo(info, workflow: true))
    XCTAssertTrue(union.matches("Ship") && union.matches("Run as AppleScript"))
  }

  /// A click inside an open menu: a service by its name anywhere in a context menu, and in a submenu of the app menu; never elsewhere in
  /// the menu bar's menus (an app's own "Show Info" in its View menu is its own).
  func testAClickOnAServiceByItsName() {
    let names = ServiceNames.fromCache(cache)
    func refusal(_ chain: [String], index: Int? = nil) -> MenuRefusal? {
      MenuRules.pointRefusal(chain: chain, menuBarIndex: index, underMenuBar: index != nil, reachedTop: true, services: names)
    }
    // Inline at the end of a text view's context menu.
    XCTAssertEqual(refusal(["Search With Google"]), .services("Search With Google"))
    XCTAssertEqual(refusal(["Get Result of AppleScript"]), .services("Get Result of AppleScript"))
    XCTAssertEqual(refusal(["Deploy"]), .services("Deploy"))
    XCTAssertNil(refusal(["Copy"]))
    // In a Services submenu the app titles in its own language (not AppKit's), in the app menu.
    XCTAssertEqual(refusal(["Get Result of AppleScript", "Zerbitzuak", "Firefox"], index: 1), .services("Get Result of AppleScript"))
    XCTAssertNil(refusal(["Show Info", "View"], index: 4))
    XCTAssertNil(refusal(["About Firefox", "Firefox"], index: 1))   // the app menu's own items
    // Without the names, only the Services submenu's title refuses (what the fake and a Mac with no cache have).
    XCTAssertNil(MenuRules.pointRefusal(chain: ["Search With Google"], menuBarIndex: nil, underMenuBar: false, reachedTop: true))
  }

  /// The menu tool: in a submenu of the app menu, a service is never chosen and left out of a list, whatever the submenu is called.
  func testTheMenuToolInsideTheAppMenusSubmenus() {
    let names = ServiceNames.fromCache(cache)
    let firefox: [Node] = [
      Node("Apple", []),
      Node("Firefox", [Node("About Firefox"), Node("Zerbitzuak", [Node("Get Result of AppleScript"), Node("Search With Google"), Node("Other")])]),
      Node("View", [Node("Show Info")]),
    ]
    let level = { (indices: [Int]) -> Result<[MenuEntry], MenuRefusal> in
      var nodes = firefox
      for i in indices { nodes = nodes[i].items }
      return .success(nodes.map(\.entry))
    }
    guard case .failure(let stop) = MenuRules.walk(path: ["Firefox", "Zerbitzuak", "Get Result of AppleScript"], action: .choose,
                                                   services: names, level: level) else { return XCTFail("chose a service") }
    XCTAssertEqual(stop.refusal, .services("Get Result of AppleScript"))
    XCTAssertEqual(stop.at, ["Firefox", "Zerbitzuak"])
    guard case .success(let list) = MenuRules.walk(path: ["Firefox", "Zerbitzuak"], action: .list, services: names, level: level) else {
      return XCTFail("list")
    }
    XCTAssertEqual(list.items.map(\.title), ["Other"])
    // A submenu chosen by mistake lists its items without the services.
    guard case .failure(let isSubmenu) = MenuRules.walk(path: ["Firefox", "Zerbitzuak"], action: .choose, services: names, level: level) else {
      return XCTFail("chose a submenu")
    }
    XCTAssertEqual(isSubmenu.refusal, .isSubmenu("Zerbitzuak", available: ["Other"]))
    // The app menu itself, and another menu's item by a service's name, are the app's own.
    guard case .success(let appMenu) = MenuRules.walk(path: ["Firefox"], action: .list, services: names, level: level) else { return XCTFail("list") }
    XCTAssertEqual(appMenu.items.map(\.title), ["About Firefox", "Zerbitzuak"])
    guard case .success = MenuRules.walk(path: ["View", "Show Info"], action: .choose, services: names, level: level) else {
      return XCTFail("refused an app's own item")
    }
  }
}
