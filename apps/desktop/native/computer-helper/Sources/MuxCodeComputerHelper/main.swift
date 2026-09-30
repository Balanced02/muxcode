// MuxCode Computer Helper (docs/ARCHITECTURE.md §5.21, TF 5.17). An LSUIElement app with the `.accessory` activation policy and no
// windows, ever. It runs from ~/Applications, an app of its own — never from inside MuxCode.app, because TCC names the OUTER app in
// the prompts of an app nested in another's bundle (measured 2026-09-27; Placement.swift, which makes a nested copy refuse all work).
// MuxCode main launches it with `/usr/bin/open -g -j -a <path>`, so LaunchServices starts it and it is its own responsible process:
// the macOS grants (Screen Recording, Accessibility) belong to it, never to MuxCode.app and never to the shells and commands MuxCode's
// sessions run. It trusts one peer, MuxCode main (Peer.swift), over one socket (Server.swift).
//
// Phase A: hello, ping, status (permission state read with preflight calls only: nothing here can raise a prompt) and quit.
// Phase B, view only: displays, apps, windows and their watch, the overlay self-check, screenshots of the apps main names, the Esc
// watch, and the one Screen Recording request (hello.features lists them). The never list comes from the sealed
// Contents/Resources/computer-policy.json; without it the helper captures nothing, and acts nowhere.
// Phase C, click: what is at a point (hitTest), the element there (elementAt) and the focus, a hashed patch of the screen, the owner's
// activity and its `owner` events, and click, drag and scroll — each refused without Accessibility before anything else is read, and
// checked again against the screen as it is right before a single event is posted (Input.swift). The Accessibility request is the
// owner's click, like Screen Recording's.

import AppKit
import Foundation
import HelperCore
import os

#if MUX_DEV
let build = Build.dev
#else
let build = Build.release
#endif

signal(SIGPIPE, SIG_IGN)
let log = Logger(subsystem: "app.muxcode.computer", category: "main")
let bundle = Bundle.main
let bundleId = bundle.bundleIdentifier ?? "app.muxcode.computer"
// A dev helper built with --capture-test carries a sealed deadline for its one full-display capture (CaptureTestOptIn).
let captureTestDeadline = CaptureTestOptIn.deadline(infoValue: bundle.object(forInfoDictionaryKey: CaptureTestOptIn.infoKey), build: build)
let captureTest = captureTestDeadline.map { Date().timeIntervalSince1970 * 1000 < $0 } ?? false
let identity = HelperIdentity(
  build: build,
  version: bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0",
  bundleId: bundleId,
  bundlePath: bundle.bundleURL.path,
  responsibleSelf: isResponsibleForSelf(),
  standalone: Placement.isStandalone(bundlePath: bundle.bundleURL.path),
  features: helperFeatures(build: build, captureTest: captureTest),
  captureTestDeadline: captureTestDeadline
)
if identity.responsibleSelf == false {
  log.notice("not its own responsible process (started directly, not through LaunchServices): refusing all work")
}
if !identity.standalone {
  log.error("inside another app's bundle, so macOS would name that app in the prompts: refusing all work")
}
let policy: Policy?
switch Policy.load(url: bundle.url(forResource: Policy.fileName, withExtension: "json")) {
case .success(let loaded):
  policy = loaded
case .failure(let error):
  policy = nil
  log.error("no usable computer-policy.json (\(String(describing: error), privacy: .public)): every capture and window title is refused")
}

/// $(getconf DARWIN_USER_TEMP_DIR)<bundle id>: the per-user temp dir, which only this user can enter.
func userTempDirectory() -> String {
  let size = confstr(_CS_DARWIN_USER_TEMP_DIR, nil, 0)
  var buffer = [CChar](repeating: 0, count: max(size, 1))
  confstr(_CS_DARWIN_USER_TEMP_DIR, &buffer, buffer.count)
  let bytes = buffer.prefix { $0 != 0 }.map { UInt8(bitPattern: $0) }
  return String(decoding: bytes, as: UTF8.self)
}

// The launch's own Accessibility reading, before anything else reads a grant: a grant that comes after it is one this process's posting
// and listening readings never see, and main relaunches the helper for it (Permissions.swift Grants; TF 5.17, 2026-09-29).
_ = Preflight.accessibilityGranted()

let verifier = PeerVerifier(policy: PeerVerifier.forThisHelper(bundle: bundle, build: build))
if case .refuseAll(let reason) = verifier.policy {
  log.error("every peer will be refused: \(reason, privacy: .public)")
}
let server = Server(identity: identity, directory: (userTempDirectory() as NSString).appendingPathComponent(bundleId), verifier: verifier,
                    policy: policy)
do {
  try server.start()
} catch {
  log.error("could not listen: \(String(describing: error), privacy: .public)")
  exit(1)
}
// The services' names, for a click inside a context menu and the menu methods (Menu.swift; the review's finding 13).
Menus.services.start()

let terminate = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
signal(SIGTERM, SIG_IGN)
terminate.setEventHandler { server.exitFromSignal() }
terminate.resume()

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
app.run()
