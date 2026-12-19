// Lifts the subject (a game's character) out of part of a picture with macOS's own Vision
// framework, on this Mac, and writes it as a PNG with a transparent background.
// Usage: swift cutout.swift <in.png> <out.png> <x> <y> <w> <h>   (the part to look in, in pixels)
import AppKit
import CoreImage
import Vision

let a = CommandLine.arguments
guard a.count == 7, let x = Double(a[3]), let y = Double(a[4]), let w = Double(a[5]), let h = Double(a[6]) else {
  print("usage: swift cutout.swift in.png out.png x y w h"); exit(1)
}
guard let src = NSImage(contentsOfFile: a[1]), let cg = src.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
  print("can't read \(a[1])"); exit(1)
}
guard let part = cg.cropping(to: CGRect(x: x, y: y, width: w, height: h)) else { print("bad crop"); exit(1) }

let request = VNGenerateForegroundInstanceMaskRequest()
let handler = VNImageRequestHandler(cgImage: part)
try handler.perform([request])
guard let result = request.results?.first else { print("no subject found"); exit(1) }
let masked = try result.generateMaskedImage(ofInstances: result.allInstances, from: handler, croppedToInstancesExtent: false)

let ci = CIImage(cvPixelBuffer: masked)
let ctx = CIContext()
guard let outCg = ctx.createCGImage(ci, from: ci.extent) else { print("can't render"); exit(1) }
let rep = NSBitmapImageRep(cgImage: outCg)
try rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: a[2]))
print("\(Int(ci.extent.width))x\(Int(ci.extent.height)) -> \(a[2]), \(result.allInstances.count) subject(s)")
