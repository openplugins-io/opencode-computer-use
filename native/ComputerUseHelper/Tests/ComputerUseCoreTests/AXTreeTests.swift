import XCTest
@testable import ComputerUseCore

final class AXTreeTests: XCTestCase {
    private let window = Rect2D(x: 0, y: 0, width: 800, height: 600)

    private func sampleRoot() -> AXNodeSnapshot {
        AXNodeSnapshot(
            role: "AXWindow",
            title: "Demo",
            frame: window,
            children: [
                AXNodeSnapshot(
                    role: "AXGroup",
                    children: [
                        AXNodeSnapshot(
                            role: "AXButton",
                            title: "Save",
                            actions: ["AXPress"],
                            frame: Rect2D(x: 10, y: 10, width: 80, height: 30)
                        ),
                        AXNodeSnapshot(
                            role: "AXTextField",
                            title: "Email",
                            value: "a@b.com",
                            focused: true,
                            actions: ["AXValue", "AXPress"],
                            frame: Rect2D(x: 10, y: 50, width: 200, height: 24)
                        ),
                    ]
                ),
                AXNodeSnapshot(
                    role: "AXTextField",
                    subrole: "AXSecureTextField",
                    title: "Password",
                    value: "hunter2-secret",
                    frame: Rect2D(x: 10, y: 84, width: 200, height: 24)
                ),
                AXNodeSnapshot(
                    role: "AXRow",
                    title: "Hidden row",
                    frame: Rect2D(x: 10, y: 700, width: 200, height: 24)
                ),
            ]
        )
    }

    func testCompactTreeFormattingAndRefs() {
        let tree = reduceAXTree(root: sampleRoot(), windowBounds: window, limits: .compact)
        XCTAssertFalse(tree.truncated)
        XCTAssertEqual(tree.omitted, 0)

        let lines = tree.text.split(separator: "\n").map(String.init)
        XCTAssertEqual(lines[0], "e1  button  \"Save\"  [enabled, AXPress]")
        XCTAssertEqual(lines[1], "e2  textfield  \"Email\"  value=\"a@b.com\"  [enabled, focused, AXValue, AXPress]")
        XCTAssertEqual(lines[2], "e3  securetextfield  \"Password\"  value=\"••••\"  [enabled]")
        XCTAssertTrue(lines[3].hasPrefix("e4  row  \"Hidden row\""))
        XCTAssertTrue(lines[3].contains("offscreen"))
        XCTAssertFalse(tree.text.contains("hunter2-secret"))
        XCTAssertFalse(tree.elements.contains { $0.value == "hunter2-secret" })
        XCTAssertEqual(tree.elements.first { $0.ref == "e3" }?.value, "••••")
        XCTAssertEqual(tree.elements.first { $0.ref == "e4" }?.offscreen, true)
        XCTAssertEqual(tree.elements.first { $0.ref == "e1" }?.depth, 0)
    }

    func testUnlabeledGroupIsFlattenedWhileLabeledGroupIsPreserved() {
        let root = AXNodeSnapshot(
            role: "AXWindow",
            children: [
                AXNodeSnapshot(
                    role: "AXGroup",
                    children: [
                        AXNodeSnapshot(role: "AXButton", title: "Save", actions: ["AXPress"]),
                    ]
                ),
                AXNodeSnapshot(
                    role: "AXGroup",
                    title: "Options",
                    children: [
                        AXNodeSnapshot(role: "AXButton", title: "More", actions: ["AXPress"]),
                    ]
                ),
            ]
        )
        let tree = reduceAXTree(root: root, windowBounds: window, limits: .compact)
        let lines = tree.text.split(separator: "\n").map(String.init)
        XCTAssertEqual(lines.count, 3)
        XCTAssertEqual(lines[0], "e1  button  \"Save\"  [enabled, AXPress]")
        XCTAssertEqual(lines[1], "e2  group  \"Options\"  [enabled]")
        XCTAssertEqual(lines[2], "  e3  button  \"More\"  [enabled, AXPress]")
        XCTAssertTrue(lines[2].hasPrefix("  "))
    }

    func testEmptyUnlabeledGroupIsOmitted() {
        let root = AXNodeSnapshot(
            role: "AXWindow",
            children: [
                AXNodeSnapshot(role: "AXGroup", children: [
                    AXNodeSnapshot(role: "AXGroup", children: []),
                ]),
                AXNodeSnapshot(role: "AXButton", title: "OK", actions: ["AXPress"]),
            ]
        )
        let tree = reduceAXTree(root: root, windowBounds: window, limits: .compact)
        XCTAssertEqual(tree.text, "e1  button  \"OK\"  [enabled, AXPress]")
    }

