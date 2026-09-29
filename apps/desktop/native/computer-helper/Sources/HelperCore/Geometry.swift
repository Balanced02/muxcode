// Rectangles, displays and picture sizes (docs/ARCHITECTURE.md §5.21). Everything is in CoreGraphics GLOBAL points: the origin is the
// top-left of the main display and y grows down, as in CGWindowList and CGDisplayBounds. AppKit's NSScreen frames are the odd ones out
// (origin bottom-left of the primary display, y up) and are converted here once. A display id is a CGDirectDisplayID.

import CoreGraphics
import Foundation

public struct DisplayFrame: Equatable, Sendable {
  public let id: UInt32
  public let frame: CGRect

  public init(id: UInt32, frame: CGRect) {
    self.id = id
    self.frame = frame
  }
}

/// The pixel size of a picture, and its scale in pixels per point.
public struct Fit: Equatable, Sendable {
  public let width: Int
  public let height: Int
  public let scale: Double
}

public enum Crop: String, Sendable {
  case apps
  case display
}

/// What to capture: `rect` in global points (the image's top-left is `rect.origin`), `sourceRect` in the display's own points, and
/// the picture's pixel size.
public struct CapturePlan: Equatable, Sendable {
  public let rect: CGRect
  public let sourceRect: CGRect
  public let fit: Fit
}

public enum Geometry {
  /// The padding around the apps' windows in an `apps` crop: enough to show a window's edge and shadow.
  public static let appsPadding: CGFloat = 8

  public static func union(_ rects: [CGRect]) -> CGRect? {
    let real = rects.filter { !$0.isNull && !$0.isEmpty }
    guard var out = real.first else { return nil }
    for r in real.dropFirst() { out = out.union(r) }
    return out
  }

  /// nil when the two do not overlap (touching edges do not count).
  public static func intersection(_ a: CGRect, _ b: CGRect) -> CGRect? {
    let r = a.intersection(b)
    return r.isNull || r.isEmpty ? nil : r
  }

  public static func pad(_ r: CGRect, by amount: CGFloat = appsPadding) -> CGRect {
    r.insetBy(dx: -amount, dy: -amount)
  }

  public static func clamp(_ r: CGRect, to display: CGRect) -> CGRect? {
    intersection(r, display)
  }

  /// The side of the square patch a Claude model sees an image in: one visual token each (the API's vision docs).
  public static let visualPatchPx = 28

  /// What a `width` × `height` picture costs a model: ⌈w / 28⌉ · ⌈h / 28⌉ visual tokens. Over the model's budget, the API shrinks it
  /// before the model sees it — and the model's coordinates are then in the shrunk picture's pixels, not the ones main maps back.
  public static func visualTokens(width: Int, height: Int) -> Int {
    let p = visualPatchPx
    return ((max(width, 0) + p - 1) / p) * ((max(height, 0) + p - 1) / p)
  }

  /// The pixel size for `sizePt` points: the longer edge fits in `maxEdge` pixels, the picture costs at most `maxTokens` visual tokens
  /// when that is given (a squarer picture than the edge alone allows: the review's finding 6), and it is never sharper than the
  /// display itself (a scale above its native pixels per point would only invent pixels). Both edges are at least 1 pixel. Within the
  /// token budget the size is the largest one that keeps the aspect, as the API's own resize finds it, so the API never resizes it.
  public static func fit(sizePt: CGSize, displayScale: Double, maxEdge: Int, maxTokens: Int? = nil) -> Fit {
    let w = max(Double(sizePt.width), 1), h = max(Double(sizePt.height), 1)
    let native = displayScale.isFinite && displayScale > 0 ? displayScale : 1
    let edge = Double(max(maxEdge, 1))
    let scale = min(native, edge / max(w, h))
    let pw = min(max(Int((w * scale).rounded()), 1), Int(edge))
    let ph = min(max(Int((h * scale).rounded()), 1), Int(edge))
    guard let budget = maxTokens, budget >= 1, visualTokens(width: pw, height: ph) > budget else {
      return Fit(width: pw, height: ph, scale: scale)
    }
    // The largest long edge, in pixels, whose picture keeps the aspect and fits the budget (1 pixel always does).
    let long = max(w, h), short = min(w, h)
    func size(_ l: Int) -> (Int, Int) {
      let s = max(Int((Double(l) * short / long).rounded()), 1)
      return w >= h ? (l, s) : (s, l)
    }
    var lo = 1, hi = max(pw, ph)
    while lo + 1 < hi {
      let mid = (lo + hi) / 2
      let (a, b) = size(mid)
      if visualTokens(width: a, height: b) <= budget { lo = mid } else { hi = mid }
    }
    let (fw, fh) = size(lo)
    return Fit(width: fw, height: fh, scale: Double(lo) / long)
  }

