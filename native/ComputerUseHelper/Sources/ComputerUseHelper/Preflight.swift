import Foundation
import AppKit
import ApplicationServices
import CoreGraphics
import ComputerUseCore

struct PreflightParams: Decodable {
    var lease: String
    var snapshotID: String?
    var snapshotId: String?
    var action: UIAction
}

struct ActParams: Decodable {
    var lease: String
    var snapshotID: String?
    var snapshotId: String?
    var preflightID: String?
    var preflightId: String?
    var action: UIAction
    var delivery: String?
}

struct DragEndpoint {
    let element: AXUIElement?
    let descriptor: PreflightTarget?
    let localPoint: Point2D
    let globalPoint: Point2D
    let resolved: Bool
}

struct ActionResolution {
    var resolved: Bool = false
    var targets: [PreflightTarget] = []
    var targetRefs: [AXUIElement] = []
    var focus: PreflightTarget?
    var focusRef: AXUIElement?
    var primaryElement: AXUIElement?
    var primaryLocalPoint: Point2D?
    var primaryGlobalPoint: Point2D?
    var from: DragEndpoint?
    var to: DragEndpoint?
    var parsedChord: ParsedChord?
    var keyToken: String?
}

struct PreflightContext {
    let lease: String
    let snapshot: StoredSnapshot<AXUIElement>
    let leaseTarget: LeaseTarget
    let scope: AppScope
    let window: WindowInfo
    let appElement: AXUIElement
    let windowElement: AXUIElement?
    let focusedElement: AXUIElement?
    let focusDescriptor: PreflightTarget?
    let windowFlags: WindowFlags
    let windowTitle: String
}

enum PreflightService {
    static let unresolvedRoles: Set<String> = [
        "AXWindow", "AXGroup", "AXGenericElement", "AXSplitGroup",
        "AXLayoutArea", "AXLayoutItem", "AXUnknown",
    ]

    static let modifierTokens: Set<String> = [
        "cmd", "command", "shift", "option", "alt", "ctrl", "control", "fn",
    ]

    static let keyAliases: [String: String] = [
        "enter": "return", "esc": "escape", "backspace": "delete",
        "forward_delete": "forwarddelete", "arrowleft": "left",
        "arrowright": "right", "arrowup": "up", "arrowdown": "down",
        "command": "cmd", "alt": "option", "control": "ctrl",
        "equal": "=", "minus": "-", "bracketleft": "[", "bracketright": "]",
        "quote": "'", "semicolon": ";", "backslash": "\\", "comma": ",",
        "slash": "/", "period": ".", "grave": "`", "backtick": "`",
        "plus": "+",
    ]

    // MARK: - Context and validation

