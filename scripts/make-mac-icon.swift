// Regenerates build/icon.icns from build/icon.png.
//
// The source art is full-bleed: its rounded square touches all four edges of the 1024 canvas, and
// macOS lays the whole canvas into the Dock tile. The macOS grid instead keeps the shape at 824pt
// with a 185pt corner inside a transparent 1024pt canvas, so the art is refilled to a plain square,
// re-rounded on that grid and centred. The refill is why the corners are not simply clipped: the
// art's own corner is tighter than the grid's, and clipping alone would leave its contour visible.
//
// Usage: swift scripts/make-mac-icon.swift

import CoreGraphics
import Foundation
import ImageIO

let root = URL(fileURLWithPath: FileManager.default.currentDirectoryPath)
let sourceURL = root.appendingPathComponent("build/icon.png")
let icnsURL = root.appendingPathComponent("build/icon.icns")

let canvas = 1024
let shape = 824
let radius = 185

let space = CGColorSpace(name: CGColorSpace.sRGB)!

func load(_ url: URL) -> CGImage {
  guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
        let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
    fatalError("cannot read \(url.path)")
  }

  return image
}

func context(_ size: Int) -> CGContext {
  guard let context = CGContext(
    data: nil,
    width: size,
    height: size,
    bitsPerComponent: 8,
    bytesPerRow: 0,
    space: space,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
  ) else {
    fatalError("cannot create a \(size)pt context")
  }

  context.interpolationQuality = .high
  return context
}

/// Paints the transparent corners with the nearest opaque pixel of their own row, which is background
/// on every row of this art.
func squared(_ image: CGImage) -> CGImage {
  let width = image.width
  let height = image.height
  var data = [UInt8](repeating: 0, count: width * height * 4)
  guard let buffer = CGContext(
    data: &data,
    width: width,
    height: height,
    bitsPerComponent: 8,
    bytesPerRow: width * 4,
    space: space,
    bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
  ) else {
    fatalError("cannot buffer \(width)x\(height)")
  }

  buffer.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))

  for y in 0..<height {
    let row = y * width * 4
    var first = -1
    var last = -1

    for x in 0..<width where data[row + x * 4 + 3] == 255 {
      if first < 0 { first = x }
      last = x
    }

    guard first >= 0 else { continue }

    for x in 0..<first {
      for channel in 0..<4 {
        data[row + x * 4 + channel] = data[row + first * 4 + channel]
      }
    }

    for x in (last + 1)..<width {
      for channel in 0..<4 {
        data[row + x * 4 + channel] = data[row + last * 4 + channel]
      }
    }
  }

  guard let provider = CGDataProvider(data: Data(data) as CFData),
        let image = CGImage(
          width: width,
          height: height,
          bitsPerComponent: 8,
          bitsPerPixel: 32,
          bytesPerRow: width * 4,
          space: space,
          bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue),
          provider: provider,
          decode: nil,
          shouldInterpolate: true,
          intent: .defaultIntent
        ) else {
    fatalError("cannot rebuild the squared art")
  }

  return image
}

func render(_ image: CGImage, size: Int, clipRadius: CGFloat) -> CGImage {
  let output = context(size)
  let rect = CGRect(x: 0, y: 0, width: size, height: size)

  if clipRadius > 0 {
    output.addPath(CGPath(roundedRect: rect, cornerWidth: clipRadius, cornerHeight: clipRadius, transform: nil))
    output.clip()
  }

  output.draw(image, in: rect)
  return output.makeImage()!
}

func centred(_ image: CGImage, on size: Int) -> CGImage {
  let output = context(size)
  let margin = (size - image.width) / 2

  output.draw(
    image,
    in: CGRect(x: margin, y: margin, width: image.width, height: image.height)
  )
  return output.makeImage()!
}

func write(_ image: CGImage, to url: URL) {
  guard let destination = CGImageDestinationCreateWithURL(
    url as CFURL,
    "public.png" as CFString,
    1,
    nil
  ) else {
    fatalError("cannot write \(url.path)")
  }

  CGImageDestinationAddImage(destination, image, nil)
  guard CGImageDestinationFinalize(destination) else {
    fatalError("cannot finish \(url.path)")
  }
}

let art = render(squared(load(sourceURL)), size: shape, clipRadius: CGFloat(radius))
let master = centred(art, on: canvas)

let iconset = FileManager.default.temporaryDirectory.appendingPathComponent("pilot.iconset")
try? FileManager.default.removeItem(at: iconset)
try FileManager.default.createDirectory(at: iconset, withIntermediateDirectories: true)

// iconutil accepts only this set of names, and the @2x file is the only source of its pixel size
let entries: [(String, Int)] = [
  ("icon_16x16.png", 16),
  ("icon_16x16@2x.png", 32),
  ("icon_32x32.png", 32),
  ("icon_32x32@2x.png", 64),
  ("icon_128x128.png", 128),
  ("icon_128x128@2x.png", 256),
  ("icon_256x256.png", 256),
  ("icon_256x256@2x.png", 512),
  ("icon_512x512.png", 512),
  ("icon_512x512@2x.png", 1024),
]

for (name, size) in entries {
  write(render(master, size: size, clipRadius: 0), to: iconset.appendingPathComponent(name))
}

let convert = Process()
convert.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
convert.arguments = ["-c", "icns", iconset.path, "-o", icnsURL.path]
try convert.run()
convert.waitUntilExit()

guard convert.terminationStatus == 0 else {
  fatalError("iconutil failed")
}

try? FileManager.default.removeItem(at: iconset)
print("wrote \(icnsURL.path)")
