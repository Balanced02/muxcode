// One kind of action at a time, on a queue of its own, and the way to stop it (docs/ARCHITECTURE.md §5.21, Phase C). Input.swift's
// clicks, drags and scrolls run on one lane, Menu.swift's menu methods on another; neither ever runs on the server's queue.
//
// `cancel` (the `stop` method, a disconnect, the dead-man switch) moves the lane's generation: the action in flight sees it between two
// of its steps and ends there — letting go of any button it holds (HelperCore InputRun), closing a submenu it opened (Menu.swift) —,
// and each one asked for before the cancel that hasn't started answers `stopped` without running. `cancelAndDrain` cancels and then
// waits, bounded, until the lane has done so: the helper's exit (`quit`, SIGTERM, the idle exit) calls it before the process ends, so
// a drag cut short by a quit still posts its tagged release (the review's finding 21: `exit(0)` used to end the process with the left
// button still down, and the owner's next move became a drag). Pure: nothing here posts or reads anything.

import Foundation

public final class ActionLane: @unchecked Sendable {
  private let queue: DispatchQueue
  private let lock = NSLock()
  private var generation = 0

  public init(label: String) {
    queue = DispatchQueue(label: label)
  }

  private var current: Int {
    lock.lock()
    defer { lock.unlock() }
    return generation
  }

  /// Stops the action in flight (between two of its steps) and every one queued behind it.
  public func cancel() {
    lock.lock()
    generation += 1
    lock.unlock()
  }

  /// Runs `work` on the lane, handing it `stopped` — whether a cancel came since it was asked for, which it checks between its steps.
  /// One cancelled before it started runs `cancelled` instead.
  public func run(_ work: @escaping @Sendable (_ stopped: @escaping @Sendable () -> Bool) -> Void,
                  cancelled: @escaping @Sendable () -> Void) {
    let asked = current
    queue.async { [self] in
      guard current == asked else { return cancelled() }
      work { [self] in current != asked }
    }
  }

  /// Cancels, then waits until everything asked of the lane so far has ended (the action in flight has let go of what it held), at
  /// most `timeout` seconds: true when it has. Never call it from the lane itself.
  @discardableResult
  public func cancelAndDrain(timeout: Double) -> Bool {
    cancel()
    let drained = DispatchSemaphore(value: 0)
    queue.async { drained.signal() }
    return drained.wait(timeout: .now() + max(timeout, 0)) == .success
  }
}
