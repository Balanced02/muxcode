// The review's finding 14 (docs/ARCHITECTURE.md §5.21): a double-click or a drop in Finder never opens an app, runs a program or opens a
// document in a never-listed app, and an item the helper can't read there is not opened either. HelperCore's FinderRules on fixture
// element trees and addresses, with Launch Services' answers given as fixtures. Pure: nothing here reads another app or a file.
import CoreGraphics
import XCTest
@testable import HelperCore

final class FinderRulesTests: XCTestCase {
  /// An element of Finder as Accessibility would answer about it, each read on its own.
  struct AXNode {
    var role: AXRead<String>
    var url: AXRead<String> = .absent
    var parent: AXRead<Int> = .absent
    /// Its place (AXPosition and AXSize); an element that names an address has one unless a test says otherwise.
    var frame: AXRead<CGRect> = .value(CGRect(x: 120, y: 200, width: 64, height: 80))
  }

  let image = AXRead<String>.value("AXImage"), group = AXRead<String>.value("AXGroup"), row = AXRead<String>.value("AXRow")
  let cell = AXRead<String>.value("AXCell"), outline = AXRead<String>.value("AXOutline"), scroll = AXRead<String>.value("AXScrollArea")
  let button = AXRead<String>.value("AXButton"), toolbar = AXRead<String>.value("AXToolbar"), text = AXRead<String>.value("AXTextField")
  let window = AXRead<String>.value(FinderRules.windowRole)

  /// Launch Services as a fixture: by extension (a directory's and a file's the same), and the default app of each.
  let registry: [String: FinderOpening] = [
    "pdf": FinderOpening(types: ["com.adobe.pdf", "public.data", "public.item", "public.composite-content", "public.content"], opener: "com.apple.Preview"),
    "txt": FinderOpening(types: ["public.plain-text", "public.text", "public.data", "public.item", "public.content"], opener: "com.apple.TextEdit"),
    "rtfd": FinderOpening(types: ["com.apple.rtfd", "com.apple.package", "public.directory", "public.item"], opener: "com.apple.TextEdit"),
    "2": FinderOpening(types: ["dyn.ah62d4rv4ge80s2", "public.directory", "public.item"], opener: nil),
    "wflow": FinderOpening(types: ["com.example.flow", "com.apple.application-bundle", "com.apple.application", "public.item"], opener: nil),
    "vault": FinderOpening(types: ["com.example.vault", "public.data", "public.item"], opener: "com.1password.1password"),
    "ipynb": FinderOpening(types: ["org.jupyter.ipynb", "public.data"], opener: "org.python.PythonLauncher"),
    "ps": FinderOpening(types: ["com.example.ps", "public.shell-script", "public.script", "public.executable"], opener: nil),
    // Internet location files, as Launch Services on macOS 27 types them (UTType lookups only; the final review).
    "inetloc": FinderOpening(types: ["com.apple.generic-internet-location", "com.apple.internet-location", "public.data", "public.item", "public.stored-url"], opener: nil),
    "webloc": FinderOpening(types: ["com.apple.web-internet-location", "com.apple.internet-location", "public.data", "public.item", "public.stored-url"], opener: "com.apple.Safari"),
    "url": FinderOpening(types: ["com.microsoft.internet-shortcut", "public.data", "public.item", "public.stored-url"], opener: "com.apple.Safari"),
    "afploc": FinderOpening(types: ["com.apple.afp-internet-location", "com.apple.internet-location", "public.data", "public.item", "public.stored-url"], opener: nil),
    "ftploc": FinderOpening(types: ["com.apple.ftp-internet-location", "com.apple.internet-location", "public.data", "public.item", "public.stored-url"], opener: nil),
    "mailloc": FinderOpening(types: ["com.apple.mail-internet-location", "com.apple.internet-location", "public.data", "public.item", "public.stored-url"], opener: nil),
    "newsloc": FinderOpening(types: ["com.apple.news-internet-location", "com.apple.internet-location", "public.data", "public.item", "public.stored-url"], opener: nil),
    "webbookmark": FinderOpening(types: ["com.apple.safari.bookmark", "public.data", "public.item"], opener: "com.apple.Safari"),
    "sitelink": FinderOpening(types: ["com.example.site-link", "com.apple.internet-location", "public.data", "public.item", "public.stored-url"], opener: "com.example.Linker"),
  ]

  func describe(_ address: FinderAddress) -> FinderOpening? {
    address.ext.isEmpty ? FinderOpening(types: [], opener: nil) : registry[address.ext] ?? FinderOpening(types: ["dyn.x", "public.data"], opener: nil)
  }

  func never(_ bundleId: String) -> String? {
    ["com.1password.1password": "passwordManager", "com.apple.scripteditor2": "scriptEditor"][bundleId.lowercased()]
  }

  func read(_ nodes: [AXNode], maxSteps: Int = FinderRules.maxSteps) -> FinderRead {
    FinderRules.readPoint(from: 0, maxSteps: maxSteps, role: { nodes[$0].role }, url: { nodes[$0].url }, frame: { nodes[$0].frame },
                          parent: { nodes[$0].parent })
  }

  func refusal(_ nodes: [AXNode], maxSteps: Int = FinderRules.maxSteps, describe: ((FinderAddress) -> FinderOpening?)? = nil) -> FinderRefusal? {
    FinderRules.refusal(read(nodes, maxSteps: maxSteps), describe: describe ?? self.describe, never: never)
  }

  /// An icon in icon view: its image, inside the item that names its address, inside the list, the scroll area, the window.
  func icon(_ url: String) -> [AXNode] {
    [AXNode(role: image, parent: .value(1)), AXNode(role: group, url: .value(url), parent: .value(2)),
     AXNode(role: .value("AXList"), parent: .value(3)), AXNode(role: scroll, parent: .value(4)), AXNode(role: window)]
  }

  let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

  /// Finder and the other file managers (the final review's re-check: ForkLift, Path Finder, Commander One… open what they show on a
  /// double-click too, and were read by nothing); nothing else.
  func testFinderAndTheOtherFileManagers() {
    XCTAssertTrue(FinderRules.applies("com.apple.finder"))
    XCTAssertTrue(FinderRules.applies("com.apple.Finder"))
    for id in ["com.binarynights.ForkLift", "com.binarynights.ForkLift-3", "com.cocoatech.PathFinder", "com.eltima.cmd1",
               "com.eltima.cmd1.pro.mas", "com.jinghaoshe.qspace.pro", "org.yanex.marta", "info.filesmanager.Files"] {
      XCTAssertTrue(FinderRules.applies(id), id)
      XCTAssertFalse(FinderRules.knowsLayout(id), id)
    }
    XCTAssertTrue(FinderRules.knowsLayout("com.apple.Finder"))
    XCTAssertFalse(FinderRules.applies("com.apple.Preview"))
    XCTAssertFalse(FinderRules.applies("com.apple.finder.Open-iCloudDrive"))
    XCTAssertFalse(FinderRules.applies("com.eltima.elmedia-video-player"))
  }