    static func buildContext(
        lease rawLease: String,
        snapshotID: String,
        leaseState: LeaseState,
        snapshots: SnapshotStore<AXUIElement>
    ) throws -> PreflightContext {
        let lease = rawLease.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !lease.isEmpty else {
            throw RPCError(code: "invalid_request", message: "lease must be a non-empty string")
        }
        let requestedSnapshot = snapshotID.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !requestedSnapshot.isEmpty else {
            throw RPCError(code: "invalid_request", message: "snapshotID must be a non-empty string")
        }
        guard let snapshot = snapshots.currentSnapshot(lease: lease) else {
            throw RPCError(code: "stale_snapshot", message: "The snapshot has expired or was replaced; observe again")
        }
        guard snapshot.id == requestedSnapshot else {
            throw RPCError(code: "stale_snapshot", message: "The snapshot ID does not match the current snapshot; observe again")
        }
        guard let leaseTarget = leaseState.target(for: lease) else {
            throw RPCError(code: "target_changed", message: "The lease has no current target; observe again")
        }
        guard let app = NSRunningApplication(processIdentifier: leaseTarget.pid),
              (app.bundleIdentifier ?? leaseTarget.bundleId) == leaseTarget.bundleId,
              ObservationEngine.identitiesMatch(
                  Inventory.processStartIdentity(pid: leaseTarget.pid),
                  leaseTarget.processStartIdentity
              ) else {
            throw RPCError(code: "target_changed", message: "The target app is no longer running or was relaunched; observe again")
        }
        guard leaseTarget.windowId == snapshot.windowId else {
            throw RPCError(code: "target_changed", message: "The lease target window changed; observe again")
        }
        let recomputedIdentity = "\(leaseTarget.pid):\(leaseTarget.processStartIdentity):\(snapshot.windowId):\(leaseTarget.bundleId)"
        guard recomputedIdentity == snapshot.targetIdentity else {
            throw RPCError(code: "target_changed", message: "The target app generation changed; observe again")
        }
        guard let window = Inventory.window(pid: leaseTarget.pid, windowId: snapshot.windowId, onScreenOnly: true) else {
            throw RPCError(code: "window_not_found", message: "The target window for \(leaseTarget.appName) is no longer available")
        }
        if Geometry.windowMoved(initial: snapshot.windowBounds, current: window.bounds, tolerance: 2.0) {
            throw RPCError(
                code: "target_changed",
                message: "The target window moved or resized since the last observation; observe again"
            )
        }

        let appElement = AXReader.appElement(pid: leaseTarget.pid)
        let windowElement = AXReader.windowElement(
            pid: leaseTarget.pid,
            bundleId: leaseTarget.bundleId,
            windowId: snapshot.windowId,
            expectedBounds: window.bounds,
            expectedTitle: window.title
        )
        let focused = AXReader.focusedElement(app: appElement, pid: leaseTarget.pid)
        let focusDescriptor = focused.flatMap {
            descriptor(for: $0, ref: nil, windowOrigin: window.bounds)
        }
        let flags = AXReader.readWindowFlags(
            pid: leaseTarget.pid,
            bundleId: leaseTarget.bundleId,
            windowId: snapshot.windowId,
            expectedBounds: window.bounds,
            expectedTitle: window.title
        )
        let axTitle = windowElement.flatMap { AXReader.cleanValue(AXReader.stringAttribute($0, kAXTitleAttribute), limit: 300) }
        let title = window.title.isEmpty ? (axTitle ?? "") : window.title
        let scope = AppScope(
            pid: leaseTarget.pid,
            bundleId: leaseTarget.bundleId,
            appName: app.localizedName ?? leaseTarget.appName,
            identity: leaseTarget.processStartIdentity
        )
        return PreflightContext(
            lease: lease,
            snapshot: snapshot,
            leaseTarget: leaseTarget,
            scope: scope,
            window: window,
            appElement: appElement,
            windowElement: windowElement,
            focusedElement: focused,
            focusDescriptor: focusDescriptor,
            windowFlags: flags,
            windowTitle: title
        )
    }

    static func descriptor(
        for element: AXUIElement,
        ref: String?,
        windowOrigin: Rect2D
    ) -> PreflightTarget? {
        guard let role = AXReader.stringAttribute(element, kAXRoleAttribute), !role.isEmpty else {
            return nil
        }
        let subrole = AXReader.stringAttribute(element, kAXSubroleAttribute)
        let secure = role == "AXSecureTextField" || subrole == "AXSecureTextField"
        let title = AXReader.cleanValue(AXReader.stringAttribute(element, kAXTitleAttribute), limit: 160)
        let description = AXReader.cleanValue(AXReader.stringAttribute(element, kAXDescriptionAttribute), limit: 160)
        let identifier = AXReader.cleanValue(AXReader.stringAttribute(element, kAXIdentifierAttribute), limit: 160)
        let label = title ?? description ?? identifier
        let valueSummary: String? = secure
            ? nil
            : AXReader.cleanValue(AXReader.stringAttribute(element, kAXValueAttribute), limit: 120)
        let enabled = (AXReader.copyAttribute(element, kAXEnabledAttribute) as? NSNumber)?.boolValue
        let localFrame = AXReader.frameAttribute(element).map { frame in
            Rect2D(
                x: frame.x - windowOrigin.x,
                y: frame.y - windowOrigin.y,
                width: frame.width,
                height: frame.height
            )
        }
        return PreflightTarget(
            ref: ref,
            role: role,
            label: label,
            title: title,
            description: description,
            identifier: identifier,
            valueSummary: valueSummary,
            secure: secure,
            enabled: enabled,
            frame: localFrame
        )
    }

    static func elementAttachedToWindow(_ element: AXUIElement, windowElement: AXUIElement?) -> Bool {
        guard let windowElement else { return true }
        var current: AXUIElement? = element
        var depth = 0
        while let node = current, depth < 40 {
            if CFEqual(node, windowElement) { return true }
            guard let parent = AXReader.parent(of: node), !CFEqual(parent, node) else { return false }
            current = parent
            depth += 1
        }
        return false
    }

