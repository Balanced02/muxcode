// An app's own menus (docs/ARCHITECTURE.md §5.21 "Menus"; the owner's decision of 2026-09-28: "Let's allow the menu clicks please").
// THE ONLY FILE THAT MAY ACT THROUGH ACCESSIBILITY — AXUIElementPerformAction, with AXPress and AXCancel only — and the only one that
// reads an app's menu bar (HelperCoreTests' source scan). It never posts an event, never sets an attribute, never reads a value, and
// never reads an app's extras menu bar: status items and menu extras are not an app's menus.
//
//   menuList    the items of the menu at a path in the target's own AXMenuBar ([]: the menu bar's own items), without the Apple menu,
//               separators, Services or Quick Actions: {title ≤ 60 characters, enabled, hasSubmenu, checked}. Nothing is opened to
//               list a menu: a menu an app fills only when it opens lists empty.
//   menuChoose  walks the path the same way and presses the item it ends on with AXPress. A submenu on the way whose items the app
//               builds only when it opens is opened with AXPress — never a pointer event — and closed again with AXCancel if nothing
//               ends up chosen.
// In order, each step answering and returning: the Accessibility preflight (`no_accessibility`); the target itself
// (Targets.menuTargetRefusal: never MuxCode, the helper or a never-listed app, and its pid running with the expected bundle id); only
// that pid's own menu bar (kAXMenuBarAttribute of AXUIElementCreateApplication(pid)); MenuRules at every step (the Apple menu —
// index 0 of the menu bar, whatever its title —, Services and Quick Actions, a missing or disabled item); then the press. A watchdog
// bounds all of it: every element gets a half-second messaging timeout and one that times out ends the walk (`timeout`), the whole
// method is given MenuRules.watchdogSeconds (main waits 5 s), and `stop`, a disconnect or the dead-man switch end it between two
// steps (`stopped`). It runs on its own queue, never the server's.

import AppKit
import ApplicationServices
import Foundation
import HelperCore
import os

enum Menus {
  /// MenuRules' refused titles, and AppKit's own "Services" in every language the running macOS ships (Services.loctable, read once;
  /// TF 5.17): a localization Apple adds is refused too.
  static let refusedKeys: Set<String> = {
    var keys = MenuRules.refusedKeys
    if let url = Bundle(for: NSApplication.self).url(forResource: "Services", withExtension: "loctable"),
       let data = try? Data(contentsOf: url),
       let table = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any] {
      keys.formUnion(MenuRules.localizations(inLoctable: table, key: "Services").map(MenuRules.key))
    }
    return keys
  }()

  /// How long a submenu opened to read it is given to fill (seconds).
  static let openSettle: useconds_t = 150_000

  /// The services this Mac has registered, by name (HelperCore ServiceNames; the review's finding 13): loaded when the helper starts,
  /// and again whenever the services cache changes.
  static let services = ServiceNamesStore()
}

/// The services' names, read off the server's and the actions' queues: the system's services cache (one file of pbs's in
/// ~/Library/Caches: every provider's NSServices and their names in the owner's languages, so no other app's bundle is opened), the
/// workflows in ~/Library/Services and /Library/Services (their own Info.plist), and the built-in few. Only those two folders and that
/// file are read — none a privacy prompt guards (HelperCoreTests' source scan). A read that fails leaves the built-in names and what was
/// read before: the check refuses no less for it.
final class ServiceNamesStore: @unchecked Sendable {
  private let lock = NSLock()
  private var names = ServiceNames.builtIn
  private var cacheStamp: Date?
  private var checkedAt = -Double.infinity
  private var loading = false
  private let firstLoad = DispatchGroup()
  private var firstLoadDone = false

  init() {
    firstLoad.enter()
  }
  private let queue = DispatchQueue(label: "app.muxcode.computer.services", qos: .utility)
  private let log = Logger(subsystem: "app.muxcode.computer", category: "services")