  /// The helper's file managers are @shared/computer's (main's card warns "Can read, write or open any file, apps included" for them).
  func testTheFileManagersAreTheSameInMain() throws {
    let shared = try String(contentsOf: repo.appendingPathComponent("packages/shared/src/computer.ts"), encoding: .utf8)
    func list(_ name: String) throws -> [String] {
      let from = try XCTUnwrap(shared.range(of: "export const \(name): readonly string[] = ["), name)
      let to = try XCTUnwrap(shared.range(of: "];", range: from.upperBound..<shared.endIndex))
      return shared[from.upperBound..<to.lowerBound].matches(of: /'([^']+)'/).map { String($0.output.1) }
    }
    XCTAssertEqual(try list("FILE_MANAGERS"), FinderRules.fileManagers)
    XCTAssertEqual(try list("FILE_MANAGER_PREFIXES"), FinderRules.fileManagerPrefixes)
  }

  /// In another file manager the helper doesn't know the layout, so a group is an item wherever it is (a custom view's cell is often a
  /// bare group with no address): refused `unreadable`, where Finder's group outside any view is layout. A view's own empty area goes.
  func testAnotherFileManagersGroupIsAnItemWhereverItIs() {
    let bare = [AXNode(role: group, parent: .value(1)), AXNode(role: window)]
    let inScroll = [AXNode(role: group, parent: .value(1)), AXNode(role: scroll, parent: .value(2)), AXNode(role: window)]
    let tableArea = [AXNode(role: .value("AXTable"), parent: .value(1)), AXNode(role: scroll, parent: .value(2)), AXNode(role: window)]
    func other(_ nodes: [AXNode]) -> FinderRefusal? {
      let read = FinderRules.readPoint(from: 0, knownLayout: false, role: { nodes[$0].role }, url: { nodes[$0].url }, frame: { nodes[$0].frame },
                                       parent: { nodes[$0].parent })
      return FinderRules.refusal(read, describe: describe, never: never)
    }
    XCTAssertNil(refusal(bare))
    XCTAssertNil(refusal(inScroll))
    XCTAssertEqual(other(bare), .unreadable)
    XCTAssertEqual(other(inScroll), .unreadable)
    XCTAssertNil(other(tableArea))
    // With an address it is judged as in Finder: an app, a script, a folder.
    XCTAssertEqual(other(icon("file:///Applications/Tempo.app/")), .app)
    XCTAssertEqual(other(icon("file:///Users/alex/Downloads/setup.command")), .program)
    XCTAssertNil(other(icon("file:///Users/alex/Documents/Harbor/")))
  }

  func testAnAppIsNeverOpened() {
    for url in ["file:///Applications/Tempo.app/", "file:///Users/alex/Desktop/Harbor%20Tool.app/", "file:///Applications/Utilities/Terminal.APP/",
                "file:///Users/alex/Downloads/Sync.app"] {
      XCTAssertEqual(refusal(icon(url)), .app, url)
    }
    // An applet or an Automator app by its type, whatever its extension.
    XCTAssertEqual(refusal(icon("file:///Users/alex/Tools/Flow.wflow/")), .app)
  }

  func testAProgramIsNeverRun() {
    for url in ["file:///Users/alex/bin/deploy.command", "file:///Users/alex/Harbor/run.sh", "file:///Users/alex/Harbor/build.py",
                "file:///Users/alex/Library/Scripts/Tidy.scpt", "file:///Users/alex/Library/Scripts/Tidy.scptd/", "file:///Users/alex/Flows/Rename.workflow/",
                "file:///Users/alex/Downloads/Setup.pkg", "file:///Users/alex/Downloads/Profile.mobileconfig", "file:///Users/alex/Home.terminal",
                "file:///Users/alex/Downloads/tool.jar", "file:///Users/alex/Desktop/Where.fileloc"] {
      XCTAssertEqual(refusal(icon(url)), .program, url)
    }
    // A file with no extension may be an executable (Terminal runs one); a type that is a script, whatever its extension.
    XCTAssertEqual(refusal(icon("file:///Users/alex/bin/deploy")), .program)
    XCTAssertEqual(refusal(icon("file:///Users/alex/bin/tidy.ps")), .program)
    // A document a script runner opens by default.
    XCTAssertEqual(refusal(icon("file:///Users/alex/Notes/plan.ipynb")), .program)
  }

  /// The final review: an internet location file (.inetloc, .webloc, .url, …; Finder hides the extension) opens the address inside it
  /// with whatever app that address's scheme names — ssh:// in Terminal, x-apple.systempreferences: in System Settings, shortcuts://run-
  /// shortcut… — which the helper can't know without reading the file. Refused as a program, by its extension or by its type.
  func testAnInternetLocationIsNeverOpened() {
    for ext in ["inetloc", "webloc", "url", "afploc", "ftploc", "mailloc", "newsloc", "fileloc", "webbookmark", "WEBLOC"] {
      let url = "file:///Users/alex/Downloads/Invoice.\(ext)"
      XCTAssertEqual(refusal(icon(url)), .program, url)
      // Refused by the extension alone, on a Mac whose Launch Services doesn't know the type.
      XCTAssertEqual(refusal(icon(url), describe: { _ in FinderOpening(types: ["dyn.x", "public.data"], opener: nil) }), .program, url)
    }
    // By its type, whatever its extension: anything that is an internet location or a stored address.
    XCTAssertEqual(refusal(icon("file:///Users/alex/Downloads/Invoice.sitelink")), .program)
    XCTAssertEqual(refusal(icon("file:///Users/alex/Downloads/Invoice.x"), describe: { _ in
      FinderOpening(types: ["com.example.x", "public.stored-url", "public.data"], opener: "com.apple.Preview")
    }), .program)
    XCTAssertEqual(refusal(icon("file:///Users/alex/Downloads/Invoice.x"), describe: { _ in
      FinderOpening(types: ["com.example.x", "com.microsoft.internet-shortcut", "public.data"], opener: nil)
    }), .program)
  }

  func testADocumentANeverListedAppOpensIsNotOpened() {
    XCTAssertEqual(refusal(icon("file:///Users/alex/Documents/Logins.vault")), .never)
  }

  func testFoldersAndDocumentsGo() {
    for url in ["file:///Users/alex/Documents/Harbor/", "file:///Users/alex/Documents/v1.2/", "file:///", "file:///Volumes/Scratch/",
                "file:///Users/alex/Documents/Report.pdf", "file:///Users/alex/Documents/notes.txt", "file:///Users/alex/Documents/Letter.rtfd/",
                "file:///Users/alex/Documents/data.unknownext"] {
      XCTAssertNil(refusal(icon(url)), url)
    }
    // A list view's row names the address on the row; the cell and its text under it have none.
    let listRow = [AXNode(role: text, parent: .value(1)), AXNode(role: cell, parent: .value(2)),
                   AXNode(role: row, url: .value("file:///Users/alex/Documents/Harbor/"), parent: .value(3)), AXNode(role: outline, parent: .value(4)),
                   AXNode(role: window)]
    XCTAssertNil(refusal(listRow))
    var appRow = listRow
    appRow[2].url = .value("file:///Applications/Tempo.app/")
    XCTAssertEqual(refusal(appRow), .app)
  }

  func testNoItemThereGoes() {
    // The window's own background, and layout with nothing above it: nothing is opened there.
    XCTAssertNil(refusal([AXNode(role: scroll, parent: .value(1)), AXNode(role: window)]))
    XCTAssertNil(refusal([AXNode(role: .value("AXSplitGroup"), parent: .value(1)), AXNode(role: window)]))
    XCTAssertNil(refusal([AXNode(role: group)]))   // nothing above it, no item on the way
    XCTAssertNil(refusal([AXNode(role: group, parent: .value(1)), AXNode(role: scroll, parent: .value(2)), AXNode(role: window)]))
  }

  /// The re-review: a drop (or a double-click) on a view's own empty area — the list, the outline, the column — is under the view
  /// itself, with no address: it moves the item into the folder shown, and opens nothing. It goes.
  func testAViewsOwnEmptyAreaGoes() {
    for view in ["AXOutline", "AXList", "AXBrowser", "AXTable", "AXGrid"] {
      XCTAssertNil(refusal([AXNode(role: .value(view), parent: .value(1)), AXNode(role: scroll, parent: .value(2)), AXNode(role: window)]), view)
      XCTAssertNil(refusal([AXNode(role: .value(view), parent: .value(1)), AXNode(role: scroll, parent: .value(2)),
                            AXNode(role: .value("AXSplitGroup"), parent: .value(3)), AXNode(role: window)]), view)
    }
    // A column view's column: its list inside the browser, with only a scroll area between them.
    XCTAssertNil(refusal([AXNode(role: .value("AXList"), parent: .value(1)), AXNode(role: scroll, parent: .value(2)),
                          AXNode(role: .value("AXBrowser"), parent: .value(3)), AXNode(role: scroll, parent: .value(4)), AXNode(role: window)]))
    // The same view reached from one of its items with no address is not its empty area.
    XCTAssertEqual(refusal([AXNode(role: group, parent: .value(1)), AXNode(role: .value("AXList"), parent: .value(2)),
                            AXNode(role: scroll, parent: .value(3)), AXNode(role: window)]), .unreadable)
  }

  /// The re-review: anything with no address that isn't a view's empty area or layout is refused — a toolbar's button (an app the owner
  /// put in Finder's toolbar opens what is dropped on it), a tab, a role the helper doesn't know.
  func testAControlOrAnUnknownRoleWithNoAddressIsNotOpened() {
    XCTAssertEqual(refusal([AXNode(role: button, parent: .value(1)), AXNode(role: toolbar, parent: .value(2)), AXNode(role: window)]), .unreadable)
    XCTAssertEqual(refusal([AXNode(role: group, parent: .value(1)), AXNode(role: toolbar, parent: .value(2)), AXNode(role: window)]), .unreadable)
    XCTAssertEqual(refusal([AXNode(role: .value("AXRadioButton"), parent: .value(1)), AXNode(role: .value("AXTabGroup"), parent: .value(2)), AXNode(role: window)]), .unreadable)
    XCTAssertEqual(refusal([AXNode(role: .value("AXUnknown"), parent: .value(1)), AXNode(role: window)]), .unreadable)
    XCTAssertEqual(refusal([AXNode(role: .absent, parent: .value(1)), AXNode(role: window)]), .unreadable)
    // A toolbar app that does name its address is refused as the app it is.
    XCTAssertEqual(refusal([AXNode(role: button, url: .value("file:///Applications/Utilities/Terminal.app/"), parent: .value(1)),
                            AXNode(role: toolbar, parent: .value(2)), AXNode(role: window)]), .app)
  }

  func testWhatCantBeReadIsNotOpened() {
    // An icon, a row, the list they are in, with no address anywhere up to the window.
    XCTAssertEqual(refusal([AXNode(role: image, parent: .value(1)), AXNode(role: group, parent: .value(2)), AXNode(role: window)]), .unreadable)
    XCTAssertEqual(refusal([AXNode(role: text, parent: .value(1)), AXNode(role: cell, parent: .value(2)), AXNode(role: row, parent: .value(3)),
                            AXNode(role: outline, parent: .value(4)), AXNode(role: window)]), .unreadable)
    // A read that failed on the way up is never "nothing there".
    var failedRole = icon("file:///Users/alex/Documents/Harbor/")
    failedRole[0].role = .failed
    XCTAssertEqual(refusal(failedRole), .unreadable)
    var failedURL = icon("file:///Users/alex/Documents/Harbor/")
    failedURL[1].url = .failed
    XCTAssertEqual(refusal(failedURL), .unreadable)
    var failedParent = [AXNode(role: button, parent: .failed)]
    XCTAssertEqual(refusal(failedParent), .unreadable)
    failedParent[0].parent = .value(0)   // a loop runs out of steps
    XCTAssertEqual(refusal(failedParent, maxSteps: 4), .unreadable)
    // An address that isn't a file's; Launch Services with no answer.
    XCTAssertEqual(refusal(icon("smb://nas.local/Harbor/")), .unreadable)
    XCTAssertEqual(refusal(icon("not a url")), .unreadable)
    XCTAssertEqual(refusal(icon("file:///Users/alex/Documents/Report.pdf"), describe: { _ in nil }), .unreadable)
  }

  /// The final review: the item a double click opens is read before its first click, and that click can bring another item under the
  /// point (a column view opening the folder's column and scrolling left, a gallery's strip scrolling); a drop's is read before its
  /// press, and the drag can scroll the view under the drop point. So the item is read again right before the press or release that
  /// opens it: a double click's second press goes only on the very item the first read found; a drop is taken back when another item
  /// is plainly there (Accessibility at a drop point may answer through the drag's own image, so what it can't tell is left to the first
  /// read and the window check).
  func testWhatOpensIsReadAgainRightBeforeItOpens() {
    let describe = self.describe, never = self.never
    let read = { (nodes: [AXNode]) in self.read(nodes) }
    // The second read is two reads a moment apart; a still view reads the same both times.
    func again(_ first: [AXNode], _ now: [AXNode]?) -> FinderLookAgain {
      FinderRules.lookAgain(first: read(first), now: now.map(read), after: now.map(read), describe: describe, never: never)
    }
    let tools = icon("file:///Users/alex/Tools/"), setup = icon("file:///Users/alex/Tools/setup.command")
    let report = icon("file:///Users/alex/Tools/Report.pdf")
    let empty = [AXNode(role: .value("AXBrowser"), parent: .value(1)), AXNode(role: scroll, parent: .value(2)), AXNode(role: window)]
    XCTAssertEqual(again(tools, tools), .same)
    XCTAssertEqual(again(empty, empty), .same)
    XCTAssertEqual(again(tools, setup), .changed(.program))
    XCTAssertEqual(again(tools, report), .changed(nil))
    XCTAssertEqual(again(empty, report), .changed(nil))
    XCTAssertEqual(again(tools, empty), .noItem)    // no item where there was one
    XCTAssertEqual(again(tools, nil), .unknown)     // another process's element there (the drag's own image), or no hit
    var failed = tools
    failed[1].url = .failed
    XCTAssertEqual(again(tools, failed), .unknown)
    XCTAssertEqual(again(empty, [AXNode(role: image, parent: .value(1)), AXNode(role: group, parent: .value(2)), AXNode(role: window)]), .unknown)

    // A double click's second press only on the very item; anything else is refused (its first click went: `partial`).
    XCTAssertNil(FinderRules.lookAgainRefusal(.same, at: .secondPress))
    XCTAssertEqual(FinderRules.lookAgainRefusal(.changed(.program), at: .secondPress)?.failure.code, .opensItem)
    XCTAssertEqual(FinderRules.lookAgainRefusal(.changed(.program), at: .secondPress)?.item, "program")
    XCTAssertEqual(FinderRules.lookAgainRefusal(.changed(nil), at: .secondPress)?.failure.code, .stale)
    XCTAssertNil(FinderRules.lookAgainRefusal(.changed(nil), at: .secondPress)?.item)
    XCTAssertEqual(FinderRules.lookAgainRefusal(.unknown, at: .secondPress)?.failure.code, .opensItem)
    XCTAssertEqual(FinderRules.lookAgainRefusal(.unknown, at: .secondPress)?.item, "unreadable")
    XCTAssertEqual(FinderRules.lookAgainRefusal(.noItem, at: .secondPress)?.item, "unreadable")
    // A drop, taken back only when another item is plainly there.
    XCTAssertNil(FinderRules.lookAgainRefusal(.same, at: .drop))
    XCTAssertEqual(FinderRules.lookAgainRefusal(.changed(.app), at: .drop)?.item, "app")
    XCTAssertEqual(FinderRules.lookAgainRefusal(.changed(nil), at: .drop)?.failure.code, .stale)
    XCTAssertNil(FinderRules.lookAgainRefusal(.unknown, at: .drop))
    // The re-check's review: no item where the first read found one — the view scrolled, or a folder spring-loaded, and the drop
    // would move the file into the folder shown, not the one Claude aimed at — is another target: taken back.
    XCTAssertEqual(FinderRules.lookAgainRefusal(.noItem, at: .drop)?.failure.code, .stale)
    XCTAssertNil(FinderRules.lookAgainRefusal(.noItem, at: .drop)?.item)
    XCTAssertNil(FinderRules.lookAgainRefusal(again(empty, empty), at: .drop))   // aimed at the view's empty area, still there: it goes
  }

  /// The re-check's review: the window or the application itself as the very element under the point is not a view's empty area.
  /// Before the first event it is the window's own frame, and goes as before; at a second read it may be the drag's own image —
  /// Finder's, the drag's source — answering with Finder's window or application, which says nothing of what lies under it: `unknown`
  /// (a drop goes on the first read and the window check, a second press and where a drag lets go are refused), never `noItem`, which
  /// a drop now takes back and a let-go waits out.
  func testTheWindowItselfUnderThePointIsNeverTakenForNoItemOnASecondRead() {
    let describe = self.describe, never = self.never
    let app = AXRead<String>.value(FinderRules.applicationRole)
    let bareWindow = [AXNode(role: window)], bareApp = [AXNode(role: app)]
    XCTAssertEqual(read(bareWindow), FinderRead(windowItself: true, complete: true))
    XCTAssertEqual(read(bareApp), FinderRead(windowItself: true, complete: true))
    XCTAssertFalse(read([AXNode(role: scroll, parent: .value(1)), AXNode(role: window)]).windowItself)   // reached from inside: layout
    XCTAssertFalse(read(icon("file:///Users/alex/Tools/")).windowItself)
    XCTAssertNil(refusal(bareWindow))   // before the first event: the window's own frame, as before
    func again(_ first: [AXNode], _ now: [AXNode], _ after: [AXNode]) -> FinderLookAgain {
      FinderRules.lookAgain(first: read(first), now: read(now), after: read(after), describe: describe, never: never)
    }
    let report = icon("file:///Users/alex/Tools/Report.pdf")
    let empty = [AXNode(role: .value("AXList"), parent: .value(1)), AXNode(role: scroll, parent: .value(2)), AXNode(role: window)]
    XCTAssertEqual(again(report, bareApp, bareApp), .unknown)      // an item there first, now only Finder itself: maybe the drag's image
    XCTAssertEqual(again(report, bareWindow, bareWindow), .unknown)
    XCTAssertEqual(again(empty, bareWindow, bareWindow), .unknown)    // a view's empty area first
    XCTAssertEqual(again(bareWindow, bareWindow, bareWindow), .same)  // the window's own frame both times (a window dragged by it)
    XCTAssertEqual(again(report, bareWindow, empty), .moved)          // the two reads disagree
    XCTAssertEqual(again(report, empty, empty), .noItem)
    XCTAssertNil(FinderRules.lookAgainRefusal(.unknown, at: .drop))
    XCTAssertEqual(FinderRules.lookAgainRefusal(.unknown, at: .letGo)?.item, "unreadable")
  }

  /// The final review's re-check: a drag taken back or stopped is let go where it started, and the drag can bring another item under
  /// that point too (the list autoscrolling under a drop point near its edge, a folder spring-loading while it hovered): a release
  /// there moves the file into that folder or opens it with that app. So the start is read before the first event — only what can't be
  /// read is refused, an item or a control with no address among it: dragging an app moves it — and the release there goes only on the
  /// very item, holding still (or, where the drag started on no item, no item still).
  func testWhereADragLetsGoIsHeldToTheItemItStartedOn() {
    // Before the first event: anything readable goes, an app or a script included; what can't be read doesn't.
    XCTAssertNil(FinderRules.startRefusal(read(icon("file:///Users/alex/Downloads/setup.command"))))
    XCTAssertNil(FinderRules.startRefusal(read(icon("file:///Applications/Tempo.app/"))))
    XCTAssertNil(FinderRules.startRefusal(read([AXNode(role: .value("AXList"), parent: .value(1)), AXNode(role: scroll, parent: .value(2)), AXNode(role: window)])))
    XCTAssertNil(FinderRules.startRefusal(read([AXNode(role: window)])))   // the window's own frame (a window dragged by it)
    XCTAssertEqual(FinderRules.startRefusal(nil), .unreadable)   // nothing of Finder's there
    var failed = icon("file:///Users/alex/Downloads/setup.command")
    failed[1].url = .failed
    XCTAssertEqual(FinderRules.startRefusal(read(failed)), .unreadable)
    var placeless = icon("file:///Users/alex/Downloads/setup.command")
    placeless[1].frame = .absent
    XCTAssertEqual(FinderRules.startRefusal(read(placeless)), .unreadable)
    // The re-check's review: an item or a control with no address — a toolbar's button, a tab, a sidebar row Finder names no address
    // for, an icon with none, a toolbar item's label — can't be held to anything where the drag lets go (it reads `unknown` there,
    // every time: a take-back or a stop waited half a second over it and said it may have dropped), so it is refused before the first
    // event, as what can't be read.
    let toolbarButton = [AXNode(role: button, parent: .value(1)), AXNode(role: toolbar, parent: .value(2)), AXNode(role: window)]
    let sidebarRow = [AXNode(role: text, parent: .value(1)), AXNode(role: cell, parent: .value(2)), AXNode(role: row, parent: .value(3)),
                      AXNode(role: outline, parent: .value(4)), AXNode(role: scroll, parent: .value(5)), AXNode(role: window)]
    let staticText = AXRead<String>.value("AXStaticText")
    for nodes in [toolbarButton,
                  [AXNode(role: .value("AXRadioButton"), parent: .value(1)), AXNode(role: .value("AXTabGroup"), parent: .value(2)), AXNode(role: window)],
                  sidebarRow, [AXNode(role: image, parent: .value(1)), AXNode(role: group, parent: .value(2)), AXNode(role: .value("AXList"), parent: .value(3)), AXNode(role: window)],
                  // A toolbar item's label, and its group: may be an app the owner put there (a click on the label opens it).
                  [AXNode(role: staticText, parent: .value(1)), AXNode(role: group, parent: .value(2)), AXNode(role: toolbar, parent: .value(3)), AXNode(role: window)],
                  [AXNode(role: staticText, parent: .value(1)), AXNode(role: toolbar, parent: .value(2)), AXNode(role: window)],
                  [AXNode(role: group, parent: .value(1)), AXNode(role: toolbar, parent: .value(2)), AXNode(role: window)],
                  // A text in a group or a scroll area is some item's label, not the window's title (straight under the window).
                  [AXNode(role: staticText, parent: .value(1)), AXNode(role: group, parent: .value(2)), AXNode(role: window)],
                  [AXNode(role: staticText, parent: .value(1)), AXNode(role: scroll, parent: .value(2)), AXNode(role: window)],
                  // A scroll bar inside a view is no chrome of the window's.
                  [AXNode(role: .value("AXScrollBar"), parent: .value(1)), AXNode(role: outline, parent: .value(2)), AXNode(role: window)]] {
      XCTAssertEqual(FinderRules.startRefusal(read(nodes)), .unreadable, "\(nodes.map(\.role))")
      XCTAssertFalse(read(nodes).chrome, "\(nodes.map(\.role))")
      // …which is what the let-go would have found: never the same item.
      XCTAssertEqual(FinderRules.lookAgain(first: read(nodes), now: read(nodes), after: read(nodes), describe: describe, never: never), .unknown)
    }
    // The fourth review: the window's own chrome outside any view carries no file — the toolbar's own area (a Finder window is dragged
    // by it; refusing it left no drag that moves one), the title straight under the window, a scroll bar and its knob, a split view's
    // divider, the status bar's icon-size slider. It starts, held to the window alone where it lets go (`heldAtStart`: a second read
    // there is `unknown` every time), and a double-click there, or a drop there from a file, is still refused (a drop there from chrome
    // goes: the fifth review, `testADragFromTheWindowsOwnChromeMayEndOnChrome`).
    let chrome: [[AXNode]] = [
      [AXNode(role: toolbar, parent: .value(1)), AXNode(role: window)],
      [AXNode(role: staticText, parent: .value(1)), AXNode(role: window)],
      [AXNode(role: .value("AXValueIndicator"), parent: .value(1)), AXNode(role: .value("AXScrollBar"), parent: .value(2)), AXNode(role: scroll, parent: .value(3)),
       AXNode(role: .value("AXSplitGroup"), parent: .value(4)), AXNode(role: window)],
      [AXNode(role: .value("AXScrollBar"), parent: .value(1)), AXNode(role: scroll, parent: .value(2)), AXNode(role: window)],
      [AXNode(role: .value("AXSplitter"), parent: .value(1)), AXNode(role: .value("AXSplitGroup"), parent: .value(2)), AXNode(role: window)],
      [AXNode(role: .value("AXValueIndicator"), parent: .value(1)), AXNode(role: .value("AXSlider"), parent: .value(2)), AXNode(role: group, parent: .value(3)), AXNode(role: window)],
    ]
    for nodes in chrome {
      XCTAssertTrue(read(nodes).chrome, "\(nodes.map(\.role))")
      XCTAssertNil(FinderRules.startRefusal(read(nodes)), "\(nodes.map(\.role))")
      XCTAssertFalse(FinderRules.heldAtStart(read(nodes)), "\(nodes.map(\.role))")
      XCTAssertEqual(refusal(nodes), .unreadable, "a double-click there: \(nodes.map(\.role))")
      XCTAssertEqual(FinderRules.refusal(read(nodes), from: read(icon("file:///Users/alex/Harbor/A.txt")), describe: describe, never: never),
                     .unreadable, "a file dropped there: \(nodes.map(\.role))")
    }
    // Chrome under the window only: with nothing above it, or the application above it, it is not the window's.
    XCTAssertFalse(read([AXNode(role: toolbar)]).chrome)
    XCTAssertEqual(FinderRules.startRefusal(read([AXNode(role: toolbar, parent: .value(1)), AXNode(role: .value(FinderRules.applicationRole))])), .unreadable)
    // In another file manager, its toolbar's own area and a scroll bar too — not what a group holds (a group is an item there).
    func other(_ nodes: [AXNode]) -> FinderRead {
      FinderRules.readPoint(from: 0, knownLayout: false, role: { nodes[$0].role }, url: { nodes[$0].url }, frame: { nodes[$0].frame }, parent: { nodes[$0].parent })
    }
    XCTAssertNil(FinderRules.startRefusal(other(chrome[0])))
    XCTAssertNil(FinderRules.startRefusal(other(chrome[3])))
    XCTAssertEqual(FinderRules.startRefusal(other(chrome[5])), .unreadable)
    // What is held where it lets go: an item, a view's empty area, the window's own frame.
    XCTAssertTrue(FinderRules.heldAtStart(read(icon("file:///Users/alex/Downloads/setup.command"))))
    XCTAssertTrue(FinderRules.heldAtStart(read([AXNode(role: window)])))
    // Another file manager's group is an item wherever it is (its layout isn't known): refused there too.
    let cellGroup = [AXNode(role: group, parent: .value(1)), AXNode(role: scroll, parent: .value(2)), AXNode(role: window)]
    XCTAssertNil(FinderRules.startRefusal(read(cellGroup)))
    XCTAssertEqual(FinderRules.startRefusal(FinderRules.readPoint(from: 0, knownLayout: false, role: { cellGroup[$0].role },
                                                                   url: { cellGroup[$0].url }, frame: { cellGroup[$0].frame },
                                                                   parent: { cellGroup[$0].parent })), .unreadable)
    // Everything that does start goes where it lets go when nothing changed there: the very item, the view's empty area, the window.
    let starts = [icon("file:///Users/alex/Downloads/setup.command"), [AXNode(role: .value("AXList"), parent: .value(1)), AXNode(role: scroll, parent: .value(2)), AXNode(role: window)], [AXNode(role: window)]]
    for nodes in starts {
      XCTAssertNil(FinderRules.startRefusal(read(nodes)))
      XCTAssertEqual(FinderRules.lookAgain(first: read(nodes), now: read(nodes), after: read(nodes), describe: describe, never: never), .same)
    }
    // Where it lets go: the very item, holding still (or, where it started on no item, no item still) — nothing else.
    XCTAssertNil(FinderRules.lookAgainRefusal(.same, at: .letGo))
    // No item where the drag started on one (the re-check's review: a folder that spring-loaded while the helper waited over it
    // shows its own contents there, and a release on their empty area moves the file into it): refused, named as another item.
    XCTAssertEqual(FinderRules.lookAgainRefusal(.noItem, at: .letGo)?.failure.code, .stale)
    XCTAssertEqual(FinderRules.lookAgainRefusal(.noItem, at: .letGo)?.item, FinderRules.otherItem)
    XCTAssertEqual(FinderRules.lookAgainRefusal(.changed(.app), at: .letGo)?.item, "app")
    XCTAssertEqual(FinderRules.lookAgainRefusal(.changed(.program), at: .letGo)?.item, "program")
    // A folder there would take the file: refused too, and named.
    XCTAssertEqual(FinderRules.lookAgainRefusal(.changed(nil), at: .letGo)?.failure.code, .stale)
    XCTAssertEqual(FinderRules.lookAgainRefusal(.changed(nil), at: .letGo)?.item, FinderRules.otherItem)
    XCTAssertEqual(FinderRules.lookAgainRefusal(.moved, at: .letGo)?.item, FinderRules.otherItem)
    // What can't be told there is not taken for the item (at the start the drag's image may answer too): refused, and named.
    XCTAssertEqual(FinderRules.lookAgainRefusal(.unknown, at: .letGo)?.item, "unreadable")
  }

  /// The fifth review: the fourth review let a drag start on the window's own chrome, but its drop was still judged as a file's, and
  /// the window's chrome there — the toolbar a window is moved along, the scroll bar its knob runs along, a slider's track — names no
  /// address: `unreadable`, refused before anything moved. So "put these two Finder windows side by side", a drag along the toolbar,
  /// was refused "couldn't read the item at that point", right after `dragStartUnreadable` told the model to start there, and so was
  /// every knob or slider drag. Now the start is read first, and a drag from chrome, which carries no file, may end on chrome.
  /// Anything else at a drop from the title is judged as any drop is: a press on the title may yet take the window's own folder (its
  /// proxy icon shows under the pointer), and a drop onto an app's icon or a toolbar's button would open it. From other chrome it is
  /// held to the window's chrome under the pointer at the drop (the sixth review: `testADragFromChromeOtherThanTheTitleFollowsIt`).
  func testADragFromTheWindowsOwnChromeMayEndOnChrome() {
    let describe = self.describe, never = self.never
    let knobRole = AXRead<String>.value("AXValueIndicator"), barRole = AXRead<String>.value("AXScrollBar")
    let sliderRole = AXRead<String>.value("AXSlider")
    let toolbarArea = [AXNode(role: toolbar, parent: .value(1)), AXNode(role: window)]
    let title = [AXNode(role: .value("AXStaticText"), parent: .value(1)), AXNode(role: window)]
    let knob = [AXNode(role: knobRole, parent: .value(1)), AXNode(role: barRole, parent: .value(2)), AXNode(role: scroll, parent: .value(3)),
                AXNode(role: window)]
    let bar = [AXNode(role: barRole, parent: .value(1)), AXNode(role: scroll, parent: .value(2)), AXNode(role: window)]
    let sliderKnob = [AXNode(role: knobRole, parent: .value(1)), AXNode(role: sliderRole, parent: .value(2)), AXNode(role: group, parent: .value(3)),
                      AXNode(role: window)]
    let slider = [AXNode(role: sliderRole, parent: .value(1)), AXNode(role: group, parent: .value(2)), AXNode(role: window)]
    let divider = [AXNode(role: .value("AXSplitter"), parent: .value(1)), AXNode(role: .value("AXSplitGroup"), parent: .value(2)), AXNode(role: window)]
    let emptyView = [AXNode(role: .value("AXList"), parent: .value(1)), AXNode(role: scroll, parent: .value(2)), AXNode(role: window)]
    let toolbarButton = [AXNode(role: button, parent: .value(1)), AXNode(role: toolbar, parent: .value(2)), AXNode(role: window)]
    /// All Finder's rules say of a drag, before its first event (its start, then its drop) and at its drop (read again, `dropNow`
    /// there then — the drop point itself when not given: what the drag pressed didn't move): nil, it goes the whole way — nothing is
    /// read where it lets go at its start (`heldAtStart`).
    func drag(_ from: [AXNode], _ to: [AXNode], dropNow: [AXNode]? = nil, knownLayout: Bool = true) -> String? {
      Self.drag(from, to, dropNow: dropNow, knownLayout: knownLayout, describe: describe, never: never)
    }
    // A window moved sideways along its own toolbar, or by its title to a point on the toolbar; a scroll bar's knob along its bar (the
    // knob under the pointer at the drop); the status bar's slider knob along its track; a divider to a point on itself.
    XCTAssertNil(drag(toolbarArea, toolbarArea))
    XCTAssertNil(drag(title, toolbarArea))
    XCTAssertNil(drag(title, title))
    XCTAssertNil(drag(knob, bar, dropNow: knob))
    XCTAssertNil(drag(knob, knob))
    XCTAssertNil(drag(sliderKnob, slider, dropNow: sliderKnob))
    XCTAssertNil(drag(divider, divider))
    // In another file manager, its toolbar's own area and a scroll bar too.
    XCTAssertNil(drag(toolbarArea, toolbarArea, knownLayout: false))
    XCTAssertNil(drag(bar, bar, knownLayout: false))
    // It still ends where any drop may: a view's empty area, a folder, a document.
    XCTAssertNil(drag(toolbarArea, emptyView, dropNow: toolbarArea))
    XCTAssertNil(drag(toolbarArea, icon("file:///Users/alex/Harbor/"), dropNow: toolbarArea))
    XCTAssertNil(drag(toolbarArea, icon("file:///Users/alex/Harbor/Report.pdf"), dropNow: toolbarArea))
    // Anything else at a drop from the title is judged as any drop's, before anything moves: an app's icon, a program, a document a
    // never-listed app opens, a toolbar's button (an app the owner put there opens what is dropped on it), an icon with no address.
    // From other chrome it is held to the chrome at the drop instead (the sixth review): what the drag pressed not under the pointer
    // then, it is taken back, with why the point would be refused.
    XCTAssertEqual(drag(title, icon("file:///Applications/Tempo.app/")), "drop: app")
    XCTAssertEqual(drag(title, icon("file:///Users/alex/bin/deploy.command")), "drop: program")
    XCTAssertEqual(drag(title, icon("file:///Users/alex/Documents/Logins.vault")), "drop: never")
    XCTAssertEqual(drag(toolbarArea, icon("file:///Users/alex/bin/deploy.command")), "drop read again: opens_item program")
    XCTAssertEqual(drag(toolbarArea, icon("file:///Users/alex/Documents/Logins.vault")), "drop read again: opens_item never")
    XCTAssertEqual(drag(title, toolbarButton), "drop: unreadable")
    let iconWithNone = [AXNode(role: image, parent: .value(1)), AXNode(role: group, parent: .value(2)), AXNode(role: .value("AXList"), parent: .value(3)),
                        AXNode(role: window)]
    XCTAssertEqual(drag(title, iconWithNone), "drop: unreadable")
    XCTAssertEqual(drag(knob, iconWithNone), "drop read again: opens_item unreadable")
    // …and read again at the drop: another item come under it that is plainly there is taken back.
    XCTAssertEqual(drag(title, toolbarArea, dropNow: icon("file:///Applications/Tempo.app/")), "drop read again: opens_item app")
    // A file dragged onto chrome, a view's empty area dragged onto it, and a double-click there: refused, as before.
    XCTAssertEqual(drag(icon("file:///Users/alex/Harbor/A.txt"), toolbarArea), "drop: unreadable")
    XCTAssertEqual(drag(emptyView, bar), "drop: unreadable")
    XCTAssertEqual(drag([AXNode(role: window)], toolbarArea), "drop: unreadable")
    XCTAssertEqual(refusal(toolbarArea), .unreadable)
    // Chrome that isn't the window's (a scroll bar inside a view, a toolbar under the application) is no chrome at either end.
    let viewBar = [AXNode(role: barRole, parent: .value(1)), AXNode(role: outline, parent: .value(2)), AXNode(role: window)]
    XCTAssertEqual(drag(title, viewBar), "drop: unreadable")
    XCTAssertEqual(drag(toolbarArea, viewBar), "drop read again: opens_item unreadable")
    XCTAssertEqual(drag(viewBar, toolbarArea), "start: unreadable")
    // What can't be read at the drop is refused whatever the start (nothing of Finder's there is refused by AX.finderRefusal).
    var cut = toolbarArea
    cut[0].parent = .failed
    XCTAssertEqual(drag(toolbarArea, cut), "drop: unreadable")
    XCTAssertEqual(drag(title, cut), "drop: unreadable")
  }

  /// All Finder's rules say of a drag (`testADragFromTheWindowsOwnChromeMayEndOnChrome`, `testADragFromChromeOtherThanTheTitleFollowsIt`):
  /// its start, its drop before the first event, and its drop read again (`dropNow`, twice the same; the drop point itself when not
  /// given). nil: it goes; else where it stops and why (and, read again, the item named).
  static func drag(_ from: [AXNode], _ to: [AXNode], dropNow: [AXNode]? = nil, knownLayout: Bool = true,
                   describe: (FinderAddress) -> FinderOpening?, never: (String) -> String?) -> String? {
    let readIt = { (nodes: [AXNode]) in
      FinderRules.readPoint(from: 0, knownLayout: knownLayout, role: { nodes[$0].role }, url: { nodes[$0].url }, frame: { nodes[$0].frame },
                            parent: { nodes[$0].parent })
    }
    let start = readIt(from), end = readIt(to)
    if let refused = FinderRules.startRefusal(start) { return "start: \(refused.rawValue)" }
    if let refused = FinderRules.refusal(end, from: start, describe: describe, never: never) { return "drop: \(refused.rawValue)" }
    let held = FinderRules.chromeHold(end, from: start, describe: describe, never: never)
    let now = readIt(dropNow ?? to)
    let look = FinderRules.lookAgain(first: end, now: now, after: now, heldToChrome: held, describe: describe, never: never)
    if let (failure, item) = FinderRules.lookAgainRefusal(look, at: .drop) {
      return "drop read again: \(failure.code.rawValue)" + (item.map { " \($0)" } ?? "")
    }
    return nil
  }

  /// The sixth review: a drag from the window's own chrome other than its title — the toolbar's own area, a scroll bar or its knob, a
  /// divider, a slider — carries nothing, and what it pressed moves with the pointer: the window along its toolbar, the divider with
  /// it. Its drop point, read before the move, is not what the release will be over. But the fifth review judged every end other than
  /// chrome as a file's drop before anything moved: a window moved sideways along its toolbar, the drag `dragStartUnreadable` tells the
  /// model to make, ended before the move over the view switcher or the search field and was refused `unreadable`, and a sidebar
  /// widened by its divider ended over Tempo.app's icon, `app`. Now such a drag may end anywhere a complete read found, and why a drop
  /// there would be refused is held to the drop's look instead: the window's chrome under the pointer in both reads then (what it
  /// pressed followed the pointer) goes; anything else — the refused item still there, nothing of Finder's, what can't be read — is
  /// `unmoved`, taken back. A drag from the title stays judged as any drop's: a press there may take the window's own folder.
  func testADragFromChromeOtherThanTheTitleFollowsIt() {
    let describe = self.describe, never = self.never
    func drag(_ from: [AXNode], _ to: [AXNode], dropNow: [AXNode]? = nil) -> String? {
      Self.drag(from, to, dropNow: dropNow, describe: describe, never: never)
    }
    let toolbarArea = [AXNode(role: toolbar, parent: .value(1)), AXNode(role: window)]
    let title = [AXNode(role: .value("AXStaticText"), parent: .value(1)), AXNode(role: window)]
    let divider = [AXNode(role: .value("AXSplitter"), parent: .value(1)), AXNode(role: .value("AXSplitGroup"), parent: .value(2)), AXNode(role: window)]
    let knob = [AXNode(role: .value("AXValueIndicator"), parent: .value(1)), AXNode(role: .value("AXScrollBar"), parent: .value(2)),
                AXNode(role: scroll, parent: .value(3)), AXNode(role: window)]
    // The toolbar's items: the view switcher's button, the search field (in its group).
    let toolbarButton = [AXNode(role: button, parent: .value(1)), AXNode(role: toolbar, parent: .value(2)), AXNode(role: window)]
    let searchField = [AXNode(role: text, parent: .value(1)), AXNode(role: group, parent: .value(2)), AXNode(role: toolbar, parent: .value(3)),
                       AXNode(role: window)]
    let sidebarRow = [AXNode(role: text, parent: .value(1)), AXNode(role: cell, parent: .value(2)), AXNode(role: row, parent: .value(3)),
                      AXNode(role: outline, parent: .value(4)), AXNode(role: scroll, parent: .value(5)), AXNode(role: window)]
    let tempo = icon("file:///Applications/Tempo.app/")
    // The title is told from the rest of the chrome: straight under the window, an AXStaticText.
    XCTAssertTrue(read(title).title)
    XCTAssertTrue(read(title).chrome)
    for nodes in [toolbarArea, divider, knob] {
      XCTAssertTrue(read(nodes).chrome, "\(nodes.map(\.role))")
      XCTAssertFalse(read(nodes).title, "\(nodes.map(\.role))")
    }
    XCTAssertFalse(read(searchField).title)
    // A window moved sideways along its toolbar, the end over a toolbar button or the search field before the move; a sidebar widened
    // by its divider, the end over an app's icon or a sidebar row; a knob past its bar over an item: the pressed chrome is under the
    // pointer at the drop, and it goes.
    XCTAssertNil(drag(toolbarArea, toolbarButton, dropNow: toolbarArea))
    XCTAssertNil(drag(toolbarArea, searchField, dropNow: toolbarArea))
    XCTAssertNil(drag(toolbarArea, tempo, dropNow: toolbarArea))
    XCTAssertNil(drag(divider, tempo, dropNow: divider))
    XCTAssertNil(drag(divider, sidebarRow, dropNow: divider))
    XCTAssertNil(drag(knob, icon("file:///Users/alex/bin/deploy.command"), dropNow: knob))
    // Nothing is refused before the first event but what can't be read.
    for (from, to) in [(toolbarArea, toolbarButton), (toolbarArea, searchField), (divider, tempo), (divider, sidebarRow)] {
      XCTAssertNil(FinderRules.refusal(read(to), from: read(from), describe: describe, never: never), "\(to.map(\.role))")
    }
    var cut = toolbarButton
    cut[1].parent = .failed
    XCTAssertEqual(FinderRules.refusal(read(cut), from: read(toolbarArea), describe: describe, never: never), .unreadable)
    // What the drag pressed didn't follow the pointer — the divider at the end of its travel, the window held back, or a press that
    // took the window's folder after all: the refused item still under the pointer, taken back and named.
    XCTAssertEqual(drag(toolbarArea, toolbarButton), "drop read again: opens_item unreadable")
    XCTAssertEqual(drag(toolbarArea, searchField), "drop read again: opens_item unreadable")
    XCTAssertEqual(drag(divider, tempo), "drop read again: opens_item app")
    XCTAssertEqual(drag(divider, sidebarRow), "drop read again: opens_item unreadable")
    // Another item there (the view scrolled), a view's empty area, nothing of Finder's there, a read cut short, or chrome in one read
    // alone: taken back too.
    XCTAssertEqual(drag(divider, tempo, dropNow: icon("file:///Users/alex/Harbor/G/")), "drop read again: opens_item app")
    let emptyView = [AXNode(role: .value("AXList"), parent: .value(1)), AXNode(role: scroll, parent: .value(2)), AXNode(role: window)]
    XCTAssertEqual(drag(toolbarArea, toolbarButton, dropNow: emptyView), "drop read again: opens_item unreadable")
    let held = FinderRules.chromeHold(read(tempo), from: read(divider), describe: describe, never: never)
    XCTAssertEqual(held, .app)
    func look(_ now: FinderRead?, _ after: FinderRead?) -> FinderLookAgain {
      FinderRules.lookAgain(first: read(tempo), now: now, after: after, heldToChrome: held, describe: describe, never: never)
    }
    XCTAssertEqual(look(read(divider), read(divider)), .same)
    XCTAssertEqual(look(nil, read(divider)), .unmoved(.app))
    XCTAssertEqual(look(read(divider), nil), .unmoved(.app))
    XCTAssertEqual(look(read(divider), read(tempo)), .unmoved(.app))
    XCTAssertEqual(look(read(cut), read(divider)), .unmoved(.app))
    // Without the hold, the same icon still there read `same`, and the drop went onto it.
    XCTAssertEqual(FinderRules.lookAgain(first: read(tempo), now: read(tempo), after: read(tempo), describe: describe, never: never), .same)
    XCTAssertEqual(FinderRules.lookAgainRefusal(.unmoved(.app), at: .drop)?.failure.code, .opensItem)
    XCTAssertEqual(FinderRules.lookAgainRefusal(.unmoved(.app), at: .drop)?.item, "app")
    // Nothing held: a drag from the title or from a file, an end on chrome, one a drop may land on anyway (a folder, a document, a
    // view's empty area), a read that isn't complete (refused before).
    XCTAssertNil(FinderRules.chromeHold(read(tempo), from: read(title), describe: describe, never: never))
    XCTAssertNil(FinderRules.chromeHold(read(tempo), from: read(icon("file:///Users/alex/Harbor/A.txt")), describe: describe, never: never))
    XCTAssertNil(FinderRules.chromeHold(read(tempo), from: nil, describe: describe, never: never))
    XCTAssertNil(FinderRules.chromeHold(read(toolbarArea), from: read(toolbarArea), describe: describe, never: never))
    XCTAssertNil(FinderRules.chromeHold(read(icon("file:///Users/alex/Harbor/G/")), from: read(toolbarArea), describe: describe, never: never))
    XCTAssertNil(FinderRules.chromeHold(read(icon("file:///Users/alex/Harbor/Report.pdf")), from: read(toolbarArea), describe: describe, never: never))
    XCTAssertNil(FinderRules.chromeHold(read(emptyView), from: read(toolbarArea), describe: describe, never: never))
    XCTAssertNil(FinderRules.chromeHold(read(cut), from: read(toolbarArea), describe: describe, never: never))
    // A drag from the title is judged as any drop's, before anything moves: a press there may take the window's own folder.
    XCTAssertEqual(drag(title, tempo, dropNow: toolbarArea), "drop: app")
    XCTAssertEqual(drag(title, toolbarButton, dropNow: toolbarArea), "drop: unreadable")
    XCTAssertEqual(drag(title, searchField, dropNow: toolbarArea), "drop: unreadable")
    XCTAssertEqual(drag(title, sidebarRow, dropNow: title), "drop: unreadable")
    // A file dragged there is judged as any drop's too.
    XCTAssertEqual(drag(icon("file:///Users/alex/Harbor/A.txt"), tempo), "drop: app")
    XCTAssertEqual(drag(icon("file:///Users/alex/Harbor/A.txt"), toolbarButton), "drop: unreadable")
  }

  /// The fourth review: the re-check's review took a drop back when no item was where its first read found one — aimed at another
  /// folder, the drop would move the file into the folder shown. That caught the commonest Finder drag too: A.txt onto folder G in
  /// the same window, where the approach set off the autoscroll and a gap between icons came under the drop point. Dropped there, the
  /// file stays in the folder it is in; taken back, it was let go where it started, where the same autoscroll had brought another
  /// icon, and after half a second over it (a folder spring-loads) released into it anyway. So the start's read names the scroll area
  /// holding it (`area`: a view's place, which its own scrolling doesn't move), the drop's second reads name theirs, and no item in
  /// that very scroll area is `ownView`: the drop goes. Another view's empty area — another window, another column — is still
  /// taken back.
  func testADropOntoTheEmptyAreaOfTheViewTheDragStartedInGoes() {
    let describe = self.describe, never = self.never
    let place = CGRect(x: 20, y: 60, width: 700, height: 480), column = CGRect(x: 240, y: 60, width: 220, height: 480)
    /// An icon in icon view, and a view's empty area, in a scroll area at `at`.
    func icon(_ url: String, in at: CGRect = place) -> [AXNode] {
      [AXNode(role: image, parent: .value(1)), AXNode(role: group, url: .value(url), parent: .value(2)),
       AXNode(role: .value("AXList"), parent: .value(3)), AXNode(role: scroll, parent: .value(4), frame: .value(at)), AXNode(role: window)]
    }
    func empty(in at: CGRect = place) -> [AXNode] {
      [AXNode(role: .value("AXList"), parent: .value(1), frame: .value(CGRect(x: 20, y: -300, width: 700, height: 1400))),
       AXNode(role: scroll, parent: .value(2), frame: .value(at)), AXNode(role: window)]
    }
    func read(_ nodes: [AXNode], area: Bool = true) -> FinderRead {
      FinderRules.readPoint(from: 0, area: area, role: { nodes[$0].role }, url: { nodes[$0].url }, frame: { nodes[$0].frame }, parent: { nodes[$0].parent })
    }
    // The start's read walks on past the address to the scroll area; a view's empty area passes it anyway. The view inside it moves
    // as it scrolls (its own frame), the scroll area doesn't. Not asked, nothing.
    let file = icon("file:///Users/alex/Harbor/A.txt"), folder = icon("file:///Users/alex/Harbor/G/")
    XCTAssertEqual(read(file).area, place)
    XCTAssertEqual(read(file).url, "file:///Users/alex/Harbor/A.txt")
    XCTAssertEqual(read(empty()).area, place)
    XCTAssertNil(read(file, area: false).area)
    XCTAssertNil(self.read(file).area)
    // A read of its place that fails leaves it unknown, and the read as it is.
    var placeless = file
    placeless[3].frame = .failed
    XCTAssertNil(read(placeless).area)
    XCTAssertTrue(read(placeless).complete)
    XCTAssertNil(read([AXNode(role: image, parent: .value(1)), AXNode(role: group, url: .value("file:///Users/alex/Harbor/A.txt"), parent: .value(2)), AXNode(role: window)]).area)
    func drop(_ now: [AXNode], startArea: CGRect?) -> FinderLookAgain {
      FinderRules.lookAgain(first: read(folder), now: read(now), after: read(now), startArea: startArea, describe: describe, never: never)
    }
    // Aimed at folder G, a gap of the start's own view under the drop point now: it goes.
    let start = read(file).area
    XCTAssertEqual(drop(empty(), startArea: start), .ownView)
    XCTAssertNil(FinderRules.lookAgainRefusal(.ownView, at: .drop))
    // Another view's empty area (another column, another window), or no start's view known: taken back as before.
    XCTAssertEqual(drop(empty(in: column), startArea: start), .noItem)
    XCTAssertEqual(drop(empty(), startArea: nil), .noItem)
    XCTAssertEqual(FinderRules.lookAgainRefusal(.noItem, at: .drop)?.failure.code, .stale)
    // The two reads a moment apart must both be in it.
    XCTAssertEqual(FinderRules.lookAgain(first: read(folder), now: read(empty(in: column)), after: read(empty()), startArea: start,
                                         describe: describe, never: never), .noItem)
    // Another item there is still another item; the very item still the same.
    XCTAssertEqual(drop(icon("file:///Users/alex/Harbor/Tools.app/"), startArea: start), .changed(.app))
    XCTAssertEqual(drop(folder, startArea: start), .same)
    // The sixth review: a drop aimed at a gap of the start's own view (no item there before the move either, read without its scroll
    // area as step 3c reads it), still a gap of it: `ownView` too — it goes as before, and a stop during that look lets go there
    // (InputRunTests). A gap of another view, or no start's view known, is `same`, as before.
    let gap = read(empty(), area: false)
    func aimedAtGap(_ now: [AXNode], startArea: CGRect?) -> FinderLookAgain {
      FinderRules.lookAgain(first: gap, now: read(now), after: read(now), startArea: startArea, describe: describe, never: never)
    }
    XCTAssertEqual(aimedAtGap(empty(), startArea: start), .ownView)
    XCTAssertEqual(aimedAtGap(empty(in: column), startArea: start), .same)
    XCTAssertEqual(aimedAtGap(empty(), startArea: nil), .same)
    XCTAssertEqual(FinderRules.lookAgain(first: gap, now: read(empty(in: column)), after: read(empty()), startArea: start,
                                         describe: describe, never: never), .same, "both reads must be in it")
    XCTAssertEqual(aimedAtGap(icon("file:///Users/alex/Harbor/Tools.app/"), startArea: start), .changed(.app))
    // Never anywhere else: a second press, or where a drag lets go, takes it as no item.
    XCTAssertEqual(FinderRules.lookAgainRefusal(.ownView, at: .secondPress)?.item, "unreadable")
    XCTAssertEqual(FinderRules.lookAgainRefusal(.ownView, at: .letGo)?.item, FinderRules.otherItem)
  }

  /// The final review's re-check: one read right before the second press can't tell a view still moving from a settled one — the
  /// first click set off a scroll (a column view scrolling left, a gallery's strip centring what was clicked), the item is found only
  /// slightly moved, the address matches, and between that read and the press the scroll brings its neighbour under the point. So the
  /// second read is two reads a moment apart, each with the item's place: the very item holding still is `same`; anything that moved
  /// between them is `moved`, which refuses the second press and takes a drop back.
  func testASecondReadWhileTheViewStillMovesIsNeverTheSame() {
    let describe = self.describe, never = self.never
    let tools = icon("file:///Users/alex/Tools/")
    var slid = tools
    slid[1].frame = .value(CGRect(x: 108, y: 200, width: 64, height: 80))   // 12 pt left: the strip still scrolling
    var nudged = tools
    nudged[1].frame = .value(CGRect(x: 120.5, y: 200, width: 64, height: 80))   // rounding, not motion
    let setup = icon("file:///Users/alex/Tools/setup.command")
    let empty = [AXNode(role: .value("AXBrowser"), parent: .value(1)), AXNode(role: scroll, parent: .value(2)), AXNode(role: window)]
    func again(_ first: [AXNode], _ now: [AXNode]?, _ after: [AXNode]?) -> FinderLookAgain {
      FinderRules.lookAgain(first: read(first), now: now.map { read($0) }, after: after.map { read($0) }, describe: describe, never: never)
    }
    XCTAssertEqual(again(tools, tools, tools), .same)
    XCTAssertEqual(again(tools, tools, nudged), .same)
    XCTAssertEqual(again(tools, tools, slid), .moved)          // the same address, found moving
    XCTAssertEqual(again(tools, slid, setup), .moved)          // another item came under the point between the two reads
    XCTAssertEqual(again(tools, tools, empty), .moved)
    XCTAssertEqual(again(empty, empty, tools), .moved)
    XCTAssertEqual(again(tools, setup, setup), .changed(.program))
    XCTAssertEqual(again(tools, tools, nil), .unknown)         // the read a moment later found nothing of Finder's there
    var failed = tools
    failed[1].frame = .failed
    XCTAssertEqual(again(tools, tools, failed), .unknown)      // a place that couldn't be read is a read cut short
    // Moving refuses the second press (its first click went: `partial`, main's CHANGED_MIDWAY) and takes a drop back.
    XCTAssertEqual(FinderRules.lookAgainRefusal(.moved, at: .secondPress)?.failure.code, .stale)
    XCTAssertEqual(FinderRules.lookAgainRefusal(.moved, at: .drop)?.failure.code, .stale)
    // An item whose place can't be read is refused before the first event: nothing could tell it holds still.
    var placeless = tools
    placeless[1].frame = .absent
    XCTAssertEqual(refusal(placeless), .unreadable)
    XCTAssertEqual(read(tools).frame, CGRect(x: 120, y: 200, width: 64, height: 80))
    XCTAssertNil(read(empty).frame)
  }

  func testAddresses() {
    XCTAssertEqual(FinderRules.address("file:///Users/alex/Documents/Harbor/"), FinderAddress(ext: "", directory: true))
    XCTAssertEqual(FinderRules.address("file:///Users/alex/Tempo.APP/"), FinderAddress(ext: "app", directory: true))
    XCTAssertEqual(FinderRules.address("file:///Users/alex/My%20Report.PDF"), FinderAddress(ext: "pdf", directory: false))
    XCTAssertEqual(FinderRules.address("file:///Users/alex/bin/deploy"), FinderAddress(ext: "", directory: false))
    XCTAssertNil(FinderRules.address("https://example.com/Tempo.app"))
    XCTAssertNil(FinderRules.address(""))
  }

  /// The wire's code and each refusal's `e.data.item` (wire.ts; main answers OPENS_ITEM or FINDER_UNREADABLE).
  func testTheRefusals() {
    XCTAssertEqual(HelperErrorCode.opensItem.rawValue, "opens_item")
    XCTAssertEqual([FinderRefusal.app, .program, .never, .unreadable].map(\.rawValue), ["app", "program", "never", "unreadable"])
    for refusal in [FinderRefusal.app, .program, .never, .unreadable] { XCTAssertEqual(refusal.failure.code, .opensItem) }
  }
}
