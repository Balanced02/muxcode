// Who may talk to whom (docs/ARCHITECTURE.md §5.21, TF 5.17).
//
// The helper accepts one peer: MuxCode main. Release: the code requirement `anchor apple generic and identifier "app.muxcode" and
// certificate leaf[subject.OU] = "<the helper's own team>"`, evaluated on the peer's AUDIT TOKEN (not its pid), plus an exec-time
// screen of the peer's argv and env, plus (at hello) MuxCode's version being the helper's own. No path rule: the helper lives in
// ~/Applications, not inside MuxCode.app (Placement.swift, Peer.swift say why). Dev: the cdhash of the dev Electron binary, written into
// the dev helper's sealed Info.plist at build time; the same exec screen runs, and a dev peer that fails it gets no method that uses
// or asks for a grant (execScreenOutcome). MuxCode main checks the helper the same way through muxcode-peercheck: identifier
// "app.muxcode.computer[.dev]" and the same team — and, for the installed helper, the path and cdhash it verified.
//
// The team is never written anywhere: both sides read their own at runtime and compare.

import Foundation

public enum PeerRules {
  public static let muxcodeIdentifier = "app.muxcode"

  /// A bundle identifier safe to put inside a requirement string: letters, digits, dots and hyphens only.
  public static func isIdentifier(_ s: String) -> Bool {
    !s.isEmpty && s.count <= 255 && s.unicodeScalars.allSatisfy { CharacterSet.alphanumerics.contains($0) && $0.isASCII || $0 == "." || $0 == "-" }
  }

  /// An Apple team id: ten characters of A-Z and 0-9.
  public static func isTeamID(_ s: String) -> Bool {
    s.count == 10 && s.unicodeScalars.allSatisfy { ("A"..."Z").contains($0) || ("0"..."9").contains($0) }
  }

  /// A code directory hash as `codesign -dvvv` prints it: 40 hex characters.
  public static func isCDHash(_ s: String) -> Bool {
    s.count == 40 && s.unicodeScalars.allSatisfy { ("0"..."9").contains($0) || ("a"..."f").contains($0) || ("A"..."F").contains($0) }
  }

  /// What the release helper requires of its peer: MuxCode, signed by the helper's own team. nil for a malformed team.
  public static func releasePeerRequirement(team: String) -> String? {
    guard isTeamID(team) else { return nil }
    return "anchor apple generic and identifier \"\(muxcodeIdentifier)\" and certificate leaf[subject.OU] = \"\(team)\""
  }

  /// What the dev helper requires of its peer: exactly the dev Electron binary it was built against. nil for a malformed hash.
  public static func devPeerRequirement(cdhash: String) -> String? {
    guard isCDHash(cdhash) else { return nil }
    return "cdhash H\"\(cdhash.lowercased())\""
  }

  /// What makes an app's team id true (security review of Phase B): its signature chains to an Apple-issued certificate whose leaf
  /// names that team — or it is a Mac App Store signature, which Apple itself makes (the leaf is Apple's, OU and all, and the code
  /// directory's team is what Apple wrote). A self-signed or ad-hoc copy can write any team into its code directory; it fails this.
  /// nil for a malformed team.
  public static func appTeamRequirement(team: String) -> String? {
    guard isTeamID(team) else { return nil }
    return "anchor apple generic and (certificate leaf[subject.OU] = \"\(team)\" or certificate leaf[field.\(macAppStoreOID)] exists)"
  }

  /// The Mac App Store application-signing marker on a leaf certificate.
  public static let macAppStoreOID = "1.2.840.113635.100.6.1.9"

  /// What muxcode-peercheck requires of the listener: the helper's identifier, signed by peercheck's own team.
  public static func helperRequirement(identifier: String, team: String) -> String? {
    guard isIdentifier(identifier), isTeamID(team) else { return nil }
    return "anchor apple generic and identifier \"\(identifier)\" and certificate leaf[subject.OU] = \"\(team)\""
  }

  /// Environment names that make MuxCode's binary run someone else's code (Electron's RunAsNode and NODE_OPTIONS fuses; dyld
  /// injection, which works on a binary without the hardened runtime). Refused whatever their value.
  public static let screenedEnvNames: Set<String> = ["ELECTRON_RUN_AS_NODE", "NODE_OPTIONS"]
  public static let screenedEnvPrefixes = ["DYLD_"]
  /// Argument FAMILIES that open a debugger in MuxCode main, matched by prefix: Node's `--inspect*` (`--inspect-brk-node` breaks before
  /// MuxCode's own JS runs, and Electron 44 honours it while the NodeCliInspect fuse is open), its older `--debug*` spellings, and
  /// Chromium's `--remote-debugging-*`. A list of exact names missed `--inspect-brk-node`; a family cannot miss a sibling.
  public static let screenedArgPrefixes = ["inspect", "debug", "remote-debugging"]
  /// Arguments that run code or change the JS engine in MuxCode main, matched exactly.
  public static let screenedArgNames: Set<String> = ["js-flags", "e", "eval"]

