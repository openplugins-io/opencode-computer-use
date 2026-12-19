import XCTest
@testable import ComputerUseCore

final class PreflightMatchingTests: XCTestCase {
    private let frame = Rect2D(x: 20, y: 30, width: 80, height: 28)

    private func target(
        ref: String? = "e1",
        role: String? = "AXButton",
        label: String? = "Increment",
        title: String? = "Increment",
        description: String? = nil,
        identifier: String? = "fixture-increment",
        valueSummary: String? = nil,
        secure: Bool = false,
        enabled: Bool? = true,
        frame: Rect2D? = nil
    ) -> PreflightTarget {
        PreflightTarget(
            ref: ref,
            role: role,
            label: label,
            title: title,
            description: description,
            identifier: identifier,
            valueSummary: valueSummary,
            secure: secure,
            enabled: enabled,
            frame: frame
        )
    }

    func testDescriptorsMatchWithinFrameTolerance() {
        let base = target(frame: frame)
        let nudged = target(frame: Rect2D(x: 22, y: 30, width: 78, height: 28))
        XCTAssertTrue(descriptorsMatch(a: base, b: nudged))
        let moved = target(frame: Rect2D(x: 23, y: 30, width: 80, height: 28))
        XCTAssertFalse(descriptorsMatch(a: base, b: moved))
    }

    func testDescriptorChangesDoNotMatch() {
        let base = target(frame: frame)
        XCTAssertFalse(descriptorsMatch(a: base, b: target(label: "Delete", frame: frame)))
        XCTAssertFalse(descriptorsMatch(a: base, b: target(role: "AXTextField", label: "Delete", frame: frame)))
        XCTAssertFalse(descriptorsMatch(a: base, b: target(secure: true, frame: frame)))
        XCTAssertFalse(descriptorsMatch(a: base, b: target(enabled: false, frame: frame)))
        XCTAssertFalse(descriptorsMatch(a: base, b: target(identifier: "fixture-delete", frame: frame)))
        XCTAssertFalse(descriptorsMatch(a: base, b: target(valueSummary: "x", frame: frame)))
        XCTAssertFalse(descriptorsMatch(a: base, b: target(frame: nil)))
        XCTAssertTrue(descriptorsMatch(a: target(frame: nil), b: target(frame: nil)))
    }

    func testActionFingerprintIsCanonicalAndSensitiveToEveryField() {
        let action = UIAction(type: "type", ref: "e2", text: "hello 🌍", clear: true)
        let same = UIAction(
            type: "type",
            ref: "e2",
            text: "hello 🌍",
            clear: true
        )
        let fingerprint = actionFingerprint(action)
        XCTAssertEqual(fingerprint, actionFingerprint(same))
        XCTAssertEqual(fingerprint.count, 64)
        XCTAssertTrue(fingerprint.allSatisfy { $0.isHexDigit })

        // Round-trip through JSON with different key order encodes identically.
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        let data = try! encoder.encode(action)
        let decoded = try! JSONDecoder().decode(UIAction.self, from: data)
        XCTAssertEqual(fingerprint, actionFingerprint(decoded))

        let variants: [UIAction] = [
            UIAction(type: "click", ref: "e2", text: "hello 🌍", clear: true),
            UIAction(type: "type", ref: "e3", text: "hello 🌍", clear: true),
            UIAction(type: "type", ref: "e2", text: "hello", clear: true),
            UIAction(type: "type", ref: "e2", text: "hello 🌍", clear: false),
            UIAction(type: "type", ref: "e2", count: 2, text: "hello 🌍", clear: true),
        ]
        for variant in variants {
            XCTAssertNotEqual(actionFingerprint(variant), fingerprint)
        }

        let drag = UIAction(
            type: "drag",
            from: ActionPoint(ref: "e1"),
            to: ActionPoint(x: 40, y: 50)
        )
        let dragMoved = UIAction(
            type: "drag",
            from: ActionPoint(ref: "e1"),
            to: ActionPoint(x: 41, y: 50)
        )
        XCTAssertNotEqual(actionFingerprint(drag), actionFingerprint(dragMoved))
    }

    func testPointInsideWindowBoundaries() {
        let window = Rect2D(x: 100, y: 200, width: 300, height: 150)
        XCTAssertTrue(pointInsideWindow(global: Point2D(x: 250, y: 275), window: window))
        XCTAssertTrue(pointInsideWindow(global: Point2D(x: 100, y: 200), window: window))
        XCTAssertTrue(pointInsideWindow(global: Point2D(x: 400, y: 350), window: window))
        XCTAssertFalse(pointInsideWindow(global: Point2D(x: 99.5, y: 250), window: window))
        XCTAssertFalse(pointInsideWindow(global: Point2D(x: 250, y: 199.5), window: window))
        XCTAssertFalse(pointInsideWindow(global: Point2D(x: 401, y: 250), window: window))
        XCTAssertFalse(pointInsideWindow(global: Point2D(x: 250, y: 351), window: window))
    }
}
