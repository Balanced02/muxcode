// Password managers inside a browser (docs/ARCHITECTURE.md §5.21, Phase C; the review's finding 15). The never list names apps by
// bundle id, and a browser's extension pop-ups, the frames an extension puts inside a page and the browser's own saved-passwords pages
// are the BROWSER's windows: once a rule or bypass mode lifted a browser to click (owner decision 1), a click could open an unlocked
// password manager's pop-up from its toolbar button, and another reveal or copy a password. So, before the helper acts at a point in
// a browser (this list, the same as @shared/computer's BROWSERS and BROWSER_PREFIXES), it reads what is there through Accessibility
// (AX.pageRefusal: the element under the point, then its parents up to its window) and refuses — `password_manager`, `e.data.page`:
//   - `extension`  a point in a web area whose address is a browser extension's own page (chrome-extension://, safari-web-extension://,
//                  moz-extension://, …): its pop-up, its options, a frame it put inside a page — whichever extension (a wallet is no
//                  better than a password manager);
//   - `passwords`  a page of saved passwords, passkeys, cards or addresses: the browser's own (chrome://password-manager,
//                  chrome://settings/autofill, edge://wallet, about:logins, …) and the web vaults of the best-known password managers
//                  (my.1password.com, vault.bitwarden.com, pass.proton.me, passwords.google.com, …);
//   - `manager`    outside any web area — the browser's own toolbar, its extensions menu —, a control named after a password manager
//                  (its toolbar button, its row), which is what opens its pop-up; and an element there of another process that the
//                  never list names (a Safari app extension's own pop-up process);
//   - `unreadable` a point whose element, or a parent on the way up, couldn't be read (a failed read is never "nothing there":
//                  AXRead), failing closed.
// Left as it is (TF 5.17 "to verify live"): a screenshot still shows a pop-up the owner opened; a browser outside this list; a
// password manager's frame inside a page when the browser exposes only the page's own web area; a self-hosted vault.
// Pure: AX.swift reads, Targeting.pointsRefusal asks only for a browser.

import Foundation

/// Why a point in a browser is refused (`e.data.page`).
public enum PageRefusal: String, Equatable, Sendable {
  case extensionPage = "extension"
  case passwords
  case manager
  case unreadable

  public var failure: HelperFailure {
    switch self {
    case .extensionPage:
      return HelperFailure(.passwordManager, "That point is on a browser extension's own page (a password manager's pop-up, say): never used.")
    case .passwords:
      return HelperFailure(.passwordManager, "That point is on a page of saved passwords, cards or passkeys: never used.")
    case .manager:
      return HelperFailure(.passwordManager, "That point is on a password manager's control in the browser: never used.")
    case .unreadable:
      return HelperFailure(.passwordManager, "What is at that point in the browser could not be read, so the helper won't act there.")
    }
  }
}

/// One element on the way up from the point, as the walk read it.
public struct PageElement: Equatable, Sendable {
  public let role: String
  /// A web area's address (nil: none, or not a web area).
  public let url: String?
  /// Its title and description, read only for the first few elements outside any web area (`PageRules.nameDepth`).
  public var title: String?
  public var description: String?

  public init(role: String, url: String? = nil, title: String? = nil, description: String? = nil) {
    self.role = role
    self.url = url
    self.title = title
    self.description = description
  }
}

/// What the walk up from the element under a point found.
public struct PageRead: Equatable, Sendable {
  public var elements: [PageElement] = []
  /// It reached the window, the application or an element with nothing above it, every read on the way answered.
  public var complete = false

  public init(elements: [PageElement] = [], complete: Bool = false) {
    self.elements = elements
    self.complete = complete
  }
}

public enum PageRules {
  /// @shared/computer's BROWSERS, lowercased (MenuRulesTests-style: PageRulesTests compares the two lists).
  public static let browsers: [String] = [
    "com.apple.safari", "com.google.chrome", "org.mozilla.firefox", "company.thebrowser.browser", "com.brave.browser",
    "com.microsoft.edgemac", "com.operasoftware.opera", "com.vivaldi.vivaldi", "com.kagi.kagimacos", "org.chromium.chromium",
    "com.duckduckgo.macos.browser", "app.zen-browser.zen",
  ]
  /// @shared/computer's BROWSER_PREFIXES.
  public static let browserPrefixes: [String] = ["com.google.chrome."]

  public static func isBrowser(_ bundleId: String) -> Bool {
    let id = bundleId.lowercased()
    return browsers.contains(id) || browserPrefixes.contains { id.hasPrefix($0) }
  }

  /// The walk goes at most this far up (a page's own elements can nest deep); one that runs out is unreadable.
  public static let maxSteps = 160
  /// The element under the point and this many elements above it are asked their title and description when no web area holds the
  /// point (the browser's own controls: a toolbar button, the image inside it, its group).
  public static let nameDepth = 4

  public static let webAreaRole = "AXWebArea"
  public static let windowRole = "AXWindow"
  public static let applicationRole = "AXApplication"

