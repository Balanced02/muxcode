// The helper's end of the channel (docs/ARCHITECTURE.md §5.21, TF 5.17).
//
// A Unix socket at $(getconf DARWIN_USER_TEMP_DIR)<bundle id>/ctl.sock: the per-user temp dir is the user's own and 0700, the
// subdirectory is made 0700 and the socket 0600. The helper listens; MuxCode main connects. Every connection is verified (Peer.swift)
// before a frame is read. One controller at a time: a second verified connection is answered `busy` and closed. Thirty seconds with no
// controller and the helper removes its socket and exits. If the path stops being this helper's socket (removed, or replaced by
// another listener), the helper binds it again. On a controller's disconnect it releases whatever it holds — the dead-man switch: an
// action in flight is stopped between two events and any button it holds is released, a menu choice between two of its steps; the
// owner watch and its mouse tap, the window watch, the Esc watch, the tcc poll and the overlay list go. The same happens to the input
// and the owner watch when the controller sends nothing for 6 s (main pings every 2 s): a MuxCode that hangs never leaves a button held
// down. The helper's exit — `quit`, SIGTERM, the idle exit — stops an action in flight the same way and waits, bounded, until it has let
// go before the process ends.
//
// Every method passes the gate first (Handshake.swift: hello first; a helper that is not its own responsible process, or that sits
// inside another app's bundle, refuses all but hello and quit; an Accessibility method is `no_accessibility` without the grant; a dev
// peer whose launch the exec screen flagged gets no grant method and no window titles; a release helper posts no input for a MuxCode
// whose fuses are not closed). The work of each lives in its own file: Displays, Apps, Windows, Targets, Capture (the only capture
// code), Keys and Activity (the only event taps), AX (Accessibility reads at a point and of the focus), Menu (an app's own menus: the
// only Accessibility actions, AXPress and AXCancel), Input (the only posting), Permissions (the only permission requests).

import CoreGraphics
import Darwin
import Foundation
import HelperCore
import os

struct HelperIdentity: Sendable {
  let build: Build
  let version: String
  let bundleId: String
  let bundlePath: String
  let responsibleSelf: Bool?
  /// false when this bundle sits inside another app's bundle (Placement.swift): every method but hello and quit is refused.
  let standalone: Bool
  let features: [String]
  /// A dev helper built with --capture-test: when its one captureDisplayForTest expires (epoch ms); nil otherwise (CaptureTestOptIn).
  let captureTestDeadline: Double?
}

final class Server: @unchecked Sendable {
  static let idleExitSeconds = 30.0
  static let rebindCheckSeconds = 2.0

  let identity: HelperIdentity
  let socketPath: String
  /// The sealed never list; nil means it could not be loaded and every capture and every window title is refused (fail closed).
  let policy: Policy?
  private let directory: String
  private let verifier: PeerVerifier
  private let queue = DispatchQueue(label: "app.muxcode.computer.server")        // all state below
  private let acceptQueue = DispatchQueue(label: "app.muxcode.computer.accept")  // accept + peer checks, one at a time
  private let log = Logger(subsystem: "app.muxcode.computer", category: "server")

  private var listenFD: Int32 = -1
  private var listenInode: ino_t = 0
  private var acceptSource: DispatchSourceRead?
  private var controller: Connection?
  private var peerRefusals = 0
  private var idleTimer: DispatchSourceTimer?
  private var rebindTimer: DispatchSourceTimer?
  private var fuseCache: [String: FuseSummary] = [:]
  // The controller's Phase B state, all released on its disconnect.
  private var overlayIds: Set<UInt32> = []
  private var stopBar: CGRect?
  private let windowWatch = WindowWatch()
  private let tccWatch = TccWatch()
  private let escapeWatch = EscapeWatch()
  // Phase C, released on disconnect too.
  private let ownerWatch = OwnerWatch()
  private let input = InputPoster()
  private let menus = MenuActor()
  /// When the controller last sent a request (systemUptime), for the dead-man switch.
  private var lastRequestAt = ProcessInfo.processInfo.systemUptime
  private var deadManTimer: DispatchSourceTimer?
  static let deadManSeconds = 6.0
  /// captureDisplayForTest answers once per launch (CaptureTestOptIn).
  private var captureTestUsed = false

  init(identity: HelperIdentity, directory: String, verifier: PeerVerifier, policy: Policy?) {
    self.identity = identity
    self.directory = directory
    self.socketPath = (directory as NSString).appendingPathComponent("ctl.sock")
    self.verifier = verifier
    self.policy = policy
  }

