// What a double-click or a drop in Finder would open (docs/ARCHITECTURE.md §5.21, Phase C; the review's finding 14). The never list
// names apps by who owns the window under a point, and every Finder window is Finder's: once Finder may be clicked (the owner's standing
// rule), a double-click on an item opens it through Launch Services — an app, an AppleScript applet, an Automator app, a script or a
// .command file Terminal runs, an installer package, a document in an app Claude may never use — and so does a drop onto an app's icon.
// Another file manager does the same (ForkLift, Path Finder, Commander One, QSpace, Marta, Nimble Commander: `fileManagers`, the same
// lists as @shared/computer's FILE_MANAGERS; the final review's re-check), so everything below applies to them too, with one rule
// stricter: the helper knows Finder's layout, not theirs, so in them a group is an item wherever it is (a custom view's cell is often a
// bare group), and only a view's own area or scroll and split layout counts as no item (failing closed where they name no address).
// So, before a double-click or a drag's drop in Finder, the helper reads the item under the point through Accessibility (AX.finderRefusal:
// the element there, then its parents up to its window, for the first address, AXURL) and decides from that address ALONE — the file
// itself is never opened, listed or even looked at (a folder a privacy prompt guards would raise one for the helper): its extension, the
// type Launch Services gives it and every type that type conforms to, and the app it opens with by default (Opening.swift). Refused,
// `opens_item`, `e.data.item`:
//   - `app`        an application, by its extension or its type (an applet and an Automator app are applications too);
//   - `program`    what runs code or installs something when it is opened: an executable, a script, an AppleScript, an Automator
//                  workflow, a Terminal file, an installer package, a Java archive, a configuration profile, a Shortcut; an internet
//                  location or bookmark file (.inetloc, .webloc, .url, .fileloc and their kin: Finder opens the address inside with
//                  whatever app that address's scheme names — ssh:// in Terminal, System Settings' own scheme, a
//                  shortcuts:// run —, and the helper never reads the file to know which; the final review); a file with no
//                  extension (an executable usually has none, and Terminal runs one); a document a terminal or a script runner opens;
//   - `never`      a document whose default app the never list names (Script Editor, Installer, System Settings, a password manager);
//   - `unreadable` a read that failed on the way up, an address that isn't a file's, or — with no address anywhere up to the window —
//                  anything but a view's own empty area: an item (an icon, a row, a cell, a group inside a view), a control (a toolbar
//                  button, which may be an app the owner put there and opens what is dropped on it; a tab, the path bar), or a role
//                  the helper doesn't know (failing closed; the re-review of the review's fixes).
// A folder (an address that ends in "/" and isn't a package) goes, and so does a document an app Claude may use opens by default, and a
// point on no item at all: a view's own empty area (the outline, list, browser, table or grid itself is what is under the point — a drop
// there moves the item into the folder shown, a double-click opens nothing; the re-review), or only layout around it (a scroll area, a
// split group, a group outside any view), up to the window.
// Read again right before the press or release that opens it (`lookAgain`; the final review): a double click's first click can bring
// another item under the point (a column view opening the folder's column and scrolling left, a gallery's strip scrolling), and a drag
// can scroll the view under its drop point. A double click's second press goes only on the very item the first read found (another
// item, or what can't be told, refuses it: its first click went, `partial`); a drop is taken back when another item is plainly there —
// an address other than the first read's — or no item is where the first read found one (a view's own empty area: the view scrolled or
// spring-loaded a folder, and the drop would move the file into the folder shown; the re-check's review) — unless that is the very
// view the drag started in, its scroll area where it was (`ownView`, `FinderRead.area`: the file is already in the folder it shows,
// and a take-back let go where the same autoscroll had brought another item; the fourth review) —, and what the second
// read can't tell is left to the first read and the window check (at a drop Accessibility may answer through the drag's own image —
// another process's element, or Finder's own window or application element itself, `windowItself`, never taken for a view's empty
// area; TF 5.17 "to verify live"). That second read is two, `settleMs` apart, each with the item's place (its frame, read with its
// address): a view still moving under the point — a scroll the first click set off, which one read can't tell from a settled one, and
// which can bring another item under the point between the read and the press — reads `moved`, never `same` (the final review's
// re-check), and refuses the second press or takes the drop back. An item whose place can't be read is refused before the first event
// (`unreadable`), since nothing could then tell it holds still.
// A drag's start is an opening point too (the final review's re-check): a drag taken back, or stopped, is let go where it started
// (InputRun.letGo), and the drag itself — the list autoscrolling under a drop point near its edge, a folder spring-loading while it
// hovered — can bring another item under the start as well: a release there then moves the file into that folder or opens it with
// that app. So the item at the start is read before the first event (`startRefusal`: only what can't be read is refused — dragging
// an app moves it, it doesn't open it —, an item or a control with no address among it: a toolbar's button, a tab, a sidebar row
// Finder names no address for, which no second read could hold the release to; the re-check's review — but not the window's own
// chrome outside any view, the toolbar's own area, the title, a scroll bar, a divider, which carries no file and is held to the
// window alone where it lets go: `FinderRead.chrome`, `heldAtStart`; the fourth review — and whose drop on the window's chrome is no
// item, read after the start: `refusal`'s `from`; the fifth review; from chrome other than the title, what it pressed follows the
// pointer, and a drop point that would be refused is held to the window's chrome under the pointer at the drop instead: `chromeHold`;
// the sixth review), and read again before the release there:
// it goes only on the very item the drag started on,
// holding still, or, where the drag started on no item, on no item still; anything else — another item, no item where the drag
// started on one (a spring-loaded folder's empty area: the file would move into it), what can't be told — is waited out like a window
// over the start, and released there all the same once the wait is up, and said (`dropCovered`, `droppedOnItem`, the item read
// last), never as taken back.
// Left as it is (TF 5.17 "to verify live", the instructions say it to the model): a drag from the window's title whose drop lies over
// an app's icon, a program or an item or a control with no address — refused as any drop there, since a press on the title may take
// the window's own folder (the fifth review; from other chrome such a drop goes when the window's chrome is under the pointer at the
// drop: the sixth review); whether Accessibility reads a window's chrome under the pointer during and right after the drag that moves
// it (if not, such a drag is taken back); a single click on an app the owner put in Finder's
// sidebar or toolbar; File › Open and Open With (the menu tool, a context menu); ⌘O and ⌘↓ once keys exist; whether Finder names every
// item's address in each of its views, and whether each view's empty area is the view itself; an alias or a symbolic link, judged by
// its own name — Finder opens what it points to, and telling a link from its target would mean reading the item itself, which a
// folder's privacy prompt guards (Downloads, Desktop, Documents): unless Finder's AXURL names the target, a link renamed `Report.pdf`
// to an app or a script goes as a PDF (the final review; to verify live which address Finder names); whether each other file manager
// names its items' addresses at all (where one doesn't, its double-clicks and drops on items are refused `unreadable`). Pure: AX.swift
// reads, Opening.swift asks Launch Services, Input.swift asks only in Finder and the other file managers.

