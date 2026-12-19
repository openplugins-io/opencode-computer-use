import Foundation
import AppKit
import CoreGraphics
import ComputerUseCore

enum EventDelivery: Sendable {
    case pid(Int32)
    case globalHID
}

enum Foreground {
    /// Brings the target app to the front and waits until the window server has also reordered
    /// its window, then confirms stability briefly before returning.
    static func activate(pid: Int32) throws {
        guard let app = NSRunningApplication(processIdentifier: pid) else {
            throw RPCError(code: "target_changed", message: "The target app is no longer running")
        }
        let requested = app.activate(options: [.activateAllWindows])
        if !requested {
            let axApp = AXReader.appElement(pid: pid)
            _ = AXReader.setAttributeValue(axApp, kAXFrontmostAttribute, kCFBooleanTrue as CFTypeRef)
        }
        let deadline = Date().addingTimeInterval(2.0)
        var stableTicks = 0
        while Date() < deadline {
            let frontmostPid = NSWorkspace.shared.frontmostApplication?.processIdentifier
            let cgFrontPid = frontmostNormalWindowPid()
            if frontmostPid == pid && cgFrontPid == pid {
                stableTicks += 1
                if stableTicks >= 2 {
                    return
                }
            } else {
                stableTicks = 0
            }
            Thread.sleep(forTimeInterval: 0.03)
        }
        throw RPCError(
            code: "target_changed",
            message: "Could not bring the target app to the front for foreground delivery"
        )
    }

    private static func frontmostNormalWindowPid() -> Int32? {
        Inventory.cgWindows(optionOnScreenOnly: true).first { window in
            window.layer == 0 && window.bounds.width > 1 && window.bounds.height > 1
        }?.pid
    }

