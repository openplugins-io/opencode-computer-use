import Foundation
import AppKit
import ApplicationServices
import CoreGraphics
import ComputerUseCore

private struct DispatchOutcome {
    var unverified: Bool = false
}

enum ActionService {
    private enum DeliveryKind {
        case background
        case foreground
    }

    static func act(
        _ params: ActParams,
        snapshots: SnapshotStore<AXUIElement>,
        leaseState: LeaseState,
        overlay: OverlayManager
    ) async throws -> ActResult {
        let lease = params.lease.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !lease.isEmpty else {
            throw RPCError(code: "invalid_request", message: "lease must be a non-empty string")
        }
        guard let snapshotID = params.snapshotID ?? params.snapshotId, !snapshotID.isEmpty else {
            throw RPCError(code: "invalid_request", message: "act requires snapshotID")
        }
        guard let preflightID = params.preflightID ?? params.preflightId, !preflightID.isEmpty else {
            throw RPCError(code: "invalid_request", message: "act requires preflightID")
        }
        let deliveryKind: DeliveryKind
        switch (params.delivery ?? "background").lowercased() {
        case "background": deliveryKind = .background
        case "foreground": deliveryKind = .foreground
        default:
            throw RPCError(code: "invalid_request", message: "delivery must be background or foreground")
        }

        // Snapshot validity first so a wrong snapshot ID reports stale_snapshot even with a live preflight.
        guard let currentSnapshot = snapshots.currentSnapshot(lease: lease) else {
            throw RPCError(code: "stale_snapshot", message: "The snapshot has expired or was replaced; observe again")
        }
        guard currentSnapshot.id == snapshotID else {
            throw RPCError(code: "stale_snapshot", message: "The snapshot ID does not match the current snapshot; observe again")
        }
        guard let record = snapshots.preflight(lease: lease, id: preflightID) else {
            throw RPCError(code: "stale_preflight", message: "The preflight is missing, expired, or already used; run preflight again")
        }
        guard record.snapshotId == snapshotID else {
            throw RPCError(code: "stale_preflight", message: "The preflight does not belong to this snapshot; run preflight again")
        }
        guard actionFingerprint(params.action) == record.fingerprint else {
            throw RPCError(code: "stale_preflight", message: "The action does not match the preflighted action; run preflight again")
        }

        let context = try PreflightService.buildContext(
            lease: lease,
            snapshotID: snapshotID,
            leaseState: leaseState,
            snapshots: snapshots
        )
        if Geometry.windowMoved(initial: record.windowBounds, current: context.window.bounds, tolerance: 2.0) {
            throw RPCError(code: "target_changed", message: "The target window moved since preflight; observe and preflight again")
        }

        let fresh: ActionResolution
        do {
            fresh = try PreflightService.resolve(action: params.action, context: context)
        } catch let error as RPCError where error.code == "ref_invalid" {
            throw RPCError(code: "stale_preflight", message: "The preflight target no longer exists; observe again")
        }
        try validateFresh(fresh: fresh, record: record, context: context)

        // Validate dispatchability before consuming the preflight.
        if params.action.type == "set_value" {
            guard let element = fresh.primaryElement, AXReader.isAttributeSettable(element, kAXValueAttribute) else {
                throw RPCError(
                    code: "invalid_request",
                    message: "This element does not support setting its value; use click and type instead.",
                    details: ["hint": .string("use click and type instead")]
                )
            }
        }

        // Background drags cannot be delivered reliably to inactive apps via PID events; keep the
        // preflight unconsumed so the caller can retry the same preflight with foreground delivery.
        if deliveryKind == .background, params.action.type == "drag" {
            throw RPCError(
                code: "background_unsupported",
                message: "Background drag is not supported for this target; retry with foreground delivery.",
                details: ["foregroundAvailable": .bool(true)]
            )
        }

        // Consume the preflight immediately before the first side effect and block every other preflight.
        do {
            _ = try snapshots.consumePreflight(lease: lease, id: preflightID)
        } catch {
            throw RPCError(code: "stale_preflight", message: "The preflight is missing, expired, or already used; run preflight again")
        }
        snapshots.invalidatePreflights(lease: lease)

        let delivery: EventDelivery
        let isForeground: Bool
        switch deliveryKind {
        case .background:
            delivery = .pid(context.scope.pid)
            isForeground = false
        case .foreground:
            try Foreground.activate(pid: context.scope.pid)
            delivery = .globalHID
            isForeground = true
        }

        let outcome: DispatchOutcome
        do {
            outcome = try dispatch(
                action: params.action,
                fresh: fresh,
                context: context,
                delivery: delivery,
                isForeground: isForeground
            )
        } catch {
            snapshots.invalidatePreflights(lease: lease)
            throw error
        }
        snapshots.invalidatePreflights(lease: lease)

        let oldCursor = leaseState.cursor(for: lease)
        let point = cursorPoint(for: params.action, fresh: fresh, context: context)
            ?? Point2D(x: oldCursor?.x ?? 0, y: oldCursor?.y ?? 0)
        let cursor = HelperCursor(
            x: point.x,
            y: point.y,
            seq: (oldCursor?.seq ?? 0) + 1,
            action: params.action.type
        )
        leaseState.setCursor(cursor, for: lease)

        let overlayTarget = LeaseTarget(
            pid: context.scope.pid,
            processStartIdentity: context.scope.identity,
            bundleId: context.scope.bundleId,
            appName: context.scope.appName,
            windowId: context.window.windowId,
            windowTitle: context.windowTitle,
            windowBounds: context.window.bounds,
            scale: Double(Inventory.backingScale(for: context.window.bounds))
        )
        await overlay.cursorChanged(lease: lease, target: overlayTarget, cursor: cursor)

        return ActResult(ok: true, unverified: outcome.unverified ? true : nil, cursor: cursor)
    }