  func start() throws {
    try queue.sync {
      try prepareDirectory()
      try bindAndListen()
      armIdle()
      let timer = DispatchSource.makeTimerSource(queue: queue)
      timer.schedule(deadline: .now() + Self.rebindCheckSeconds, repeating: Self.rebindCheckSeconds)
      timer.setEventHandler { [weak self] in self?.checkPath() }
      timer.resume()
      rebindTimer = timer
    }
  }

  // MARK: socket

  private func prepareDirectory() throws {
    var st = stat()
    if lstat(directory, &st) == 0 {
      let isDir = (st.st_mode & S_IFMT) == S_IFDIR
      if !isDir || st.st_uid != getuid() {
        // A file or symlink where our directory belongs: not ours to trust. (Another user's entry cannot exist in our own 0700 dir.)
        if unlink(directory) != 0 { throw POSIXError(.EEXIST) }
      }
    }
    if mkdir(directory, 0o700) != 0 && errno != EEXIST { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    chmod(directory, 0o700)
  }

  private func bindAndListen() throws {
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else { throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let maxPath = MemoryLayout.size(ofValue: addr.sun_path) - 1
    guard socketPath.utf8.count <= maxPath else { close(fd); throw POSIXError(.ENAMETOOLONG) }
    withUnsafeMutableBytes(of: &addr.sun_path) { raw in
      raw.copyBytes(from: socketPath.utf8)
    }
    // A socket file left by a crashed helper, or put there by someone else: ours to replace (the directory is ours and 0700).
    unlink(socketPath)
    let old = umask(0o077)
    let bound = withUnsafePointer(to: &addr) {
      $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) }
    }
    umask(old)
    guard bound == 0 else { let e = errno; close(fd); throw POSIXError(POSIXErrorCode(rawValue: e) ?? .EIO) }
    chmod(socketPath, 0o600)
    guard listen(fd, 8) == 0 else { let e = errno; close(fd); throw POSIXError(POSIXErrorCode(rawValue: e) ?? .EIO) }
    _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK)
    var st = stat()
    stat(socketPath, &st)
    listenFD = fd
    listenInode = st.st_ino

