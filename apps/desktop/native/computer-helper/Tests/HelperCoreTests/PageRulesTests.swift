// The review's finding 15 (docs/ARCHITECTURE.md §5.21): a password manager inside a browser — its extension's pop-up, the frame it puts
// in a page, the browser's own saved-passwords pages, a web vault, its toolbar button — is never clicked, whatever lifted the browser
// to click. HelperCore's PageRules on fixture addresses and element trees, and Targeting.pointsRefusal asking only for a browser. Pure:
// nothing here reads another app.
import CoreGraphics
import XCTest
@testable import HelperCore

final class PageRulesTests: XCTestCase {
  let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

  /// The helper's browsers are @shared/computer's (main's default ceiling of `see` for the same apps).
  func testTheBrowsersAreTheSameInMain() throws {
    let shared = try String(contentsOf: repo.appendingPathComponent("packages/shared/src/computer.ts"), encoding: .utf8)
    func list(_ name: String) throws -> [String] {
      let from = try XCTUnwrap(shared.range(of: "export const \(name): readonly string[] = ["), name)
      let to = try XCTUnwrap(shared.range(of: "];", range: from.upperBound..<shared.endIndex))
      return shared[from.upperBound..<to.lowerBound].matches(of: /'([^']+)'/).map { String($0.output.1) }
    }
    XCTAssertEqual(try list("BROWSERS"), PageRules.browsers)
    XCTAssertEqual(try list("BROWSER_PREFIXES"), PageRules.browserPrefixes)
    // And main's belt (the menu tool's path) names the same password managers.
    XCTAssertEqual(try list("PASSWORD_MANAGER_NAMES"), PageRules.passwordManagerNames)
    XCTAssertTrue(PageRules.isBrowser("com.google.Chrome"))
    XCTAssertTrue(PageRules.isBrowser("com.google.Chrome.canary"))
    XCTAssertTrue(PageRules.isBrowser("com.apple.Safari"))
    XCTAssertFalse(PageRules.isBrowser("com.apple.Preview"))
    XCTAssertFalse(PageRules.isBrowser("com.google.Chromecast"))
  }

  func testTheAddressesOfPasswordManagersAndExtensions() {
    // A browser extension's own page, whichever: its pop-up, its options, a frame it put inside a page.
    for url in ["chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/popup/popup.html", "safari-web-extension://1F2E3D4C/popup.html",
                "moz-extension://0d1c2b3a-aaaa/index.html", "CHROME-EXTENSION://abc/x", "extension://abc/popup.html",
                "safari-extension://com.example.ext/page.html"] {
      XCTAssertEqual(PageRules.urlRefusal(url), .extensionPage, url)
    }
    // The browser's own saved passwords, passkeys, cards and addresses.
    for url in ["chrome://password-manager/passwords", "chrome://settings/passwords", "chrome://settings/autofill", "chrome://settings/payments",
                "edge://wallet/passwords", "brave://password-manager/", "vivaldi://settings/passwords", "about:logins",
                "opera://settings/passwords", "arc://password-manager", "chrome://settings/passkeys"] {
      XCTAssertEqual(PageRules.urlRefusal(url), .passwords, url)
    }
    // Password managers' web vaults, and every host under them.
    for url in ["https://my.1password.com/vaults/all", "https://acme.1password.eu/", "https://vault.bitwarden.com/#/vault",
                "https://lastpass.com/vault/", "https://app.dashlane.com/passwords", "https://pass.proton.me/u/0",
                "https://keepersecurity.com/vault/#", "https://passwords.google.com/", "https://VAULT.BITWARDEN.EU./x"] {
      XCTAssertEqual(PageRules.urlRefusal(url), .passwords, url)
    }
    // Everything else: pages, the browser's other own pages, look-alike hosts, a vault host's other paths where only /vault is one.
    for url in ["https://example.com/login", "https://www.google.com/search?q=1password", "chrome://settings/", "chrome://extensions",
                "about:blank", "https://1password.com.example.net/", "https://notbitwarden.com/", "https://keepersecurity.com/pricing",
                "https://keepersecurity.com/vaults-guide", "file:///Users/alex/notes.html", "not a url", ""] {
      XCTAssertNil(PageRules.urlRefusal(url), url)
    }
  }

  func testAControlNamedAfterAPasswordManager() {
    for label in ["1Password – Password Manager", "Bitwarden Password Manager", "LastPass: Free Password Manager", "Dashlane",
                  "Proton Pass: Free Password Manager", "KeePassXC-Browser", "iCloud Passwords", "Google Password Manager",
                  "NordPass® Password Manager & Digital Vault", "bitwarden"] {
      XCTAssertTrue(PageRules.namesPasswordManager(label), label)
    }
    for label in ["Timekeeper", "Passwords", "Bookmarks", "Extensions", "Reload this page", "Proton Mail", "Pass the salt",
                  "Manager", "Password", ""] {
      XCTAssertFalse(PageRules.namesPasswordManager(label), label)
    }
  }

  /// An element of the browser as Accessibility would answer about it, each read on its own.
  struct AXNode {
    var role: AXRead<String>
    var url: AXRead<String> = .absent
    var title: AXRead<String> = .absent
    var description: AXRead<String> = .absent
    var parent: AXRead<Int> = .absent
  }

  func refusal(_ nodes: [AXNode], maxSteps: Int = PageRules.maxSteps) -> PageRefusal? {
    PageRules.refusal(PageRules.readPoint(from: 0, maxSteps: maxSteps, role: { nodes[$0].role }, url: { nodes[$0].url },
                                          title: { nodes[$0].title }, description: { nodes[$0].description }, parent: { nodes[$0].parent }))
  }

  let text = AXRead<String>.value("AXStaticText"), group = AXRead<String>.value("AXGroup"), button = AXRead<String>.value("AXButton")
  let webArea = AXRead<String>.value(PageRules.webAreaRole), window = AXRead<String>.value(PageRules.windowRole)

  func testThePageUnderAPointInABrowser() {
    // A page's link: its web area's address is an ordinary page — the click may go.
    let page = [AXNode(role: text, parent: .value(1)), AXNode(role: webArea, url: .value("https://example.com/"), parent: .value(2)),
                AXNode(role: group, parent: .value(3)), AXNode(role: window, title: .value("1Password review – Example"))]
    XCTAssertNil(refusal(page))
    // The same text inside an extension's pop-up: refused, and so is a page whose frame is one.
    var popup = page
    popup[1].url = .value("chrome-extension://aeblfdkhhhdcdjpifhhbdiojplfjncoa/popup.html")
    XCTAssertEqual(refusal(popup), .extensionPage)
    let frameInPage = [AXNode(role: button, parent: .value(1)), AXNode(role: webArea, url: .value("chrome-extension://abc/inline-menu.html"), parent: .value(2)),
                       AXNode(role: group, parent: .value(3)), AXNode(role: webArea, url: .value("https://shop.example.com/login"), parent: .value(4)),
                       AXNode(role: window)]
    XCTAssertEqual(refusal(frameInPage), .extensionPage)
    let pageAroundAFrame = [AXNode(role: text, parent: .value(1)), AXNode(role: webArea, url: .value("https://example.com/embed"), parent: .value(2)),
                            AXNode(role: webArea, url: .value("moz-extension://x/options.html"), parent: .value(3)), AXNode(role: window)]
    XCTAssertEqual(refusal(pageAroundAFrame), .extensionPage)
    var vault = page
    vault[1].url = .value("https://my.1password.com/vaults")
    XCTAssertEqual(refusal(vault), .passwords)
    // Page text that names a password manager is only text: the name check is for the browser's own controls.
    var named = page
    named[0].title = .value("1Password")
    XCTAssertNil(refusal(named))
  }

  func testTheBrowsersOwnControls() {
    // The toolbar: a password manager's button (the image inside it, the button, its group) — refused by its name or its description.
    let toolbar = [AXNode(role: .value("AXImage"), parent: .value(1)),
                   AXNode(role: button, description: .value("Bitwarden Password Manager"), parent: .value(2)),
                   AXNode(role: .value("AXToolbar"), parent: .value(3)), AXNode(role: window, title: .value("New Tab"))]
    XCTAssertEqual(refusal(toolbar), .manager)
    var reload = toolbar
    reload[1].description = .value("Reload")
    XCTAssertNil(refusal(reload))
    // A window titled after a password manager's page, and a control too far above the point, are not the control clicked.
    var titled = reload
    titled[3].title = .value("Bitwarden Password Manager – Chrome Web Store")
    XCTAssertNil(refusal(titled))
    let deep = [AXNode(role: .value("AXImage"), parent: .value(1)), AXNode(role: group, parent: .value(2)), AXNode(role: group, parent: .value(3)),
                AXNode(role: group, parent: .value(4)), AXNode(role: group, title: .value("1Password"), parent: .value(5)), AXNode(role: window)]
    XCTAssertNil(refusal(deep))
    var nearer = deep
    nearer[3].title = .value("1Password")
    XCTAssertEqual(refusal(nearer), .manager)
  }

  /// Every read that can fail on the way up, failing: refused, never taken for nothing there.
  func testWhatCantBeReadIsRefused() {
    let page = [AXNode(role: text, parent: .value(1)), AXNode(role: webArea, url: .value("https://example.com/"), parent: .value(2)),
                AXNode(role: window)]
    XCTAssertNil(refusal(page))
    var cut = page
    cut[0].role = .failed
    XCTAssertEqual(refusal(cut), .unreadable)
    cut = page
    cut[0].parent = .failed
    XCTAssertEqual(refusal(cut), .unreadable)
    cut = page
    cut[1].url = .failed
    XCTAssertEqual(refusal(cut), .unreadable)
    // An extension's page read before a later read failed: that answer.
    cut = page
    cut[1].url = .value("chrome-extension://abc/popup.html")
    cut[1].parent = .failed
    XCTAssertEqual(refusal(cut), .extensionPage)
    // Outside a web area, a title or a description that failed to read.
    let toolbar = [AXNode(role: button, title: .failed, parent: .value(1)), AXNode(role: window)]
    XCTAssertEqual(refusal(toolbar), .unreadable)
    // A web area with no address (nothing there) is no refusal; the walk running out of steps is.
    var blank = page
    blank[1].url = .absent
    XCTAssertNil(refusal(blank))
    XCTAssertEqual(refusal(page, maxSteps: 2), .unreadable)
    XCTAssertNil(refusal(page, maxSteps: 3))
    let loop = [AXNode(role: text, parent: .value(1)), AXNode(role: group, parent: .value(0))]
    XCTAssertEqual(refusal(loop), .unreadable)
    // An element with nothing above it ends the walk (an element already at the top).
    XCTAssertNil(refusal([AXNode(role: group)]))
    XCTAssertEqual(PageRefusal.unreadable.failure.code, .passwordManager)
    XCTAssertEqual(PageRefusal.extensionPage.rawValue, "extension")
  }

  /// Targeting.pointsRefusal reads the page only for a browser's window (never a menu's, never another app's), then looks at the list
  /// again, and hands back which kind of page it was.
  func testOnlyABrowsersPointsAreReadAndLookedAtAgain() {
    let display = DisplayFrame(id: 1, frame: CGRect(x: 0, y: 0, width: 1512, height: 982))
    let context = TargetContext(peerPid: 900, selfPid: 901, overlays: [], stopBar: nil, displays: [display])
    let chrome = WindowEntry(id: 301, pid: 5100, layer: 0, frame: CGRect(x: 100, y: 100, width: 800, height: 600))
    let popup = WindowEntry(id: 302, pid: 5100, layer: 0, frame: CGRect(x: 600, y: 120, width: 300, height: 400))
    let point = CGPoint(x: 700, y: 300)
    let owner = OwnerInfo(bundleId: "com.google.Chrome", never: nil)
    var reads = 0
    var looks = 0
    func check(_ bundleId: String, _ windows: [WindowEntry], page: PageRefusal?) -> PointRefusal? {
      reads = 0
      looks = 0
      let expect = ExpectedTarget(pid: 5100, bundleId: bundleId, windows: windows.map { ExpectedWindow(id: $0.id, frame: $0.frame) })
      return Targeting.pointsRefusal(points: [point], fronts: [nil], expect: expect, context: context,
                                     windows: { looks += 1; return windows },
                                     owner: { _ in OwnerInfo(bundleId: bundleId, never: nil) },
                                     menuItem: { _, _ in XCTFail("no menu here"); return nil },
                                     page: { _, pid in
                                       XCTAssertEqual(pid, 5100)
                                       reads += 1
                                       return page
                                     }, clock: { 1 })
    }
    let refused = check(owner.bundleId!, [popup, chrome], page: .extensionPage)
    XCTAssertEqual(refused?.failure.code, .passwordManager)
    XCTAssertEqual(refused?.page, .extensionPage)
    XCTAssertEqual(refused?.hit.window, popup)
    XCTAssertEqual(reads, 1)
    XCTAssertNil(check(owner.bundleId!, [popup, chrome], page: nil))
    XCTAssertEqual(looks, 2, "the list is read again after the page")
    // Not a browser: no page read, one look.
    XCTAssertNil(check("com.apple.Preview", [popup, chrome], page: .extensionPage))
    XCTAssertEqual(reads, 0)
    XCTAssertEqual(looks, 1)
    // A menu the browser has open is the menu's check, not the page's: a menu item named after a password manager is refused there.
    let menu = WindowEntry(id: 303, pid: 5100, layer: MenuRules.popUpMenuLayer, frame: CGRect(x: 650, y: 250, width: 200, height: 200))
    let expect = ExpectedTarget(pid: 5100, bundleId: "com.google.Chrome", windows: [menu, chrome].map { ExpectedWindow(id: $0.id, frame: $0.frame) })
    let item = Targeting.pointsRefusal(points: [point], fronts: [nil], expect: expect, context: context, windows: { [menu, chrome] },
                                       owner: { _ in owner }, menuItem: { _, _ in .passwordManager("Bitwarden") },
                                       page: { _, _ in XCTFail("a menu is not a page"); return nil }, clock: { 1 })
    XCTAssertEqual(item?.failure.code, .passwordManager)
    XCTAssertEqual(item?.page, .manager)
  }

  /// In an app's own menus (the menu tool, and a click inside an open menu), an item named after a password manager is never chosen,
  /// listed or clicked.
  func testMenuItemsNamedAfterAPasswordManager() {
    let chrome: [Node] = [
      Node("Apple", []), Node("Chrome", [Node("Settings…"), Node("Google Password Manager"), Node("Quit Google Chrome")]),
      Node("File", [Node("New Tab")]),
    ]
    let level = { (indices: [Int]) -> Result<[MenuEntry], MenuRefusal> in
      var nodes = chrome
      for i in indices { nodes = nodes[i].items }
      return .success(nodes.map(\.entry))
    }
    guard case .success(let list) = MenuRules.walk(path: ["Chrome"], action: .list, level: level) else { return XCTFail("list") }
    XCTAssertEqual(list.items.map(\.title), ["Settings…", "Quit Google Chrome"])
    guard case .failure(let stop) = MenuRules.walk(path: ["Chrome", "Google Password Manager"], action: .choose, level: level) else {
      return XCTFail("chose a password manager")
    }
    XCTAssertEqual(stop.refusal, .passwordManager("Google Password Manager"))
    XCTAssertEqual(stop.failure.code, .passwordManager)
    XCTAssertEqual(stop.data["page"] as? String, "manager")
    XCTAssertEqual(MenuRules.pointRefusal(chain: ["Copy password", "Bitwarden"], menuBarIndex: nil, underMenuBar: false, reachedTop: true),
                   .passwordManager("Bitwarden"))
    XCTAssertNil(MenuRules.pointRefusal(chain: ["Copy", "Timekeeper"], menuBarIndex: nil, underMenuBar: false, reachedTop: true))
  }
}