    // MARK: - Preflight match validation

    private static func stalePreflight(_ message: String) -> RPCError {
        RPCError(code: "stale_preflight", message: message)
    }

    private static func validateFresh(
        fresh: ActionResolution,
        record: PreflightRecord<AXUIElement>,
        context: PreflightContext
    ) throws {
        guard fresh.resolved == record.resolved else {
            throw stalePreflight("The target resolution changed since preflight; preflight again")
        }
        guard fresh.targets.count == record.targets.count else {
            throw stalePreflight("The resolved targets changed since preflight; preflight again")
        }
        for (old, new) in zip(record.targets, fresh.targets) where !descriptorsMatch(a: old, b: new, frameTolerance: 2.0) {
            throw stalePreflight("The target control changed since preflight; preflight again")
        }
        guard fresh.targetRefs.count == record.resolvedRefs.count else {
            throw stalePreflight("The target elements changed since preflight; preflight again")
        }
        for (old, new) in zip(record.resolvedRefs, fresh.targetRefs) where !CFEqual(old, new) {
            throw stalePreflight("The target element changed since preflight; preflight again")
        }
        switch (record.focusRef, context.focusedElement) {
        case (nil, nil):
            break
        case let (old?, new?):
            guard CFEqual(old, new) else {
                throw stalePreflight("Focus changed since preflight; preflight again")
            }
        default:
            throw stalePreflight("Focus changed since preflight; preflight again")
        }
        switch (record.focus, context.focusDescriptor) {
        case (nil, nil):
            break
        case let (old?, new?):
            guard descriptorsMatch(a: old, b: new, frameTolerance: 2.0) else {
                throw stalePreflight("Focus changed since preflight; preflight again")
            }
        default:
            throw stalePreflight("Focus changed since preflight; preflight again")
        }
    }

    private static func cursorPoint(
        for action: UIAction,
        fresh: ActionResolution,
        context: PreflightContext
    ) -> Point2D? {
        switch action.type {
        case "drag":
            return fresh.to?.localPoint
        case "type", "keypress":
            if let point = fresh.primaryLocalPoint { return point }
            return fresh.focus?.frame.map { Point2D(x: $0.x + $0.width / 2, y: $0.y + $0.height / 2) }
        default:
            return fresh.primaryLocalPoint
        }
    }

    // MARK: - Dispatch

