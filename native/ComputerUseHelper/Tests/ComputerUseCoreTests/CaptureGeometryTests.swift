import XCTest
@testable import ComputerUseCore

final class CaptureGeometryTests: XCTestCase {
    func testFrameImageSizeLeavesSmallWindowsAtLogicalSize() {
        let size = Geometry.frameImageSize(logical: (width: 800, height: 600), maxWidth: 960)
        XCTAssertEqual(size.width, 800)
        XCTAssertEqual(size.height, 600)
    }

    func testFrameImageSizeCapsWidthAndPreservesAspectRatio() {
        let wide = Geometry.frameImageSize(logical: (width: 1440, height: 900), maxWidth: 960)
        XCTAssertEqual(wide.width, 960)
        XCTAssertEqual(wide.height, 600)

        let square = Geometry.frameImageSize(logical: (width: 1200, height: 1000), maxWidth: 960)
        XCTAssertEqual(square.width, 960)
        XCTAssertEqual(square.height, 800)
    }

    func testFrameImageSizeNeverReturnsZero() {
        let tiny = Geometry.frameImageSize(logical: (width: 0.2, height: 0.2), maxWidth: 960)
        XCTAssertGreaterThanOrEqual(tiny.width, 1)
        XCTAssertGreaterThanOrEqual(tiny.height, 1)
    }

    func testToolPngSizeUsesLongEdgeLimit() {
        let normal = Geometry.imageScaledSize(logical: (width: 760, height: 640), maxLongEdge: 1600)
        XCTAssertEqual(normal.width, 760)
        XCTAssertEqual(normal.height, 640)

        let huge = Geometry.imageScaledSize(logical: (width: 3000, height: 1000), maxLongEdge: 1600)
        XCTAssertEqual(huge.width, 1600)
        XCTAssertEqual(huge.height, 533)
    }
}