    func testDisabledAndSelectedFlags() {
        let root = AXNodeSnapshot(
            role: "AXWindow",
            children: [
                AXNodeSnapshot(
                    role: "AXCheckBox",
                    title: "Enabled?",
                    enabled: false,
                    selected: true,
                    actions: ["AXPress"]
                ),
            ]
        )
        let tree = reduceAXTree(root: root, windowBounds: window, limits: .compact)
        XCTAssertEqual(tree.text, "e1  checkbox  \"Enabled?\"  [disabled, selected, AXPress]")
    }

    func testNodeLimitTruncatesAndReportsOmitted() {
        let root = AXNodeSnapshot(
            role: "AXWindow",
            children: (1...5).map { AXNodeSnapshot(role: "AXButton", title: "Button \($0)", actions: ["AXPress"]) }
        )
        let tree = reduceAXTree(
            root: root,
            windowBounds: window,
            limits: TreeLimits(maxNodes: 2, maxChars: 10_000)
        )
        XCTAssertTrue(tree.truncated)
        XCTAssertEqual(tree.elements.count, 2)
        XCTAssertEqual(tree.omitted, 3)
        XCTAssertTrue(tree.text.hasSuffix("… 3 more element(s) omitted"))
        XCTAssertTrue(tree.text.contains("Button 2"))
        XCTAssertFalse(tree.text.contains("Button 3"))
    }

    func testCharacterLimitDoesNotSplitGraphemesAndCountsCharactersNotBytes() {
        let first = "保存 😀"
        let root = AXNodeSnapshot(
            role: "AXWindow",
            children: [
                AXNodeSnapshot(role: "AXButton", title: first, actions: ["AXPress"]),
                AXNodeSnapshot(role: "AXButton", title: "第二个按钮", actions: ["AXPress"]),
            ]
        )
        let firstLine = "e1  button  \"\(first)\"  [enabled, AXPress]"
        let limit = TreeLimits(maxNodes: 10, maxChars: firstLine.count)
        let tree = reduceAXTree(root: root, windowBounds: window, limits: limit)
        XCTAssertTrue(tree.truncated)
        XCTAssertEqual(tree.elements.count, 1)
        XCTAssertEqual(tree.omitted, 1)
        XCTAssertTrue(tree.text.contains(firstLine))
        XCTAssertTrue(tree.text.hasSuffix("… 1 more element(s) omitted"))
        XCTAssertEqual(tree.elements[0].label, first)
    }

    func testDefaultTreeLimitsMatchContract() {
        XCTAssertEqual(TreeLimits.compact.maxNodes, 400)
        XCTAssertEqual(TreeLimits.compact.maxChars, 24_000)
        XCTAssertEqual(TreeLimits.full.maxNodes, 1000)
        XCTAssertEqual(TreeLimits.full.maxChars, 72_000)
    }

    func testValueAndLabelWhitespaceIsBounded() {
        let longValue = String(repeating: "x", count: 300)
        let root = AXNodeSnapshot(
            role: "AXWindow",
            children: [
                AXNodeSnapshot(role: "AXStaticText", value: "line1\nline2"),
                AXNodeSnapshot(role: "AXTextField", value: longValue),
            ]
        )
        let tree = reduceAXTree(root: root, windowBounds: window, limits: .compact)
        XCTAssertTrue(tree.text.contains("value=\"line1 line2\""))
        let line = tree.text.split(separator: "\n").map(String.init)[1]
        XCTAssertLessThan(line.count, 180)
        XCTAssertTrue(line.contains("…"))
    }

    func testRootWindowIsNotEmitted() {
        let root = AXNodeSnapshot(role: "AXWindow", title: "Window", children: [
            AXNodeSnapshot(role: "AXButton", title: "Save", actions: ["AXPress"]),
        ])
        let tree = reduceAXTree(root: root, windowBounds: window, limits: .compact)
        XCTAssertEqual(tree.text, "e1  button  \"Save\"  [enabled, AXPress]")
        XCTAssertEqual(tree.elements.count, 1)
    }

    func testSourceIdsPropagateToReducedElements() {
        let root = AXNodeSnapshot(role: "AXWindow", children: [
            AXNodeSnapshot(role: "AXGroup", children: [
                AXNodeSnapshot(role: "AXButton", title: "A", sourceId: 3),
            ]),
            AXNodeSnapshot(role: "AXButton", title: "B", sourceId: 5),
        ])
        let tree = reduceAXTree(root: root, windowBounds: window, limits: .compact)
        XCTAssertEqual(tree.elements.map(\.sourceId), [3, 5])
    }
}
