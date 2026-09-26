// Which key presses are the owner's Stop key (docs/ARCHITECTURE.md §5.21; owner decision 4: a DOUBLE Esc stops Claude, and main
// decides what two presses within 400 ms mean). The helper only reports each Esc the owner pressed: a fresh key-down of the Escape key,
// not the auto-repeat of one held down, and not an event the helper posted itself (every event it will post carries this tag in
// eventSourceUserData, so Claude pressing Escape in an app can never stop Claude).

import Foundation

public enum KeyRules {
  /// kVK_Escape.
  public static let escapeKeyCode: Int64 = 53
  /// "MUXCC": the eventSourceUserData of every event the helper posts (plan §3.5).
  public static let ownEventTag: Int64 = 0x4D55584343

  public static func isOwnerEscape(keyCode: Int64, autorepeat: Int64, sourceUserData: Int64) -> Bool {
    keyCode == escapeKeyCode && autorepeat == 0 && sourceUserData != ownEventTag
  }
}