import CoreGraphics
import Foundation

/// Why a double-click or a drop at a point in Finder is refused (`e.data.item`).
public enum FinderRefusal: String, Equatable, Sendable {
  case app
  case program
  case never
  case unreadable

  public var failure: HelperFailure {
    switch self {
    case .app: return HelperFailure(.opensItem, "That would open an application from a file manager: never done.")
    case .program: return HelperFailure(.opensItem, "That would run a program, a script or an installer from a file manager: never done.")
    case .never: return HelperFailure(.opensItem, "That would open the item in an app Claude may never use: never done.")
    case .unreadable: return HelperFailure(.opensItem, "What is at that point in the file manager could not be read, so the helper won't open it.")
    }
  }
}

/// A second read of the item at an action's opening point, right before the press or release that opens it, against the first read
/// (before the first event): FinderRules.lookAgain.
public enum FinderLookAgain: Equatable, Sendable {
  /// The very item the first read found (the same address), or still no item where there was none — and holding still: two reads a
  /// moment apart agree on it and on its place.
  case same
  /// What is under the point is moving: the two reads a moment apart disagree — the item's place, or which item (a view scrolling).
  case moved
  /// No item now where the first read found one: a view's own empty area, or layout (the item moved away, the view scrolled, or a
  /// folder spring-loaded in the same window). Another target, like another item: a drop there is taken back, and where a drag lets go
  /// it is waited out (the re-check's review).
  case noItem
  /// No item now at a drop, in the very view the drag started in — its scroll area where it was before the first event, in both reads
  /// (`FinderRead.area`; the fourth review) —, where the first read found one, or none (a drop aimed at a gap of that view; the sixth
  /// review): the file is already in the folder that view shows, so a drop there leaves it where it is (or moves it into the folder the
  /// drop was aimed at, spring-loaded in place). It goes, as `same` would; taking it back instead let go where the drag started, where
  /// the same autoscroll had brought another item, and so did a stop during that look (InputRun's `dropInOwnView`; the fifth review).
  case ownView
  /// Another item, by its address (an address other than the first read's, or one where there was none); with why it would be
  /// refused on its own (nil: a folder or a document an app Claude may use opens).
  case changed(FinderRefusal?)
  /// Nothing that says which item is there now: a read that failed or was cut short, another process's element under the point (at a
  /// drop, the drag's own image), the window or the application itself under the point where the first read found something inside
  /// the window (`FinderRead.windowItself`: at a drop or a drag's start, maybe Finder's own drag image answering), or an item or a
  /// control with no address.
  case unknown
  /// At the drop of a drag from the window's own chrome other than its title, aimed where a drop is refused (`chromeHold`; the sixth
  /// review): the window's chrome is not what is under the pointer now, in both reads — what the drag pressed didn't move with the
  /// pointer (a divider or a knob at the end of its travel, a window the screen held back, or a press that took the window's folder
  /// after all: TF 5.17 "to verify live"), so the release would land on what lay there before the move, refused as any drop there
  /// (the refusal it carries). The drop is taken back. What can't be read counts as that too.
  case unmoved(FinderRefusal)
}