    let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: acceptQueue)
    source.setEventHandler { [weak self] in self?.acceptPending(fd) }
    source.setCancelHandler { close(fd) }
    source.resume()
    acceptSource = source
    log.info("listening")
  }

  /// Every 2 s: is the path still our socket? If it was removed or replaced, bind it again.
  private func checkPath() {
    var st = stat()
    if stat(socketPath, &st) == 0 && st.st_ino == listenInode && (st.st_mode & S_IFMT) == S_IFSOCK { return }
    log.notice("the socket path is no longer ours; binding it again")
    acceptSource?.cancel()
    acceptSource = nil
    do {
      try prepareDirectory()
      try bindAndListen()
    } catch {
      log.error("rebind failed: \(String(describing: error), privacy: .public)")
    }
  }

  private func acceptPending(_ listener: Int32) {
    while true {
      let fd = accept(listener, nil, nil)
      if fd < 0 { return }   // EAGAIN: nothing more waiting
      var one: Int32 = 1
      setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
      _ = fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) & ~O_NONBLOCK)   // accepted sockets inherit O_NONBLOCK on Darwin
      let verdict = verifier.verify(fd: fd)
      guard verdict.ok else {
        queue.sync { peerRefusals += 1 }
        close(fd)
        continue
      }
      queue.async { self.adopt(fd: fd, verdict: verdict) }
    }
  }

  private func adopt(fd: Int32, verdict: PeerVerdict) {
    if controller != nil {
      Connection.answerBusy(fd: fd)
      return
    }
    let connection = Connection(fd: fd, peer: verdict, server: self)
    controller = connection
    idleTimer?.cancel()
    idleTimer = nil
    lastRequestAt = ProcessInfo.processInfo.systemUptime
    armDeadMan()
    connection.startReading()
  }

  // MARK: requests (called on `queue` by Connection)

  func connectionClosed(_ connection: Connection) {
    queue.async {
      guard self.controller === connection else { return }
      self.controller = nil
      self.releaseEverything()
      self.armIdle()
    }
  }

  func handle(_ request: Request, from connection: Connection) {
    queue.async {
      guard self.controller === connection else { return }
      self.lastRequestAt = ProcessInfo.processInfo.systemUptime
      self.deadManFired = false
      if let (code, message) = gate(method: request.method, helloDone: connection.helloDone,
                                    responsibleSelf: self.identity.responsibleSelf, standalone: self.identity.standalone,
                                    execScreen: connection.peer.execScreen, features: self.identity.features, build: self.identity.build,
                                    accessibility: Preflight.accessibilityGranted(), peerFuses: self.fuses(of: connection.peer)) {
        connection.send(errorResponse(id: request.id, code: code, message: message))
        return
      }
      switch request.method {
      case "hello":
        if let (code, message) = checkHello(request.params, helperVersion: self.identity.version, build: self.identity.build) {
          connection.send(errorResponse(id: request.id, code: code, message: message))
          return
        }
        connection.helloDone = true
        // The tcc poll runs for a controller that said hello, on a helper allowed to work at all.
        if self.identity.responsibleSelf != false && self.identity.standalone { self.startTccWatch(for: connection) }
        connection.send(okResponse(id: request.id, result: [
          "protocol": Wire.protocolVersion,
          "helperVersion": self.identity.version,
          "build": self.identity.build.rawValue,
          "pid": Int(getpid()),
          "bundlePath": self.identity.bundlePath,
          "responsibleSelf": self.identity.responsibleSelf.map { $0 as Any } ?? NSNull(),
          "standalone": self.identity.standalone,
          "features": self.identity.features,
          // What the exec screen found in this peer's launch (a dev helper accepts such a peer without its grant methods); null: clean.
          "peerScreen": connection.peer.execScreen.map { $0 as Any } ?? NSNull(),
        ]))
      case "ping":
        connection.send(okResponse(id: request.id))
      case "status":
        connection.send(okResponse(id: request.id, result: [
          "screenRecording": Preflight.screenRecording(),
          "accessibility": Preflight.accessibility(),
          "postEvents": Preflight.postEvents(),
          // Accessibility came after this process started: its posting and listening readings are its first ones, and main relaunches
          // it (HelperCore GrantHistory; TF 5.17, 2026-09-29).
          "relaunch": Preflight.relaunchForGrant(),
          // Whether it read Accessibility denied since it started: main's evidence for asking a relaunch its gap refused again.
          "deniedSinceLaunch": Preflight.deniedSinceLaunch(),
          "secureInput": Preflight.secureInput(),
          "fuses": self.fuses(of: connection.peer).rawValue,
          "peerRefusals": self.peerRefusals,
        ]))
      case "quit":
        connection.send(okResponse(id: request.id))
        self.exitCleanly()
      default:
        self.handleView(request, from: connection)
      }
    }
  }

  // MARK: Phase B, view only (called on `queue`, after the gate)

  private func handleView(_ request: Request, from connection: Connection) {
    let id = request.id
    let p = request.params
    switch request.method {
    case "displays":
      DispatchQueue.main.async {
        MainActor.assumeIsolated { connection.send(okResponse(id: id, list: Displays.list())) }
      }
    case "apps":
      connection.send(okResponse(id: id, list: Apps.list()))
    case "resolveApp":
      reply(id, connection, ResolveParams.parse(p).flatMap { Apps.resolve(bundleId: $0.bundleId) })
    case "icon":
      switch IconParams.parse(p) {
      case .failure(let failure):
        connection.send(errorResponse(id: id, failure: failure))
      case .success(let icon):
        DispatchQueue.main.async {
          MainActor.assumeIsolated { self.reply(id, connection, Apps.icon(bundleId: icon.bundleId, px: icon.px)) }
        }
      }
    case "windows":
      switch WindowsParams.parse(p) {
      case .failure(let failure):
        connection.send(errorResponse(id: id, failure: failure))
      case .success(let w):
        // Titles are what Screen Recording guards: never for a peer the exec screen flagged (a dev peer), and without the sealed policy
        // the helper cannot tell whose titles it may show.
        let titles = windowTitlesAllowed(asked: w.titles, execScreen: connection.peer.execScreen)
        if titles && policy == nil {
          connection.send(errorResponse(id: id, code: .internalError, message: Policy.missingMessage))
          return
        }
        let scope = windowScope(w.scope, titles: titles && Preflight.screenRecordingGranted(), connection: connection)
        connection.send(okResponse(id: id, list: Windows.list(scope)))
      }
    case "watch":
      switch WatchParams.parse(p) {
      case .failure(let failure):
        connection.send(errorResponse(id: id, failure: failure))
      case .success(let w):
        let apps = w.scope
        let peerPid = connection.peer.pid
        if w.owner {
          // The mouse tap only with Accessibility, and never for a peer the exec screen flagged (it gets the HID state's idle times).
          let useTap = connection.peer.execScreen == nil
          ownerWatch.start(queue: queue, useTap: useTap) { [weak self, weak connection] report in
            guard let self, let connection, self.controller === connection else { return }
            connection.send(event("owner", report))
          }
        } else {
          ownerWatch.stop()
        }
        windowWatch.start(queue: queue, interval: w.interval, poll: { [weak self] in
          guard let self else { return [] }
          // Read on the queue each tick: setOverlays may change the overlays while the watch runs.
          return Windows.list(WindowScope(apps: apps, titles: false, peerPid: peerPid, overlays: self.overlayIds, policy: self.policy))
        }, emit: { [weak self, weak connection] windows in
          guard let self, let connection, self.controller === connection else { return }
          connection.send(event("windows", ["windows": windows]))
        })
        connection.send(okResponse(id: id))
      }
    case "unwatch":
      windowWatch.stop()
      ownerWatch.stop()
      connection.send(okResponse(id: id))
    case "stop":
      // Release everything and stop an action or a menu choice in flight; Esc stays watched until main turns it off.
      input.cancel()
      menus.cancel()
      windowWatch.stop()
      ownerWatch.stop()
      connection.send(okResponse(id: id))
    case "setOverlays":
      switch OverlayParams.parse(p) {
      case .failure(let failure):
        connection.send(errorResponse(id: id, failure: failure))
      case .success(let o):
        overlayIds = Set(o.windowIds)
        stopBar = o.stopBar
        connection.send(okResponse(id: id))
        let states = Windows.sharingStates(of: o.windowIds)
        let unprotected = o.windowIds.filter { (states[$0] ?? 0) != 0 }.map { Int($0) }
        connection.send(event("overlayCheck", ["ok": unprotected.isEmpty, "unprotected": unprotected]))
      }
    case "screenshot":
      if policy == nil {
        connection.send(errorResponse(id: id, code: .internalError, message: Policy.missingMessage))
        return
      }
      switch ScreenshotParams.parse(p) {
      case .failure(let failure):
        connection.send(errorResponse(id: id, failure: failure))
      case .success(let shot):
        Capture.screenshot(shot, policy: policy, peerPid: connection.peer.pid) { result in
          connection.send(Self.response(id, result))
        }
      }
    case "requestPermission":
      switch PermissionParams.parse(p) {
      case .failure(let failure):
        connection.send(errorResponse(id: id, failure: failure))
      case .success(let permission) where permission.kind == .accessibility:
        // The owner's "Grant Accessibility to the helper": the only call that may show the Accessibility prompt.
        DispatchQueue.main.async {
          MainActor.assumeIsolated { connection.send(okResponse(id: id, result: ["opened": PermissionRequest.accessibility()])) }
        }
      case .success:
        DispatchQueue.main.async {
          MainActor.assumeIsolated { connection.send(okResponse(id: id, result: ["opened": PermissionRequest.screenRecording()])) }
        }
      }
    case "keyWatch":
      switch KeyWatchParams.parse(p) {
      case .failure(let failure):
        connection.send(errorResponse(id: id, failure: failure))
      case .success(let k) where k.escape:
        let available = escapeWatch.start { [weak self, weak connection] in
          guard let self, let connection else { return }
          self.queue.async {
            guard self.controller === connection else { return }
            connection.send(event("escape"))
          }
        }
        connection.send(okResponse(id: id, result: ["available": available]))
      case .success:
        escapeWatch.stop()
        connection.send(okResponse(id: id, result: ["available": EscapeWatch.grantAllowsTap()]))
      }
    #if MUX_DEV
    case "captureDisplayForTest":
      // The gate let it through only for a helper built with --capture-test and a peer the exec screen passed; one per launch, and
      // only before the deadline sealed into the build (CaptureTestOptIn).
      guard let displayId = jsonUInt32(p["displayId"]) else {
        connection.send(errorResponse(id: id, code: .badRequest, message: "captureDisplayForTest needs a displayId."))
        return
      }
      if let why = CaptureTestOptIn.refusal(deadline: identity.captureTestDeadline, nowMs: Date().timeIntervalSince1970 * 1000,
                                           used: captureTestUsed) {
        connection.send(errorResponse(id: id, code: .notAuthorized, message: why))
        return
      }
      captureTestUsed = true
      Capture.displayForTest(displayId: displayId) { result in connection.send(Self.response(id, result)) }
    #endif
    default:
      handleClick(request, from: connection)
    }
  }

  // MARK: Phase C, click (called on `queue`, after the gate: an Accessibility method only reaches here while the helper holds it)

  private func handleClick(_ request: Request, from connection: Connection) {
    let id = request.id
    let p = request.params
    switch request.method {
    case "hitTest":
      switch PointParams.parse(p, method: "hitTest") {
      case .failure(let failure):
        connection.send(errorResponse(id: id, failure: failure))
      case .success(let point):
        guard let policy else { return connection.send(errorResponse(id: id, code: .internalError, message: Policy.missingForInputMessage)) }
        connection.send(okResponse(id: id, result: Targets.report(point.point, context: targetContext(connection), policy: policy)))
      }
    case "activity":
      connection.send(okResponse(id: id, result: ownerWatch.monitor.report()))
    case "elementAt":
      switch ElementAtParams.parse(p) {
      case .failure(let failure):
        connection.send(errorResponse(id: id, failure: failure))
      case .success(let e):
        guard let policy else { return connection.send(errorResponse(id: id, code: .internalError, message: Policy.missingForInputMessage)) }
        let peerPid = connection.peer.pid
        AX.queue.async {
          switch AX.element(at: e.point, expect: e.expect, peerPid: peerPid, policy: policy) {
          case .failure(let failure): connection.send(errorResponse(id: id, failure: failure))
          case .success(let element): connection.send(["id": id, "ok": true, "r": element.map { $0 as Any } ?? NSNull()])
          }
        }
      }
    case "focused":
      AX.queue.async { connection.send(Self.response(id, AX.focused())) }
    case "patch":
      switch PatchParams.parse(p) {
      case .failure(let failure):
        connection.send(errorResponse(id: id, failure: failure))
      case .success(let patch):
        Capture.patch(patch, policy: policy, peerPid: connection.peer.pid) { result in connection.send(Self.response(id, result)) }
      }
    case "click":
      // A double click opens what is at its point, a drag's drop what is at its end (checked in Finder: the review's finding 14), and a
      // drag let go where it started what came under its start (the final review's re-check).
      perform(id, connection, ClickParams.parse(p).map { ($0.steps, [$0.point], $0.flags, $0.expect, Optional($0.point), $0.count == 2 ? $0.point : nil, nil) })
    case "drag":
      perform(id, connection, DragParams.parse(p).map { ($0.steps, [$0.from, $0.to], CGEventFlags(), $0.expect, nil, Optional($0.to), Optional($0.from)) })
    case "scroll":
      perform(id, connection, ScrollParams.parse(p).map { ($0.steps, [$0.point], CGEventFlags(), $0.expect, nil, nil, nil) })
    case "menuList", "menuChoose":
      // The target's own menus (Menu.swift): read, or one item pressed through Accessibility — never a pointer event.
      switch MenuParams.parse(p, action: request.method == "menuList" ? .list : .choose) {
      case .failure(let failure):
        connection.send(errorResponse(id: id, failure: failure))
      case .success(let menu):
        guard let policy else { return connection.send(errorResponse(id: id, code: .internalError, message: Policy.missingForInputMessage)) }
        menus.perform(menu, context: targetContext(connection), policy: policy) { result, data in
          switch result {
          case .success(let value): connection.send(okResponse(id: id, result: value))
          case .failure(let failure):
            connection.send(data.map { errorResponse(id: id, failure: failure, data: $0) } ?? errorResponse(id: id, failure: failure))
          }
        }
      }
    default:
      connection.send(errorResponse(id: id, code: .unknownMethod, message: "This helper has no method \(request.method)."))
    }
  }

  private typealias Action = (steps: [InputStep], points: [CGPoint], flags: CGEventFlags, expect: ExpectedTarget, labelAt: CGPoint?, opensAt: CGPoint?,
                              startsAt: CGPoint?)

  /// An input action: parameters, the sealed policy (fail closed), then Input.swift's own checks and the events.
  private func perform(_ id: Int, _ connection: Connection, _ parsed: Result<Action, HelperFailure>) {
    let action: Action
    switch parsed {
    case .failure(let failure): return connection.send(errorResponse(id: id, failure: failure))
    case .success(let a): action = a
    }
    guard let policy else { return connection.send(errorResponse(id: id, code: .internalError, message: Policy.missingForInputMessage)) }
    input.perform(steps: action.steps, points: action.points, flags: action.flags, expect: action.expect, labelAt: action.labelAt, opensAt: action.opensAt,
                  startsAt: action.startsAt, context: targetContext(connection), policy: policy, owner: ownerWatch.monitor) { result, data in
      switch result {
      case .success(let value): connection.send(okResponse(id: id, result: value))
      case .failure(let failure):
        connection.send(data.map { errorResponse(id: id, failure: failure, data: $0) } ?? errorResponse(id: id, failure: failure))
      }
    }
  }

  private func targetContext(_ connection: Connection) -> TargetContext {
    Targets.context(peerPid: connection.peer.pid, overlays: overlayIds, stopBar: stopBar)
  }

  /// No request from the controller for `deadManSeconds` while it is connected: stop any action and the owner watch (its tap).
  private func armDeadMan() {
    deadManTimer?.cancel()
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + 1, repeating: 1, leeway: .milliseconds(200))
    timer.setEventHandler { [weak self] in
      // Once per silence: the next request re-arms it.
      guard let self, self.controller != nil, !self.deadManFired,
            ProcessInfo.processInfo.systemUptime - self.lastRequestAt > Self.deadManSeconds else { return }
      self.log.notice("no request for \(Self.deadManSeconds, privacy: .public) s: input and the owner watch stopped")
      self.deadManFired = true
      self.input.cancel()
      self.menus.cancel()
      self.ownerWatch.stop()
    }
    timer.resume()
    deadManTimer = timer
    deadManFired = false
  }

  private var deadManFired = false

  private func startTccWatch(for connection: Connection) {
    tccWatch.start(queue: queue) { [weak self, weak connection] screenRecording, accessibility, relaunch in
      guard let self, let connection, self.controller === connection else { return }
      connection.send(event("tcc", ["screenRecording": screenRecording, "accessibility": accessibility, "relaunch": relaunch]))
    }
  }

  private func windowScope(_ apps: AppScope, titles: Bool, connection: Connection) -> WindowScope {
    WindowScope(apps: apps, titles: titles, peerPid: connection.peer.pid, overlays: overlayIds, policy: policy)
  }

  private func reply(_ id: Int, _ connection: Connection, _ result: Result<[String: Any], HelperFailure>) {
    connection.send(Self.response(id, result))
  }

  private static func response(_ id: Int, _ result: Result<[String: Any], HelperFailure>) -> [String: Any] {
    switch result {
    case .success(let value): return okResponse(id: id, result: value)
    case .failure(let failure): return errorResponse(id: id, failure: failure)
    }
  }

  /// MuxCode's fuses, read once per peer executable (the framework is memory-mapped; ~200 MB is searched, not read).
  private func fuses(of peer: PeerVerdict) -> FuseSummary {
    guard let executable = peer.mainExecutable else { return .unknown }
    if let cached = fuseCache[executable] { return cached }
    let summary = fuseSummary(mainExecutable: executable)
    fuseCache[executable] = summary
    return summary
  }

  /// The dead-man switch: on a controller's disconnect, let go of everything it started — an action in flight (stopped between two
  /// events, its button released), the owner watch and its tap, the window watch, the Esc watch and the tcc poll; the overlays it named
  /// belong to it too.
  private func releaseEverything() {
    input.cancel()
    menus.cancel()
    ownerWatch.stop()
    deadManTimer?.cancel()
    deadManTimer = nil
    windowWatch.stop()
    escapeWatch.stop()
    tccWatch.stop()
    overlayIds = []
    stopBar = nil
  }

  private func armIdle() {
    idleTimer?.cancel()
    let timer = DispatchSource.makeTimerSource(queue: queue)
    timer.schedule(deadline: .now() + Self.idleExitSeconds)
    timer.setEventHandler { [weak self] in
      guard let self, self.controller == nil else { return }
      self.log.info("no controller for \(Self.idleExitSeconds, privacy: .public) s; exiting")
      self.exitCleanly()
    }
    timer.resume()
    idleTimer = timer
  }

  /// How long the exit waits for an action it stopped to let go of what it holds — a drag's button: the rest of one pause (at most
  /// 80 ms) or of a look in progress (a drop's: in Finder the item read again within 300 ms, then the window list), the move back to
  /// where the drag started, a look there (the window list alone: a drop's look reads no menu and no page), and the tagged release;
  /// with a window over the start as well, 0.5 s by the clock from the first look there, and one look past it (InputRun.letGo; the
  /// final review: it counted looks) — and for a menu choice to close what it opened (one read: at most the 0.5 s messaging timeout).
  static let exitDrainSeconds = 1.5

  /// Stops an action or a menu choice in flight and waits, bounded, until it has let go (a drag cut short by `quit`, SIGTERM or the
  /// idle exit still releases its button: the review's finding 21), then removes the socket if it is still ours, and exits. Called on
  /// `queue`, never on an action's own.
  func exitCleanly() -> Never {
    input.cancel()
    menus.cancel()
    let deadline = ProcessInfo.processInfo.systemUptime + Self.exitDrainSeconds
    input.cancelAndDrain(timeout: deadline - ProcessInfo.processInfo.systemUptime)
    menus.cancelAndDrain(timeout: deadline - ProcessInfo.processInfo.systemUptime)
    var st = stat()
    if stat(socketPath, &st) == 0 && st.st_ino == listenInode { unlink(socketPath) }
    exit(0)
  }

  func exitFromSignal() {
    queue.async { self.exitCleanly() }
  }
}

