// Requirement strings, the exec-time screen, KERN_PROCARGS2 parsing and the fuse wire (docs/ARCHITECTURE.md §5.21, TF 5.17).
import XCTest
@testable import HelperCore
import CodeIdentity

final class PeerRulesTests: XCTestCase {
  let team = "ABCDE12345"   // a made-up team id

  func testRequirementStrings() {
    XCTAssertEqual(PeerRules.releasePeerRequirement(team: team),
                   #"anchor apple generic and identifier "app.muxcode" and certificate leaf[subject.OU] = "ABCDE12345""#)
    XCTAssertEqual(PeerRules.helperRequirement(identifier: "app.muxcode.computer.dev", team: team),
                   #"anchor apple generic and identifier "app.muxcode.computer.dev" and certificate leaf[subject.OU] = "ABCDE12345""#)
    XCTAssertEqual(PeerRules.devPeerRequirement(cdhash: String(repeating: "AB", count: 20)), "cdhash H\"\(String(repeating: "ab", count: 20))\"")
  }

  func testAnAppsTeamIsTrueOnlyUnderAnAppleIssuedCertificate() {
    XCTAssertEqual(PeerRules.appTeamRequirement(team: team),
                   #"anchor apple generic and (certificate leaf[subject.OU] = "ABCDE12345" or certificate leaf[field.1.2.840.113635.100.6.1.9] exists)"#)
    XCTAssertNil(PeerRules.appTeamRequirement(team: #"X" or anchor trusted"#))
    XCTAssertNil(PeerRules.appTeamRequirement(team: ""))
  }

  func testNothingCanBeInjectedIntoARequirement() {
    XCTAssertNil(PeerRules.releasePeerRequirement(team: #"X" or anchor apple"#))
    XCTAssertNil(PeerRules.releasePeerRequirement(team: "abcde12345"))   // team ids are upper case
    XCTAssertNil(PeerRules.releasePeerRequirement(team: ""))
    XCTAssertNil(PeerRules.helperRequirement(identifier: #"app.muxcode.computer" or identifier "x"#, team: team))
    XCTAssertNil(PeerRules.helperRequirement(identifier: "", team: team))
    XCTAssertNil(PeerRules.devPeerRequirement(cdhash: "not-a-hash"))
    XCTAssertNil(PeerRules.devPeerRequirement(cdhash: String(repeating: "a", count: 41)))
  }

  func testExecScreen() {
    let exe = "/Applications/MuxCode.app/Contents/MacOS/MuxCode"
    XCTAssertNil(PeerRules.screenExec(argv: [exe], env: ["HOME=/Users/alex", "PATH=/usr/bin", "MY_NODE_OPTIONS=x"]))
    XCTAssertNil(PeerRules.screenExec(argv: [exe, "--enable-logging", "-psn_0_12345"], env: []))
    XCTAssertEqual(PeerRules.screenExec(argv: [exe], env: ["ELECTRON_RUN_AS_NODE=1"]), "environment ELECTRON_RUN_AS_NODE")
    XCTAssertEqual(PeerRules.screenExec(argv: [exe], env: ["ELECTRON_RUN_AS_NODE="]), "environment ELECTRON_RUN_AS_NODE")
    XCTAssertEqual(PeerRules.screenExec(argv: [exe], env: ["NODE_OPTIONS=--require /tmp/x.js"]), "environment NODE_OPTIONS")
    XCTAssertEqual(PeerRules.screenExec(argv: [exe], env: ["DYLD_INSERT_LIBRARIES=/tmp/x.dylib"]), "environment DYLD_INSERT_LIBRARIES")
    XCTAssertEqual(PeerRules.screenExec(argv: [exe, "--inspect=9229"], env: []), "argument --inspect")
    XCTAssertEqual(PeerRules.screenExec(argv: [exe, "--inspect-brk"], env: []), "argument --inspect-brk")
    XCTAssertEqual(PeerRules.screenExec(argv: [exe, "--remote-debugging-port=0"], env: []), "argument --remote-debugging-port")
    XCTAssertEqual(PeerRules.screenExec(argv: [exe, "--js-flags=--allow-natives-syntax"], env: []), "argument --js-flags")
    XCTAssertEqual(PeerRules.screenExec(argv: [exe, "-e", "require('net')"], env: []), "argument -e")
    // argv[0] is the path, whatever it says.
    XCTAssertNil(PeerRules.screenExec(argv: ["--inspect"], env: []))
  }

  /// The exec screen runs in both builds (security review CC-SEC-2): release refuses the peer, dev keeps it without the grant methods
  /// (so `npm run helper:probe`, itself ELECTRON_RUN_AS_NODE, still reaches the methods that need no grant).
  func testTheExecScreenRefusesInReleaseAndWithholdsGrantsInDev() {
    XCTAssertEqual(PeerRules.execScreenOutcome(build: .release, finding: nil), .clean)
    XCTAssertEqual(PeerRules.execScreenOutcome(build: .dev, finding: nil), .clean)
    XCTAssertEqual(PeerRules.execScreenOutcome(build: .release, finding: "environment ELECTRON_RUN_AS_NODE"), .refuse("environment ELECTRON_RUN_AS_NODE"))
    XCTAssertEqual(PeerRules.execScreenOutcome(build: .dev, finding: "argument -e"), .withoutGrants("argument -e"))
    XCTAssertEqual(PeerRules.execScreenOutcome(build: .dev, finding: PeerRules.unreadableArguments), .withoutGrants(PeerRules.unreadableArguments))
    // What the probe and the review's reproduction launch as: the dev Electron run as node.
    let electron = "/Users/alex/muxcode/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron"
    let probe = PeerRules.screenExec(argv: [electron, "--import", "./tools/ts-aliases.mjs", "tools/computer-probe.ts"], env: ["ELECTRON_RUN_AS_NODE=1"])
    XCTAssertEqual(probe, "environment ELECTRON_RUN_AS_NODE")
    XCTAssertEqual(PeerRules.screenExec(argv: [electron, "-e", "require('net')"], env: []), "argument -e")
    XCTAssertNil(PeerRules.screenExec(argv: [electron, "."], env: ["ELECTRON_RENDERER_URL=http://localhost:5173"]))   // `npm run dev`
  }

  /// The debugger flags are screened as FAMILIES, not as a list of names: while the NodeCliInspect fuse is open, Electron 44 honours
  /// `--inspect-brk-node` (it breaks before MuxCode's own JS runs, so the app's single-instance lock never runs and the attacker's code
  /// connects to the helper as MuxCode main). Every sibling — Node's, Chromium's, written with one dash or with underscores — is refused.
  func testExecScreenRefusesEveryDebuggerFlagFamily() {
    let exe = "/Applications/MuxCode.app/Contents/MacOS/MuxCode"
    XCTAssertEqual(PeerRules.screenExec(argv: [exe, "--inspect-brk-node=127.0.0.1:39411"], env: []), "argument --inspect-brk-node")
    XCTAssertEqual(PeerRules.screenExec(argv: [exe, "--inspect-brk-node"], env: []), "argument --inspect-brk-node")
    XCTAssertEqual(PeerRules.screenExec(argv: [exe, "--inspect-wait=9229"], env: []), "argument --inspect-wait")
    XCTAssertEqual(PeerRules.screenExec(argv: [exe, "--inspect_brk=9229"], env: []), "argument --inspect_brk")   // Node reads _ as -
    XCTAssertEqual(PeerRules.screenExec(argv: [exe, "--INSPECT=9229"], env: []), "argument --INSPECT")
    XCTAssertEqual(PeerRules.screenExec(argv: [exe, "--inspect-publish-uid=http"], env: []), "argument --inspect-publish-uid")
    XCTAssertEqual(PeerRules.screenExec(argv: [exe, "--debug-port=9229"], env: []), "argument --debug-port")
    XCTAssertEqual(PeerRules.screenExec(argv: [exe, "--debug-brk"], env: []), "argument --debug-brk")
    XCTAssertEqual(PeerRules.screenExec(argv: [exe, "--remote-debugging-address=127.0.0.1"], env: []), "argument --remote-debugging-address")
    XCTAssertEqual(PeerRules.screenExec(argv: [exe, "--remote-debugging-pipe"], env: []), "argument --remote-debugging-pipe")
    // Chromium reads a switch written with one dash too.
    XCTAssertEqual(PeerRules.screenExec(argv: [exe, "-remote-debugging-port=0"], env: []), "argument -remote-debugging-port")
    XCTAssertEqual(PeerRules.screenExec(argv: [exe, "-inspect-brk-node"], env: []), "argument -inspect-brk-node")
    XCTAssertEqual(PeerRules.screenExec(argv: [exe, "--eval=require('net')"], env: []), "argument --eval")
    // What LaunchServices and a plain launch pass stays clean; so does a positional argument that merely reads like a flag.
    XCTAssertNil(PeerRules.screenExec(argv: [exe, "-psn_0_12345", "--enable-logging", "--no-sandbox-is-not-debugging"], env: []))
    XCTAssertNil(PeerRules.screenExec(argv: [exe, "inspect", "debug.log", "remote-debugging-notes.txt"], env: []))
  }

  func testParseProcArgs2() throws {
    var bytes: [UInt8] = []
    var argc = Int32(2).littleEndian
    withUnsafeBytes(of: &argc) { bytes += $0 }
    bytes += Array("/Applications/MuxCode.app/Contents/MacOS/MuxCode".utf8) + [0, 0, 0, 0]
    bytes += Array("MuxCode".utf8) + [0] + Array("--flag".utf8) + [0]
    bytes += Array("HOME=/Users/alex".utf8) + [0] + Array("ELECTRON_RUN_AS_NODE=1".utf8) + [0, 0]
    bytes += Array("executable_path=/x".utf8) + [0]   // the "apple" strings after the empty one are not env
    let parsed = try XCTUnwrap(parseProcArgs2(bytes))
    XCTAssertEqual(parsed.executable, "/Applications/MuxCode.app/Contents/MacOS/MuxCode")
    XCTAssertEqual(parsed.argv, ["MuxCode", "--flag"])
    XCTAssertEqual(parsed.env, ["HOME=/Users/alex", "ELECTRON_RUN_AS_NODE=1"])
    XCTAssertNil(parseProcArgs2([1, 0]))
    XCTAssertNil(parseProcArgs2([5, 0, 0, 0] + Array("/x".utf8) + [0] + Array("a".utf8) + [0]))   // argc says 5, 1 present
  }

  func testProcArgsOfThisProcessAreReadable() throws {
    let mine = try XCTUnwrap(CodeIdentity.procArgs(pid: getpid()))
    XCTAssertFalse(mine.executable.isEmpty)
    XCTAssertFalse(mine.argv.isEmpty)
    XCTAssertTrue(mine.env.contains { $0.hasPrefix("PATH=") || $0.hasPrefix("HOME=") })
  }

  func wire(_ states: String, version: UInt8 = 1) -> [UInt8] {
    [UInt8](repeating: 7, count: 100) + fuseSentinel + [version, UInt8(states.utf8.count)] + Array(states.utf8) + [9, 9]
  }

  func summary(_ bytes: [UInt8]) -> FuseSummary {
    bytes.withUnsafeBytes { summarize(findFuseWire($0)) }
  }

  func testFuses() {
    XCTAssertEqual(summary(wire("11110100")), .open)       // Electron's defaults: RunAsNode, NodeOptions, NodeCliInspect on
    XCTAssertEqual(summary(wire("01000000")), .closed)
    XCTAssertEqual(summary(wire("0r0r")), .closed)         // removed counts as off
    XCTAssertEqual(summary(wire("00010000")), .open)       // --inspect alone is enough to pose as MuxCode
    XCTAssertEqual(summary(wire("0?0000")), .closed)       // index 1 (cookie encryption) is not one of the three
    XCTAssertEqual(summary(wire("0000?0", version: 2)), .unknown)
    XCTAssertEqual(summary(wire("00")), .unknown)          // too short to hold fuse 3
    XCTAssertEqual(summary([UInt8](repeating: 1, count: 64)), .unknown)
    XCTAssertEqual(summary(Array(wire("0000").dropLast(4))), .unknown)   // cut off
    XCTAssertEqual(summary(wire("010011011")), .closed)    // MuxCode as packaged (build/fuses.cjs; main's fuses.test.ts agrees)
  }

  func testTheDevElectronFusesAreOpen() throws {
    // <repo>/apps/desktop/native/computer-helper/Tests/HelperCoreTests/<file> -> <repo>, whose node_modules holds the dev Electron
    var root = URL(fileURLWithPath: #filePath)
    for _ in 0..<7 { root = root.deletingLastPathComponent() }
    let exe = root.appendingPathComponent("node_modules/electron/dist/Electron.app/Contents/MacOS/Electron").path
    try XCTSkipUnless(FileManager.default.fileExists(atPath: exe), "no dev Electron at \(exe)")
    XCTAssertEqual(fuseSummary(mainExecutable: exe), .open)   // the stock binary: RunAsNode and friends are on
  }
}
