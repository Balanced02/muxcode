// Who may be the helper's controller (docs/ARCHITECTURE.md §5.21, TF 5.17). Every check runs on every connection BEFORE a single
// frame is read; a failure closes the socket with no reply and counts in status.peerRefusals.
//
// Release: (1) the peer's audit token satisfies `anchor apple generic and identifier "app.muxcode" and certificate leaf[subject.OU]
// = "<this helper's team>"` — MuxCode's Electron helpers (app.muxcode.helper*), the CLI, zsh and every Bash command fail it; (2) the
// peer's main executable is the MuxCode.app this helper sits inside; (3) the peer's exec-time argv and env carry none of
// ELECTRON_RUN_AS_NODE, NODE_OPTIONS, DYLD_*, the --inspect* / --debug* / --remote-debugging-* families (by prefix, one dash or two,
// `_` read as `-`: --inspect-brk-node is one of them), --js-flags, -e / --eval — so MuxCode's own binary started by a child process to
// pose as MuxCode is refused too. Dev: the peer is exactly the dev Electron binary (its cdhash, sealed into the
// dev helper's Info.plist at build time); the dev build skips (2) and (3).

import Darwin
import Foundation
import HelperCore
import CodeIdentity
import os

enum PeerPolicy {
  case release(team: String, mainExecutable: String)
  case dev(cdhash: String)
  case refuseAll(reason: String)
}

struct PeerVerdict {
  let ok: Bool
  let reason: String
  let pid: pid_t
  let identifier: String?
  let mainExecutable: String?
}

final class PeerVerifier: Sendable {
  let policy: PeerPolicy
  private let log = Logger(subsystem: "app.muxcode.computer", category: "peer")

  init(policy: PeerPolicy) {
    self.policy = policy
  }

  /// The policy this build and this bundle call for.
  static func forThisHelper(bundle: Bundle, build: Build) -> PeerPolicy {
    if build == .dev {
      guard let hash = bundle.object(forInfoDictionaryKey: "MuxDevPeerCDHash") as? String, PeerRules.isCDHash(hash) else {
        return .refuseAll(reason: "the dev helper has no MuxDevPeerCDHash (rebuild it with npm run helper:dev)")
      }
      return .dev(cdhash: hash)
    }
    guard let team = CodeIdentity.selfInfo()?.teamID, PeerRules.isTeamID(team) else {
      return .refuseAll(reason: "this helper is not signed with a team (an ad-hoc build cannot verify MuxCode)")
    }
    // …/MuxCode.app/Contents/Helpers/MuxCode Computer Helper.app
    let helpers = bundle.bundleURL.deletingLastPathComponent()
    let contents = helpers.deletingLastPathComponent()
    let app = contents.deletingLastPathComponent()
    guard helpers.lastPathComponent == "Helpers", contents.lastPathComponent == "Contents", app.pathExtension == "app",
          let executable = Bundle(url: app)?.executableURL else {
      return .refuseAll(reason: "this helper is not inside MuxCode.app/Contents/Helpers")
    }
    return .release(team: team, mainExecutable: executable.resolvingSymlinksInPath().path)
  }

  func verify(fd: Int32) -> PeerVerdict {
    guard let token = CodeIdentity.peerAuditToken(fd: fd) else {
      return refuse("no peer audit token (errno \(errno))", pid: 0)
    }
    let pid = CodeIdentity.pid(of: token)
    let requirement: String
    switch policy {
    case .refuseAll(let reason):
      return refuse(reason, pid: pid)
    case .dev(let cdhash):
      guard let text = PeerRules.devPeerRequirement(cdhash: cdhash) else { return refuse("bad dev hash", pid: pid) }
      requirement = text
    case .release(let team, _):
      guard let text = PeerRules.releasePeerRequirement(team: team) else { return refuse("bad team", pid: pid) }
      requirement = text
    }
    let code: SecCode
    switch CodeIdentity.guest(of: token) {
    case .success(let c): code = c
    case .failure(let e): return refuse("peer code not found (\(e.status))", pid: pid)
    }
    let info = CodeIdentity.info(of: code)
    let status = CodeIdentity.check(code, requirement: requirement)
    guard status == errSecSuccess else {
      return refuse("requirement not met (\(status)) by \(info?.identifier ?? "unsigned code")", pid: pid, identifier: info?.identifier)
    }
    if case .release(_, let expected) = policy {
      let actual = info?.mainExecutable.map { URL(fileURLWithPath: $0).resolvingSymlinksInPath().path }
      guard actual == expected else {
        return refuse("peer is not the MuxCode.app this helper is inside", pid: pid, identifier: info?.identifier)
      }
      guard let args = CodeIdentity.procArgs(pid: pid) else {
        return refuse("peer's launch arguments are unreadable", pid: pid, identifier: info?.identifier)
      }
      if let hit = PeerRules.screenExec(argv: args.argv, env: args.env) {
        return refuse("peer was launched with \(hit)", pid: pid, identifier: info?.identifier)
      }
      // The arguments were read by pid: make sure that pid is still the process the token names (a token outlived by its process no
      // longer resolves), so a reused pid cannot lend its clean arguments.
      if case .failure = CodeIdentity.guest(of: token) {
        return refuse("peer exited during the check", pid: pid, identifier: info?.identifier)
      }
    }
    log.info("accepted peer pid \(pid, privacy: .public) \(info?.identifier ?? "-", privacy: .public)")
    return PeerVerdict(ok: true, reason: "ok", pid: pid, identifier: info?.identifier, mainExecutable: info?.mainExecutable)
  }

  private func refuse(_ reason: String, pid: pid_t, identifier: String? = nil) -> PeerVerdict {
    log.notice("refused peer pid \(pid, privacy: .public): \(reason, privacy: .public)")
    return PeerVerdict(ok: false, reason: reason, pid: pid, identifier: identifier, mainExecutable: nil)
  }
}
