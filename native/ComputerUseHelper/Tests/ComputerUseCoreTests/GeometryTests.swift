import XCTest
@testable import ComputerUseCore

final class GeometryTests: XCTestCase {
    func testGlobalAndWindowLocalRoundTrip() {
        let origin = Point2D(x: 100, y: 200)
        let local = Point2D(x: 10, y: 20)
        let global = Geometry.toGlobal(windowOrigin: origin, local: local)
        XCTAssertEqual(global, Point2D(x: 110, y: 220))
        XCTAssertEqual(Geometry.toLocal(windowOrigin: origin, global: global), local)
    }

    func testNegativeLocalCoordinatesMapCorrectly() {
        let origin = Point2D(x: 100, y: 200)
        XCTAssertEqual(
            Geometry.toGlobal(windowOrigin: origin, local: Point2D(x: -5, y: -10)),
            Point2D(x: 95, y: 190)
        )
    }

    func testImageScaledSizeLeavesSmallWindowsUnchanged() {
        let size = Geometry.imageScaledSize(logical: (width: 800, height: 600), maxLongEdge: 1600)
        XCTAssertEqual(size.width, 800)
        XCTAssertEqual(size.height, 600)
    }

    func testImageScaledSizeScalesLongEdgeAndKeepsAspectRatio() {
        let size = Geometry.imageScaledSize(logical: (width: 2000, height: 1000), maxLongEdge: 1600)
        XCTAssertEqual(size.width, 1600)
        XCTAssertEqual(size.height, 800)

        let portrait = Geometry.imageScaledSize(logical: (width: 1000, height: 2500), maxLongEdge: 1600)
        XCTAssertEqual(portrait.width, 640)
        XCTAssertEqual(portrait.height, 1600)
    }

    func testImageScaledSizeNeverReturnsZero() {
        let tiny = Geometry.imageScaledSize(logical: (width: 10, height: 2000), maxLongEdge: 1600)
        XCTAssertEqual(tiny.height, 1600)
        XCTAssertGreaterThanOrEqual(tiny.width, 1)
    }

    func testMapImagePointToLogicalForScaledScreenshot() {
        let point = Geometry.mapImagePointToLogical(
            imagePoint: Point2D(x: 800, y: 400),
            imageSize: (width: 1600, height: 800),
            logicalSize: (width: 2000, height: 1000)
        )
        XCTAssertEqual(point.x, 1000, accuracy: 0.0001)
        XCTAssertEqual(point.y, 500, accuracy: 0.0001)
    }

    func testWindowMovedUsesTolerance() {
        let initial = Rect2D(x: 100, y: 100, width: 500, height: 400)
        let within = Rect2D(x: 102, y: 98, width: 500, height: 400)
        let moved = Rect2D(x: 102.5, y: 100, width: 500, height: 400)
        let resized = Rect2D(x: 100, y: 100, width: 510, height: 400)
        XCTAssertFalse(Geometry.windowMoved(initial: initial, current: within, tolerance: 2))
        XCTAssertTrue(Geometry.windowMoved(initial: initial, current: moved, tolerance: 2))
        XCTAssertTrue(Geometry.windowMoved(initial: initial, current: resized, tolerance: 2))
    }

    func testOverlayFrameMatchesWindowBounds() {
        let window = Rect2D(x: 50, y: 80, width: 600, height: 500)
        XCTAssertEqual(Geometry.overlayFrame(window: window), window)
        XCTAssertEqual(
            Geometry.overlayFrame(window: window, overlaySize: (width: 600, height: 500)),
            window
        )
        XCTAssertEqual(
            Geometry.overlayFrame(window: window, overlaySize: (width: 200, height: 100)),
            window
        )
        XCTAssertEqual(
            Geometry.overlayFrame(window: window, overlaySize: (width: 700, height: 520)),
            Rect2D(x: 50, y: 80, width: 700, height: 520)
        )
    }

    func testRectIntersection() {
        let bounds = Rect2D(x: 0, y: 0, width: 800, height: 600)
        XCTAssertTrue(Rect2D(x: 10, y: 10, width: 20, height: 20).intersects(bounds))
        XCTAssertFalse(Rect2D(x: 10, y: 700, width: 20, height: 20).intersects(bounds))
        XCTAssertFalse(Rect2D(x: 800, y: 0, width: 20, height: 20).intersects(bounds))
    }
}