  /// How often a check looks whether the cache changed (a stat, then a reload off the check's path).
  static let recheckSeconds = 5.0
  /// How long the first check waits for the first load (the helper starts it at launch, long before any click).
  static let firstLoadWait = 0.25

  static var home: String { NSHomeDirectory() }
  static var cachePath: String { (home as NSString).appendingPathComponent("Library/Caches/com.apple.nsservicescache.plist") }
  static var workflowFolders: [String] { [(home as NSString).appendingPathComponent("Library/Services"), "/Library/Services"] }

  /// Starts the first load (main.swift, at launch).
  func start() {
    reloadInBackground(force: true)
  }

  /// The names now; a changed cache is read again in the background.
  func current() -> ServiceNames {
    lock.lock()
    let waitForFirst = !firstLoadDone
    lock.unlock()
    if waitForFirst { _ = firstLoad.wait(timeout: .now() + Self.firstLoadWait) }
    let now = ProcessInfo.processInfo.systemUptime
    lock.lock()
    let due = now - checkedAt > Self.recheckSeconds
    if due { checkedAt = now }
    let current = names
    lock.unlock()
    if due { reloadInBackground(force: false) }
    return current
  }

  private func reloadInBackground(force: Bool) {
    lock.lock()
    if loading { lock.unlock(); return }
    loading = true
    lock.unlock()
    queue.async { [self] in
      let stamp = (try? FileManager.default.attributesOfItem(atPath: Self.cachePath))?[.modificationDate] as? Date
      lock.lock()
      let unchanged = !force && stamp == cacheStamp
      lock.unlock()
      var read = ServiceNames.builtIn
      if !unchanged {
        if let cache = Self.plist(at: Self.cachePath) {
          read.formUnion(ServiceNames.fromCache(cache))
        } else {
          log.notice("the services cache could not be read: the workflows' and the built-in names only")
        }
      }
      for folder in Self.workflowFolders where Self.plain(folder) {
        for item in (try? FileManager.default.contentsOfDirectory(atPath: folder)) ?? [] where item.hasSuffix(".workflow") {
          let bundle = (folder as NSString).appendingPathComponent(item)
          let contents = (bundle as NSString).appendingPathComponent("Contents")
          guard Self.plain(bundle), Self.plain(contents),
                let plist = Self.plist(at: (contents as NSString).appendingPathComponent("Info.plist")) else { continue }
          read.formUnion(ServiceNames.fromInfo(plist, workflow: true))
        }
      }
      lock.lock()
      if unchanged { read.formUnion(names) } else { cacheStamp = stamp }
      names = read
      loading = false
      let first = !firstLoadDone
      firstLoadDone = true
      lock.unlock()
      if first { firstLoad.leave() }
    }
  }

  /// A file or folder the store may read: there, and not a symbolic link (one could lead into a folder a privacy prompt guards, and
  /// following it would raise that prompt for the helper). lstat reads the link itself, never what it points to.
  static func plain(_ path: String) -> Bool {
    var st = stat()
    return lstat(path, &st) == 0 && (st.st_mode & S_IFMT) != S_IFLNK
  }

  /// A plist the store may read, parsed; nil for anything else.
  static func plist(at path: String) -> [String: Any]? {
    guard plain(path), let data = FileManager.default.contents(atPath: path) else { return nil }
    return (try? PropertyListSerialization.propertyList(from: data, format: nil)) as? [String: Any]
  }
}

/// One walk of one menu method: the elements read so far, the submenus opened, and the first thing that ended it early.
private final class MenuReader {
  let deadline: TimeInterval
  let stopped: () -> Bool
  let appName: String
  /// A timeout or a stop: it ends the walk, and is the answer.
  private(set) var failure: HelperFailure?
  /// Submenus opened to read them, in order (closed again with AXCancel unless the choice went through).
  private(set) var opened: [AXUIElement] = []
  /// The items of each level read, by the index path that reaches it ([] is the menu bar).
  var levels: [[Int]: [AXUIElement]] = [:]

