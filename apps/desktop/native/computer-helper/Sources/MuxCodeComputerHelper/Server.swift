// The helper's end of the channel (docs/ARCHITECTURE.md §5.21, TF 5.17).
//
// A Unix socket at $(getconf DARWIN_USER_TEMP_DIR)<bundle id>/ctl.sock: the per-user temp dir is the user's own and 0700, the
// subdirectory is made 0700 and the socket 0600. The helper listens; MuxCode main connects. Every connection is verified (Peer.swift)
// before a frame is read. One controller at a time: a second verified connection is answered `busy` and closed. Thirty seconds with no
// controller and the helper removes its socket and exits. If the path stops being this helper's socket (removed, or replaced by
// another listener), the helper binds it again. On a controller's disconnect it releases whatever it holds (nothing in Phase A: no
// input exists yet) — the dead-man switch later phases fill in.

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
  let features: [String]
}

final class Server: @unchecked Sendable {
  static let idleExitSeconds = 30.0
  static let rebindCheckSeconds = 2.0

  let identity: HelperIdentity
  let socketPath: String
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

  init(identity: HelperIdentity, directory: String, verifier: PeerVerifier) {
    self.identity = identity
    self.directory = directory
    self.socketPath = (directory as NSString).appendingPathComponent("ctl.sock")
    self.verifier = verifier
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
      if let (code, message) = gate(method: request.method, helloDone: connection.helloDone,
                                    responsibleSelf: self.identity.responsibleSelf, features: self.identity.features) {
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
        connection.send(okResponse(id: request.id, result: [
          "protocol": Wire.protocolVersion,
          "helperVersion": self.identity.version,
          "build": self.identity.build.rawValue,
          "pid": Int(getpid()),
          "bundlePath": self.identity.bundlePath,
          "responsibleSelf": self.identity.responsibleSelf.map { $0 as Any } ?? NSNull(),
          "features": self.identity.features,
        ]))
      case "ping":
        connection.send(okResponse(id: request.id))
      case "status":
        connection.send(okResponse(id: request.id, result: [
          "screenRecording": Preflight.screenRecording(),
          "accessibility": Preflight.accessibility(),
          "secureInput": Preflight.secureInput(),
          "fuses": self.fuses(of: connection.peer).rawValue,
          "peerRefusals": self.peerRefusals,
        ]))
      case "quit":
        connection.send(okResponse(id: request.id))
        self.exitCleanly()
      default:
        connection.send(errorResponse(id: request.id, code: .unknownMethod, message: "This helper has no method \(request.method)."))
      }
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

  /// The dead-man switch: on a controller's disconnect, let go of everything held. Phase A holds nothing (there is no input yet).
  private func releaseEverything() {}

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

  /// Removes the socket if it is still ours, then exits. Called on `queue`.
  func exitCleanly() -> Never {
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