    static func refElement(
        _ ref: String,
        snapshot: StoredSnapshot<AXUIElement>,
        context: PreflightContext
    ) throws -> (element: AXUIElement, descriptor: PreflightTarget, localCenter: Point2D, globalCenter: Point2D) {
        guard let element = snapshot.refs[ref] else {
            throw RPCError(code: "ref_invalid", message: "Ref \(ref) is not valid in the current snapshot; observe again")
        }
        guard AXReader.pid(of: element) == context.scope.pid,
              let descriptor = descriptor(for: element, ref: ref, windowOrigin: context.window.bounds),
              elementAttachedToWindow(element, windowElement: context.windowElement) else {
            throw RPCError(code: "ref_invalid", message: "Ref \(ref) no longer resolves in the target window; observe again")
        }
        let window = context.window.bounds
        let localCenter: Point2D
        if let frame = descriptor.frame {
            localCenter = Point2D(x: frame.x + frame.width / 2, y: frame.y + frame.height / 2)
        } else {
            localCenter = Point2D(x: window.width / 2, y: window.height / 2)
        }
        let globalCenter: Point2D
        if let frame = AXReader.frameAttribute(element) {
            globalCenter = Point2D(x: frame.x + frame.width / 2, y: frame.y + frame.height / 2)
        } else {
            globalCenter = globalPoint(local: localCenter, window: window)
        }
        return (element, descriptor, localCenter, globalCenter)
    }

    static func globalPoint(local: Point2D, window: Rect2D) -> Point2D {
        Point2D(x: window.x + local.x, y: window.y + local.y)
    }

    static func validateLocalPoint(
        x: Double?,
        y: Double?,
        window: Rect2D,
        label: String
    ) throws -> Point2D {
        guard let x, let y, x.isFinite, y.isFinite else {
            throw RPCError(code: "invalid_request", message: "\(label) requires numeric x and y")
        }
        guard x >= 0, x <= window.width, y >= 0, y <= window.height else {
            throw RPCError(
                code: "invalid_request",
                message: "\(label) point (\(x), \(y)) is outside the target window (\(window.width)×\(window.height))"
            )
        }
        return Point2D(x: x, y: y)
    }

    static func rawHitTest(context: PreflightContext, local: Point2D) -> AXUIElement? {
        let global = globalPoint(local: local, window: context.window.bounds)
        guard let element = AXReader.elementAtPosition(pid: context.scope.pid, x: global.x, y: global.y) else {
            return nil
        }
        guard AXReader.pid(of: element) == context.scope.pid else { return nil }
        guard let frame = AXReader.frameAttribute(element), frame.intersects(context.window.bounds) else {
            return nil
        }
        return element
    }

    static func hitTestElement(context: PreflightContext, local: Point2D) -> AXUIElement? {
        guard let element = rawHitTest(context: context, local: local) else { return nil }
        let role = AXReader.stringAttribute(element, kAXRoleAttribute) ?? ""
        if unresolvedRoles.contains(role) { return nil }
        return element
    }

    static func parseKeypress(_ action: UIAction) throws -> (chord: ParsedChord, keyToken: String, count: Int) {
        let keys = action.keys ?? []
        guard !keys.isEmpty else {
            throw RPCError(code: "invalid_request", message: "keypress requires a non-empty keys array")
        }
        let chord: ParsedChord
        switch parseKeyChord(keys) {
        case .success(let parsed):
            chord = parsed
        case .failure(.empty):
            throw RPCError(code: "invalid_request", message: "keypress requires at least one key")
        case .failure(.modifierOnly):
            throw RPCError(code: "invalid_request", message: "keypress requires a non-modifier key")
        case .failure(.multipleKeys):
            throw RPCError(code: "invalid_request", message: "keypress accepts exactly one non-modifier key")
        case .failure(.unknownKey(let key)):
            throw RPCError(code: "invalid_request", message: "Unknown key in keypress: \(key)")
        }
        let normalizedTokens = keys.map { $0.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() }
        let rawKey = normalizedTokens.first(where: { !modifierTokens.contains($0) }) ?? ""
        let keyToken = keyAliases[rawKey] ?? rawKey
        let count = action.count ?? 1
        guard (1...20).contains(count) else {
            throw RPCError(code: "invalid_request", message: "keypress count must be between 1 and 20")
        }
        return (chord, keyToken, count)
    }

    static func validateText(_ action: UIAction, type: String) throws -> String {
        guard let text = action.text else {
            throw RPCError(code: "invalid_request", message: "\(type) requires text")
        }
        guard text.count <= 16_000 else {
            throw RPCError(code: "invalid_request", message: "\(type) text exceeds 16000 characters")
        }
        return text
    }