    private static func annotateWindow(_ event: CGEvent, windowId: UInt32?, delivery: EventDelivery) {
        guard case .pid = delivery, let windowId else { return }
        event.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: Int64(windowId))
        event.setIntegerValueField(.mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: Int64(windowId))
    }

    static func post(_ event: CGEvent, _ delivery: EventDelivery) {
        switch delivery {
        case .pid(let pid):
            event.postToPid(pid)
        case .globalHID:
            event.post(tap: .cghidEventTap)
        }
    }

    static func flags(for modifiers: [String]?) -> CGEventFlags {
        var flags: CGEventFlags = []
        for raw in modifiers ?? [] {
            switch raw.lowercased() {
            case "cmd", "command": flags.insert(.maskCommand)
            case "shift": flags.insert(.maskShift)
            case "option", "alt": flags.insert(.maskAlternate)
            case "ctrl", "control": flags.insert(.maskControl)
            default: break
            }
        }
        return flags
    }

    private static func buttonMapping(button: String) -> (button: CGMouseButton, down: CGEventType, up: CGEventType, dragged: CGEventType)? {
        switch button {
        case "left":
            return (.left, .leftMouseDown, .leftMouseUp, .leftMouseDragged)
        case "right":
            return (.right, .rightMouseDown, .rightMouseUp, .rightMouseDragged)
        case "middle":
            return (.center, .otherMouseDown, .otherMouseUp, .otherMouseDragged)
        default:
            return nil
        }
    }

    static func click(
        global: Point2D,
        button: String = "left",
        count: Int = 1,
        modifiers: [String]? = nil,
        windowId: UInt32? = nil,
        delivery: EventDelivery
    ) throws {
        guard let mapping = buttonMapping(button: button) else {
            throw RPCError(code: "invalid_request", message: "Unsupported mouse button: \(button)")
        }
        let flags = flags(for: modifiers)
        let source = CGEventSource(stateID: .hidSystemState)
        let point = CGPoint(x: global.x, y: global.y)
        if let moved = CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: mapping.button) {
            moved.flags = flags
            annotateWindow(moved, windowId: windowId, delivery: delivery)
            post(moved, delivery)
        }
        for clickIndex in 1...max(1, count) {
            guard let down = CGEvent(mouseEventSource: source, mouseType: mapping.down, mouseCursorPosition: point, mouseButton: mapping.button),
                  let up = CGEvent(mouseEventSource: source, mouseType: mapping.up, mouseCursorPosition: point, mouseButton: mapping.button) else {
                throw RPCError(
                    code: "background_unsupported",
                    message: "Could not create mouse events for click",
                    details: ["foregroundAvailable": .bool(true)]
                )
            }
            down.flags = flags
            up.flags = flags
            down.setIntegerValueField(.mouseEventClickState, value: Int64(clickIndex))
            up.setIntegerValueField(.mouseEventClickState, value: Int64(clickIndex))
            annotateWindow(down, windowId: windowId, delivery: delivery)
            annotateWindow(up, windowId: windowId, delivery: delivery)
            post(down, delivery)
            Thread.sleep(forTimeInterval: 0.012)
            post(up, delivery)
            if clickIndex < count {
                Thread.sleep(forTimeInterval: 0.06)
            }
        }
    }

    static func drag(
        from: Point2D,
        to: Point2D,
        durationMs: Int,
        windowId: UInt32? = nil,
        delivery: EventDelivery
    ) throws {
        let source = CGEventSource(stateID: .hidSystemState)
        let steps = max(8, min(40, durationMs / 15))
        let stepDelay = (Double(durationMs) / Double(steps)) / 1000.0
        let startPoint = CGPoint(x: from.x, y: from.y)
        guard let down = CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: startPoint, mouseButton: .left) else {
            throw RPCError(
                code: "background_unsupported",
                message: "Could not create mouse down event for drag",
                details: ["foregroundAvailable": .bool(true)]
            )
        }
        down.setIntegerValueField(.mouseEventClickState, value: 1)
        annotateWindow(down, windowId: windowId, delivery: delivery)
        post(down, delivery)
        Thread.sleep(forTimeInterval: 0.02)

        for step in 1...steps {
            let progress = Double(step) / Double(steps)
            let point = CGPoint(
                x: from.x + (to.x - from.x) * progress,
                y: from.y + (to.y - from.y) * progress
            )
            guard let dragged = CGEvent(mouseEventSource: source, mouseType: .leftMouseDragged, mouseCursorPosition: point, mouseButton: .left) else {
                throw RPCError(
                    code: "background_unsupported",
                    message: "Could not create mouse drag event",
                    details: ["foregroundAvailable": .bool(true)]
                )
            }
            dragged.setIntegerValueField(.mouseEventClickState, value: 1)
            annotateWindow(dragged, windowId: windowId, delivery: delivery)
            post(dragged, delivery)
            Thread.sleep(forTimeInterval: stepDelay)
        }

        guard let up = CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: CGPoint(x: to.x, y: to.y), mouseButton: .left) else {
            throw RPCError(
                code: "background_unsupported",
                message: "Could not create mouse up event for drag",
                details: ["foregroundAvailable": .bool(true)]
            )
        }
        up.setIntegerValueField(.mouseEventClickState, value: 1)
        annotateWindow(up, windowId: windowId, delivery: delivery)
        post(up, delivery)
        Thread.sleep(forTimeInterval: 0.015)
    }

    static func scroll(
        global: Point2D,
        direction: String,
        amount: Int,
        windowId: UInt32? = nil,
        delivery: EventDelivery
    ) throws {
        let source = CGEventSource(stateID: .hidSystemState)
        for _ in 0..<max(1, amount) {
            let wheel1: Int32
            let wheel2: Int32
            let wheelCount: UInt32
            switch direction {
            case "up":
                wheel1 = 1
                wheel2 = 0
                wheelCount = 1
            case "down":
                wheel1 = -1
                wheel2 = 0
                wheelCount = 1
            case "left":
                wheel1 = 0
                wheel2 = 1
                wheelCount = 2
            case "right":
                wheel1 = 0
                wheel2 = -1
                wheelCount = 2
            default:
                wheel1 = 0
                wheel2 = 0
                wheelCount = 1
            }
            guard let event = CGEvent(
                scrollWheelEvent2Source: source,
                units: .line,
                wheelCount: wheelCount,
                wheel1: wheel1,
                wheel2: wheel2,
                wheel3: 0
            ) else {
                throw RPCError(
                    code: "background_unsupported",
                    message: "Could not create scroll wheel event",
                    details: ["foregroundAvailable": .bool(true)]
                )
            }
            event.location = CGPoint(x: global.x, y: global.y)
            annotateWindow(event, windowId: windowId, delivery: delivery)
            post(event, delivery)
            Thread.sleep(forTimeInterval: 0.015)
        }
    }

    static func keyPress(chord: ParsedChord, count: Int, delivery: EventDelivery) throws {
        let source = CGEventSource(stateID: .hidSystemState)
        for _ in 0..<max(1, count) {
            guard let down = CGEvent(keyboardEventSource: source, virtualKey: chord.keyCode, keyDown: true),
                  let up = CGEvent(keyboardEventSource: source, virtualKey: chord.keyCode, keyDown: false) else {
                throw RPCError(
                    code: "background_unsupported",
                    message: "Could not create keyboard events for keypress",
                    details: ["foregroundAvailable": .bool(true)]
                )
            }
            down.flags = chord.flags
            up.flags = chord.flags
            post(down, delivery)
            Thread.sleep(forTimeInterval: 0.012)
            post(up, delivery)
            Thread.sleep(forTimeInterval: 0.02)
        }
    }

    static func typeUnicode(_ text: String, clear: Bool, delivery: EventDelivery) throws {
        let source = CGEventSource(stateID: .hidSystemState)
        if clear {
            guard let selectDown = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true),
                  let selectUp = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false) else {
                throw RPCError(
                    code: "background_unsupported",
                    message: "Could not create keyboard events to select text",
                    details: ["foregroundAvailable": .bool(true)]
                )
            }
            selectDown.flags = .maskCommand
            selectUp.flags = .maskCommand
            post(selectDown, delivery)
            Thread.sleep(forTimeInterval: 0.02)
            post(selectUp, delivery)
            Thread.sleep(forTimeInterval: 0.03)
        }
        guard !text.isEmpty else { return }
        var chunks: [[UniChar]] = []
        var current: [UniChar] = []
        for character in text {
            let units = Array(String(character).utf16)
            if !current.isEmpty && current.count + units.count > 16 {
                chunks.append(current)
                current = []
            }
            current.append(contentsOf: units)
        }
        if !current.isEmpty {
            chunks.append(current)
        }
        for chunk in chunks {
            guard let down = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: true),
                  let up = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: false) else {
                throw RPCError(
                    code: "background_unsupported",
                    message: "Could not create keyboard events for text",
                    details: ["foregroundAvailable": .bool(true)]
                )
            }
            down.flags = []
            up.flags = []
            down.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
            up.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: chunk)
            post(down, delivery)
            Thread.sleep(forTimeInterval: 0.012)
            post(up, delivery)
            Thread.sleep(forTimeInterval: 0.018)
        }
    }

    static func moveMouse(to point: Point2D) {
        let source = CGEventSource(stateID: .hidSystemState)
        if let event = CGEvent(
            mouseEventSource: source,
            mouseType: .mouseMoved,
            mouseCursorPosition: CGPoint(x: point.x, y: point.y),
            mouseButton: .left
        ) {
            event.post(tap: .cghidEventTap)
        }
    }
}