  /// A switch's name as the screen compares it: without its value, its leading dashes (Chromium reads `-switch` as `--switch`), its
  /// case, and with `_` read as `-` (Node accepts `--inspect_brk`). nil for an argument that is not a switch.
  static func switchName(_ arg: String) -> String? {
    guard arg.hasPrefix("-") else { return nil }
    let name = arg.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? arg
    let bare = name.drop { $0 == "-" }
    return bare.isEmpty ? nil : bare.lowercased().replacingOccurrences(of: "_", with: "-")
  }

  /// What the exec screen found when a peer's arguments could not be read at all: treated like a hit.
  public static let unreadableArguments = "unreadable launch arguments"

  /// What the exec screen's finding (screenExec, or unreadableArguments) does to a peer that met the code requirement. Release: refused
  /// outright — MuxCode's own signed binary run as a puppet. Dev: accepted WITHOUT the grant methods (grantMethods, Handshake.swift), and
  /// with no window titles (security review CC-SEC-2): the dev requirement is only the cdhash of the stock dev Electron, which any
  /// same-user process can run, and `npm run helper:probe` itself is `ELECTRON_RUN_AS_NODE=1 electron …`, so the dev helper still
  /// answers such a peer the methods that need no grant, and nothing that uses or asks for one.
  public enum ExecScreenOutcome: Equatable, Sendable {
    case clean
    case refuse(String)
    case withoutGrants(String)
  }

  public static func execScreenOutcome(build: Build, finding: String?) -> ExecScreenOutcome {
    guard let finding else { return .clean }
    return build == .release ? .refuse(finding) : .withoutGrants(finding)
  }

  /// The first argv or env entry that disqualifies a peer, described without its value; nil when it is clean. argv[0] is the path.
  public static func screenExec(argv: [String], env: [String]) -> String? {
    for arg in argv.dropFirst() {
      guard let name = switchName(arg) else { continue }
      if screenedArgNames.contains(name) || screenedArgPrefixes.contains(where: { name.hasPrefix($0) }) {
        return "argument \(arg.split(separator: "=", maxSplits: 1).first.map(String.init) ?? arg)"
      }
    }
    for entry in env {
      let name = entry.split(separator: "=", maxSplits: 1).first.map(String.init) ?? entry
      if screenedEnvNames.contains(name) || screenedEnvPrefixes.contains(where: { name.hasPrefix($0) }) { return "environment \(name)" }
    }
    return nil
  }
}

/// A process's exec-time argv and env, as sysctl KERN_PROCARGS2 returns them. Readable for a same-user process that is not a platform
/// binary (TF 5.17). It is the process's own memory, so a process running code of its own could rewrite it: this screen stops the
/// launch vectors (RunAsNode, NODE_OPTIONS, dyld injection, the debugger flag families), and the Electron fuses are what close them for
/// good.
public struct ProcArgs: Equatable {
  public let executable: String
  public let argv: [String]
  public let env: [String]
}

/// Parses a KERN_PROCARGS2 buffer: int32 argc, the exec path, NUL padding, argc argv strings, then env strings up to an empty one.
public func parseProcArgs2(_ bytes: [UInt8]) -> ProcArgs? {
  guard bytes.count >= 4 else { return nil }
  let argc = Int(Int32(littleEndian: bytes.withUnsafeBytes { $0.loadUnaligned(fromByteOffset: 0, as: Int32.self) }))
  guard argc >= 0, argc < 100_000 else { return nil }
  var i = 4
  func string() -> String? {
    guard i < bytes.count else { return nil }
    guard let end = bytes[i...].firstIndex(of: 0) else { return nil }
    let s = String(decoding: bytes[i..<end], as: UTF8.self)
    i = end + 1
    return s
  }
  guard let executable = string() else { return nil }
  while i < bytes.count && bytes[i] == 0 { i += 1 }
  var argv: [String] = []
  for _ in 0..<argc {
    guard let s = string() else { return nil }
    argv.append(s)
  }
  var env: [String] = []
  while i < bytes.count, bytes[i] != 0, let s = string() {
    env.append(s)
  }
  return ProcArgs(executable: executable, argv: argv, env: env)
}
