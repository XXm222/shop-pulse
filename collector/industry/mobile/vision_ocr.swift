import Foundation
import Vision
import AppKit

let args = CommandLine.arguments
guard args.count >= 2 else {
    fputs("Usage: vision_ocr <image_path> [min_y] [max_y]\n", stderr)
    exit(2)
}

let imgPath = args[1]
let minY = args.count >= 3 ? (Int(args[2]) ?? 0) : 0
let maxY = args.count >= 4 ? (Int(args[3]) ?? 100000) : 100000

guard let img = NSImage(contentsOfFile: imgPath),
      let cg = img.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    fputs("Failed to load image\n", stderr)
    exit(1)
}

let req = VNRecognizeTextRequest()
req.recognitionLanguages = ["zh-Hans", "en-US"]
req.recognitionLevel = .accurate
req.usesLanguageCorrection = false

let handler = VNImageRequestHandler(cgImage: cg, options: [:])
do {
    try handler.perform([req])
} catch {
    fputs("OCR failed: \(error)\n", stderr)
    exit(1)
}

let w = Double(cg.width)
let h = Double(cg.height)
var items: [[String: Any]] = []

for obs in (req.results ?? []) {
    guard let top = obs.topCandidates(1).first else { continue }
    let bb = obs.boundingBox
    let x1 = Int(bb.minX * w)
    let y1 = Int((1.0 - bb.maxY) * h)
    let x2 = Int(bb.maxX * w)
    let y2 = Int((1.0 - bb.minY) * h)
    if y2 < minY || y1 > maxY { continue }
    items.append([
        "text": top.string,
        "confidence": Double(top.confidence),
        "bounds": [x1, y1, x2, y2],
    ])
}

let data = try JSONSerialization.data(withJSONObject: items, options: [])
if let jsonStr = String(data: data, encoding: .utf8) {
    print(jsonStr)
}
