// The displays, in CoreGraphics global points (docs/ARCHITECTURE.md §5.21). No grant is needed for any of it. A display's id is its
// CGDirectDisplayID, which is also Electron's display.id on macOS: main matches its overlays to the helper's displays by it.

import AppKit
import CoreGraphics
import HelperCore

enum Displays {
  /// The active displays' ids and frames, from CoreGraphics alone (any thread).
  static func frames() -> [DisplayFrame] {
    var count: UInt32 = 0
    guard CGGetActiveDisplayList(0, nil, &count) == .success, count > 0 else { return [] }
    var ids = [CGDirectDisplayID](repeating: 0, count: Int(count))
    guard CGGetActiveDisplayList(count, &ids, &count) == .success else { return [] }
    return ids.prefix(Int(count)).map { DisplayFrame(id: $0, frame: CGDisplayBounds($0)) }
  }

  /// The pixels per point of a display's current mode (any thread); 1 when it cannot be read.
  static func nativeScale(_ id: CGDirectDisplayID) -> Double {
    let bounds = CGDisplayBounds(id)
    guard let mode = CGDisplayCopyDisplayMode(id), bounds.width > 0 else { return 1 }
    let scale = Double(mode.pixelWidth) / Double(bounds.width)
    return scale.isFinite && scale > 0 ? scale : 1
  }

  /// `displays`: [{id, frame, visibleFrame, scale, main}]. The visible frame (without the menu bar and the Dock) is only known to
  /// AppKit, in its bottom-left coordinates, hence the main thread and the conversion.
  @MainActor
  static func list() -> [[String: Any]] {
    let primaryHeight = CGDisplayBounds(CGMainDisplayID()).height
    var screens: [CGDirectDisplayID: NSScreen] = [:]
    for screen in NSScreen.screens {
      if let number = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber {
        screens[number.uint32Value] = screen
      }
    }
    return frames().map { display in
      let screen = screens[display.id]
      let visible = screen.map { Geometry.cocoaToGlobal($0.visibleFrame, primaryHeight: primaryHeight) } ?? display.frame
      return [
        "id": Int(display.id),
        "frame": Geometry.json(display.frame),
        "visibleFrame": Geometry.json(visible),
        "scale": screen.map { Double($0.backingScaleFactor) } ?? nativeScale(display.id),
        "main": CGDisplayIsMain(display.id) != 0,
      ]
    }
  }
}
