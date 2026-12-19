import Foundation
import ApplicationServices
import ComputerUseCore

struct AXWindowRead {
    var root: AXNodeSnapshot
    var rawElements: [AXUIElement]
    var windowTitle: String?
    var windowSubrole: String?
    var focusedRole: String?
    var focusedSubrole: String?
    var hasSecureFields: Bool
    var rawTruncated: Bool
}

enum AXReader {
    static let messagingTimeout: Float = 2.0
    static let rawMaxDepth = 40
    static let rawMaxNodes = 2500
    static let rawWallBudget: TimeInterval = 2.5

    static let handoffBundleIds: Set<String> = [
        "com.apple.SecurityAgent",
        "com.apple.loginwindow",
        "com.apple.UserNotificationCenter",
        "com.apple.CoreServicesUIAgent",
        "com.apple.authorizationhost",
    ]

    static let chromiumLikePrefixes: [String] = [
        "com.google.Chrome",
        "com.microsoft.VSCode",
        "com.tinyspeck.slackmacgap",
        "com.electron.",
        "org.chromium.",
    ]

    private static let structuralRoles: Set<String> = [
        "AXGroup", "AXGenericElement", "AXSplitGroup", "AXLayoutArea", "AXLayoutItem",
    ]

    private struct RawBudget {
        var deadline: Date
        var remainingNodes: Int
        var truncated: Bool = false
        var hasSecureFields: Bool = false
        var meaningful: Int = 0
        var rawElements: [AXUIElement] = []
    }

    // MARK: - Public entry points

    static func appElement(pid: Int32) -> AXUIElement {
        let app = AXUIElementCreateApplication(pid)
        _ = AXUIElementSetMessagingTimeout(app, messagingTimeout)
        return app
    }

    /// Returns the app's AX main window, else focused window, mapped onto one of the supplied CG windows.
    static func preferredWindow(pid: Int32, windows: [WindowInfo]) -> WindowInfo? {
        guard !windows.isEmpty else { return nil }
        let app = appElement(pid: pid)
        for name in [kAXMainWindowAttribute, kAXFocusedWindowAttribute] {
            guard let axWindow = elementAttribute(app, name) else { continue }
            if let match = matchCGWindow(axWindow, in: windows) { return match }
        }
        return nil
    }

    /// Reads the target window's AX subtree, with raw caps and sparse-tree retry.
    static func readWindow(
        pid: Int32,
        bundleId: String,
        windowId: UInt32,
        expectedBounds: Rect2D?,
        expectedTitle: String?
    ) -> AXWindowRead {
        let app = appElement(pid: pid)
        let axWindows = windows(of: app)
        let windowElement = findWindow(
            in: axWindows,
            windowId: windowId,
            expectedBounds: expectedBounds,
            expectedTitle: expectedTitle
        ) ?? elementAttribute(app, kAXMainWindowAttribute)
            ?? elementAttribute(app, kAXFocusedWindowAttribute)
            ?? axWindows.first

        let focused = focusedElement(app: app, pid: pid)
        let focusedRole = focused.flatMap { stringAttribute($0, kAXRoleAttribute) }
        let focusedSubrole = focused.flatMap { stringAttribute($0, kAXSubroleAttribute) }

        guard let windowElement else {
            let root = AXNodeSnapshot(
                role: "AXWindow",
                title: expectedTitle,
                frame: expectedBounds,
                children: []
            )
            return AXWindowRead(
                root: root,
                rawElements: [],
                windowTitle: expectedTitle,
                windowSubrole: nil,
                focusedRole: focusedRole,
                focusedSubrole: focusedSubrole,
                hasSecureFields: false,
                rawTruncated: false
            )
        }

        let windowTitle = clean(stringAttribute(windowElement, kAXTitleAttribute), limit: 300)
        let windowSubrole = stringAttribute(windowElement, kAXSubroleAttribute)

        var first = traverse(window: windowElement)
        if first.meaningful < 5, isChromiumLike(bundleId) || supportsManualAccessibility(app) {
            if enableAccessibility(app) {
                // Give Chromium/Electron a moment to build its accessibility tree without activating it.
                Thread.sleep(forTimeInterval: 0.15)
                let second = traverse(window: windowElement)
                if second.meaningful > first.meaningful {
                    first = second
                }
            }
        }

        return AXWindowRead(
            root: first.root,
            rawElements: first.rawElements,
            windowTitle: windowTitle,
            windowSubrole: windowSubrole,
            focusedRole: focusedRole,
            focusedSubrole: focusedSubrole,
            hasSecureFields: first.hasSecureFields,
            rawTruncated: first.truncated
        )
    }

