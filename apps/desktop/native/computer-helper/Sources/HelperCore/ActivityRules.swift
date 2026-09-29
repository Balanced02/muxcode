// Is the owner using the Mac right now? (docs/ARCHITECTURE.md §5.21, Phase C; plan §3.5 "Owner activity, without Input Monitoring".)
//
// Main holds a click while the owner is active and sends it once they have been idle for 2 s (the owner's rail: ≤ 30 s held). The
// helper tells it when that changes (`owner` events) and what it is now (`activity`):
//   - the mouse: a LISTEN-ONLY event tap for mouse events only (moves, drags, presses, scrolls, trackpad gestures) — never a keyboard
//     event, so it needs no Input Monitoring —, created only while the helper holds Accessibility (Activity.swift). The events the
//     helper posts itself carry its tag and are not the owner's. Without the tap (no Accessibility: the helper can post nothing, so the
//     HID state is the owner's alone) the HID state's idle time is used;
//   - the keyboard: the HID state's time since the last key-down or modifier change (no tap, no grant: TF 5.17 P3c).
// Everything here is pure.

import Foundation

public enum ActivityRules {
  /// The owner is idle after this long with no mouse or keyboard event of theirs (the owner's rail).
  public static let idleAfterMs: Double = 2_000

  /// The CGEventType raw values the owner tap asks for: mouse and trackpad only. 1-7 mouse down/up/moved/dragged, 22 scroll wheel,
  /// 25-27 the other button, 18 rotate, 29 gesture, 30 magnify, 31 swipe (NSEvent.EventType).
  public static let mouseEventTypes: [UInt32] = [1, 2, 3, 4, 5, 6, 7, 22, 25, 26, 27, 18, 29, 30, 31]
  /// What the owner tap must never ask for: key down, key up, modifier changes, and system-defined events (media and brightness
  /// keys). A keyboard tap is what Input Monitoring guards.
  public static let keyboardEventTypes: [UInt32] = [10, 11, 12, 14]

  public static var mouseEventMask: UInt64 {
    mouseEventTypes.reduce(UInt64(0)) { $0 | (UInt64(1) << UInt64($1)) }
  }

  /// Whether an event the tap saw is the owner's: every event the helper posts carries its tag (InputEvents.tag).
  public static func isOwnerEvent(sourceUserData: Int64) -> Bool {
    sourceUserData != KeyRules.ownEventTag
  }

  /// The owner's mouse idle time. With the tap: since the last owner event it saw — or, before it saw one, the HID state's idle time
  /// when the tap started (`hidIdleAtStartMs`: everything before the tap) plus the time since. Anything the HID state saw after the
  /// tap started was the helper's own, or the tap would have seen it: the HID state NOW is never read then (the review's finding 22 —
  /// it made the helper's own click, posted after the tap started, the owner's for up to 2 s). Without the tap: the HID state's.
  public static func mouseIdleMs(tapStartedAt: Double?, hidIdleAtStartMs: Double, lastOwnerEventAt: Double?, now: Double,
                                 hidIdleMs: Double) -> Double {
    guard let started = tapStartedAt else { return max(hidIdleMs, 0) }
    if let last = lastOwnerEventAt { return max(now - last, 0) * 1000 }
    return max(hidIdleAtStartMs, 0) + max(now - started, 0) * 1000
  }

  /// A `watch {owner: true}` while the tap runs keeps it (main asks for the watch again whenever the apps it watches change): a new
  /// tap would know nothing of the owner before it, and would read the helper's own clicks of the last 2 s as theirs (finding 22). A
  /// peer that may not have the tap gets none.
  public static func keepsTap(running: Bool, useTap: Bool) -> Bool {
    running && useTap
  }

  public static func isActive(mouseIdleMs: Double, keyIdleMs: Double) -> Bool {
    min(mouseIdleMs, keyIdleMs) < idleAfterMs
  }

  /// An `owner` event goes out for the first reading of a watch, and whenever the owner turns active or idle.
  public static func shouldEmit(previous: Bool?, now: Bool) -> Bool {
    previous != now
  }
}
