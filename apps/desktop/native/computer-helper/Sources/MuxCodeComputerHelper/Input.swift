// Clicks, drags and scrolls (docs/ARCHITECTURE.md §5.21, Phase C; plan §3.5). THE ONLY FILE THAT MAY POST AN EVENT (HelperCoreTests'
// source scan; HelperCore/InputEvents.swift constructs them and never posts).
//
// An action runs on the input queue, one at a time, and in this order — nothing is made or posted before every check has passed:
//   1. the Accessibility PREFLIGHT (AXIsProcessTrusted and CGPreflightPostEventAccess): without it the answer is `no_accessibility`.
//      Nothing here ever asks for it (the gate already answered every unpermitted request the same way; Permissions.swift asks, only on
//      the owner's click);
//   2. the label under the point, for main's action line (click only; AX.swift, the expected app's element only);
//   3. the targets, looked at again NOW (Targets.refusal over CGWindowList as it is at this moment): the expected app itself, then each
//      point — off every display, in a display's corner (the move there would set off a hot corner; the re-review of the review's
//      fixes), on the Stop pill, on the desktop, on MuxCode's or the helper's own window, on the menu bar strip,
//      under another app, in a never-listed app, on a window Claude's screenshot didn't show or that moved since: refused, with what is
//      there; a point inside a menu the target has open, on the Apple menu, Services or an item it can't read (AX.swift); and, in a
//      browser, a point on a password manager — an extension's own page, a page of saved passwords, a password manager's control, or
//      what couldn't be read there (AX.pageRefusal, HelperCore PageRules; the review's finding 15) — at a drag's drop no page is read
//      (the press looked at both ends' pages; Accessibility there could answer through the drag's image);
//      every other point the pointer will be put on — a drag's moves and the way back of a take-back — on a display and out of its
//      corners too (Targeting.pathRefusal: `e.data.path`); then, in Finder or another file manager (FinderRules.applies; the final
//      review's re-check), the item a double-click or a drag's drop would open (AX.finderRead and
//      AX.finderRefusal, HelperCore FinderRules: never an app, a program — an internet location file among them —, a document a
//      never-listed app opens, nor an item it can't read — `opens_item`, `e.data.item`; the review's finding 14), and the item a drag
//      starts on, where a take-back or a stop lets it go (only one it can't read is refused — an item or a control with no address
//      among it —: `opens_item`, `e.data` {item: 'unreadable', at: 'start'}; the final review's re-check); and, in any app, a drag
//      that starts on a control that tracks the mouse — a button, a checkbox, a pop-up… — which a take-back or a stop, letting go
//      there, would press (AX.startControl, HelperCore ControlRules: `control`, `e.data` {role, at: 'start'}; the re-check);
//   4. the owner: a mouse button already down is the owner's (every action of the helper's releases what it pressed), and a mouse or
//      keyboard event of theirs in the last 2 s means they started using the Mac since main's hold last looked (the same reading:
//      Activity.swift): `owner_active`, with `e.data.owner` "pressing" or "active";
//   5. then the events, from a private event source, each tagged "MUXCC" (InputEvents.tag), posted at the HID level with short pauses —
//      and every press, a drag's drop and each scroll event looked at again right before it goes (HelperCore InputRun over
//      InputChecks, through Targets.refusal again; the review's finding 8) — a drop and where a drag lets go against the window the
//      shot showed there, whatever its frame (or the dragged window, moved there), no menu read; and in Finder, right before the press
//      or release that opens (a double click's second press, a drag's drop), the item there read again first, twice a moment apart,
//      within 300 ms (AX.finderLookAgain: a second press only on the very item, holding still; a drop taken back when another item is
//      plainly there, no item is where one was, or the view under it is still moving; the final review and its re-check): refused
//      there, the action stops with
//      that refusal and what is there, `partial` when a press or a scroll already
//      went; a drop refused is taken back — dragged back to where the drag started and released there once that point is looked at
//      again (InputPlan.dragBack, InputRun.letGo; in Finder only on the very item it started on, or, where it started on none, on none
//      still), never released onto what
//      came over the drop point — and answers its refusal with `partial` and `dragReturned` (`dropCovered` and `droppedOn` when a window
//      lay over the start too and outlasted the wait; `dropCovered` and `droppedOnItem` when another item in Finder did).
// `cancel` (the `stop` method, the controller's disconnect, the dead-man switch) stops an action between two events and releases any
// button it holds with the helper's own tagged events: a click's where it pressed, a drag's where the drag started (straight there,
// looked at again, as above — never on its unchecked path; the re-review of the review's fixes); the action answers `stopped`, a
// drag's with `dragReturned` or `dropCovered`. `cancelAndDrain` (the helper's exit: `quit`, SIGTERM, the idle exit) also waits,
// bounded, until it has let go (HelperCore ActionLane; the review's finding 21).

