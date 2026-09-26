// Real audit tokens over real sockets, with no permission grant (TF 5.17): a child process (/usr/bin/nc, Apple's own) is identified
// on BOTH ends of a connection, requirements that name another identifier, another team or another cdhash refuse it, the exact one
// accepts it, and a token outlived by its process no longer resolves.
import XCTest
@testable import HelperCore
import CodeIdentity

final class LivePeerTests: XCTestCase {
  let nc = "/usr/bin/nc"
  var dir = ""

  override func setUpWithError() throws {
    try XCTSkipUnless(FileManager.default.isExecutableFile(atPath: nc), "no \(nc)")
    dir = "/tmp/mcc-test-\(getpid())-\(UInt32.random(in: 0...UInt32.max))"
    try FileManager.default.createDirectory(atPath: dir, withIntermediateDirectories: true)
  }

  override func tearDown() {
    try? FileManager.default.removeItem(atPath: dir)
  }

  func unixAddress(_ path: String) -> sockaddr_un {
    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    withUnsafeMutableBytes(of: &addr.sun_path) { $0.copyBytes(from: path.utf8) }
    return addr
  }

  func spawn(_ args: [String]) throws -> Process {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: nc)
    p.arguments = args
    p.standardInput = Pipe()   // kept open: nc stays connected until the pipe closes
    p.standardOutput = FileHandle.nullDevice
    p.standardError = FileHandle.nullDevice
    try p.run()
    return p
  }

  func testTheAcceptingSideIdentifiesAConnectingChild() throws {
    let path = "\(dir)/a.sock"
    let listener = socket(AF_UNIX, SOCK_STREAM, 0)
    defer { close(listener) }
    var addr = unixAddress(path)
    let bound = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.bind(listener, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
    XCTAssertEqual(bound, 0)
    XCTAssertEqual(listen(listener, 1), 0)

    let child = try spawn(["-U", path])
    defer { child.terminate() }
    let fd = accept(listener, nil, nil)
    XCTAssertGreaterThanOrEqual(fd, 0)
    defer { close(fd) }

    let token = try XCTUnwrap(CodeIdentity.peerAuditToken(fd: fd))
    XCTAssertEqual(CodeIdentity.pid(of: token), child.processIdentifier)
    let code = try CodeIdentity.guest(of: token).get()
    let info = try XCTUnwrap(CodeIdentity.info(of: code))
    XCTAssertEqual(info.identifier, "com.apple.nc")

    XCTAssertEqual(CodeIdentity.check(code, requirement: #"anchor apple and identifier "com.apple.nc""#), errSecSuccess)
    // MuxCode's release rule, with any team: an Apple binary is not MuxCode.
    XCTAssertNotEqual(CodeIdentity.check(code, requirement: PeerRules.releasePeerRequirement(team: "ABCDE12345")!), errSecSuccess)
    // The dev rule pins one binary: nc's own cdhash passes, any other fails.
    let hash = try XCTUnwrap(info.cdhash)
    XCTAssertEqual(CodeIdentity.check(code, requirement: PeerRules.devPeerRequirement(cdhash: hash)!), errSecSuccess)
    XCTAssertNotEqual(CodeIdentity.check(code, requirement: PeerRules.devPeerRequirement(cdhash: String(repeating: "0", count: 40))!), errSecSuccess)

    // Gone: the token names that process and no other, so it stops resolving once nc exits.
    child.terminate()
    child.waitUntilExit()
    if case .success = CodeIdentity.guest(of: token) { XCTFail("a token outlived by its process still resolved") }
  }

  func testTheConnectingSideIdentifiesTheListener() throws {
    let path = "\(dir)/c.sock"
    let child = try spawn(["-lU", path])
    defer { child.terminate() }
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    defer { close(fd) }
    var addr = unixAddress(path)
    var connected: Int32 = -1
    for _ in 0..<100 where connected != 0 {
      connected = withUnsafePointer(to: &addr) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.connect(fd, $0, socklen_t(MemoryLayout<sockaddr_un>.size)) } }
      if connected != 0 { usleep(20_000) }
    }
    XCTAssertEqual(connected, 0)

    let token = try XCTUnwrap(CodeIdentity.peerAuditToken(fd: fd))
    XCTAssertEqual(CodeIdentity.pid(of: token), child.processIdentifier)
    let code = try CodeIdentity.guest(of: token).get()
    XCTAssertEqual(CodeIdentity.info(of: code)?.identifier, "com.apple.nc")
    // What muxcode-peercheck requires of a listener: the helper's identifier and our team. A squatter fails it.
    XCTAssertNotEqual(CodeIdentity.check(code, requirement: PeerRules.helperRequirement(identifier: "app.muxcode.computer", team: "ABCDE12345")!), errSecSuccess)
    XCTAssertNotEqual(CodeIdentity.check(code, requirement: #"anchor apple and identifier "app.muxcode.computer""#), errSecSuccess)
    XCTAssertEqual(CodeIdentity.check(code, requirement: #"anchor apple and identifier "com.apple.nc""#), errSecSuccess)
  }

  func testNoTokenOnAnUnconnectedSocket() {
    let fd = socket(AF_UNIX, SOCK_STREAM, 0)
    defer { close(fd) }
    XCTAssertNil(CodeIdentity.peerAuditToken(fd: fd))
  }

  /// An app's signer comes from its code (security review of Phase B). Apple's own binary is `.apple`, on disk and running; an ad-hoc
  /// copy of the very same binary — what a copied app renamed "Build Preview" under Messages' bundle id is — is neither Apple's nor a
  /// team's: not signed, named by its own cdhash, so no grant or scope for Apple's app can cover it, nor a grant for it Apple's app.
  /// Ad-hoc signing needs no identity and no keychain; the copy listens on a Unix socket only, so nothing asks for a permission.
  /// The copy's cdhash on disk and running may differ: macOS 27's nc is `x86_64 arm64e arm64e.x1`, and the kernel runs the x1 slice
  /// while a static read takes plain arm64e (TF 5.17 B-e) — which is why main asks an unsigned app to be running before it is granted.
  func testAnAdHocCopyOfAnAppleBinaryIsNotApples() throws {
    let apple = CodeIdentity.signature(path: nc)
    XCTAssertEqual(apple.signer, .apple)
    XCTAssertTrue(apple.signed)

    let copy = "\(dir)/nc-copy"
    try FileManager.default.copyItem(atPath: nc, toPath: copy)
    let sign = Process()
    sign.executableURL = URL(fileURLWithPath: "/usr/bin/codesign")
    sign.arguments = ["--force", "--sign", "-", copy]
    sign.standardOutput = FileHandle.nullDevice
    sign.standardError = FileHandle.nullDevice
    try sign.run()
    sign.waitUntilExit()
    try XCTSkipUnless(sign.terminationStatus == 0, "codesign could not ad-hoc sign a copy here")

    let adhoc = CodeIdentity.signature(path: copy)
    XCTAssertFalse(adhoc.platform)
    XCTAssertFalse(adhoc.signed)
    XCTAssertNil(adhoc.teamId)
    let hash = try XCTUnwrap(adhoc.cdhash)
    XCTAssertTrue(PeerRules.isCDHash(hash))
    XCTAssertEqual(adhoc.signer, .unsigned(cdhash: hash))
    XCTAssertNotEqual(adhoc.signer, apple.signer)

    // Running, read by pid as Windows and Capture read every process they list or capture.
    let real = try spawn(["-lU", "\(dir)/real.sock"])
    defer { real.terminate() }
    let fake = Process()
    fake.executableURL = URL(fileURLWithPath: copy)
    fake.arguments = ["-lU", "\(dir)/copy.sock"]
    fake.standardInput = Pipe()
    fake.standardOutput = FileHandle.nullDevice
    fake.standardError = FileHandle.nullDevice
    try fake.run()
    defer { fake.terminate() }
    XCTAssertEqual(CodeIdentity.signer(pid: real.processIdentifier), .apple)
    guard case .unsigned(let running)? = CodeIdentity.signer(pid: fake.processIdentifier) else {
      return XCTFail("the running ad-hoc copy is not read as unsigned")
    }
    XCTAssertTrue(PeerRules.isCDHash(try XCTUnwrap(running)))
    let messagesGrant = AppScope([AppIdentity(bundleId: "com.apple.nc", signer: .apple)])
    XCTAssertTrue(messagesGrant.admits(bundleId: "com.apple.nc", signer: CodeIdentity.signer(pid: real.processIdentifier)))
    XCTAssertFalse(messagesGrant.admits(bundleId: "com.apple.nc", signer: CodeIdentity.signer(pid: fake.processIdentifier)))
  }
}
