// The code-signing identity of a Unix-socket peer, and of this process (docs/ARCHITECTURE.md §5.21, TF 5.17).
//
// A peer is identified by its AUDIT TOKEN, read with getsockopt(SOL_LOCAL, LOCAL_PEERTOKEN) on either end of a connected socket, and
// turned into a SecCode with SecCodeCopyGuestWithAttributes(kSecGuestAttributeAudit). A pid can be reused; an audit token also carries
// the pid version, so a token outlived by its process no longer resolves. Nothing here reads a key or a keychain item.

import Darwin
import Foundation
import HelperCore
import Security

/// SOL_LOCAL and LOCAL_PEERTOKEN from <sys/un.h>, which Swift does not import as constants.
let solLocal: Int32 = 0
let localPeerToken: Int32 = 0x006
/// CS_RUNTIME in the CodeDirectory flags: the hardened runtime.
public let csRuntimeFlag: UInt32 = 0x10000
/// kSecCodeSignatureAdhoc: signed without a certificate (linker-signed binaries are ad hoc too).
public let csAdhocFlag: UInt32 = 0x0002

public struct SigningInfo: Sendable {
  public let identifier: String?
  public let teamID: String?
  public let cdhash: String?
  public let mainExecutable: String?
  public let flags: UInt32
  public var runtime: Bool { flags & csRuntimeFlag != 0 }
  public var adhoc: Bool { flags & csAdhocFlag != 0 }
}

/// Who signed an app, as the computer tools name it (@shared/computer AppRef): its team, whether it is Apple's own, whether its
/// signature is a real one.
public struct AppSignature: Equatable, Sendable {
  /// nil for Apple's platform apps (and for unsigned or ad-hoc code, which has no team).
  public let teamId: String?
  /// Satisfies `anchor apple`: shipped by Apple.
  public let platform: Bool
  /// A valid signature that is not ad hoc, or platform.
  public let signed: Bool

  public static let unsigned = AppSignature(teamId: nil, platform: false, signed: false)
}

public enum CodeIdentity {
  /// The audit token of the process at the other end of a connected AF_UNIX socket; nil (errno set) when there is none.
  public static func peerAuditToken(fd: Int32) -> audit_token_t? {
    var token = audit_token_t()
    var length = socklen_t(MemoryLayout<audit_token_t>.size)
    return getsockopt(fd, solLocal, localPeerToken, &token, &length) == 0 ? token : nil
  }

  public static func pid(of token: audit_token_t) -> pid_t {
    audit_token_to_pid(token)
  }

  /// The running code the token names; the OSStatus when it does not resolve (for example the process has exited).
  public static func guest(of token: audit_token_t) -> Result<SecCode, OSStatusError> {
    var copy = token
    let data = Data(bytes: &copy, count: MemoryLayout<audit_token_t>.size) as CFData
    var code: SecCode?
    let status = SecCodeCopyGuestWithAttributes(nil, [kSecGuestAttributeAudit: data] as CFDictionary, [], &code)
    guard status == errSecSuccess, let code else { return .failure(OSStatusError(status: status)) }
    return .success(code)
  }

  /// errSecSuccess when the running code is valid and satisfies the requirement text.
  public static func check(_ code: SecCode, requirement text: String) -> OSStatus {
    var requirement: SecRequirement?
    let parsed = SecRequirementCreateWithString(text as CFString, [], &requirement)
    guard parsed == errSecSuccess, let requirement else { return parsed }
    return SecCodeCheckValidity(code, [], requirement)
  }

  public static func info(of code: SecCode) -> SigningInfo? {
    var staticCode: SecStaticCode?
    guard SecCodeCopyStaticCode(code, [], &staticCode) == errSecSuccess, let staticCode else { return nil }
    return info(ofStatic: staticCode)
  }

