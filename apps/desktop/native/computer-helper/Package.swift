// swift-tools-version:6.0
// MuxCode Computer Helper (docs/ARCHITECTURE.md §5.21): the signed app that will hold the macOS grants for computer control, and
// muxcode-peercheck, the tool MuxCode main uses to check who is listening on the helper's socket. Built by
// apps/desktop/scripts/build-computer-helper.mjs (`npm run build:helper`, `npm run helper:dev`); tested by `npm run test:helper`.
import PackageDescription

let package = Package(
  name: "MuxCodeComputerHelper",
  platforms: [.macOS(.v15)],
  products: [
    .executable(name: "MuxCodeComputerHelper", targets: ["MuxCodeComputerHelper"]),
    .executable(name: "muxcode-peercheck", targets: ["PeerCheck"]),
  ],
  targets: [
    // Pure and unit-tested: the frame codec, the handshake and method gate, requirement strings, the exec-time screen, fuses, the
    // never list, geometry, the Phase B parameters and the Stop-key rule.
    .target(name: "HelperCore", linkerSettings: [.linkedFramework("CoreGraphics"), .linkedFramework("CryptoKit")]),
    // Code-signing identity of a socket peer and of this process (Security.framework, libbsm for audit_token_to_pid).
    .target(
      name: "CodeIdentity",
      dependencies: ["HelperCore"],
      linkerSettings: [.linkedFramework("Security"), .linkedLibrary("bsm")]
    ),
    .executableTarget(
      name: "MuxCodeComputerHelper",
      dependencies: ["HelperCore", "CodeIdentity"],
      linkerSettings: [
        .linkedFramework("AppKit"), .linkedFramework("ApplicationServices"), .linkedFramework("Carbon"), .linkedFramework("CoreGraphics"),
        .linkedFramework("ScreenCaptureKit"), .linkedFramework("ImageIO"), .linkedFramework("UniformTypeIdentifiers"),
      ]
    ),
    .executableTarget(name: "PeerCheck", dependencies: ["HelperCore", "CodeIdentity"]),
    .testTarget(name: "HelperCoreTests", dependencies: ["HelperCore", "CodeIdentity"]),
  ],
  swiftLanguageModes: [.v6]
)
