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

  /// The owner's mouse idle time. With the tap: since the last owner event it saw — or, before it saw one, at least since it started,
  /// and no less than the HID state says (anything the HID state saw after the tap started was the helper's own, or the tap would
  /// have seen it). Without the tap: the HID state's.
  public static func mouseIdleMs(tapStartedAt: Double?, lastOwnerEventAt: Double?, now: Double, hidIdleMs: Double) -> Double {
    guard let started = tapStartedAt else { return max(hidIdleMs, 0) }
    if let last = lastOwnerEventAt { return max(now - last, 0) * 1000 }
    return max(hidIdleMs, (now - started) * 1000, 0)
  }

  public static func isActive(mouseIdleMs: Double, keyIdleMs: Double) -> Bool {
    min(mouseIdleMs, keyIdleMs) < idleAfterMs
  }

  /// An `owner` event goes out for the first reading of a watch, and whenever the owner turns active or idle.
  public static func shouldEmit(previous: Bool?, now: Bool) -> Bool {
    previous != now
  }
}
