// The helper's copy of the never list (docs/ARCHITECTURE.md §5.21): the matching rule, failing closed, and parity with
// @shared/computer — the generated computer-policy.json read by Policy must decide every id exactly as main's neverReason() does.
import XCTest
@testable import HelperCore

final class PolicyTests: XCTestCase {
  /// A small document in the generated shape.
  let fixture = """
  {"version": 1,
   "never": {
     "exact": {"app.muxcode": "muxcode", "com.apple.systempreferences": "systemSettings", "com.apple.passwords": "passwords",
               "com.apple.dock": "systemUi", "com.apple.controlcenter": "systemUi", "com.apple.spotlight": "systemUi"},
     "prefix": [["app.muxcode.", "muxcode"], ["com.anthropic.", "anthropic"], ["com.1password.", "passwords"]]},
   "systemCombos": [{"mods": ["cmd"], "key": "q", "what": "quit"}]}
  """

  func policy(_ json: String) throws -> Policy {
    try Policy(json: Data(json.utf8))
  }

  func testExactPrefixAndCase() throws {
    let p = try policy(fixture)
    XCTAssertEqual(p.neverReason(bundleId: "app.muxcode"), "muxcode")
    XCTAssertEqual(p.neverReason(bundleId: "App.MuxCode"), "muxcode")
    XCTAssertEqual(p.neverReason(bundleId: "app.muxcode.computer"), "muxcode")
    XCTAssertEqual(p.neverReason(bundleId: "app.muxcode.computer.dev"), "muxcode")
    XCTAssertEqual(p.neverReason(bundleId: "APP.MUXCODE.HELPER"), "muxcode")
    XCTAssertEqual(p.neverReason(bundleId: "com.apple.systempreferences"), "systemSettings")
    XCTAssertEqual(p.neverReason(bundleId: "com.apple.Passwords"), "passwords")
    XCTAssertEqual(p.neverReason(bundleId: "com.anthropic.claudefordesktop"), "anthropic")
    XCTAssertEqual(p.neverReason(bundleId: "com.1password.1password"), "passwords")
    XCTAssertEqual(p.systemCombos, [SystemCombo(mods: ["cmd"], key: "q", what: "quit")])
  }

  func testLookAlikesAreNotCaught() throws {
    let p = try policy(fixture)
    XCTAssertNil(p.neverReason(bundleId: "app.muxcodex.tool"))       // not under the `app.muxcode.` prefix
    XCTAssertNil(p.neverReason(bundleId: "app.muxcodex"))
    XCTAssertNil(p.neverReason(bundleId: "xapp.muxcode"))
    XCTAssertNil(p.neverReason(bundleId: "com.anthropic"))           // the prefix needs its dot
    XCTAssertNil(p.neverReason(bundleId: "com.apple.systempreferencesx"))
    XCTAssertNil(p.neverReason(bundleId: ""))
  }

  func testSystemUiIsCaughtAndFinanceIsNot() throws {
    let p = try policy(fixture)
    XCTAssertEqual(p.neverReason(bundleId: "com.apple.dock"), "systemUi")
    XCTAssertEqual(p.neverReason(bundleId: "com.apple.controlcenter"), "systemUi")
    XCTAssertEqual(p.neverReason(bundleId: "com.apple.Spotlight"), "systemUi")
    // Owner decision 2: finance and trading apps carry a warning in main, never a refusal.
    XCTAssertNil(p.neverReason(bundleId: "net.metaquotes.wine.MetaTrader5"))
    XCTAssertNil(p.neverReason(bundleId: "com.apple.stocks"))
    XCTAssertNil(p.neverReason(bundleId: "com.apple.finder"))
  }

  func testFirstNeverListedKeepsTheRequestOrder() throws {
    let p = try policy(fixture)
    XCTAssertNil(p.firstNeverListed(["com.apple.finder", "com.apple.Terminal"]))
    let hit = try XCTUnwrap(p.firstNeverListed(["com.apple.finder", "com.apple.Dock", "app.muxcode"]))
    XCTAssertEqual(hit.bundleId, "com.apple.Dock")
    XCTAssertEqual(hit.reason, "systemUi")
  }

  /// An app inside a never-listed app's bundle is never-listed with it, and one inside an app the helper could not identify is refused
  /// (security review CC-SEC-1: Passwords' menu bar extra, com.apple.Passwords.MenuBarExtra, lives inside Passwords.app).
  func testAnAppInsideANeverListedAppIsNeverListed() throws {
    let p = try policy(fixture)
    XCTAssertEqual(p.enclosingReason(["com.apple.Passwords"]), "passwords")
    XCTAssertEqual(p.enclosingReason(["com.example.outer", "com.1password.1password"]), "passwords")
    XCTAssertEqual(p.enclosingReason(["app.muxcode"]), "muxcode")
    XCTAssertEqual(p.enclosingReason([nil]), Policy.unidentifiedEnclosing)
    XCTAssertEqual(p.enclosingReason(["com.apple.dt.Xcode", nil]), Policy.unidentifiedEnclosing)
    XCTAssertNil(p.enclosingReason([]))
    XCTAssertNil(p.enclosingReason(["com.apple.dt.Xcode"]))   // Instruments inside Xcode is Instruments
  }

