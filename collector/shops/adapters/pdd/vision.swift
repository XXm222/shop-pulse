import Foundation
import Vision
let data = FileHandle.standardInput.readDataToEndOfFile()
if CommandLine.arguments.contains("--shop") {
    let qr = VNDetectBarcodesRequest()
    qr.symbologies = [.qr]
    try VNImageRequestHandler(data:data,options:[:]).perform([qr])
    for q in qr.results ?? [] {
        if let raw=q.payloadStringValue, let url=URLComponents(string:raw),let host=url.host,
           ["yangkeduo.com","pinduoduo.com"].contains(where:{host == $0 || host.hasSuffix("."+$0)}),
           let id=url.queryItems?.first(where:{$0.name=="mall_id"})?.value, id.allSatisfy({$0.isNumber}) {
            print(id)
        }
    }
    exit(0)
}
let req = VNRecognizeTextRequest()
req.recognitionLevel = .accurate
req.usesCPUOnly = true
req.usesLanguageCorrection = false
req.recognitionLanguages = ["en-US"]
try VNImageRequestHandler(data:data,options:[:]).perform([req])
let words:[[String:Any]] = (req.results ?? []).compactMap { o in
    guard let c = o.topCandidates(1).first else { return nil }
    return ["x":o.boundingBox.midX,"y":1-o.boundingBox.midY,"text":c.string,"confidence":c.confidence]
}
FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject:words))
