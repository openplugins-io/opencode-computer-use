import Foundation
import AppKit
import CoreGraphics

let app = NSWorkspace.shared.frontmostApplication
let cursor = CGEvent(source: nil)?.location ?? .zero
let payload: [String: Any] = [
    "frontmostBundleId": app?.bundleIdentifier ?? "",
    "cursor": ["x": Double(cursor.x), "y": Double(cursor.y)],
]
let data = try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
if let line = String(data: data, encoding: .utf8) {
    print(line)
}
