// muxcode-peercheck (docs/ARCHITECTURE.md §5.21, TF 5.17): MuxCode main's half of the mutual check, with no native Node addon.
//
// Main connects to the helper's socket, then runs this tool with the connected socket as fd 3 and `--expect-identifier
// app.muxcode.computer[.dev]`, before it writes a byte. The tool reads the LISTENER's audit token from fd 3 (LOCAL_PEERTOKEN works on
// the connecting end too) and requires `anchor apple generic and identifier "<id>" and certificate leaf[subject.OU] = "<this tool's
// own team>"`. It prints one JSON line — {ok, pid, identifier, cdhash, mainExecutable, sameTeam, runtime[, error, status]} — and
// exits 0 when ok. The team itself is compared in memory and never printed. Main also requires mainExecutable to be the helper it
// launched.

import Darwin
import Foundation
import HelperCore
import CodeIdentity

func emit(_ object: [String: Any], _ code: Int32) -> Never {
  if let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]), let line = String(data: data, encoding: .utf8) {
    print(line)
  }
  exit(code)
}

func fail(_ error: String, _ extra: [String: Any] = [:]) -> Never {
  emit(extra.merging(["ok": false, "error": error]) { a, _ in a }, 1)
}

var expected: String?
var args = CommandLine.arguments.dropFirst().makeIterator()
while let arg = args.next() {
  if arg == "--expect-identifier" { expected = args.next() } else { emit(["ok": false, "error": "usage"], 2) }
}
guard let expected, PeerRules.isIdentifier(expected) else { emit(["ok": false, "error": "usage"], 2) }

var st = stat()
guard fstat(3, &st) == 0, (st.st_mode & S_IFMT) == S_IFSOCK else { fail("no_socket") }
guard let token = CodeIdentity.peerAuditToken(fd: 3) else { fail("no_peer_token", ["errno": Int(errno)]) }
let pid = Int(CodeIdentity.pid(of: token))
guard let me = CodeIdentity.selfInfo(), let team = me.teamID, PeerRules.isTeamID(team) else {
  // An ad-hoc build: without a team there is nothing to hold the helper's signature against.
  fail("no_team", ["pid": pid])
}
let code: SecCode
switch CodeIdentity.guest(of: token) {
case .success(let c): code = c
case .failure(let e): fail("no_code", ["pid": pid, "status": Int(e.status)])
}
let info = CodeIdentity.info(of: code)
var report: [String: Any] = [
  "pid": pid,
  "identifier": info?.identifier ?? NSNull(),
  "cdhash": info?.cdhash ?? NSNull(),
  "mainExecutable": info?.mainExecutable ?? NSNull(),
  "sameTeam": info?.teamID == team,
  "runtime": info?.runtime ?? false,
]
guard let requirement = PeerRules.helperRequirement(identifier: expected, team: team) else { fail("usage") }
let status = CodeIdentity.check(code, requirement: requirement)
guard status == errSecSuccess else { fail("requirement", report.merging(["status": Int(status)]) { a, _ in a }) }
report["ok"] = true
emit(report, 0)