  init(deadline: TimeInterval, stopped: @escaping () -> Bool, appName: String) {
    self.deadline = deadline
    self.stopped = stopped
    self.appName = appName
  }

  /// Whether the walk may go on: not stopped, within the watchdog.
  func live() -> Bool {
    if failure != nil { return false }
    if stopped() {
      failure = HelperFailure(.stopped, stoppedMessage)
    } else if ProcessInfo.processInfo.systemUptime > deadline {
      failure = HelperFailure(.timeout, "\(appName) didn't answer about its menus in time.")
    }
    return failure == nil
  }

  func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    guard live() else { return nil }
    AXUIElementSetMessagingTimeout(element, AX.messagingTimeout)
    var value: CFTypeRef?
    let error = AXUIElementCopyAttributeValue(element, name as CFString, &value)
    if error == .cannotComplete { failure = HelperFailure(.timeout, "\(appName) didn't answer about its menus in time.") }
    return error == .success ? value : nil
  }

  func elements(_ element: AXUIElement, _ name: String) -> [AXUIElement] {
    attribute(element, name) as? [AXUIElement] ?? []
  }

  func child(_ element: AXUIElement, _ name: String) -> AXUIElement? {
    guard let value = attribute(element, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
    return unsafeDowncast(value, to: AXUIElement.self)
  }

  /// The menu an item (or a menu bar item) opens: its AXMenu child.
  func submenu(of item: AXUIElement) -> AXUIElement? {
    elements(item, kAXChildrenAttribute).first { attribute($0, kAXRoleAttribute) as? String == kAXMenuRole }
  }

  func entry(_ item: AXUIElement, menuBar: Bool) -> MenuEntry {
    let title = attribute(item, kAXTitleAttribute) as? String ?? ""
    let enabled = attribute(item, kAXEnabledAttribute) as? Bool ?? true
    let mark = attribute(item, kAXMenuItemMarkCharAttribute) as? String ?? ""
    return MenuEntry(title: title, enabled: enabled, checked: !MenuRules.fold(mark).isEmpty, hasSubmenu: menuBar || submenu(of: item) != nil)
  }

  /// Opens a submenu with AXPress to read it (only a choice does, only for an empty one), and remembers it to close it again — also when
  /// the press did not answer in time (an app tracking the menu it just opened may not): the menu may be open, and is never left open.
  func open(_ item: AXUIElement) -> AXUIElement? {
    guard live() else { return nil }
    AXUIElementSetMessagingTimeout(item, AX.messagingTimeout)
    let opening = AXUIElementPerformAction(item, kAXPressAction as CFString)
    guard opening == .success || opening == .cannotComplete else { return nil }
    usleep(Menus.openSettle)
    guard let menu = submenu(of: item) else { return nil }
    opened.append(menu)
    return menu
  }

  /// Closes what `open` opened, innermost first.
  func closeOpened() {
    for menu in opened.reversed() {
      AXUIElementSetMessagingTimeout(menu, AX.messagingTimeout)
      _ = AXUIElementPerformAction(menu, kAXCancelAction as CFString)
    }
    opened.removeAll()
  }
}

/// menuList and menuChoose, one at a time on their own queue.
final class MenuActor: @unchecked Sendable {
  typealias Reply = @Sendable (Result<[String: Any], HelperFailure>, [String: Any]?) -> Void

  private let lane = ActionLane(label: "app.muxcode.computer.menu")
  private let log = Logger(subsystem: "app.muxcode.computer", category: "menu")

  /// Stops the method in flight (between two steps) and any queued behind it; each answers `stopped`.
  func cancel() {
    lane.cancel()
  }

  /// Stops them, and waits at most `timeout` seconds for the method in flight to end (closing what it opened): the helper's exit.
  @discardableResult
  func cancelAndDrain(timeout: Double) -> Bool {
    lane.cancelAndDrain(timeout: timeout)
  }