    static func clicksButton(_ action: UIAction) -> Bool {
        (action.button ?? "left") == "left"
    }

    static func isTextInputRole(_ role: String, subrole: String?) -> Bool {
        if role == "AXTextField" || role == "AXTextArea" || role == "AXSecureTextField" { return true }
        if subrole == "AXSecureTextField" || subrole == "AXSearchField" { return true }
        return false
    }

    // MARK: - Resolution

    static func resolve(action: UIAction, context: PreflightContext) throws -> ActionResolution {
        var resolution = ActionResolution()
        resolution.focus = context.focusDescriptor
        resolution.focusRef = context.focusedElement
        let window = context.window.bounds
        let snapshot = context.snapshot

        switch action.type {
        case "click":
            let button = action.button ?? "left"
            guard ["left", "right", "middle"].contains(button) else {
                throw RPCError(code: "invalid_request", message: "click button must be left, right, or middle")
            }
            let count = action.count ?? 1
            guard (1...3).contains(count) else {
                throw RPCError(code: "invalid_request", message: "click count must be between 1 and 3")
            }
            if let modifiers = action.modifiers {
                for modifier in modifiers where !modifierTokens.contains(modifier.lowercased()) {
                    throw RPCError(code: "invalid_request", message: "Unknown click modifier: \(modifier)")
                }
            }
            if let ref = action.ref, !ref.isEmpty {
                let resolvedRef = try refElement(ref, snapshot: snapshot, context: context)
                resolution.resolved = true
                resolution.targets = [resolvedRef.descriptor]
                resolution.targetRefs = [resolvedRef.element]
                resolution.primaryElement = resolvedRef.element
                resolution.primaryLocalPoint = resolvedRef.localCenter
                resolution.primaryGlobalPoint = resolvedRef.globalCenter
            } else {
                let local = try validateLocalPoint(x: action.x, y: action.y, window: window, label: "click")
                let global = globalPoint(local: local, window: window)
                resolution.primaryLocalPoint = local
                resolution.primaryGlobalPoint = global
                if let element = hitTestElement(context: context, local: local),
                   let descriptor = descriptor(for: element, ref: nil, windowOrigin: window) {
                    resolution.resolved = true
                    resolution.targets = [descriptor]
                    resolution.targetRefs = [element]
                    resolution.primaryElement = element
                }
            }

        case "set_value":
            guard let ref = action.ref, !ref.isEmpty else {
                throw RPCError(code: "invalid_request", message: "set_value requires a ref")
            }
            _ = try validateText(action, type: "set_value")
            let resolvedRef = try refElement(ref, snapshot: snapshot, context: context)
            resolution.resolved = true
            resolution.targets = [resolvedRef.descriptor]
            resolution.targetRefs = [resolvedRef.element]
            resolution.primaryElement = resolvedRef.element
            resolution.primaryLocalPoint = resolvedRef.localCenter
            resolution.primaryGlobalPoint = resolvedRef.globalCenter

        case "type":
            _ = try validateText(action, type: "type")
            if let ref = action.ref, !ref.isEmpty {
                let resolvedRef = try refElement(ref, snapshot: snapshot, context: context)
                let role = AXReader.stringAttribute(resolvedRef.element, kAXRoleAttribute) ?? ""
                let subrole = AXReader.stringAttribute(resolvedRef.element, kAXSubroleAttribute)
                guard PreflightService.isTextInputRole(role, subrole: subrole) else {
                    throw RPCError(
                        code: "invalid_request",
                        message: "ref \(ref) is not a text field; click the field or omit ref to type into the focused field",
                        details: ["hint": .string("click the field or omit ref")]
                    )
                }
                resolution.resolved = true
                resolution.targets = [resolvedRef.descriptor]
                resolution.targetRefs = [resolvedRef.element]
                resolution.primaryElement = resolvedRef.element
                resolution.primaryLocalPoint = resolvedRef.localCenter
                resolution.primaryGlobalPoint = resolvedRef.globalCenter
            } else if let focused = context.focusedElement,
                      let descriptor = descriptor(for: focused, ref: nil, windowOrigin: window) {
                let local = descriptor.frame.map {
                    Point2D(x: $0.x + $0.width / 2, y: $0.y + $0.height / 2)
                } ?? Point2D(x: window.width / 2, y: window.height / 2)
                let global = AXReader.frameAttribute(focused).map {
                    Point2D(x: $0.x + $0.width / 2, y: $0.y + $0.height / 2)
                } ?? globalPoint(local: local, window: window)
                resolution.resolved = true
                resolution.targets = [descriptor]
                resolution.targetRefs = [focused]
                resolution.primaryElement = focused
                resolution.primaryLocalPoint = local
                resolution.primaryGlobalPoint = global
            }

        case "keypress":
            let parsed = try parseKeypress(action)
            resolution.parsedChord = parsed.chord
            resolution.keyToken = parsed.keyToken
            if let focused = context.focusedElement,
               let descriptor = descriptor(for: focused, ref: nil, windowOrigin: window) {
                let local = descriptor.frame.map {
                    Point2D(x: $0.x + $0.width / 2, y: $0.y + $0.height / 2)
                } ?? Point2D(x: window.width / 2, y: window.height / 2)
                let global = AXReader.frameAttribute(focused).map {
                    Point2D(x: $0.x + $0.width / 2, y: $0.y + $0.height / 2)
                } ?? globalPoint(local: local, window: window)
                resolution.resolved = true
                resolution.targets = [descriptor]
                resolution.targetRefs = [focused]
                resolution.primaryElement = focused
                resolution.primaryLocalPoint = local
                resolution.primaryGlobalPoint = global
            }

        case "scroll":
            let direction = (action.direction ?? "").lowercased()
            guard ["up", "down", "left", "right"].contains(direction) else {
                throw RPCError(code: "invalid_request", message: "scroll direction must be up, down, left, or right")
            }
            let amount = action.amount ?? 1
            guard (1...20).contains(amount) else {
                throw RPCError(code: "invalid_request", message: "scroll amount must be between 1 and 20")
            }
            var startElement: AXUIElement?
            let localPoint: Point2D
            let globalPointValue: Point2D
            if let ref = action.ref, !ref.isEmpty {
                let resolvedRef = try refElement(ref, snapshot: snapshot, context: context)
                startElement = resolvedRef.element
                localPoint = resolvedRef.localCenter
                globalPointValue = resolvedRef.globalCenter
            } else if action.x != nil || action.y != nil {
                let local = try validateLocalPoint(x: action.x, y: action.y, window: window, label: "scroll")
                localPoint = local
                globalPointValue = globalPoint(local: local, window: window)
                startElement = rawHitTest(context: context, local: local)
            } else if let focused = context.focusedElement, let frame = AXReader.frameAttribute(focused) {
                startElement = focused
                localPoint = Point2D(x: frame.x + frame.width / 2 - window.x, y: frame.y + frame.height / 2 - window.y)
                globalPointValue = Point2D(x: frame.x + frame.width / 2, y: frame.y + frame.height / 2)
            } else {
                localPoint = Point2D(x: window.width / 2, y: window.height / 2)
                globalPointValue = globalPoint(local: localPoint, window: window)
            }
            resolution.primaryLocalPoint = localPoint
            resolution.primaryGlobalPoint = globalPointValue

            var owner: AXUIElement?
            var current = startElement
            var depth = 0
            while let node = current, depth < 8 {
                if isScrollOwner(node) {
                    owner = node
                    break
                }
                guard let parent = AXReader.parent(of: node), !CFEqual(parent, node) else { break }
                current = parent
                depth += 1
            }
            if let owner,
               let descriptor = descriptor(for: owner, ref: nil, windowOrigin: window) {
                var ownerDescriptor = descriptor
                if let ref = action.ref, let start = startElement, CFEqual(owner, start) {
                    ownerDescriptor.ref = ref
                }
                resolution.resolved = true
                resolution.targets = [ownerDescriptor]
                resolution.targetRefs = [owner]
                resolution.primaryElement = owner
            }

        case "drag":
            guard let fromPoint = action.from, let toPoint = action.to else {
                throw RPCError(code: "invalid_request", message: "drag requires from and to endpoints")
            }
            if let duration = action.durationMs, !(100...5000).contains(duration) {
                throw RPCError(code: "invalid_request", message: "drag durationMs must be between 100 and 5000")
            }
            let from = try resolveDragEndpoint(fromPoint, context: context)
            let to = try resolveDragEndpoint(toPoint, context: context)
            resolution.from = from
            resolution.to = to
            resolution.resolved = from.resolved && to.resolved
            resolution.targets = [from.descriptor, to.descriptor].compactMap { $0 }
            resolution.targetRefs = [from.element, to.element].compactMap { $0 }
            resolution.primaryLocalPoint = to.localPoint
            resolution.primaryGlobalPoint = to.globalPoint

        case "move":
            if let ref = action.ref, !ref.isEmpty {
                let resolvedRef = try refElement(ref, snapshot: snapshot, context: context)
                resolution.resolved = true
                resolution.targets = [resolvedRef.descriptor]
                resolution.targetRefs = [resolvedRef.element]
                resolution.primaryElement = resolvedRef.element
                resolution.primaryLocalPoint = resolvedRef.localCenter
                resolution.primaryGlobalPoint = resolvedRef.globalCenter
            } else if action.x != nil || action.y != nil {
                let local = try validateLocalPoint(x: action.x, y: action.y, window: window, label: "move")
                let global = globalPoint(local: local, window: window)
                resolution.primaryLocalPoint = local
                resolution.primaryGlobalPoint = global
                if let element = hitTestElement(context: context, local: local),
                   let descriptor = descriptor(for: element, ref: nil, windowOrigin: window) {
                    resolution.resolved = true
                    resolution.targets = [descriptor]
                    resolution.targetRefs = [element]
                    resolution.primaryElement = element
                }
            } else {
                throw RPCError(code: "invalid_request", message: "move requires a ref or x/y coordinates")
            }

        case "wait":
            throw RPCError(code: "invalid_request", message: "wait is handled by the server and cannot be sent to the helper")

        default:
            throw RPCError(code: "invalid_request", message: "Unsupported action type: \(action.type)")
        }

        return resolution
    }