/// Which release or press a second read is for: a double click's second press, a drag's drop, or where a drag lets go at its start.
public enum FinderMoment: Equatable, Sendable {
  case secondPress
  case drop
  case letGo
}

/// What the walk up from the element under a point in Finder found.
public struct FinderRead: Equatable, Sendable {
  /// The first address on the way up (the item's), if any.
  public var url: String?
  /// Where that item is (the frame of the element that names the address, in global points), read with it; nil with no address, or
  /// when the element has none.
  public var frame: CGRect?
  /// Something that may be an item or a control was passed with no address: anything but a view's own empty area and the layout
  /// around it (FinderRules.readPoint).
  public var itemWithoutAddress = false
  /// The element under the point was itself the window or the application: nothing inside the window answered there. Before the first
  /// event that is the window's own frame; at a second read it may be the drag's own image — Finder's, since the drag started in
  /// Finder — answering with Finder's window or application, which says nothing of what is under it (`lookAgain`: `unknown`, never
  /// a view's empty area; the re-check's review).
  public var windowItself = false
  /// With no address, the element under the point is the window's own chrome, outside any view, and only layout lies between it and
  /// the window (`chromeRoles`: the toolbar's own area, the window's title straight under the window, a scroll bar or its knob, a split
  /// view's divider, a slider or its knob) — nothing a file is dragged from: a drag may start there, held to the window alone where it
  /// lets go (`startRefusal`, `heldAtStart`; the fourth review), and such a drag may end there too — a window moved along its toolbar,
  /// a knob along its bar (`refusal`'s `from`; the fifth review) — and, but for the title, may end anywhere what it pressed follows the
  /// pointer (`chromeHold`; the sixth review). It is still `itemWithoutAddress`: a double-click there, and a drop there from anything
  /// else, is refused as before.
  public var chrome = false
  /// That chrome is the window's title (`titleRole` straight under the window): a press there may take the window's own folder, whose
  /// proxy icon Finder shows by the title (TF 5.17 "to verify live"), so a drag from it is judged at its drop as any drag is but for
  /// the window's chrome there (`refusal`'s `from`); a drag from other chrome carries nothing, and is held at its drop to what follows
  /// the pointer instead (`chromeHold`; the sixth review).
  public var title = false
  /// It found an address, or reached the window, the application or an element with nothing above it, every read on the way answered.
  public var complete = false
  /// The frame of the scroll area holding the point (the first AXScrollArea on the way up, past an address if need be), when the walk
  /// was asked for it (`readPoint`'s `area`: a drag's start, and its drop's second read; the fourth review): a view's place, which its
  /// own scrolling doesn't move. nil when not asked, when there is none below the window, or when its place couldn't be read.
  public var area: CGRect?

  public init(url: String? = nil, frame: CGRect? = nil, itemWithoutAddress: Bool = false, windowItself: Bool = false, chrome: Bool = false,
              title: Bool = false, complete: Bool = false, area: CGRect? = nil) {
    self.url = url
    self.frame = frame
    self.itemWithoutAddress = itemWithoutAddress
    self.windowItself = windowItself
    self.chrome = chrome
    self.title = title
    self.complete = complete
    self.area = area
  }
}

/// An item's address, as the helper takes it apart (never the file itself).
public struct FinderAddress: Equatable, Sendable {
  /// The last part's extension, lowercased; "" when it has none.
  public let ext: String
  /// The address ends in "/": Finder names a folder (or a package) so.
  public let directory: Bool

  public init(ext: String, directory: Bool) {
    self.ext = ext
    self.directory = directory
  }
}

/// What Launch Services says about an address's type, without the file: the type its extension gives and every type that one conforms
/// to (lowercased; [] when none is known), and the bundle id of the app that opens it by default (nil: none).
public struct FinderOpening: Equatable, Sendable {
  public let types: [String]
  public let opener: String?