  func perform(_ p: MenuParams, context: TargetContext, policy: Policy, reply: @escaping Reply) {
    lane.run({ [self] stopped in
      let (result, data) = run(p, context: context, policy: policy, stopped: stopped)
      reply(result, data)
    }, cancelled: { reply(.failure(HelperFailure(.stopped, stoppedMessage)), nil) })
  }

  private func run(_ p: MenuParams, context: TargetContext, policy: Policy, stopped: @escaping () -> Bool)
    -> (Result<[String: Any], HelperFailure>, [String: Any]?) {
    // 1. No grant, nothing read.
    guard AXIsProcessTrusted() else { return (.failure(HelperFailure(.noAccessibility, noAccessibilityMessage)), nil) }
    // 2. The app itself, as it runs now: never MuxCode, the helper or a never-listed app; the pid main named, with its bundle id.
    if let failure = Targets.menuTargetRefusal(expect: p.expect, context: context, policy: policy) { return (.failure(failure), nil) }
    let name = NSRunningApplication(processIdentifier: p.expect.pid)?.localizedName ?? p.expect.bundleId
    let reader = MenuReader(deadline: ProcessInfo.processInfo.systemUptime + MenuRules.watchdogSeconds, stopped: stopped, appName: name)
    // 3. Only this pid's own menu bar.
    let app = AXUIElementCreateApplication(p.expect.pid)
    guard let bar = reader.child(app, kAXMenuBarAttribute) else {
      return (.failure(reader.failure ?? HelperFailure(.notFound, "\(name) has no menu bar the helper can read.")), nil)
    }
    // 4. The path, level by level, through MenuRules.
    let walked = MenuRules.walk(path: p.path, action: p.action, refused: Menus.refusedKeys,
                                services: Menus.services.current()) { indices -> Result<[MenuEntry], MenuRefusal> in
      if indices.isEmpty {
        let items = reader.elements(bar, kAXChildrenAttribute)
        reader.levels[[]] = items
        return .success(items.map { reader.entry($0, menuBar: true) })
      }
      guard let parent = reader.levels[Array(indices.dropLast())], let index = indices.last, parent.indices.contains(index) else {
        return .success([])
      }
      let item = parent[index]
      var items = reader.submenu(of: item).map { reader.elements($0, kAXChildrenAttribute) } ?? []
      if items.isEmpty && p.action == .choose, let filled = reader.open(item) { items = reader.elements(filled, kAXChildrenAttribute) }
      reader.levels[indices] = items
      return .success(items.map { reader.entry($0, menuBar: false) })
    }
    if let failure = reader.failure {
      reader.closeOpened()
      return (.failure(failure), nil)
    }
    let walk: MenuWalk
    switch walked {
    case .failure(let stop):
      reader.closeOpened()
      return (.failure(stop.failure), stop.data)
    case .success(let w):
      walk = w
    }
    if p.action == .list { return (.success(MenuRules.listJSON(walk)), nil) }
    // 5. The press, once every step passed, still within the watchdog and not stopped.
    guard let last = walk.indices.last, let level = reader.levels[Array(walk.indices.dropLast())], level.indices.contains(last),
          reader.live() else {
      reader.closeOpened()
      return (.failure(reader.failure ?? HelperFailure(.notFound, "The menu changed while the helper read it.")), nil)
    }
    let item = level[last]
    AXUIElementSetMessagingTimeout(item, AX.messagingTimeout)
    let pressed = AXUIElementPerformAction(item, kAXPressAction as CFString)
    let path = walk.titles.compactMap(MenuRules.label)
    switch pressed {
    case .success:
      return (.success(["path": path, "confirmed": true]), nil)
    case .cannotComplete:
      // The app took the press but hasn't answered yet — an item that opens a dialog keeps it busy: done, unconfirmed.
      log.info("a menu item was pressed and its app did not answer in time")
      return (.success(["path": path, "confirmed": false]), nil)
    default:
      reader.closeOpened()
      return (.failure(HelperFailure(.internalError, "\(name) did not take the press (Accessibility error \(pressed.rawValue)).")), nil)
    }
  }
}
