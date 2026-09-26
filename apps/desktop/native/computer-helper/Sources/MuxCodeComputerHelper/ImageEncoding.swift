// A CGImage to PNG or JPEG bytes, with ImageIO (docs/ARCHITECTURE.md §5.21). Encoding only: nothing here captures anything.

import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

enum ImageEncoding {
  static func png(_ image: CGImage) -> Data? {
    encode(image, type: .png, properties: [:])
  }

  /// `quality` 1...100.
  static func jpeg(_ image: CGImage, quality: Int) -> Data? {
    encode(image, type: .jpeg, properties: [kCGImageDestinationLossyCompressionQuality: Double(min(max(quality, 1), 100)) / 100])
  }

  private static func encode(_ image: CGImage, type: UTType, properties: [CFString: Any]) -> Data? {
    let data = NSMutableData()
    guard let destination = CGImageDestinationCreateWithData(data as CFMutableData, type.identifier as CFString, 1, nil) else { return nil }
    CGImageDestinationAddImage(destination, image, properties as CFDictionary)
    guard CGImageDestinationFinalize(destination) else { return nil }
    return data as Data
  }
}