  public init(types: [String], opener: String?) {
    self.types = types.map { $0.lowercased() }
    self.opener = opener?.lowercased()
  }
}

public enum FinderRules {
  public static let finder = "com.apple.finder"
  /// @shared/computer's FILE_MANAGERS and FILE_MANAGER_PREFIXES, lowercased (FinderRulesTests compares the lists, as PageRulesTests
  /// the browsers): the apps whose double-click and drop are read here.
  public static let fileManagers: [String] = ["com.apple.finder", "org.yanex.marta"]
  public static let fileManagerPrefixes: [String] = [
    "com.binarynights.", "com.cocoatech.pathfinder", "com.eltima.cmd1", "com.jinghaoshe.qspace", "info.filesmanager.",
  ]

  /// Whether a double-click or a drop in this app is read (Finder and the other file managers).
  public static func applies(_ bundleId: String) -> Bool {
    let id = bundleId.lowercased()
    return fileManagers.contains(id) || fileManagerPrefixes.contains { id.hasPrefix($0) }
  }

  /// Whether the helper knows the app's layout (Finder's: a group outside any view is layout). Another file manager's is read more
  /// strictly: a group is an item wherever it is (`readPoint`, `knownLayout`).
  public static func knowsLayout(_ bundleId: String) -> Bool { bundleId.lowercased() == finder }

  /// The walk goes at most this far up (an icon's image, its item, the list, the scroll area, the split view, the window).
  public static let maxSteps = 16
  /// The second read, right before the press or release that opens, is two reads this far apart (a frame of the display and some):
  /// a view still moving shows in the item's place, or in which item is there.
  public static let settleMs = 20
  /// How far, in points, an item's frame may differ between those two reads and still count as holding still (rounding).
  public static let placeTolerance: CGFloat = 1

  public static let windowRole = "AXWindow"
  public static let applicationRole = "AXApplication"
  /// A view that holds Finder's items (icon, list, column, gallery; the sidebar is an outline). Under the point itself, or above only
  /// other views and layout, it is the view's own empty area: no item. Reached from below an item's element (an icon's group, a row, a
  /// cell) it means the point was on an item with no address.
  public static let viewRoles: Set<String> = ["AXOutline", "AXList", "AXBrowser", "AXTable", "AXGrid"]
  /// What only lays a window out, never an item or a control, even inside a view.
  public static let layoutRoles: Set<String> = [scrollAreaRole, "AXSplitGroup"]
  /// What holds a view and scrolls it: its own frame stays where it is while the view inside it scrolls (`FinderRead.area`).
  public static let scrollAreaRole = "AXScrollArea"
  /// Layout outside a view, but what an icon's item is inside one (icon view's items are groups).
  public static let groupRole = "AXGroup"
  /// A window's own chrome, which carries no file (`FinderRead.chrome`; the fourth review): the toolbar's own area (a window is dragged
  /// by it), the window's title (only straight under the window: a toolbar item's label is not it), a scroll bar and its knob, a split
  /// view's divider, a slider (the status bar's icon size) and its knob. Not a toolbar's button, a tab or the path bar: a control, or
  /// what may be an app the owner put there.
  public static let chromeRoles: Set<String> = ["AXToolbar", "AXStaticText", "AXScrollBar", "AXValueIndicator", "AXSplitter", "AXSlider"]
  public static let titleRole = "AXStaticText"
  /// What holds a knob (AXValueIndicator): a scroll bar or a slider.
  public static let knobRole = "AXValueIndicator"
  public static let knobHolders: Set<String> = ["AXScrollBar", "AXSlider"]