    /// Shared lightweight flag read used by observe and (later) preflight.
    static func readWindowFlags(
        pid: Int32,
        bundleId: String,
        windowId: UInt32,
        expectedBounds: Rect2D?,
        expectedTitle: String?
    ) -> WindowFlags {
        let app = appElement(pid: pid)
        let axWindows = windows(of: app)
        let windowElement = findWindow(
            in: axWindows,
            windowId: windowId,
            expectedBounds: expectedBounds,
            expectedTitle: expectedTitle
        ) ?? elementAttribute(app, kAXMainWindowAttribute)
            ?? elementAttribute(app, kAXFocusedWindowAttribute)
            ?? axWindows.first

        let windowSubrole = windowElement.flatMap { stringAttribute($0, kAXSubroleAttribute) }
        let focused = focusedElement(app: app, pid: pid)
        let focusedRole = focused.flatMap { stringAttribute($0, kAXRoleAttribute) }
        let focusedSubrole = focused.flatMap { stringAttribute($0, kAXSubroleAttribute) }
        let secureFieldFocused = focusedRole == "AXSecureTextField" || focusedSubrole == "AXSecureTextField"
        let hasSecureFields = windowElement.map { containsSecureField(in: $0) } ?? false

        return WindowFlags(
            secureFieldFocused: secureFieldFocused,
            hasSecureFields: hasSecureFields,
            systemDialog: windowSubrole == "AXSystemDialog" || handoffBundleIds.contains(bundleId)
        )
    }

    static func isHandoffBundle(_ bundleId: String) -> Bool {
        handoffBundleIds.contains(bundleId)
    }

    // MARK: - Window lookup

    static func windows(of app: AXUIElement) -> [AXUIElement] {
        var result = arrayAttribute(app, kAXWindowsAttribute)
        for name in [kAXMainWindowAttribute, kAXFocusedWindowAttribute] {
            if let window = elementAttribute(app, name), !result.contains(where: { CFEqual($0, window) }) {
                result.append(window)
            }
        }
        return result
    }

    static func findWindow(
        in windows: [AXUIElement],
        windowId: UInt32,
        expectedBounds: Rect2D?,
        expectedTitle: String?
    ) -> AXUIElement? {
        for window in windows {
            if let number = intAttribute(window, "AXWindowNumber"), number >= 0, UInt32(number) == windowId {
                return window
            }
        }
        guard let expectedBounds else { return nil }
        var fallback: (window: AXUIElement, delta: Double)?
        for window in windows {
            guard let frame = frameAttribute(window) else { continue }
            let delta = max(
                abs(frame.x - expectedBounds.x),
                abs(frame.y - expectedBounds.y),
                abs(frame.width - expectedBounds.width),
                abs(frame.height - expectedBounds.height)
            )
            guard delta <= 4.0 else { continue }
            let title = stringAttribute(window, kAXTitleAttribute) ?? ""
            if expectedTitle == nil || expectedTitle!.isEmpty || title == expectedTitle! {
                return window
            }
            if fallback == nil || delta < fallback!.delta {
                fallback = (window, delta)
            }
        }
        return fallback?.window
    }