    private static func dispatch(
        action: UIAction,
        fresh: ActionResolution,
        context: PreflightContext,
        delivery: EventDelivery,
        isForeground: Bool
    ) throws -> DispatchOutcome {
        let window = context.window.bounds
        switch action.type {
        case "click":
            return try dispatchClick(action: action, fresh: fresh, context: context, delivery: delivery, isForeground: isForeground)

        case "set_value":
            guard let element = fresh.primaryElement else {
                throw stalePreflight("The set_value target no longer exists; observe again")
            }
            let text = action.text ?? ""
            let set = AXReader.setStringValue(element, kAXValueAttribute, text)
            guard set else {
                throw RPCError(code: "helper_error", message: "Could not set the element's value")
            }
            let readback = AXReader.stringAttribute(element, kAXValueAttribute)
            return DispatchOutcome(unverified: readback != text)

        case "type":
            let text = action.text ?? ""
            let hasRef = !(action.ref ?? "").isEmpty
            if let element = fresh.primaryElement {
                let role = AXReader.stringAttribute(element, kAXRoleAttribute) ?? ""
                let subrole = AXReader.stringAttribute(element, kAXSubroleAttribute)
                let isTextInput = PreflightService.isTextInputRole(role, subrole: subrole)
                if hasRef, !isTextInput {
                    throw RPCError(
                        code: "invalid_request",
                        message: "The referenced element is not a text field; click the field or omit ref to type into the focused field",
                        details: ["hint": .string("click the field or omit ref")]
                    )
                }
                if hasRef {
                    _ = AXReader.setBoolAttribute(element, kAXFocusedAttribute, true)
                }
                if isTextInput, AXReader.isAttributeSettable(element, kAXValueAttribute) {
                    let current = AXReader.stringAttribute(element, kAXValueAttribute) ?? ""
                    let next = (action.clear == true) ? text : current + text
                    let set = AXReader.setStringValue(element, kAXValueAttribute, next)
                    if set {
                        let readback = AXReader.stringAttribute(element, kAXValueAttribute)
                        return DispatchOutcome(unverified: readback != next)
                    }
                }
            } else if hasRef {
                throw RPCError(
                    code: "invalid_request",
                    message: "The referenced text field is not available; observe again"
                )
            }
            try Foreground.typeUnicode(text, clear: action.clear == true, delivery: delivery)
            return DispatchOutcome(unverified: true)

        case "keypress":
            guard let chord = fresh.parsedChord, let keyToken = fresh.keyToken else {
                throw RPCError(code: "invalid_request", message: "Invalid keypress chord")
            }
            let count = action.count ?? 1
            if isForeground {
                try Foreground.keyPress(chord: chord, count: count, delivery: delivery)
                return DispatchOutcome(unverified: true)
            }
            if let menuItem = findMenuItem(
                appElement: context.appElement,
                chord: chord,
                keyToken: keyToken
            ) {
                var pressed = true
                for index in 0..<count {
                    if !AXReader.performAction(menuItem, "AXPress") {
                        pressed = false
                        break
                    }
                    if index + 1 < count { Thread.sleep(forTimeInterval: 0.05) }
                }
                if pressed {
                    return DispatchOutcome(unverified: false)
                }
            }
            if chord.normalized == "return", count == 1,
               let focused = fresh.primaryElement ?? context.focusedElement,
               AXReader.actionNames(of: focused).contains("AXConfirm"),
               AXReader.performAction(focused, "AXConfirm") {
                return DispatchOutcome(unverified: false)
            }
            try Foreground.keyPress(chord: chord, count: count, delivery: delivery)
            return DispatchOutcome(unverified: true)

        case "scroll":
            let direction = (action.direction ?? "").lowercased()
            let amount = action.amount ?? 1
            if let owner = fresh.primaryElement {
                let role = AXReader.stringAttribute(owner, kAXRoleAttribute) ?? ""
                if role == "AXScrollBar" {
                    if adjustScrollBar(owner, direction: direction, amount: amount) {
                        return DispatchOutcome(unverified: false)
                    }
                } else {
                    let actionName = pageScrollAction(direction: direction)
                    if AXReader.actionNames(of: owner).contains(actionName) {
                        var performed = false
                        for _ in 0..<amount {
                            if AXReader.performAction(owner, actionName) {
                                performed = true
                            } else {
                                break
                            }
                        }
                        if performed {
                            return DispatchOutcome(unverified: false)
                        }
                    }
                    if let scrollbar = findScrollBar(in: owner),
                       adjustScrollBar(scrollbar, direction: direction, amount: amount) {
                        return DispatchOutcome(unverified: false)
                    }
                }
            }
            let point = fresh.primaryGlobalPoint ?? PreflightService.globalPoint(
                local: fresh.primaryLocalPoint ?? Point2D(x: window.width / 2, y: window.height / 2),
                window: window
            )
            try Foreground.scroll(
                global: point,
                direction: direction,
                amount: amount,
                windowId: context.window.windowId,
                delivery: delivery
            )
            return DispatchOutcome(unverified: true)

        case "drag":
            guard let from = fresh.from, let to = fresh.to else {
                throw RPCError(code: "invalid_request", message: "drag requires from and to endpoints")
            }
            if !isForeground {
                throw RPCError(
                    code: "background_unsupported",
                    message: "Background drag is not supported for this target; retry with foreground delivery.",
                    details: ["foregroundAvailable": .bool(true)]
                )
            }
            try Foreground.drag(
                from: from.globalPoint,
                to: to.globalPoint,
                durationMs: action.durationMs ?? 300,
                windowId: context.window.windowId,
                delivery: delivery
            )
            return DispatchOutcome(unverified: true)

        case "move":
            let global: Point2D
            if let point = fresh.primaryGlobalPoint {
                global = point
            } else if let local = fresh.primaryLocalPoint {
                global = PreflightService.globalPoint(local: local, window: window)
            } else {
                global = PreflightService.globalPoint(
                    local: Point2D(x: window.width / 2, y: window.height / 2),
                    window: window
                )
            }
            if isForeground {
                Foreground.moveMouse(to: global)
            }
            return DispatchOutcome(unverified: false)

        case "wait":
            throw RPCError(code: "invalid_request", message: "wait is handled by the server and cannot be sent to the helper")

        default:
            throw RPCError(code: "invalid_request", message: "Unsupported action type: \(action.type)")
        }
    }