  /// The types (and every type conforming to one) that are an application.
  public static let appTypes: Set<String> = ["com.apple.application", "com.apple.application-bundle", "com.apple.application-file"]
  /// The types (and every type conforming to one) that run code or install something when opened.
  public static let programTypes: Set<String> = [
    "public.executable", "public.unix-executable", "public.script", "public.shell-script", "com.apple.mach-o-binary",
    "com.apple.applescript.script", "com.apple.applescript.script-bundle", "com.apple.applescript.text",
    "com.apple.automator-workflow", "com.apple.automator-action", "com.apple.terminal.shell-script",
    "com.apple.installer-package-archive", "com.apple.installer-meta-package", "com.apple.installer-package",
    "com.sun.java-archive", "com.apple.systempreference.prefpane", "com.apple.mobileconfig", "com.apple.shortcut",
    // An address stored in a file, opened with whatever its scheme names (the final review): every internet location (.inetloc,
    // .webloc, .afploc, .ftploc, .mailloc, .newsloc, .fileloc), Windows' internet shortcut (.url), a Safari bookmark file.
    "com.apple.internet-location", "public.stored-url", "public.url", "com.microsoft.internet-shortcut", "com.apple.safari.bookmark",
  ]
  /// The same by extension, for a type Launch Services doesn't know on this Mac.
  public static let programExtensions: Set<String> = [
    "command", "tool", "sh", "bash", "zsh", "csh", "tcsh", "ksh", "fish", "py", "pyw", "pyc", "pl", "rb", "php", "lua", "tcl",
    "scpt", "scptd", "applescript", "workflow", "action", "terminal", "pkg", "mpkg", "jar", "prefpane", "mobileconfig",
    "shortcut", "fileloc", "osax", "kext", "saver", "qlgenerator", "definition", "service",
    "inetloc", "webloc", "url", "afploc", "ftploc", "mailloc", "newsloc", "webbookmark",
  ]
  /// Apps that run what they open: terminals and script runners (a document one of them opens by default is a program).
  public static let runners: Set<String> = [
    "com.apple.terminal", "com.googlecode.iterm2", "dev.warp.warp-stable", "com.mitchellh.ghostty", "net.kovidgoyal.kitty",
    "org.alacritty", "com.github.wez.wezterm", "co.zeit.hyper", "org.python.pythonlauncher", "com.apple.scripteditor2",
    "com.apple.automator", "com.apple.installer", "com.apple.shortcuts", "com.apple.shortcuts.droplet",
  ]

  /// An address taken apart: a file's only (nil for any other scheme, or one that doesn't parse).
  public static func address(_ url: String) -> FinderAddress? {
    guard let parsed = URL(string: url.trimmingCharacters(in: .whitespacesAndNewlines)), parsed.isFileURL, !parsed.path.isEmpty else { return nil }
    return FinderAddress(ext: parsed.pathExtension.lowercased(), directory: parsed.hasDirectoryPath)
  }

  /// The walk up from the element under a point in Finder (AX.finderRefusal hands it the live reads; FinderRulesTests a tree): each
  /// element's role and address, then its parent, until an address — and that element's frame, the item's place — to its window,
  /// the application, or an element with nothing above it (`complete`); a failed read, or `maxSteps` run out, ends it incomplete.
  /// With no address, the point is on no item only when everything passed is a view's own area or layout (`viewRoles` — not reached
  /// from below a group —, `layoutRoles`, a group outside any view — in Finder only, `knownLayout`: in another file manager a group is
  /// an item wherever it is); anything else is an item or a control the helper couldn't read (`itemWithoutAddress`: failing closed — a
  /// toolbar's button, which may be an app, a tab, a role it doesn't know). The window or the application as the very element under the
  /// point is `windowItself`; the window's own chrome under it, with only layout up to the window, `chrome` (the fourth review).
  /// `area`: also the frame of the first scroll area on the way up (`FinderRead.area`), walking on past an address to it; a read of
  /// it that fails leaves it nil and the read as it is.
  public static func readPoint<Element>(from start: Element, maxSteps: Int = maxSteps, knownLayout: Bool = true, area: Bool = false,
                                        role: (Element) -> AXRead<String>, url: (Element) -> AXRead<String>,
                                        frame: (Element) -> AXRead<CGRect>, parent: (Element) -> AXRead<Element>) -> FinderRead {
    var read = FinderRead()
    var here = start
    // A group was passed: a view above it means the point was on one of its items.
    var passedGroup = false
    // The element under the point is window chrome, and all above it so far only layout (`chromeRoles`).
    var chrome = false
    var first = ""
    for step in 0..<maxSteps {
      let r: String
      switch role(here) {
      case .value(let v): r = v
      case .absent: r = ""
      case .failed: return read
      }
      if r == windowRole || r == applicationRole {
        read.windowItself = step == 0
        read.chrome = chrome && r == windowRole
        read.title = read.chrome && first == titleRole
        read.complete = true
        return read
      }
      if step == 0 {
        first = r
        chrome = chromeRoles.contains(r)
      } else if chrome {
        let knob = step == 1 && first == knobRole && knobHolders.contains(r)
        chrome = first != titleRole && (knob || layoutRoles.contains(r) || (knownLayout && r == groupRole))
      }
      switch url(here) {
      case .value(let v) where !v.isEmpty:
        read.url = v
        switch frame(here) {
        case .value(let f): read.frame = f
        case .absent: break
        case .failed: return read
        }
        read.complete = true
        if area { read.area = scrollArea(above: here, steps: maxSteps - step - 1, role: role, frame: frame, parent: parent) }
        return read
      case .value, .absent: break
      case .failed: return read
      }
      if area, read.area == nil, r == scrollAreaRole, case .value(let f) = frame(here) { read.area = f }
      if viewRoles.contains(r) {
        if passedGroup { read.itemWithoutAddress = true }
      } else if r == groupRole {
        passedGroup = true
        if !knownLayout { read.itemWithoutAddress = true }
      } else if !layoutRoles.contains(r) {
        read.itemWithoutAddress = true
      }
      switch parent(here) {
      case .value(let up): here = up
      case .absent:
        read.complete = true
        return read
      case .failed: return read
      }
    }
    return read
  }

