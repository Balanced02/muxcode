// A grant that comes while the helper runs (docs/ARCHITECTURE.md §5.21 "Clicking: main's side"; TF 5.17, the owner's Mac, 2026-09-29).
//
// macOS answers a process's posting and listening preflights (CGPreflightPostEventAccess, CGPreflightListenEventAccess) from what it
// read the first time that process asked, and never asks again: after the owner switched the running release helper on under
// Accessibility, tccd saw it read kTCCServiceAccessibility again (AXIsProcessTrusted follows the grant) and never PostEvent or
// ListenEvent, so `status.postEvents` stayed denied, every click was `no_accessibility` (Input.swift checks both) and main's click
// state stayed "accessibility" — until the helper was relaunched, when the new process read all four granted. An owner watch begun
// without the grant had made no mouse tap either. A new process is the only one that reads them as a fresh one does, so the helper says
// when it needs one (`status.relaunch`, the `tcc` event's `relaunch`) and main relaunches it through LaunchServices, asks for its
// watches again and reads its status (ComputerService, HelperClient.relaunch). Nothing here, or on that path, asks for a permission.
//
// The rule: Accessibility is granted now, and this process has read it denied at some point since it started — at its launch, or
// later (taken away and given back: the posting reading may be from the gap). A process that has read it granted at every look never
// needs one, so a relaunched helper — which reads it granted from its launch on — never asks for another: no loop, whatever the other
// preflights say (a posting grant some profile withholds for good stays `postEvents: denied`, and the click stays refused). Pure.

import Foundation

public struct GrantHistory: Equatable, Sendable {
  /// Whether this process has read Accessibility as denied since it started.
  public private(set) var deniedSinceLaunch: Bool

  /// The first reading, taken at launch (main.swift, before the server listens).
  public init(accessibilityAtLaunch: Bool) {
    deniedSinceLaunch = !accessibilityAtLaunch
  }

  /// Every later reading of the Accessibility preflight (the tcc poll, `status`, the gate).
  public mutating func note(accessibility: Bool) {
    if !accessibility { deniedSinceLaunch = true }
  }

  /// Whether the helper must be relaunched for the grant to take: granted now, read denied since it started.
  public func needsRelaunch(accessibilityNow: Bool) -> Bool {
    accessibilityNow && deniedSinceLaunch
  }
}