    private static func dispatchClick(
        action: UIAction,
        fresh: ActionResolution,
        context: PreflightContext,
        delivery: EventDelivery,
        isForeground: Bool
    ) throws -> DispatchOutcome {
        let window = context.window.bounds
        let button = action.button ?? "left"
        let count = action.count ?? 1
        let modifiers = action.modifiers ?? []
        let globalPoint: Point2D
        if let point = fresh.primaryGlobalPoint {
            globalPoint = point
        } else if let local = fresh.primaryLocalPoint {
            globalPoint = PreflightService.globalPoint(local: local, window: window)
        } else {
            globalPoint = PreflightService.globalPoint(
                local: Point2D(x: window.width / 2, y: window.height / 2),
                window: window
            )
        }

        if isForeground {
            try Foreground.click(
                global: globalPoint,
                button: button,
                count: count,
                modifiers: modifiers,
                windowId: context.window.windowId,
                delivery: delivery
            )
            return DispatchOutcome(unverified: true)
        }

        if let element = fresh.primaryElement {
            let role = AXReader.stringAttribute(element, kAXRoleAttribute) ?? ""
            let subrole = AXReader.stringAttribute(element, kAXSubroleAttribute)
            if button == "left", modifiers.isEmpty, count == 1 {
                if PreflightService.isTextInputRole(role, subrole: subrole) {
                    if AXReader.setBoolAttribute(element, kAXFocusedAttribute, true) {
                        return DispatchOutcome(unverified: false)
                    }
                } else {
                    let actions = AXReader.actionNames(of: element)
                    if actions.contains("AXPress") {
                        var pressed = true
                        for index in 0..<count {
                            if !AXReader.performAction(element, "AXPress") {
                                pressed = false
                                break
                            }
                            if index + 1 < count { Thread.sleep(forTimeInterval: 0.02) }
                        }
                        if pressed {
                            return DispatchOutcome(unverified: false)
                        }
                    }
                }
            }
        }

        try Foreground.click(
            global: globalPoint,
            button: button,
            count: count,
            modifiers: modifiers,
            windowId: context.window.windowId,
            delivery: delivery
        )
        return DispatchOutcome(unverified: true)
    }