  /// The frame of the first scroll area above `element`, within `steps` (`readPoint`'s `area`, past an address); nil at the window, the
  /// application, a read that fails or the steps run out.
  static func scrollArea<Element>(above element: Element, steps: Int, role: (Element) -> AXRead<String>, frame: (Element) -> AXRead<CGRect>,
                                  parent: (Element) -> AXRead<Element>) -> CGRect? {
    var here = element
    for _ in 0..<max(0, steps) {
      guard case .value(let up) = parent(here) else { return nil }
      here = up
      guard case .value(let r) = role(here), r != windowRole, r != applicationRole else { return nil }
      if r == scrollAreaRole {
        if case .value(let f) = frame(here) { return f }
        return nil
      }
    }
    return nil
  }

  /// Why a double-click or a drop at the point is refused, from what the walk read and what `describe` (Launch Services, by the address
  /// alone) says of the item there; `never` is the sealed policy's never list. Nil: no item there (a view's empty area), a folder, or a
  /// document an app Claude may use opens. `from`: a drag's start, read first (Input.swift) — a drag from the window's own chrome
  /// (`FinderRead.chrome`) carries no file, so the window's own chrome at its drop is no item either: a window moved by its toolbar
  /// ends on a toolbar, a scroll bar's knob or a slider's on its own track, a divider on itself (the fifth review: the fourth review let
  /// such a drag start, and its drop there was still refused `unreadable` — so a Finder window moved sideways by its toolbar, the drag
  /// that review meant to allow, was refused). And a drag from chrome other than the title — the toolbar's own area, a scroll bar or
  /// its knob, a divider, a slider — may end anywhere a complete read found: what it pressed moves with the pointer, and the point read
  /// before the move is not what will be under the release, so what a drop there would be refused as is held to the drop's look
  /// instead (`chromeHold`, `lookAgain`'s `heldToChrome`: the window's chrome under the pointer then, or taken back; the sixth review —
  /// a window moved sideways along its toolbar ended, before the move, over the view switcher or the search field, `unreadable`, and a
  /// sidebar widened by its divider over an app's icon, `app`). A drag from the title is still judged as any drop is: a press there
  /// may take the window's own folder as a file (its proxy icon shows by the title; TF 5.17 "to verify live"), and a drop onto an
  /// app's icon or a toolbar button would open it.
  public static func refusal(_ read: FinderRead, from start: FinderRead? = nil, describe: (FinderAddress) -> FinderOpening?,
                             never: (String) -> String?) -> FinderRefusal? {
    guard read.complete else { return .unreadable }
    if let start, start.chrome, read.chrome || !start.title { return nil }
    guard let url = read.url else { return read.itemWithoutAddress ? .unreadable : nil }
    // An item whose place can't be read: nothing could tell it holds still right before it opens (`lookAgain`).
    guard read.frame != nil, let address = address(url) else { return .unreadable }
    // The extension alone first: it needs nothing from Launch Services.
    if address.ext == "app" { return .app }
    if programExtensions.contains(address.ext) { return .program }
    // A folder with no extension is a folder: nothing to ask. One with an extension may be a package (an app, a script bundle).
    if address.directory && address.ext.isEmpty { return nil }
    guard let opening = describe(address) else { return .unreadable }
    if opening.types.contains(where: appTypes.contains) { return .app }
    if opening.types.contains(where: programTypes.contains) { return .program }
    if address.directory && !opening.types.contains("com.apple.package") { return nil }   // "v1.2/": a folder with a dot in its name
    // A file with no extension: an executable usually has none, and Terminal runs one.
    if !address.directory && address.ext.isEmpty { return .program }
    if let opener = opening.opener {
      if runners.contains(opener) { return .program }
      if never(opener) != nil { return .never }
    }
    return nil
  }