    private static func matchCGWindow(_ axWindow: AXUIElement, in windows: [WindowInfo]) -> WindowInfo? {
        if let number = intAttribute(axWindow, "AXWindowNumber"), number >= 0,
           let match = windows.first(where: { $0.windowId == UInt32(number) }) {
            return match
        }
        guard let frame = frameAttribute(axWindow) else { return nil }
        return windows.first { window in
            max(
                abs(window.bounds.x - frame.x),
                abs(window.bounds.y - frame.y),
                abs(window.bounds.width - frame.width),
                abs(window.bounds.height - frame.height)
            ) <= 4.0
        }
    }

    static func focusedElement(app: AXUIElement, pid: Int32) -> AXUIElement? {
        if let element = elementAttribute(app, kAXFocusedUIElementAttribute) {
            return element
        }
        let system = AXUIElementCreateSystemWide()
        _ = AXUIElementSetMessagingTimeout(system, messagingTimeout)
        guard let element = elementAttribute(system, kAXFocusedUIElementAttribute) else {
            return nil
        }
        var elementPid: pid_t = 0
        AXUIElementGetPid(element, &elementPid)
        return elementPid == pid ? element : nil
    }

    // MARK: - Traversal

    private struct RawTree {
        var root: AXNodeSnapshot
        var rawElements: [AXUIElement]
        var hasSecureFields: Bool
        var meaningful: Int
        var truncated: Bool
    }

    private static func traverse(window: AXUIElement) -> RawTree {
        var budget = RawBudget(
            deadline: Date().addingTimeInterval(rawWallBudget),
            remainingNodes: rawMaxNodes
        )
        let root = readNode(window, depth: 0, budget: &budget)
            ?? AXNodeSnapshot(role: "AXWindow", children: [])
        return RawTree(
            root: root,
            rawElements: budget.rawElements,
            hasSecureFields: budget.hasSecureFields,
            meaningful: budget.meaningful,
            truncated: budget.truncated
        )
    }

    private static func readNode(_ element: AXUIElement, depth: Int, budget: inout RawBudget) -> AXNodeSnapshot? {
        guard depth <= rawMaxDepth, budget.remainingNodes > 0, Date() < budget.deadline else {
            budget.truncated = true
            return nil
        }
        let sourceId = budget.rawElements.count
        budget.rawElements.append(element)
        budget.remainingNodes -= 1

        let roleRaw = stringAttribute(element, kAXRoleAttribute, &budget)
        let role = (roleRaw?.isEmpty == false) ? roleRaw! : "AXUnknown"
        let subrole = stringAttribute(element, kAXSubroleAttribute, &budget)
        let secure = role == "AXSecureTextField" || subrole == "AXSecureTextField"
        if secure { budget.hasSecureFields = true }

        let title = clean(stringAttribute(element, kAXTitleAttribute, &budget))
        let description = clean(stringAttribute(element, kAXDescriptionAttribute, &budget))
        let identifier = clean(stringAttribute(element, kAXIdentifierAttribute, &budget))
        let placeholder = clean(stringAttribute(element, kAXPlaceholderValueAttribute, &budget))
        let help = clean(stringAttribute(element, kAXHelpAttribute, &budget))
        let url = clean(urlAttribute(element, &budget))

        let value: String?
        if secure {
            // Never retain raw secure-field contents; only whether the field currently has one.
            if let raw = stringAttribute(element, kAXValueAttribute, &budget), !raw.isEmpty {
                value = "••••"
            } else {
                value = nil
            }
        } else {
            value = clean(stringAttribute(element, kAXValueAttribute, &budget))
        }

        let enabled = boolAttribute(element, kAXEnabledAttribute, &budget) ?? true
        let focused = boolAttribute(element, kAXFocusedAttribute, &budget) ?? false
        let selected = boolAttribute(element, kAXSelectedAttribute, &budget) ?? false
        let actions = actionsAttribute(element, &budget)
        let frame = frameAttribute(element, &budget)

        let structural = structuralRoles.contains(role)
        if !(structural && title == nil && description == nil && identifier == nil && value == nil && actions.isEmpty) {
            budget.meaningful += 1
        }

        var children: [AXNodeSnapshot] = []
        let childElements = childrenAttribute(element, &budget)
        for child in childElements {
            guard let node = readNode(child, depth: depth + 1, budget: &budget) else { break }
            children.append(node)
        }

        return AXNodeSnapshot(
            role: role,
            subrole: subrole,
            title: title,
            description: description,
            value: value,
            placeholder: placeholder,
            identifier: identifier,
            help: help,
            url: url,
            enabled: enabled,
            focused: focused,
            selected: selected,
            actions: actions,
            frame: frame,
            children: children,
            sourceId: sourceId
        )
    }