import ApplicationServices
import CoreGraphics
import Foundation
import HelperCore
import os

final class InputPoster: @unchecked Sendable {
  typealias Reply = @Sendable (Result<[String: Any], HelperFailure>, [String: Any]?) -> Void

  private let lane = ActionLane(label: "app.muxcode.computer.input")
  private let log = Logger(subsystem: "app.muxcode.computer", category: "input")

  /// Stops the action in flight (between two events) and any queued behind it; each answers `stopped`.
  func cancel() {
    lane.cancel()
  }

  /// Stops them, and waits at most `timeout` seconds for the action in flight to let go of what it holds (the helper's exit).
  @discardableResult
  func cancelAndDrain(timeout: Double) -> Bool {
    lane.cancelAndDrain(timeout: timeout)
  }

  /// Runs one action: `steps` (InputPlan), `points` the ones that must be the expected app's, `flags` the modifiers on presses.
  /// `labelAt`: read the label under this point first (click). `opensAt`: the point where the action opens what is there — a double
  /// click's, a drag's drop — checked in Finder (AX.finderRefusal). `startsAt`: a drag's start, where a take-back or a stop lets it go
  /// — in Finder read too, and held to that item then. `context` and `policy` are what the server knew when it was asked. `owner`: the
  /// owner watch's monitor (the reading main's hold takes through `activity`).
  func perform(steps: [InputStep], points: [CGPoint], flags: CGEventFlags, expect: ExpectedTarget, labelAt: CGPoint?, opensAt: CGPoint?,
               startsAt: CGPoint?, context: TargetContext, policy: Policy, owner: ActivityMonitor, reply: @escaping Reply) {
    lane.run({ [self] stopped in
      // 1. No grant, no event: nothing below runs.
      guard AXIsProcessTrusted() && CGPreflightPostEventAccess() else {
        return reply(.failure(HelperFailure(.noAccessibility, noAccessibilityMessage)), nil)
      }
      // 2. The label first: an Accessibility read can take up to its timeout, and the targets are looked at after it, right before posting.
      var label: String?
      if let at = labelAt, case .success(let element?) = AX.element(at: at, expect: expect, peerPid: context.peerPid, policy: policy) {
        label = element["label"] as? String
      }
      // 3. What is at every point now.
      let page = { (point: CGPoint, pid: pid_t) in AX.pageRefusal(at: point, pid: pid, policy: policy) }
      if let (failure, data) = Targets.refusal(points: points, expect: expect, context: context, policy: policy, menu: AX.menuItemRefusal,
                                               page: page) {
        return reply(.failure(failure), data)
      }
      // 3a. The points between: a drag's straight line can cut through a display's corner (a hot corner) though neither end is in one.
      if let (failure, hit) = Targeting.pathRefusal(InputPlan.pointerPath(steps, points: points), context: context) {
        return reply(.failure(failure), ["hit": Targeting.json(hit, owner: nil, name: nil, context: context), "path": true])
      }
      // 3b. In Finder, what a double-click or a drag's drop would open there: never an app, a program, a document a never-listed app
      //     opens, nor an item it can't read (AX.finderRefusal, HelperCore FinderRules; the review's finding 14). The window list is
      //     looked at again right before the first press (step 5), and the item right before the press or release that opens it.
      // Finder and the other file managers (FinderRules.applies; the final review's re-check); their layout is read more strictly.
      let knownLayout = FinderRules.knowsLayout(expect.bundleId)
      var opening: (at: CGPoint, first: FinderRead)?
      if let at = opensAt, FinderRules.applies(expect.bundleId) {
        let first = AX.finderRead(at: at, pid: expect.pid, knownLayout: knownLayout)
        if let refused = AX.finderRefusal(first, policy: policy) {
          return reply(.failure(refused.failure), ["item": refused.rawValue])
        }
        opening = first.map { (at, $0) }
      }
      // 3c. In Finder, the item a drag starts on (the final review's re-check): a take-back or a stop lets the drag go there, and the drag
      //     can bring another item under that point too — the release there is held to this very item (InputRun.letGo). Only what
      //     can't be read is refused now: dragging an app or a script moves it, and opens nothing.
      var start: (at: CGPoint, first: FinderRead)?
      if let at = startsAt, FinderRules.applies(expect.bundleId) {
        let first = AX.finderRead(at: at, pid: expect.pid, knownLayout: knownLayout)
        if let refused = FinderRules.startRefusal(first) {
          return reply(.failure(refused.failure), ["item": refused.rawValue, "at": "start"])
        }
        start = first.map { (at, $0) }
      }
      // 3d. A drag's start on a control that tracks the mouse, in any app (the final review's re-check): a take-back or a stop lets the
      //     drag go there, and a release inside the button it pressed clicks it (HelperCore ControlRules).
      if let at = startsAt, let control = AX.startControl(at: at, pid: expect.pid) {
        return reply(.failure(ControlRules.failure(role: control)), ["role": control, "at": "start"])
      }
      // 4. The owner's own press, and their use of the Mac since main last looked.
      let buttons: [CGMouseButton] = [.left, .right, .center]
      if let failure = Targeting.ownerRefusal(buttonsDown: buttons.map { CGEventSource.buttonState(.hidSystemState, button: $0) }) {
        return reply(.failure(failure), ["owner": Targeting.ownerPressing])
      }
      let idle = owner.snapshot()
      if let failure = Targeting.ownerActivityRefusal(mouseIdleMs: idle.mouseIdleMs, keyIdleMs: idle.keyIdleMs) {
        return reply(.failure(failure), ["owner": Targeting.ownerUsing])
      }
      // 5. The events, each press, drop and scroll event looked at again right before it goes (HelperCore InputRun and InputChecks).
      let source = CGEventSource(stateID: .privateState)
      source?.userData = InputEvents.tag
      let run = InputRun.run(
        steps: steps, points: points, stopped: stopped,
        check: { check in
          // In Finder, the item at the opening point read again first, right before the press or release that opens it (the final
          // review) — where a drag lets go at its start, the item it started on (its re-check); then the window list, the last look
          // before the event. A drop reads no menu (a drop onto one is refused) and no page.
          let read = check.start ? start : opening
          let again = check.opens ? read.map {
            AX.finderLookAgain($0.first, at: $0.at, pid: expect.pid, knownLayout: knownLayout, policy: policy, within: Targeting.maxCheckMs / 1000)
          } : nil
          if let refused = Targets.refusal(points: check.points.map { points[$0] }, expect: InputChecks.expect(expect, for: check),
                                           context: context, policy: policy, menu: check.drop ? { _, _ in .unreadable } : AX.menuItemRefusal,
                                           page: check.drop ? { _, _ in nil } : page, dragImagesOf: check.drop ? expect.pid : nil) {
            return refused
          }
          guard let again, let (failure, item) = FinderRules.lookAgainRefusal(again, at: check.finderMoment) else { return nil }
          return (failure, item.map { ["item": $0] })
        },
        send: { step, release in post(step, flags: release ? [] : flags, source: source) },
        pause: { usleep(useconds_t(max($0, 0) * 1000)) },
        clock: { ProcessInfo.processInfo.systemUptime * 1000 })
      switch run.kind {
      case .stopped:
        log.info("an action was stopped between two events")
        reply(.failure(HelperFailure(.stopped, stoppedMessage)), run.data)
      case .refused(let failure):
        if run.data?["partial"] as? Bool == true { log.info("an action was stopped partway: what is at its point changed") }
        if run.data?["dropCovered"] as? Bool == true { log.notice("a drag was let go where it started with another window or item there") }
        reply(.failure(failure), run.data)
      case .done:
        var result: [String: Any] = [:]
        if let label { result["label"] = label }
        reply(.success(result), nil)
      }
    }, cancelled: { reply(.failure(HelperFailure(.stopped, stoppedMessage)), nil) })
  }

  private func post(_ step: InputStep, flags: CGEventFlags, source: CGEventSource?) {
    InputEvents.event(for: step, flags: flags, source: source)?.post(tap: .cghidEventTap)
  }
}

let stoppedMessage = "Stopped: MuxCode told the helper to stop."