  /// The address schemes of a browser extension's own pages.
  public static let extensionSchemes: Set<String> = [
    "chrome-extension", "safari-web-extension", "safari-extension", "moz-extension", "ms-browser-extension", "extension",
  ]
  /// A browser's own pages, and the words that make one a page of saved passwords, passkeys, cards or addresses.
  public static let browserSchemes: Set<String> = ["chrome", "edge", "brave", "vivaldi", "opera", "arc", "about", "comet", "zen"]
  public static let browserPasswordWords: [String] = ["password", "passkey", "logins", "wallet", "payments", "autofill"]
  /// The web vaults of the best-known password managers: a host and every host under it (an empty path: the whole site).
  public static let vaultHosts: [(host: String, path: String)] = [
    ("1password.com", ""), ("1password.ca", ""), ("1password.eu", ""), ("vault.bitwarden.com", ""), ("vault.bitwarden.eu", ""),
    ("lastpass.com", ""), ("lastpass.eu", ""), ("app.dashlane.com", ""), ("pass.proton.me", ""), ("keepersecurity.com", "/vault"),
    ("keepersecurity.eu", "/vault"), ("app.nordpass.com", ""), ("passwords.google.com", ""), ("online.roboform.com", ""),
    ("vault.zoho.com", ""), ("vault.zoho.eu", ""),
  ]
  /// Names of password managers, as whole words in a control's title or description (folded, any case).
  public static let passwordManagerNames: [String] = [
    "password manager", "passwords manager", "1password", "bitwarden", "lastpass", "dashlane", "nordpass", "proton pass", "roboform",
    "enpass", "keepassxc", "keepass", "strongbox", "passbolt", "psono", "icloud passwords", "zoho vault", "sticky password", "true key",
  ]

  /// Why a web area at this address is refused, or nil.
  public static func urlRefusal(_ url: String) -> PageRefusal? {
    let trimmed = url.trimmingCharacters(in: .whitespacesAndNewlines)
    guard let colon = trimmed.firstIndex(of: ":") else { return nil }
    let scheme = trimmed[..<colon].lowercased()
    if extensionSchemes.contains(scheme) { return .extensionPage }
    let rest = trimmed[trimmed.index(after: colon)...].lowercased()
    if browserSchemes.contains(scheme) {
      return browserPasswordWords.contains { rest.contains($0) } ? .passwords : nil
    }
    guard scheme == "https" || scheme == "http", let parts = URLComponents(string: trimmed), let rawHost = parts.host?.lowercased() else {
      return nil
    }
    let host = rawHost.hasSuffix(".") ? String(rawHost.dropLast()) : rawHost
    let path = parts.path.lowercased()
    for vault in vaultHosts where host == vault.host || host.hasSuffix("." + vault.host) {
      if vault.path.isEmpty || path == vault.path || path.hasPrefix(vault.path + "/") { return .passwords }
    }
    return nil
  }

  /// A label's words: lowercased, every character that is not a letter or a digit a space.
  static func words(_ s: String) -> [Substring] {
    let mapped = s.lowercased().unicodeScalars.map { CharacterSet.alphanumerics.contains($0) ? Character($0) : " " }
    return String(mapped).split(separator: " ")
  }

  /// Whether a control's title or description names a password manager (whole words: "Timekeeper" names none).
  public static func namesPasswordManager(_ label: String) -> Bool {
    let have = words(label)
    guard !have.isEmpty else { return false }
    for name in passwordManagerNames {
      let want = words(name)
      guard !want.isEmpty, want.count <= have.count else { continue }
      for start in 0...(have.count - want.count) where Array(have[start..<(start + want.count)]) == want { return true }
    }
    return false
  }

  /// The walk up from the element under a point in a browser (AX.pageRefusal hands it the live reads; PageRulesTests a tree): each
  /// element's role, a web area's address, then its parent — to its window, the application, or an element with nothing above it
  /// (`complete`); a failed read, or `maxSteps` run out, ends it incomplete. When no web area holds the point, the first `nameDepth`
  /// elements below the window are asked their title and description too.
  public static func readPoint<Element>(from start: Element, maxSteps: Int = maxSteps, role: (Element) -> AXRead<String>,
                                        url: (Element) -> AXRead<String>, title: (Element) -> AXRead<String>,
                                        description: (Element) -> AXRead<String>, parent: (Element) -> AXRead<Element>) -> PageRead {
    var read = PageRead()
    var named: [Element] = []
    var here = start
    var ended = false
    for _ in 0..<maxSteps {
      let r: String
      switch role(here) {
      case .value(let v): r = v
      case .absent: r = ""
      case .failed: return read
      }
      if r == windowRole || r == applicationRole {
        ended = true
        break
      }
      var address: String?
      if r == webAreaRole {
        switch url(here) {
        case .value(let v): address = v
        case .absent: address = nil
        case .failed: return read
        }
      }
      read.elements.append(PageElement(role: r, url: address))
      if named.count < nameDepth { named.append(here) }
      switch parent(here) {
      case .value(let up): here = up
      case .absent: ended = true
      case .failed: return read
      }
      if ended { break }
    }
    guard ended else { return read }
    if !read.elements.contains(where: { $0.role == webAreaRole }) {
      for (i, element) in named.enumerated() {
        switch (title(element), description(element)) {
        case (.failed, _), (_, .failed):
          return read
        case (let t, let d):
          if case .value(let v) = t { read.elements[i].title = v }
          if case .value(let v) = d { read.elements[i].description = v }
        }
      }
    }
    read.complete = true
    return read
  }

  /// Why a point in a browser is refused, from what the walk read: an extension's or a passwords page anywhere up the way (the frame's
  /// own and every page around it), then a walk that didn't end (failing closed), then — outside any web area — a control named after
  /// a password manager; nil when none of these.
  public static func refusal(_ read: PageRead) -> PageRefusal? {
    for element in read.elements where element.role == webAreaRole {
      if let url = element.url, let refused = urlRefusal(url) { return refused }
    }
    if !read.complete { return .unreadable }
    if read.elements.contains(where: { $0.role == webAreaRole }) { return nil }
    for element in read.elements.prefix(nameDepth) {
      if [element.title, element.description].contains(where: { $0.map(namesPasswordManager) ?? false }) { return .manager }
    }
    return nil
  }
}
