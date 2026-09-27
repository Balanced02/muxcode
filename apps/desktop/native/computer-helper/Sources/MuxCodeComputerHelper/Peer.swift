// Who may be the helper's controller (docs/ARCHITECTURE.md §5.21, TF 5.17). Every check runs on every connection BEFORE a single
// frame is read; a failure closes the socket with no reply and counts in status.peerRefusals.
//
// Release: (1) the peer's audit token satisfies `anchor apple generic and identifier "app.muxcode" and certificate leaf[subject.OU]
// = "<this helper's team>"` — MuxCode's Electron helpers (app.muxcode.helper*), the CLI, zsh and every Bash command fail it; (2) the
// peer's exec-time argv and env carry none of ELECTRON_RUN_AS_NODE, NODE_OPTIONS, DYLD_*, the --inspect* / --debug* /
// --remote-debugging-* families (by prefix, one dash or two, `_` read as `-`: --inspect-brk-node is one of them), --js-flags, -e /
// --eval — so MuxCode's own binary started by a child process to pose as MuxCode is refused too; (3) the token still names the process
// whose arguments were read. Then hello requires MuxCode's version to be this helper's own (Handshake.swift).
//
// There is no path rule. While the helper lived inside MuxCode.app it also required the peer to be the MuxCode.app around it; installed
// in ~/Applications (TCC names the outer app of a nested helper, TF 5.17) it has no MuxCode around it, and a path pin would add nothing a
// same-user program could not forge: a path main "registered" would sit in a file any same-user program can rewrite, and every copy of
// MuxCode.app signed by this team is the same code. What proves the peer is its code identity (1), how it was launched (2) and which
// version it is (hello) — an older MuxCode never drives a newer helper. Main pins the other direction: it launches, and accepts as the
// listener, only the copy it installed and verified, by path and cdhash (helperInstall.ts, peercheck.ts).
// Dev: the peer is exactly the dev Electron binary (its cdhash, sealed into the dev helper's Info.plist at build time), and (2) and (3)
// run too — but a dev peer that fails (2) is accepted WITHOUT the methods that use or ask for a grant and without window titles
// (PeerRules.execScreenOutcome, Handshake.swift grantMethods; security review CC-SEC-2): the stock dev Electron is a binary any same-user
// process can run, `ELECTRON_RUN_AS_NODE=1 … -e` included, and `npm run helper:probe` is exactly such a peer (it needs no grant). What
// the screen cannot see in dev: the stock Electron runs whatever app folder it is given, and this checkout's build output is the same
// user's to rewrite — so a dev helper holding Screen Recording lends it to this checkout's code; the manual checklist takes that grant
// away when the checks are done.

import Darwin
import Foundation
import HelperCore
import CodeIdentity
import os

enum PeerPolicy {
  case release(team: String)
  case dev(cdhash: String)
  case refuseAll(reason: String)
}

struct PeerVerdict {
  let ok: Bool
  let reason: String
  let pid: pid_t
  let identifier: String?
  let mainExecutable: String?
  /// What the exec screen found in an accepted dev peer's launch (nil: clean). Such a peer gets no grant method (Handshake.swift gate).
  var execScreen: String? = nil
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
    return .release(team: team)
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
    case .release(let team):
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
    // The exec screen, in both builds: release refuses a hit, dev accepts it without the grant methods.
    let finding: String?
    if let args = CodeIdentity.procArgs(pid: pid) {
      finding = PeerRules.screenExec(argv: args.argv, env: args.env)
    } else {
      finding = PeerRules.unreadableArguments
    }
    var execScreen: String?
    switch PeerRules.execScreenOutcome(build: build, finding: finding) {
    case .refuse(let hit):
      return refuse("peer was launched with \(hit)", pid: pid, identifier: info?.identifier)
    case .withoutGrants(let hit):
      execScreen = hit
    case .clean:
      execScreen = nil
    }
    // The arguments were read by pid: make sure that pid is still the process the token names (a token outlived by its process no
    // longer resolves), so a reused pid cannot lend its clean arguments.
    if case .failure = CodeIdentity.guest(of: token) {
      return refuse("peer exited during the check", pid: pid, identifier: info?.identifier)
    }
    if let execScreen {
      log.notice("accepted dev peer pid \(pid, privacy: .public) WITHOUT grant methods: launched with \(execScreen, privacy: .public)")
    } else {
      log.info("accepted peer pid \(pid, privacy: .public) \(info?.identifier ?? "-", privacy: .public)")
    }
    return PeerVerdict(ok: true, reason: "ok", pid: pid, identifier: info?.identifier, mainExecutable: info?.mainExecutable, execScreen: execScreen)
  }

  /// Which build's rule the exec screen follows.
  private var build: Build {
    if case .dev = policy { return .dev }
    return .release
  }

  private func refuse(_ reason: String, pid: pid_t, identifier: String? = nil) -> PeerVerdict {
    log.notice("refused peer pid \(pid, privacy: .public): \(reason, privacy: .public)")
    return PeerVerdict(ok: false, reason: reason, pid: pid, identifier: identifier, mainExecutable: nil)
  }
}
