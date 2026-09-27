// What the helper says about an Accessibility element (docs/ARCHITECTURE.md §5.21, Phase C): its role, its subrole, and a short label
// ("Continue") for main's action line — `click “Continue” in Notes`. Never its value: a field's value is what someone typed. A secure
// text field (a password field) gets no label at all. Pure; MuxCodeComputerHelper/AX.swift reads the attributes.

import Foundation

public enum AXRules {
  public static let maxLabel = 60
  public static let secureTextField = "AXSecureTextField"

  public static func isSecure(role: String?, subrole: String?) -> Bool {
    role == secureTextField || subrole == secureTextField
  }

  /// The title, else the description: whitespace and line breaks folded to single spaces, trimmed, at most `maxLabel` characters (a
  /// longer one ends in "…"); nil when empty, and always nil for a secure text field.
  public static func label(title: String?, description: String?, role: String?, subrole: String?) -> String? {
    if isSecure(role: role, subrole: subrole) { return nil }
    for raw in [title, description] {
      guard let raw else { continue }
      let folded = raw.split(whereSeparator: { $0.isWhitespace || $0.isNewline }).joined(separator: " ")
      guard !folded.isEmpty else { continue }
      return folded.count <= maxLabel ? folded : String(folded.prefix(maxLabel - 1)) + "…"
    }
    return nil
  }
}
