import Foundation
import CryptoKit

/// Compares two preflight target descriptors with a frame tolerance (logical points).
public func descriptorsMatch(
    a: PreflightTarget,
    b: PreflightTarget,
    frameTolerance: Double = 2.0
) -> Bool {
    if (a.ref ?? "") != (b.ref ?? "") { return false }
    if a.role != b.role { return false }
    if (a.label ?? "") != (b.label ?? "") { return false }
    if (a.title ?? "") != (b.title ?? "") { return false }
    if (a.description ?? "") != (b.description ?? "") { return false }
    if (a.identifier ?? "") != (b.identifier ?? "") { return false }
    if (a.valueSummary ?? "") != (b.valueSummary ?? "") { return false }
    if a.secure != b.secure { return false }
    if a.enabled != b.enabled { return false }
    return framesMatch(a.frame, b.frame, tolerance: max(0, frameTolerance))
}

private func framesMatch(_ a: Rect2D?, _ b: Rect2D?, tolerance: Double) -> Bool {
    switch (a, b) {
    case (nil, nil):
        return true
    case let (left?, right?):
        return abs(left.x - right.x) <= tolerance
            && abs(left.y - right.y) <= tolerance
            && abs(left.width - right.width) <= tolerance
            && abs(left.height - right.height) <= tolerance
    default:
        return false
    }
}

/// Canonical fingerprint for a UI action: sorted JSON keys, stable numeric encoding, SHA-256 hex.
public func actionFingerprint(_ action: UIAction) -> String {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
    let data = (try? encoder.encode(action)) ?? Data()
    return sha256Hex(data)
}

public func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

/// Closed-rectangle containment test for a global logical point against window bounds.
public func pointInsideWindow(global: Point2D, window: Rect2D) -> Bool {
    global.x >= window.x
        && global.x <= window.x + window.width
        && global.y >= window.y
        && global.y <= window.y + window.height
}
