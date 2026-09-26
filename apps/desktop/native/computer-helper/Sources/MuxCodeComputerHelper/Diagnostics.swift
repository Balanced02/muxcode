// Is this process its own "responsible process" (TF 5.17)? macOS charges a process's privacy grants (Screen Recording,
// Accessibility) to its responsible process. Launched through LaunchServices (`open -g -j`), the helper is responsible for itself;
// spawned directly by MuxCode, or by any shell MuxCode started, macOS would charge MuxCode.app instead — the grant-inheritance trap
// the helper exists to avoid. The answer comes from a private libSystem call found with dlsym; nil means it is gone on this macOS.

import Darwin
import Foundation

private typealias ResponsibleFn = @convention(c) (pid_t) -> pid_t

func responsiblePid(of pid: pid_t) -> pid_t? {
  guard let handle = dlopen(nil, RTLD_NOW), let symbol = dlsym(handle, "responsibility_get_pid_responsible_for_pid") else {
    return nil
  }
  let responsible = unsafeBitCast(symbol, to: ResponsibleFn.self)(pid)
  return responsible > 0 ? responsible : nil
}

/// true: responsible for itself; false: another process would be charged; nil: the call is unavailable.
func isResponsibleForSelf() -> Bool? {
  guard let responsible = responsiblePid(of: getpid()) else { return nil }
  return responsible == getpid()
}