    private static func resolveDragEndpoint(_ point: ActionPoint, context: PreflightContext) throws -> DragEndpoint {
        let window = context.window.bounds
        if let ref = point.ref, !ref.isEmpty {
            let resolvedRef = try refElement(ref, snapshot: context.snapshot, context: context)
            return DragEndpoint(
                element: resolvedRef.element,
                descriptor: resolvedRef.descriptor,
                localPoint: resolvedRef.localCenter,
                globalPoint: resolvedRef.globalCenter,
                resolved: true
            )
        }
        let local = try validateLocalPoint(x: point.x, y: point.y, window: window, label: "drag endpoint")
        let global = globalPoint(local: local, window: window)
        if let element = hitTestElement(context: context, local: local),
           let descriptor = descriptor(for: element, ref: nil, windowOrigin: window) {
            return DragEndpoint(
                element: element,
                descriptor: descriptor,
                localPoint: local,
                globalPoint: global,
                resolved: true
            )
        }
        return DragEndpoint(element: nil, descriptor: nil, localPoint: local, globalPoint: global, resolved: false)
    }

    static func isScrollOwner(_ element: AXUIElement) -> Bool {
        let role = AXReader.stringAttribute(element, kAXRoleAttribute) ?? ""
        if role == "AXScrollArea" || role == "AXScrollBar" { return true }
        return AXReader.actionNames(of: element).contains { $0.hasPrefix("AXScroll") }
    }