  /// What a drag from the window's own chrome other than its title leaves to its drop's look (the sixth review): why its drop point,
  /// read before the move, would be refused as any drop there (an app's icon, a program, a toolbar's button, an item with no address),
  /// which `refusal` lets go for such a drag. nil: nothing held — a drag from anything else or from the title, an end on the window's
  /// chrome, one a drop may land on anyway (a folder, a view's empty area), or a read that isn't complete (refused before). The drop's
  /// look holds it to the window's chrome under the pointer then (`lookAgain`'s `heldToChrome`): what the drag pressed moved with the
  /// pointer, the window along its toolbar or the divider with it; anything else there is `unmoved`, and the drop is taken back.
  public static func chromeHold(_ read: FinderRead, from start: FinderRead?, describe: (FinderAddress) -> FinderOpening?,
                                never: (String) -> String?) -> FinderRefusal? {
    guard let start, start.chrome, !start.title, read.complete, !read.chrome else { return nil }
    return refusal(read, describe: describe, never: never)
  }

  /// Whether two reads a moment apart found the same thing in the same place: the same address (or none, the same way — the window
  /// itself both times or neither), and for an item both frames, within `placeTolerance`.
  public static func holdsStill(_ a: FinderRead, _ b: FinderRead) -> Bool {
    guard a.url == b.url, a.itemWithoutAddress == b.itemWithoutAddress, a.windowItself == b.windowItself else { return false }
    guard a.url != nil else { return true }
    return samePlace(a.frame, b.frame)
  }

  /// Two frames within `placeTolerance` of each other; false when either is unknown.
  public static func samePlace(_ a: CGRect?, _ b: CGRect?) -> Bool {
    guard let p = a, let q = b else { return false }
    return abs(p.minX - q.minX) <= placeTolerance && abs(p.minY - q.minY) <= placeTolerance
      && abs(p.width - q.width) <= placeTolerance && abs(p.height - q.height) <= placeTolerance
  }

  /// The item at an action's opening point read again, twice, `settleMs` apart (`now`, then `after`; nil: the element there is
  /// another process's, or none), against the first read, which passed `refusal`. Two reads that disagree are a view still moving
  /// (`moved`); the later one is judged. The window or the application itself answering where the first read found something inside
  /// the window is `unknown` (the drag's own image, maybe), never `noItem`: only a view's own area or layout says no item is there.
  /// `startArea`: at a drop, the scroll area the drag started in (`FinderRead.area`, read before the first event); no item there now,
  /// both reads in that very scroll area, is `ownView` (the fourth review) — a drop aimed at a gap of that view too, which goes as
  /// `same` would, but a stop during its look lets go there (the sixth review).
  /// `heldToChrome`: at the drop of a drag from the window's own chrome other than its title, why its drop point, read before the
  /// move, would be refused (`chromeHold`; the sixth review): only the window's chrome under the pointer, in both reads, goes (`same`:
  /// what the drag pressed moved with the pointer); anything else, or reads that aren't complete, is `unmoved`.
  public static func lookAgain(first: FinderRead, now: FinderRead?, after: FinderRead?, startArea: CGRect? = nil,
                               heldToChrome: FinderRefusal? = nil, describe: (FinderAddress) -> FinderOpening?,
                               never: (String) -> String?) -> FinderLookAgain {
    if let held = heldToChrome {
      guard let now, now.complete, now.chrome, let after, after.complete, after.chrome else { return .unmoved(held) }
      return .same
    }
    guard let now, now.complete, let after, after.complete else { return .unknown }
    guard holdsStill(now, after) else { return .moved }
    if let url = after.url {
      return url == first.url ? .same : .changed(refusal(after, describe: describe, never: never))
    }
    if after.itemWithoutAddress { return .unknown }
    if after.windowItself && !first.windowItself { return .unknown }
    // No item now, in the very scroll area the drag started in, both reads: the drag's own view — whether the first read found an
    // item there or not (the sixth review: a drop aimed at a gap of that view was `same`, and a stop during its look let go back at
    // the start, where the same autoscroll had brought another item).
    let ownView = samePlace(now.area, startArea) && samePlace(after.area, startArea)
    if first.url == nil { return ownView ? .ownView : .same }
    return ownView ? .ownView : .noItem
  }

  /// Why a drag in Finder is refused before its first event for what its start is (StepCheck.start): only what can't be read there —
  /// nothing of Finder's there, a read cut short, an item whose place can't be read, an item or a control with no address (a toolbar's
  /// button, a tab, a sidebar row with no address, an icon or a row inside a view: `lookAgain` reads any of them again as `unknown`, so
  /// a take-back or a stop would wait half a second over it and say it may have dropped; the re-check's review) —, since the release
  /// where it started, if the drag is taken back or stopped, is held to that very item (`lookAgainRefusal` at `letGo`). What the item
  /// is doesn't matter: dragging an app or a script moves it, and opens nothing. A view's own empty area and the window's own frame go:
  /// a second read tells them (`same`). So does the window's own chrome outside any view (`FinderRead.chrome`: the toolbar's own area,
  /// the title, a scroll bar, a divider, a slider; the fourth review — refusing it left no drag that moves a Finder window), held to
  /// the window alone where it lets go (`heldAtStart`).
  public static func startRefusal(_ read: FinderRead?) -> FinderRefusal? {
    guard let read, read.complete, read.url == nil || read.frame != nil else { return .unreadable }
    if read.url == nil && read.itemWithoutAddress && !read.chrome { return .unreadable }
    return nil
  }

