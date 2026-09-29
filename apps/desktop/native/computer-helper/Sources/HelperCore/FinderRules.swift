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
// spring-loaded a folder, and the drop would move the file into the folder shown; the final review's re-check), and what the second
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
// an app moves it, it doesn't open it —, an item or a control with no address among it: a toolbar, a tab, a sidebar row Finder names no
// address for, which no second read could hold the release to; the final review's re-check), and read again before the release there:
// it goes only on the very item the drag started on,
// holding still, or, where the drag started on no item, on no item still; anything else — another item, no item where the drag
// started on one (a spring-loaded folder's empty area: the file would move into it), what can't be told — is waited out like a window
// over the start, and released there all the same once the wait is up, and said (`dropCovered`, `droppedOnItem`, the item read
// last), never as taken back.
// Left as it is (TF 5.17 "to verify live", the instructions say it to the model): a single click on an app the owner put in Finder's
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
  /// it is waited out (the final review's re-check).
  case noItem
  /// Another item, by its address (an address other than the first read's, or one where there was none); with why it would be
  /// refused on its own (nil: a folder or a document an app Claude may use opens).
  case changed(FinderRefusal?)
  /// Nothing that says which item is there now: a read that failed or was cut short, another process's element under the point (at a
  /// drop, the drag's own image), the window or the application itself under the point where the first read found something inside
  /// the window (`FinderRead.windowItself`: at a drop or a drag's start, maybe Finder's own drag image answering), or an item or a
  /// control with no address.
  case unknown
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
  /// a view's empty area; the final review's re-check).
  public var windowItself = false
  /// It found an address, or reached the window, the application or an element with nothing above it, every read on the way answered.
  public var complete = false

  public init(url: String? = nil, frame: CGRect? = nil, itemWithoutAddress: Bool = false, windowItself: Bool = false, complete: Bool = false) {
    self.url = url
    self.frame = frame
    self.itemWithoutAddress = itemWithoutAddress
    self.windowItself = windowItself
    self.complete = complete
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
  public static let layoutRoles: Set<String> = ["AXScrollArea", "AXSplitGroup"]
  /// Layout outside a view, but what an icon's item is inside one (icon view's items are groups).
  public static let groupRole = "AXGroup"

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
  /// point is `windowItself`.
  public static func readPoint<Element>(from start: Element, maxSteps: Int = maxSteps, knownLayout: Bool = true,
                                        role: (Element) -> AXRead<String>, url: (Element) -> AXRead<String>,
                                        frame: (Element) -> AXRead<CGRect>, parent: (Element) -> AXRead<Element>) -> FinderRead {
    var read = FinderRead()
    var here = start
    // A group was passed: a view above it means the point was on one of its items.
    var passedGroup = false
    for step in 0..<maxSteps {
      let r: String
      switch role(here) {
      case .value(let v): r = v
      case .absent: r = ""
      case .failed: return read
      }
      if r == windowRole || r == applicationRole {
        read.windowItself = step == 0
        read.complete = true
        return read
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
        return read
      case .value, .absent: break
      case .failed: return read
      }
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

  /// Why a double-click or a drop at the point is refused, from what the walk read and what `describe` (Launch Services, by the address
  /// alone) says of the item there; `never` is the sealed policy's never list. Nil: no item there (a view's empty area), a folder, or a
  /// document an app Claude may use opens.
  public static func refusal(_ read: FinderRead, describe: (FinderAddress) -> FinderOpening?, never: (String) -> String?) -> FinderRefusal? {
    guard read.complete else { return .unreadable }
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

  /// Whether two reads a moment apart found the same thing in the same place: the same address (or none, the same way — the window
  /// itself both times or neither), and for an item both frames, within `placeTolerance`.
  public static func holdsStill(_ a: FinderRead, _ b: FinderRead) -> Bool {
    guard a.url == b.url, a.itemWithoutAddress == b.itemWithoutAddress, a.windowItself == b.windowItself else { return false }
    guard a.url != nil else { return true }
    guard let p = a.frame, let q = b.frame else { return false }
    return abs(p.minX - q.minX) <= placeTolerance && abs(p.minY - q.minY) <= placeTolerance
      && abs(p.width - q.width) <= placeTolerance && abs(p.height - q.height) <= placeTolerance
  }

  /// The item at an action's opening point read again, twice, `settleMs` apart (`now`, then `after`; nil: the element there is
  /// another process's, or none), against the first read, which passed `refusal`. Two reads that disagree are a view still moving
  /// (`moved`); the later one is judged. The window or the application itself answering where the first read found something inside
  /// the window is `unknown` (the drag's own image, maybe), never `noItem`: only a view's own area or layout says no item is there.
  public static func lookAgain(first: FinderRead, now: FinderRead?, after: FinderRead?, describe: (FinderAddress) -> FinderOpening?,
                               never: (String) -> String?) -> FinderLookAgain {
    guard let now, now.complete, let after, after.complete else { return .unknown }
    guard holdsStill(now, after) else { return .moved }
    if let url = after.url {
      return url == first.url ? .same : .changed(refusal(after, describe: describe, never: never))
    }
    if after.itemWithoutAddress { return .unknown }
    if after.windowItself && !first.windowItself { return .unknown }
    return first.url == nil ? .same : .noItem
  }

  /// Why a drag in Finder is refused before its first event for what its start is (StepCheck.start): only what can't be read there —
  /// nothing of Finder's there, a read cut short, an item whose place can't be read, an item or a control with no address (a toolbar,
  /// the window's title, a tab, a sidebar row with no address: `lookAgain` reads any of them again as `unknown`, so a take-back or a
  /// stop would wait half a second over it and say it may have dropped; the final review's re-check) —, since the release where it
  /// started, if the drag is taken back or stopped, is held to that very item (`lookAgainRefusal` at `letGo`). What the item is doesn't
  /// matter: dragging an app or a script moves it, and opens nothing. A view's own empty area and the window's own frame go: a second
  /// read tells them (`same`).
  public static func startRefusal(_ read: FinderRead?) -> FinderRefusal? {
    guard let read, read.complete, read.url == nil || read.frame != nil else { return .unreadable }
    if read.url == nil && read.itemWithoutAddress { return .unreadable }
    return nil
  }

  /// Whether the press or release that opens goes, from the second read: nil, it goes. A double click's second press only on the very
  /// item, holding still (another one: why it would be refused on its own, else `stale`; a view still moving: `stale`; what can't be
  /// told: `unreadable`). A drop is taken back when another item is plainly there, no item is where the first read found one (`stale`:
  /// the view scrolled or a folder spring-loaded, and the drop would move the file into the folder shown; the final review's
  /// re-check), or the view under it is still moving; what can't be told goes on the first read and the window check. Where a drag lets
  /// go at its start (`letGo`), only on the very item the drag started on, holding still (`same`: where it started on no item, still
  /// none): anything else is refused with what it is (`item` always named there — 'other' for another item that would be allowed on
  /// its own, no item where it started on one, or one still moving —, InputRun.letGo's `droppedOnItem` once the wait is up: the item
  /// read last). `item` is `e.data.item`.
  public static func lookAgainRefusal(_ look: FinderLookAgain, at moment: FinderMoment) -> (failure: HelperFailure, item: String?)? {
    if moment == .letGo {
      switch look {
      case .same:
        return nil
      case .noItem:
        return (HelperFailure(.stale, "No item in Finder is where the drag started any more: the view there changed during the drag."), otherItem)
      case .changed(let refused):
        return (HelperFailure(.stale, "Another item in Finder came under where the drag started."), refused?.rawValue ?? otherItem)
      case .moved:
        return (HelperFailure(.stale, "The view in Finder was still moving under where the drag started."), otherItem)
      case .unknown:
        return (FinderRefusal.unreadable.failure, FinderRefusal.unreadable.rawValue)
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
    case .unknown:
      return drop ? nil : (FinderRefusal.unreadable.failure, FinderRefusal.unreadable.rawValue)
    }
  }

  /// `e.data.droppedOnItem` for another item where a drag let go at its start that would be allowed on its own (a folder, a document),
  /// no item where the drag started on one (a spring-loaded folder's empty area), or one still moving.
  public static let otherItem = "other"
}