    // MARK: - Helper RPC entry point

    static func preflight(
        _ params: PreflightParams,
        snapshots: SnapshotStore<AXUIElement>,
        leaseState: LeaseState
    ) async throws -> PreflightResult {
        let lease = params.lease.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !lease.isEmpty else {
            throw RPCError(code: "invalid_request", message: "lease must be a non-empty string")
        }
        guard let snapshotID = params.snapshotID ?? params.snapshotId else {
            throw RPCError(code: "invalid_request", message: "preflight requires snapshotID")
        }
        let context = try buildContext(
            lease: lease,
            snapshotID: snapshotID,
            leaseState: leaseState,
            snapshots: snapshots
        )
        let resolution = try resolve(action: params.action, context: context)
        let fingerprint = actionFingerprint(params.action)
        let preflightID = snapshots.storePreflight(
            lease: lease,
            snapshotId: context.snapshot.id,
            fingerprint: fingerprint,
            resolved: resolution.resolved,
            targets: resolution.targets,
            focus: context.focusDescriptor,
            windowFlags: context.windowFlags,
            windowTitle: context.windowTitle,
            windowBounds: context.window.bounds,
            resolvedRefs: resolution.targetRefs,
            focusRef: context.focusedElement
        )
        return PreflightResult(
            preflightId: preflightID,
            resolved: resolution.resolved,
            targets: resolution.targets,
            focus: context.focusDescriptor,
            windowFlags: context.windowFlags,
            windowTitle: context.windowTitle
        )
    }
}