    // MARK: - Keypress menu matching

    private static func menuModifiers(for flags: CGEventFlags) -> UInt32 {
        var modifiers: UInt32 = 0
        if flags.contains(.maskShift) { modifiers |= 0x1 }
        if flags.contains(.maskAlternate) { modifiers |= 0x2 }
        if flags.contains(.maskControl) { modifiers |= 0x4 }
        if !flags.contains(.maskCommand) { modifiers |= 0x8 }
        return modifiers
    }

    static func findMenuItem(
        appElement: AXUIElement,
        chord: ParsedChord,
        keyToken: String
    ) -> AXUIElement? {
        guard keyToken.count == 1, let menuBar = AXReader.menuBar(of: appElement) else {
            return nil
        }
        let expectedModifiers = menuModifiers(for: chord.flags)
        let loweredKey = keyToken.lowercased()
        var stack: [(AXUIElement, Int)] = [(menuBar, 0)]
        var visited = 0
        while let (element, depth) = stack.popLast() {
            if visited >= 500 || depth > 7 { continue }
            visited += 1
            let role = AXReader.stringAttribute(element, kAXRoleAttribute) ?? ""
            if role == "AXMenuItem" {
                let enabled = (AXReader.copyAttribute(element, kAXEnabledAttribute) as? NSNumber)?.boolValue ?? true
                let char = AXReader.stringAttribute(element, kAXMenuItemCmdCharAttribute) ?? ""
                let modifiers = (AXReader.copyAttribute(element, kAXMenuItemCmdModifiersAttribute) as? NSNumber)?.uint32Value
                if enabled,
                   !char.isEmpty,
                   char.lowercased() == loweredKey,
                   modifiers == expectedModifiers {
                    return element
                }
            }
            let children = AXReader.childrenAttribute(element)
            for child in children.reversed() {
                stack.append((child, depth + 1))
            }
        }
        return nil
    }

    // MARK: - Scroll helpers

    private static func pageScrollAction(direction: String) -> String {
        switch direction {
        case "up": return "AXScrollUpByPage"
        case "down": return "AXScrollDownByPage"
        case "left": return "AXScrollLeftByPage"
        case "right": return "AXScrollRightByPage"
        default: return "AXScrollDownByPage"
        }
    }

    private static func adjustScrollBar(_ scrollbar: AXUIElement, direction: String, amount: Int) -> Bool {
        guard let current = (AXReader.copyAttribute(scrollbar, kAXValueAttribute) as? NSNumber)?.doubleValue else {
            return false
        }
        let minimum = AXReader.doubleAttribute(scrollbar, kAXMinValueAttribute) ?? 0
        let maximum = AXReader.doubleAttribute(scrollbar, kAXMaxValueAttribute) ?? 1
        let delta = 0.1 * Double(amount)
        let next: Double
        switch direction {
        case "up", "left": next = current - delta
        case "down", "right": next = current + delta
        default: next = current
        }
        let clamped = min(max(next, minimum), maximum)
        guard AXReader.setAttributeValue(scrollbar, kAXValueAttribute, NSNumber(value: clamped) as CFTypeRef) else {
            return false
        }
        let readback = (AXReader.copyAttribute(scrollbar, kAXValueAttribute) as? NSNumber)?.doubleValue ?? current
        return abs(readback - clamped) < 0.06
    }

    private static func findScrollBar(in root: AXUIElement) -> AXUIElement? {
        var stack: [(AXUIElement, Int)] = [(root, 0)]
        var visited = 0
        while let (element, depth) = stack.popLast() {
            if visited >= 200 || depth > 5 { continue }
            visited += 1
            let role = AXReader.stringAttribute(element, kAXRoleAttribute) ?? ""
            if role == "AXScrollBar" { return element }
            for child in AXReader.childrenAttribute(element) {
                stack.append((child, depth + 1))
            }
        }
        return nil
    }
}