  /// Whether where a drag lets go at its start is held to what the first read found there (`lookAgainRefusal` at `letGo`): yes, but
  /// for the window's own chrome (`FinderRead.chrome`; the fourth review) — a drag from the toolbar's own area moves the window, one
  /// from a scroll bar scrolls, and neither carries a file, while a second read there is `unknown` every time (no address): where it
  /// lets go is held to the window alone, as in any app.
  public static func heldAtStart(_ read: FinderRead) -> Bool { !read.chrome }

  /// Whether the press or release that opens goes, from the second read: nil, it goes. A double click's second press only on the very
  /// item, holding still (another one: why it would be refused on its own, else `stale`; a view still moving: `stale`; what can't be
  /// told: `unreadable`). A drop is taken back when another item is plainly there, no item is where the first read found one (`stale`:
  /// the view scrolled or a folder spring-loaded, and the drop would move the file into the folder shown; the re-check's
  /// review) — but for the very view the drag started in (`ownView`: the file is already in the folder it shows; the fourth review) —,
  /// or the view under it is still moving; what can't be told goes on the first read and the window check. Where a drag lets
  /// go at its start (`letGo`), only on the very item the drag started on, holding still (`same`: where it started on no item, still
  /// none): anything else is refused with what it is (`item` always named there — 'other' for another item that would be allowed on
  /// its own, no item where it started on one, or one still moving —, InputRun.letGo's `droppedOnItem` once the wait is up: the item
  /// read last). A drop held to the window's chrome that found none (`unmoved`; the sixth review) is taken back, named with why its
  /// point would be refused. `item` is `e.data.item`.
  public static func lookAgainRefusal(_ look: FinderLookAgain, at moment: FinderMoment) -> (failure: HelperFailure, item: String?)? {
    // Only a drop is ever held to the chrome (`chromeHold`); refused wherever it came from, with why its point would be.
    if case .unmoved(let refused) = look {
      return (HelperFailure(.opensItem, "What the drag started on in the file manager didn't move with the pointer, and the drop would land on what lay there."),
              refused.rawValue)
    }
    if moment == .letGo {
      switch look {
      case .same:
        return nil
      case .noItem, .ownView:
        return (HelperFailure(.stale, "No item in Finder is where the drag started any more: the view there changed during the drag."), otherItem)
      case .changed(let refused):
        return (HelperFailure(.stale, "Another item in Finder came under where the drag started."), refused?.rawValue ?? otherItem)
      case .moved:
        return (HelperFailure(.stale, "The view in Finder was still moving under where the drag started."), otherItem)
      case .unknown:
        return (FinderRefusal.unreadable.failure, FinderRefusal.unreadable.rawValue)
      case .unmoved:
        return nil   // answered above
      }
    }
    let drop = moment == .drop
    switch look {
    case .same:
      return nil
    case .changed(let refused?):
      return (refused.failure, refused.rawValue)
    case .changed(nil):
      return (HelperFailure(.stale, drop ? "Another item in Finder came under the drop point during the drag."
                                         : "Another item in Finder came under the point after the first click."), nil)
    case .moved:
      return (HelperFailure(.stale, drop ? "The view in Finder was still moving under the drop point."
                                         : "The view in Finder was still moving under the point after the first click."), nil)
    case .noItem:
      return drop ? (HelperFailure(.stale, "No item in Finder is under the drop point any more: the view there changed during the drag."), nil)
                  : (FinderRefusal.unreadable.failure, FinderRefusal.unreadable.rawValue)
    case .ownView:
      return drop ? nil : (FinderRefusal.unreadable.failure, FinderRefusal.unreadable.rawValue)
    case .unknown:
      return drop ? nil : (FinderRefusal.unreadable.failure, FinderRefusal.unreadable.rawValue)
    case .unmoved:
      return nil   // answered above
    }
  }

  /// `e.data.droppedOnItem` for another item where a drag let go at its start that would be allowed on its own (a folder, a document),
  /// no item where the drag started on one (a spring-loaded folder's empty area), or one still moving.
  public static let otherItem = "other"
}