  /// The display that holds the largest part of `rect`; the first one on a tie; nil when it is on none.
  public static func displayHolding(_ rect: CGRect, displays: [DisplayFrame]) -> UInt32? {
    var best: (id: UInt32, area: CGFloat)?
    for d in displays {
      guard let i = intersection(rect, d.frame) else { continue }
      let area = i.width * i.height
      if best == nil || area > best!.area { best = (d.id, area) }
    }
    return best?.id
  }

  /// An AppKit (Cocoa) global rect to CoreGraphics global points. `primaryHeight` is the height of the display whose Cocoa origin is
  /// (0, 0) — the main display, CGMainDisplayID.
  public static func cocoaToGlobal(_ r: CGRect, primaryHeight: CGFloat) -> CGRect {
    CGRect(x: r.origin.x, y: primaryHeight - (r.origin.y + r.height), width: r.width, height: r.height)
  }

  /// The window layers that are an app's own content: normal windows up to utility panels (0..<20, below the Dock) and pop-up menus
  /// (101). Not the Dock, the menu bar, status items or overlays.
  public static func isAppContentLayer(_ layer: Int) -> Bool {
    (0..<20).contains(layer) || layer == 101
  }

  /// What a screenshot captures. `apps`: the union of the apps' windows on the display, padded and clamped to it, on whole points;
  /// nil when none of them is on the display. `display`: the whole display.
  public static func planCapture(display: CGRect, windows: [CGRect], crop: Crop, maxEdge: Int, maxTokens: Int? = nil,
                                 pointPixelScale: Double) -> CapturePlan? {
    let rect: CGRect
    switch crop {
    case .display:
      rect = display
    case .apps:
      guard let apps = union(windows.compactMap { intersection($0, display) }),
            let clamped = clamp(pad(apps).integral, to: display) else { return nil }
      rect = clamped
    }
    let source = CGRect(x: rect.origin.x - display.origin.x, y: rect.origin.y - display.origin.y, width: rect.width, height: rect.height)
    return CapturePlan(rect: rect, sourceRect: source,
                       fit: fit(sizePt: rect.size, displayScale: pointPixelScale, maxEdge: maxEdge, maxTokens: maxTokens))
  }

  /// `items` front to back, in the order `frontToBack` (CGWindowList's own window numbers, which it lists front to back) lists their
  /// windows. A screenshot's windows come from ScreenCaptureKit, whose order Apple does not document, and main reads the first of them
  /// holding a point as what Claude saw there (a window raised over it since is refused): the order must be the screen's. An item whose
  /// window the list doesn't have goes last, in the order it came (it is not on screen now, so the picture is already stale for main).
  public static func frontToBack<T>(_ items: [T], id: (T) -> UInt32, order frontToBack: [UInt32]) -> [T] {
    var rank: [UInt32: Int] = [:]
    for (i, number) in frontToBack.enumerated() where rank[number] == nil { rank[number] = i }
    return items.enumerated().sorted { a, b in
      let ra = rank[id(a.element)] ?? Int.max, rb = rank[id(b.element)] ?? Int.max
      return ra != rb ? ra < rb : a.offset < b.offset
    }.map(\.element)
  }

  /// {x, y, w, h}, the wire's Rect.
  public static func json(_ r: CGRect) -> [String: Any] {
    ["x": Double(r.origin.x), "y": Double(r.origin.y), "w": Double(r.width), "h": Double(r.height)]
  }
}
