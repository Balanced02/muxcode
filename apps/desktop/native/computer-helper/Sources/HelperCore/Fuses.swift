// MuxCode's Electron fuses, read from its framework binary (docs/ARCHITECTURE.md §5.21, TF 5.17).
//
// Electron keeps its fuse wire right after a sentinel in `Electron Framework`: one version byte (1), one length byte, then one byte
// per fuse: '0' disabled, '1' enabled, 'r' removed. Fuse 0 is RunAsNode, 2 EnableNodeOptionsEnvironmentVariable, 3
// EnableNodeCliInspectArguments (@electron/fuses FuseV1Options). While any of the three is enabled, another program can run its own
// code as "MuxCode", so the helper reports `open` and Settings says so. A packaged MuxCode ships with all three off (build/fuses.cjs,
// flipped before it is signed); main reads its own framework the same way (src/main/computer/fuses.ts), and the stock dev Electron is
// open.

import Foundation

public enum FuseSummary: String, Sendable {
  case open
  case closed
  case unknown
}

public let fuseSentinel = Array("dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX".utf8)
let fuseIndexes = [0, 2, 3]   // RunAsNode, NodeOptions, NodeCliInspect

public struct FuseWire: Equatable {
  public let version: UInt8
  public let states: [UInt8]
}

/// The fuse wire after the first sentinel in `bytes`, or nil when there is none (or it is cut off).
public func findFuseWire(_ bytes: UnsafeRawBufferPointer) -> FuseWire? {
  guard let base = bytes.baseAddress, bytes.count > fuseSentinel.count + 2 else { return nil }
  let found = fuseSentinel.withUnsafeBytes { needle in memmem(base, bytes.count, needle.baseAddress!, needle.count) }
  guard let found else { return nil }
  let offset = base.distance(to: UnsafeRawPointer(found)) + fuseSentinel.count
  guard offset + 2 <= bytes.count else { return nil }
  let version = bytes[offset]
  let length = Int(bytes[offset + 1])
  guard offset + 2 + length <= bytes.count else { return nil }
  return FuseWire(version: version, states: Array(bytes[(offset + 2)..<(offset + 2 + length)]))
}

public func summarize(_ wire: FuseWire?) -> FuseSummary {
  guard let wire, wire.version == 1, wire.states.count > fuseIndexes.max()! else { return .unknown }
  let states = fuseIndexes.map { wire.states[$0] }
  if states.contains(UInt8(ascii: "1")) { return .open }
  if states.allSatisfy({ $0 == UInt8(ascii: "0") || $0 == UInt8(ascii: "r") }) { return .closed }
  return .unknown
}

/// The fuse summary of the Electron app whose main executable is `mainExecutable` (…/Contents/MacOS/<name>): its framework binary is
/// …/Contents/Frameworks/Electron Framework.framework/Electron Framework. Memory-mapped, never read whole.
public func fuseSummary(mainExecutable: String) -> FuseSummary {
  let contents = URL(fileURLWithPath: mainExecutable).deletingLastPathComponent().deletingLastPathComponent()
  let framework = contents.appendingPathComponent("Frameworks/Electron Framework.framework/Electron Framework")
  guard let data = try? Data(contentsOf: framework, options: [.alwaysMapped]) else { return .unknown }
  return data.withUnsafeBytes { summarize(findFuseWire($0)) }
}