  func testCapitalsInTheDocumentStillMatch() throws {
    let p = try policy(fixture.replacingOccurrences(of: "com.apple.dock", with: "com.apple.Dock")
      .replacingOccurrences(of: "\"com.anthropic.\"", with: "\"com.Anthropic.\""))
    XCTAssertEqual(p.neverReason(bundleId: "com.apple.dock"), "systemUi")
    XCTAssertEqual(p.neverReason(bundleId: "com.anthropic.x"), "anthropic")
  }

  // MARK: failing closed

  func testAMissingOrBadPolicyLoadsAsNothing() throws {
    XCTAssertEqual(failure(Policy.load(url: nil)), .missing)
    XCTAssertEqual(failure(Policy.load(url: URL(fileURLWithPath: "/nonexistent/computer-policy.json"))), .missing)
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("mcc-policy-\(getpid())-\(UInt32.random(in: 0...UInt32.max))")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let file = dir.appendingPathComponent("computer-policy.json")
    try Data("{ not json".utf8).write(to: file)
    XCTAssertEqual(failure(Policy.load(url: file)), .notJSON)
    try Data(fixture.utf8).write(to: file)
    XCTAssertNotNil(try? Policy.load(url: file).get())
  }

  func testGarbledDocumentsAreRefused() {
    func error(_ json: String) -> PolicyError? {
      do {
        _ = try policy(json)
        return nil
      } catch {
        return error as? PolicyError
      }
    }
    XCTAssertEqual(error("[]"), .notJSON)
    XCTAssertEqual(error(fixture.replacingOccurrences(of: "\"version\": 1", with: "\"version\": 2")), .wrongVersion)
    XCTAssertEqual(error(fixture.replacingOccurrences(of: "\"version\": 1", with: "\"version\": true")), .wrongVersion)
    XCTAssertEqual(error(#"{"version": 1, "never": {"exact": [], "prefix": []}, "systemCombos": []}"#), .malformed("never.exact"))
    XCTAssertEqual(error(#"{"version": 1, "never": {"exact": {"app.muxcode": 1}, "prefix": []}, "systemCombos": []}"#),
                   .malformed("never.exact.app.muxcode"))
    XCTAssertEqual(error(#"{"version": 1, "never": {"exact": {"app.muxcode": "muxcode"}, "prefix": [["app.muxcode."]]}, "systemCombos": []}"#),
                   .malformed("never.prefix"))
    XCTAssertEqual(error(#"{"version": 1, "never": {"exact": {"app.muxcode": "muxcode"}, "prefix": [["app.muxcode.", "muxcode"]]}}"#),
                   .malformed("systemCombos"))
    // Well-formed, but it lets MuxCode through: not MuxCode's policy.
    XCTAssertEqual(error(#"{"version": 1, "never": {"exact": {"com.apple.dock": "systemUi"}, "prefix": []}, "systemCombos": []}"#),
                   .withoutMuxCode)
    XCTAssertEqual(error(#"{"version": 1, "never": {"exact": {"app.muxcode": "muxcode"}, "prefix": []}, "systemCombos": []}"#),
                   .withoutMuxCode)   // the helper itself (app.muxcode.computer) must be covered too
  }

  func testWithoutAPolicyEveryScreenshotIsRefused() throws {
    let finder: [String: Any] = ["bundleId": "com.apple.finder", "teamId": NSNull(), "platform": true]
    let shot = try ScreenshotParams.parse(["apps": [finder], "displayId": 1, "crop": "apps", "maxEdge": 1372, "format": "jpeg"]).get()
    XCTAssertEqual(screenshotRefusal(shot, policy: nil, screenRecording: true), HelperFailure(.internalError, Policy.missingMessage))
    XCTAssertEqual(Policy.missingMessage, "The helper's policy file is missing, so it refuses to capture anything.")
  }

  private func failure(_ result: Result<Policy, PolicyError>) -> PolicyError? {
    if case .failure(let e) = result { return e }
    return nil
  }

  // MARK: parity with @shared/computer

  func testTheGeneratedPolicyDecidesLikeMainsRule() throws {
    guard let node = Self.findNode() else { throw XCTSkip("node is not on PATH: the parity check needs it") }
    let desktop = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .deletingLastPathComponent().deletingLastPathComponent()
    let generated = try Self.run(node, ["--import", "./tools/ts-aliases.mjs", "scripts/gen-computer-policy.ts"], cwd: desktop)
    let p = try Policy(json: generated)

    var ids = [
      "app.muxcode", "APP.MUXCODE", "app.muxcode.computer", "app.muxcode.computer.dev", "app.muxcode.computer.peercheck",
      "app.muxcode.helper", "app.muxcodex.tool", "app.muxcodex", "xapp.muxcode", "app.muxcod",
      "com.apple.dock", "com.apple.Dock", "com.apple.controlcenter", "com.apple.Spotlight", "com.apple.systempreferences",
      "com.apple.Passwords", "com.apple.keychainaccess", "com.apple.ScriptEditor2", "com.apple.Automator", "com.apple.shortcuts",
      "com.apple.installer", "com.apple.AppStore", "com.apple.loginwindow", "com.apple.SecurityAgent", "com.apple.UserNotificationCenter",
      "com.apple.screencaptureui", "com.apple.WindowManager", "com.apple.systemuiserver", "com.apple.notificationcenterui",
      "com.anthropic.claudefordesktop", "com.anthropic", "com.1password.1password", "com.agilebits.onepassword7", "com.bitwarden.desktop",
      "com.lastpass.LastPass", "com.nordsec.nordpass", "me.proton.pass.electron", "com.latenightsw.ScriptDebugger8",
      "com.apple.finder", "com.apple.Terminal", "com.apple.Safari", "com.google.Chrome", "com.microsoft.VSCode", "com.apple.dt.Xcode",
      "net.metaquotes.wine.MetaTrader5", "com.apple.stocks", "com.apple.calculator", "com.apple.passwordsx", "com.apple.dockx", "",
      // The prompt hosts the security review found on macOS 27, and look-alikes of their families.
      "com.apple.tcc.AuthorizationPromptService", "com.apple.coreservices.uiagent", "com.apple.Passwords.MenuBarExtra", "com.apple.IPAInstaller",
      "com.apple.security.Keychain-Circle-Notification", "com.apple.NetAuthAgent", "com.apple.CoreLocationAgent", "com.apple.SoftwareUpdate",
      "com.apple.tccx", "com.apple.securityx.tool",
    ]
    ids += p.exact.keys.flatMap { [$0, $0.uppercased(), $0 + "x"] }
    ids += p.prefixes.flatMap { [$0.prefix + "sample", $0.prefix.uppercased() + "Sample", String($0.prefix.dropLast())] }

    let script = """
      import { neverReason } from '@shared/computer';
      const ids = JSON.parse(process.argv[1]);
      process.stdout.write(JSON.stringify(ids.map((id) => neverReason(id) ?? null)));
      """
    let table = String(decoding: try JSONSerialization.data(withJSONObject: ids), as: UTF8.self)
    let out = try Self.run(node, ["--import", "./tools/ts-aliases.mjs", "--input-type=module", "-e", script, table], cwd: desktop)
    let decided = try XCTUnwrap(try JSONSerialization.jsonObject(with: out) as? [Any])
    XCTAssertEqual(decided.count, ids.count)
    for (id, ts) in zip(ids, decided) {
      XCTAssertEqual(p.neverReason(bundleId: id), ts as? String, "\(id): the helper and main disagree")
    }
    // The owner's decisions, on the real list.
    XCTAssertEqual(p.neverReason(bundleId: "com.apple.Spotlight"), "systemUi")
    XCTAssertEqual(p.neverReason(bundleId: "com.apple.tcc.AuthorizationPromptService"), "security")
    XCTAssertEqual(p.neverReason(bundleId: "com.apple.coreservices.uiagent"), "security")
    XCTAssertEqual(p.neverReason(bundleId: "com.apple.Passwords.MenuBarExtra"), "passwords")
    XCTAssertEqual(p.neverReason(bundleId: "com.apple.IPAInstaller"), "installer")
    XCTAssertNil(p.neverReason(bundleId: "net.metaquotes.wine.MetaTrader5"))
    XCTAssertFalse(p.systemCombos.isEmpty)
  }

  static func findNode() -> String? {
    let path = ProcessInfo.processInfo.environment["PATH"] ?? ""
    let dirs = path.split(separator: ":").map(String.init) + ["/opt/homebrew/bin", "/usr/local/bin"]
    return dirs.map { "\($0)/node" }.first { FileManager.default.isExecutableFile(atPath: $0) }
  }

  /// Runs node with a bare env (PATH and HOME only) and returns its stdout; throws on a non-zero exit.
  static func run(_ node: String, _ args: [String], cwd: URL) throws -> Data {
    let p = Process()
    p.executableURL = URL(fileURLWithPath: node)
    p.arguments = args
    p.currentDirectoryURL = cwd
    p.environment = ["PATH": "\((node as NSString).deletingLastPathComponent):/usr/bin:/bin", "HOME": NSHomeDirectory()]
    let out = Pipe()
    p.standardOutput = out
    p.standardError = FileHandle.nullDevice
    try p.run()
    let data = out.fileHandleForReading.readDataToEndOfFile()
    p.waitUntilExit()
    guard p.terminationStatus == 0 else { throw NSError(domain: "node", code: Int(p.terminationStatus)) }
    return data
  }
}
