// The handshake and the method gate (docs/ARCHITECTURE.md §5.21, TF 5.17): which request the helper answers, and when.
//
// `hello` comes first on every connection. A different protocol, or (release) a MuxCode of another version, is a `version` error:
// main answers it by quitting this helper and installing its own (a MuxCode of another version never drives this one). Until hello
// succeeds everything but quit is `bad_request`. A helper that is not its own responsible process — started directly by another
// process instead of through LaunchServices, so macOS would charge its permissions to that process — refuses every method but hello
// and quit; so does a helper inside another app's bundle, whose prompts macOS would show in that app's name (Placement.swift).
// hello reports both (`responsibleSelf`, `standalone`) so main can say why.

import Foundation

public enum Build: String, Sendable {
  case release
  case dev
}

/// The methods Phase A answers besides hello (hello.features). Later phases add to it; main checks it before calling anything.
public let phaseAFeatures = ["ping", "quit", "status"]

/// wire.ts VIEW_FEATURES, in its order: what view-only computer control needs (Phase B). Main runs no computer tool on a helper that
/// lacks any of them. WireTests reads wire.ts and pins the two lists together.
public let viewFeatures = [
  "displays", "apps", "resolveApp", "icon", "windows", "watch", "unwatch", "setOverlays", "screenshot", "requestPermission", "keyWatch", "stop",
]

/// What a Phase B helper answers besides hello.
public let phaseBFeatures = phaseAFeatures + viewFeatures

/// hello.features for this build. The dev helper also has captureDisplayForTest, the owner's manual check of whether a capture shows
/// MuxCode's content-protected overlays (TF 5.17, still open); a release helper never answers it, so the gate calls it unknown.
public func helperFeatures(build: Build) -> [String] {
  build == .dev ? phaseBFeatures + ["captureDisplayForTest"] : phaseBFeatures
}

public let wrongLaunchMessage =
  "The helper was started the wrong way, so macOS would charge its permissions to another app. MuxCode restarts it."

/// nil when hello may proceed; else the error to answer it with.
public func checkHello(_ params: [String: Any], helperVersion: String, build: Build) -> (HelperErrorCode, String)? {
  guard let proto = params["protocol"] as? NSNumber, CFGetTypeID(proto) != CFBooleanGetTypeID(),
        proto.doubleValue == Double(proto.intValue) else {
    return (.badRequest, "hello needs a numeric protocol.")
  }
  guard let appVersion = params["appVersion"] as? String, !appVersion.isEmpty else {
    return (.badRequest, "hello needs appVersion.")
  }
  if proto.intValue != Wire.protocolVersion {
    return (.version, "MuxCode speaks helper protocol \(proto.intValue); this helper speaks \(Wire.protocolVersion).")
  }
  if build == .release && appVersion != helperVersion {
    return (.version, "This helper is version \(helperVersion) and MuxCode is \(appVersion).")
  }
  return nil
}

/// nil when `method` may run now; else the error to answer it with. `hello` and `quit` always pass: a verified MuxCode whose hello
/// was refused (another version) must still be able to tell this helper to go, so the right one can start.
public func gate(method: String, helloDone: Bool, responsibleSelf: Bool?, standalone: Bool = true, features: [String]) -> (HelperErrorCode, String)? {
  if method == "hello" || method == "quit" { return nil }
  if method.isEmpty { return (.badRequest, "A request needs a method.") }
  if !helloDone { return (.badRequest, "Send hello first.") }
  // Inside another app's bundle, macOS would name that app in this helper's prompts (TF 5.17, 2026-09-27): no work at all.
  if !standalone { return (.notAuthorized, nestedMessage) }
  // null means the private call is gone on this macOS: reported in hello, not refused (TF 5.17).
  if responsibleSelf == false { return (.notAuthorized, wrongLaunchMessage) }
  if !features.contains(method) { return (.unknownMethod, "This helper has no method \(method).") }
  return nil
}