  public static func info(ofStatic staticCode: SecStaticCode) -> SigningInfo? {
    var raw: CFDictionary?
    guard SecCodeCopySigningInformation(staticCode, SecCSFlags(rawValue: kSecCSSigningInformation), &raw) == errSecSuccess,
          let dict = raw as? [String: Any] else { return nil }
    let unique = dict[kSecCodeInfoUnique as String] as? Data
    let flags = (dict[kSecCodeInfoFlags as String] as? NSNumber)?.uint32Value ?? 0
    return SigningInfo(
      identifier: dict[kSecCodeInfoIdentifier as String] as? String,
      teamID: dict[kSecCodeInfoTeamIdentifier as String] as? String,
      cdhash: unique.map { $0.map { String(format: "%02x", $0) }.joined() },
      mainExecutable: (dict[kSecCodeInfoMainExecutable as String] as? URL)?.path,
      flags: flags
    )
  }

  /// The running code of a pid. A pid can be reused, so this names an app for display and policy, never a peer to trust (peers are
  /// named by audit token above).
  public static func guest(pid: pid_t) -> SecCode? {
    var code: SecCode?
    let attributes = [kSecGuestAttributePid: NSNumber(value: pid)] as CFDictionary
    guard SecCodeCopyGuestWithAttributes(nil, attributes, [], &code) == errSecSuccess else { return nil }
    return code
  }

  /// The signature of a running app.
  public static func signature(of code: SecCode) -> AppSignature {
    guard let info = info(of: code) else { return .unsigned }
    if check(code, requirement: "anchor apple") == errSecSuccess { return AppSignature(teamId: nil, platform: true, signed: true) }
    let valid = SecCodeCheckValidity(code, [], nil) == errSecSuccess
    return AppSignature(teamId: info.teamID, platform: false, signed: valid && !info.adhoc && info.identifier != nil)
  }

  /// The signature of an app on disk that may not be running. Only the signature and its certificates are checked, not every
  /// resource: hashing all of Xcode would take minutes, and this answers "who signed it", not "is every file intact".
  public static func signature(path: String) -> AppSignature {
    var staticCode: SecStaticCode?
    guard SecStaticCodeCreateWithPath(URL(fileURLWithPath: path) as CFURL, [], &staticCode) == errSecSuccess, let staticCode,
          let info = info(ofStatic: staticCode) else { return .unsigned }
    let flags = SecCSFlags(rawValue: kSecCSDoNotValidateResources | kSecCSDoNotValidateExecutable)
    var apple: SecRequirement?
    if SecRequirementCreateWithString("anchor apple" as CFString, [], &apple) == errSecSuccess, let apple,
       SecStaticCodeCheckValidity(staticCode, flags, apple) == errSecSuccess {
      return AppSignature(teamId: nil, platform: true, signed: true)
    }
    let valid = SecStaticCodeCheckValidity(staticCode, flags, nil) == errSecSuccess
    return AppSignature(teamId: info.teamID, platform: false, signed: valid && !info.adhoc && info.identifier != nil)
  }

  /// This process's own signing identity (its team is what both sides compare, and is never printed).
  public static func selfInfo() -> SigningInfo? {
    var code: SecCode?
    guard SecCodeCopySelf([], &code) == errSecSuccess, let code else { return nil }
    return info(of: code)
  }

  /// The signing identity of the code at a path on disk (tests, and the cdhash the dev build pins).
  public static func info(path: String) -> SigningInfo? {
    var staticCode: SecStaticCode?
    guard SecStaticCodeCreateWithPath(URL(fileURLWithPath: path) as CFURL, [], &staticCode) == errSecSuccess, let staticCode else {
      return nil
    }
    return info(ofStatic: staticCode)
  }

  /// sysctl KERN_PROCARGS2 for a pid: nil when it cannot be read (another user's process, a platform binary's environment).
  public static func procArgs(pid: pid_t) -> ProcArgs? {
    var mib: [Int32] = [CTL_KERN, KERN_PROCARGS2, pid]
    var size = 0
    guard sysctl(&mib, 3, nil, &size, nil, 0) == 0, size > 0 else { return nil }
    var buffer = [UInt8](repeating: 0, count: size)
    guard sysctl(&mib, 3, &buffer, &size, nil, 0) == 0 else { return nil }
    return parseProcArgs2(Array(buffer.prefix(size)))
  }
}

public struct OSStatusError: Error, Sendable {
  public let status: OSStatus
}