/// One verified connection. Reads on its own thread; writes are serialised by a lock.
final class Connection: @unchecked Sendable {
  let fd: Int32
  let peer: PeerVerdict
  var helloDone = false   // touched on Server.queue only
  private weak var server: Server?
  private let writeLock = NSLock()
  private var closed = false

  init(fd: Int32, peer: PeerVerdict, server: Server) {
    self.fd = fd
    self.peer = peer
    self.server = server
  }

  func startReading() {
    let thread = Thread { [self] in self.readLoop() }
    thread.name = "app.muxcode.computer.connection"
    thread.start()
  }

  private func readLoop() {
    var decoder = FrameDecoder()
    var chunk = [UInt8](repeating: 0, count: 64 * 1024)
    reading: while true {
      let n = chunk.withUnsafeMutableBytes { read(fd, $0.baseAddress, $0.count) }
      if n <= 0 { break }
      let frames: [[String: Any]]
      do {
        frames = try decoder.push(Array(chunk[0..<n]))
      } catch {
        break reading   // an oversize or malformed frame: nothing after it can be trusted to line up
      }
      for frame in frames {
        if let request = parseRequest(frame) { server?.handle(request, from: self) }
      }
    }
    shutdownAndClose()
    server?.connectionClosed(self)
  }

  func send(_ object: [String: Any]) {
    guard let bytes = try? encodeFrame(object) else { return }
    writeLock.lock()
    defer { writeLock.unlock() }
    if closed { return }
    var offset = 0
    while offset < bytes.count {
      let n = bytes[offset...].withUnsafeBytes { write(fd, $0.baseAddress, $0.count) }
      if n <= 0 { break }
      offset += n
    }
  }

