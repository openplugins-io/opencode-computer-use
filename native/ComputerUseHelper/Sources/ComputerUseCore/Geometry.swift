import Foundation
import CoreGraphics

public struct Point2D: Codable, Equatable, Sendable {
    public var x: Double
    public var y: Double

    public init(x: Double, y: Double) {
        self.x = x
        self.y = y
    }

    public var cgPoint: CGPoint { CGPoint(x: x, y: y) }

    public init(cgPoint: CGPoint) {
        self.x = Double(cgPoint.x)
        self.y = Double(cgPoint.y)
    }
}

public struct Rect2D: Codable, Equatable, Sendable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = x
        self.y = y
        self.width = width
        self.height = height
    }

    public var minX: Double { x }
    public var minY: Double { y }
    public var maxX: Double { x + width }
    public var maxY: Double { y + height }

    public var cgRect: CGRect { CGRect(x: x, y: y, width: width, height: height) }

    public init(cgRect: CGRect) {
        self.x = Double(cgRect.origin.x)
        self.y = Double(cgRect.origin.y)
        self.width = Double(cgRect.size.width)
        self.height = Double(cgRect.size.height)
    }

    public func intersects(_ other: Rect2D) -> Bool {
        let overlapX = min(maxX, other.maxX) - max(minX, other.minX)
        let overlapY = min(maxY, other.maxY) - max(minY, other.minY)
        return overlapX > 0 && overlapY > 0
    }
}

public enum Geometry {
    public static func toGlobal(windowOrigin: Point2D, local: Point2D) -> Point2D {
        Point2D(x: windowOrigin.x + local.x, y: windowOrigin.y + local.y)
    }

    public static func toLocal(windowOrigin: Point2D, global: Point2D) -> Point2D {
        Point2D(x: global.x - windowOrigin.x, y: global.y - windowOrigin.y)
    }

    public static func imageScaledSize(
        logical: (width: Double, height: Double),
        maxLongEdge: Double
    ) -> (width: Int, height: Int) {
        guard logical.width > 0, logical.height > 0 else { return (1, 1) }
        let longEdge = max(logical.width, logical.height)
        if longEdge <= maxLongEdge {
            return (max(1, Int(logical.width.rounded())), max(1, Int(logical.height.rounded())))
        }
        let scale = maxLongEdge / longEdge
        return (
            max(1, Int((logical.width * scale).rounded())),
            max(1, Int((logical.height * scale).rounded()))
        )
    }

    public static func frameImageSize(
        logical: (width: Double, height: Double),
        maxWidth: Double
    ) -> (width: Int, height: Int) {
        guard logical.width > 0, logical.height > 0, maxWidth > 0 else { return (1, 1) }
        let targetWidth = min(maxWidth, logical.width)
        let scale = targetWidth / logical.width
        return (
            max(1, Int(targetWidth.rounded())),
            max(1, Int((logical.height * scale).rounded()))
        )
    }

    public static func mapImagePointToLogical(
        imagePoint: Point2D,
        imageSize: (width: Double, height: Double),
        logicalSize: (width: Double, height: Double)
    ) -> Point2D {
        guard imageSize.width > 0, imageSize.height > 0 else { return Point2D(x: 0, y: 0) }
        return Point2D(
            x: imagePoint.x / imageSize.width * logicalSize.width,
            y: imagePoint.y / imageSize.height * logicalSize.height
        )
    }

    public static func windowMoved(initial: Rect2D, current: Rect2D, tolerance: Double = 2.0) -> Bool {
        return abs(initial.x - current.x) > tolerance
            || abs(initial.y - current.y) > tolerance
            || abs(initial.width - current.width) > tolerance
            || abs(initial.height - current.height) > tolerance
    }

    public static func overlayFrame(
        window: Rect2D,
        overlaySize: (width: Double, height: Double)? = nil
    ) -> Rect2D {
        guard let overlaySize else { return window }
        return Rect2D(
            x: window.x,
            y: window.y,
            width: max(window.width, overlaySize.width),
            height: max(window.height, overlaySize.height)
        )
    }
}