    // MARK: - Sparse tree recovery

    private static func isChromiumLike(_ bundleId: String) -> Bool {
        chromiumLikePrefixes.contains { bundleId.hasPrefix($0) }
    }

    private static func supportsManualAccessibility(_ app: AXUIElement) -> Bool {
        var value: CFTypeRef?
        return AXUIElementCopyAttributeValue(app, "AXManualAccessibility" as CFString, &value) == .success
    }

    @discardableResult
    private static func enableAccessibility(_ app: AXUIElement) -> Bool {
        var changed = false
        if AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue as CFTypeRef) == .success {
            changed = true
        }
        if AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue as CFTypeRef) == .success {
            changed = true
        }
        return changed
    }

    private static func containsSecureField(in root: AXUIElement) -> Bool {
        var stack: [AXUIElement] = [root]
        var visited = 0
        let deadline = Date().addingTimeInterval(1.5)
        while let element = stack.popLast() {
            if visited >= 1200 || Date() >= deadline { break }
            visited += 1
            let role = stringAttribute(element, kAXRoleAttribute) ?? ""
            if role == "AXSecureTextField" { return true }
            let subrole = stringAttribute(element, kAXSubroleAttribute) ?? ""
            if subrole == "AXSecureTextField" { return true }
            let children = childrenAttribute(element)
            if !children.isEmpty {
                stack.append(contentsOf: children)
            }
        }
        return false
    }

    // MARK: - Shared helpers for preflight/actions

    static func focusedElement(pid: Int32) -> AXUIElement? {
        let app = appElement(pid: pid)
        return focusedElement(app: app, pid: pid)
    }

    static func windowElement(
        pid: Int32,
        bundleId: String,
        windowId: UInt32,
        expectedBounds: Rect2D?,
        expectedTitle: String?
    ) -> AXUIElement? {
        _ = bundleId
        let app = appElement(pid: pid)
        let axWindows = windows(of: app)
        return findWindow(
            in: axWindows,
            windowId: windowId,
            expectedBounds: expectedBounds,
            expectedTitle: expectedTitle
        ) ?? elementAttribute(app, kAXMainWindowAttribute)
            ?? elementAttribute(app, kAXFocusedWindowAttribute)
            ?? axWindows.first
    }

    static func actionNames(of element: AXUIElement) -> [String] {
        var names: CFArray?
        let error = AXUIElementCopyActionNames(element, &names)
        guard error == .success, let names else { return [] }
        return (names as? [String]) ?? []
    }

    @discardableResult
    static func performAction(_ element: AXUIElement, _ action: String) -> Bool {
        AXUIElementPerformAction(element, action as CFString) == .success
    }

    static func isAttributeSettable(_ element: AXUIElement, _ name: String) -> Bool {
        var settable = DarwinBoolean(false)
        let error = AXUIElementIsAttributeSettable(element, name as CFString, &settable)
        return error == .success && settable.boolValue
    }

    @discardableResult
    static func setAttributeValue(_ element: AXUIElement, _ name: String, _ value: CFTypeRef) -> Bool {
        AXUIElementSetAttributeValue(element, name as CFString, value) == .success
    }

    @discardableResult
    static func setStringValue(_ element: AXUIElement, _ name: String, _ value: String) -> Bool {
        setAttributeValue(element, name, value as CFString)
    }

    @discardableResult
    static func setBoolAttribute(_ element: AXUIElement, _ name: String, _ value: Bool) -> Bool {
        setAttributeValue(element, name, value ? (kCFBooleanTrue as CFTypeRef) : (kCFBooleanFalse as CFTypeRef))
    }

    static func elementAtPosition(pid: Int32, x: Double, y: Double) -> AXUIElement? {
        let app = appElement(pid: pid)
        var element: AXUIElement?
        let error = AXUIElementCopyElementAtPosition(app, Float(x), Float(y), &element)
        guard error == .success, let element else { return nil }
        return element
    }

    static func parent(of element: AXUIElement) -> AXUIElement? {
        elementAttribute(element, kAXParentAttribute)
    }

    static func menuBar(of app: AXUIElement) -> AXUIElement? {
        elementAttribute(app, kAXMenuBarAttribute)
    }

    static func pid(of element: AXUIElement) -> Int32 {
        var value: pid_t = 0
        AXUIElementGetPid(element, &value)
        return value
    }

    static func doubleAttribute(_ element: AXUIElement, _ name: String) -> Double? {
        (copyAttribute(element, name) as? NSNumber)?.doubleValue
    }

    static func cleanValue(_ raw: String?, limit: Int = 400) -> String? {
        clean(raw, limit: limit)
    }

    // MARK: - Attribute helpers (unbudgeted)

    static func copyAttribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        let error = AXUIElementCopyAttributeValue(element, name as CFString, &value)
        return error == .success ? value : nil
    }

    static func stringAttribute(_ element: AXUIElement, _ name: String) -> String? {
        guard let value = copyAttribute(element, name) else { return nil }
        return stringValue(value)
    }

    static func intAttribute(_ element: AXUIElement, _ name: String) -> Int? {
        guard let value = copyAttribute(element, name) else { return nil }
        return (value as? NSNumber)?.intValue
    }

    static func elementAttribute(_ element: AXUIElement, _ name: String) -> AXUIElement? {
        guard let value = copyAttribute(element, name) else { return nil }
        return axElement(from: value)
    }

    static func arrayAttribute(_ element: AXUIElement, _ name: String) -> [AXUIElement] {
        guard let value = copyAttribute(element, name) else { return [] }
        return axArray(from: value)
    }

    static func childrenAttribute(_ element: AXUIElement) -> [AXUIElement] {
        arrayAttribute(element, kAXChildrenAttribute)
    }

    static func frameAttribute(_ element: AXUIElement) -> Rect2D? {
        guard let positionValue = copyAttribute(element, kAXPositionAttribute),
              let sizeValue = copyAttribute(element, kAXSizeAttribute),
              let position = axValue(from: positionValue),
              let size = axValue(from: sizeValue) else {
            return nil
        }
        var point = CGPoint.zero
        var cgSize = CGSize.zero
        guard AXValueGetValue(position, .cgPoint, &point),
              AXValueGetValue(size, .cgSize, &cgSize),
              cgSize.width > 0, cgSize.height > 0 else {
            return nil
        }
        return Rect2D(x: Double(point.x), y: Double(point.y), width: Double(cgSize.width), height: Double(cgSize.height))
    }

    // MARK: - Attribute helpers (budgeted)

    private static func copyAttribute(_ element: AXUIElement, _ name: String, _ budget: inout RawBudget) -> CFTypeRef? {
        guard Date() < budget.deadline else {
            budget.truncated = true
            return nil
        }
        var value: CFTypeRef?
        let error = AXUIElementCopyAttributeValue(element, name as CFString, &value)
        return error == .success ? value : nil
    }

    private static func stringAttribute(_ element: AXUIElement, _ name: String, _ budget: inout RawBudget) -> String? {
        guard let value = copyAttribute(element, name, &budget) else { return nil }
        return stringValue(value)
    }

    private static func urlAttribute(_ element: AXUIElement, _ budget: inout RawBudget) -> String? {
        guard let value = copyAttribute(element, kAXURLAttribute, &budget) else { return nil }
        if let url = value as? URL { return url.absoluteString }
        if let url = value as? NSURL { return url.absoluteString }
        if let string = value as? String { return string }
        return nil
    }

    private static func boolAttribute(_ element: AXUIElement, _ name: String, _ budget: inout RawBudget) -> Bool? {
        guard let value = copyAttribute(element, name, &budget) else { return nil }
        return (value as? NSNumber)?.boolValue
    }

    private static func actionsAttribute(_ element: AXUIElement, _ budget: inout RawBudget) -> [String] {
        guard Date() < budget.deadline else {
            budget.truncated = true
            return []
        }
        var names: CFArray?
        let error = AXUIElementCopyActionNames(element, &names)
        guard error == .success, let names else { return [] }
        return (names as? [String]) ?? []
    }

    private static func childrenAttribute(_ element: AXUIElement, _ budget: inout RawBudget) -> [AXUIElement] {
        guard let value = copyAttribute(element, kAXChildrenAttribute, &budget) else { return [] }
        return axArray(from: value)
    }

    private static func frameAttribute(_ element: AXUIElement, _ budget: inout RawBudget) -> Rect2D? {
        guard let positionValue = copyAttribute(element, kAXPositionAttribute, &budget),
              let sizeValue = copyAttribute(element, kAXSizeAttribute, &budget),
              let position = axValue(from: positionValue),
              let size = axValue(from: sizeValue) else {
            return nil
        }
        var point = CGPoint.zero
        var cgSize = CGSize.zero
        guard AXValueGetValue(position, .cgPoint, &point),
              AXValueGetValue(size, .cgSize, &cgSize),
              cgSize.width > 0, cgSize.height > 0 else {
            return nil
        }
        return Rect2D(x: Double(point.x), y: Double(point.y), width: Double(cgSize.width), height: Double(cgSize.height))
    }

    // MARK: - CF conversions

    private static func axElement(from value: CFTypeRef) -> AXUIElement? {
        guard CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
        return unsafeDowncast(value, to: AXUIElement.self)
    }

    private static func axArray(from value: CFTypeRef) -> [AXUIElement] {
        if let array = value as? [AXUIElement] {
            return array
        }
        guard CFGetTypeID(value) == CFArrayGetTypeID() else { return [] }
        let array = unsafeDowncast(value, to: CFArray.self)
        let count = CFArrayGetCount(array)
        var result: [AXUIElement] = []
        result.reserveCapacity(count)
        for index in 0..<count {
            guard let raw = CFArrayGetValueAtIndex(array, index) else { continue }
            let object = unsafeBitCast(raw, to: CFTypeRef.self)
            if CFGetTypeID(object) == AXUIElementGetTypeID() {
                result.append(unsafeDowncast(object, to: AXUIElement.self))
            }
        }
        return result
    }

    private static func axValue(from value: CFTypeRef) -> AXValue? {
        guard CFGetTypeID(value) == AXValueGetTypeID() else { return nil }
        return unsafeDowncast(value, to: AXValue.self)
    }

    private static func stringValue(_ value: CFTypeRef) -> String? {
        if let string = value as? String { return string }
        if let attributed = value as? NSAttributedString { return attributed.string }
        if let url = value as? URL { return url.absoluteString }
        if let number = value as? NSNumber { return number.stringValue }
        return nil
    }

    private static func clean(_ raw: String?, limit: Int = 400) -> String? {
        guard let raw else { return nil }
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty { return nil }
        let collapsed = trimmed.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
        if collapsed.isEmpty { return nil }
        return collapsed.count > limit ? String(collapsed.prefix(limit)) : collapsed
    }
}