  private func shutdownAndClose() {
    writeLock.lock()
    defer { writeLock.unlock() }
    if closed { return }
    closed = true
    shutdown(fd, SHUT_RDWR)
    close(fd)
  }

  /// A second controller while one is live: answer its first request `busy` (waiting at most 2 s for it), then close.
  static func answerBusy(fd: Int32) {
    let thread = Thread {
      var timeout = timeval(tv_sec: 2, tv_usec: 0)
      setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
      var decoder = FrameDecoder(max: 64 * 1024)
      var chunk = [UInt8](repeating: 0, count: 64 * 1024)
      outer: while true {
        let n = chunk.withUnsafeMutableBytes { read(fd, $0.baseAddress, $0.count) }
        if n <= 0 { break }
        guard let frames = try? decoder.push(Array(chunk[0..<n])) else { break }
        for frame in frames {
          guard let request = parseRequest(frame) else { continue }
          let reply = errorResponse(id: request.id, code: .busy, message: "Another MuxCode is already connected to this helper.")
          if let bytes = try? encodeFrame(reply) { _ = bytes.withUnsafeBytes { write(fd, $0.baseAddress, $0.count) } }
          break outer
        }
      }
      shutdown(fd, SHUT_RDWR)
      close(fd)
    }
    thread.start()
  }
}
