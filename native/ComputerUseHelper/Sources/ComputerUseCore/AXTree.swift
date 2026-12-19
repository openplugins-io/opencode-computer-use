import Foundation

public struct AXNodeSnapshot: Equatable, Sendable {
    public var role: String
    public var subrole: String?
    public var title: String?
    public var description: String?
    public var value: String?
    public var placeholder: String?
    public var identifier: String?
    public var help: String?
    public var url: String?
    public var enabled: Bool
    public var focused: Bool
    public var selected: Bool
    public var actions: [String]
    public var frame: Rect2D?
    public var children: [AXNodeSnapshot]
    /// Opaque index assigned by the AX reader so emitted refs can be mapped back to AXUIElement handles.
    public var sourceId: Int?

    public init(
        role: String,
        subrole: String? = nil,
        title: String? = nil,
        description: String? = nil,
        value: String? = nil,
        placeholder: String? = nil,
        identifier: String? = nil,
        help: String? = nil,
        url: String? = nil,
        enabled: Bool = true,
        focused: Bool = false,
        selected: Bool = false,
        actions: [String] = [],
        frame: Rect2D? = nil,
        children: [AXNodeSnapshot] = [],
        sourceId: Int? = nil
    ) {
        self.role = role
        self.subrole = subrole
        self.title = title
        self.description = description
        self.value = value
        self.placeholder = placeholder
        self.identifier = identifier
        self.help = help
        self.url = url
        self.enabled = enabled
        self.focused = focused
        self.selected = selected
        self.actions = actions
        self.frame = frame
        self.children = children
        self.sourceId = sourceId
    }
}

public struct TreeLimits: Equatable, Sendable {
    public let maxNodes: Int
    public let maxChars: Int

    public init(maxNodes: Int, maxChars: Int) {
        self.maxNodes = maxNodes
        self.maxChars = maxChars
    }

    public static let compact = TreeLimits(maxNodes: 400, maxChars: 24_000)
    public static let full = TreeLimits(maxNodes: 1000, maxChars: 72_000)
}

public struct ReducedElement: Equatable, Sendable {
    public let ref: String
    public let role: String
    public let subrole: String?
    public let label: String?
    public let value: String?
    public let identifier: String?
    public let actions: [String]
    public let enabled: Bool
    public let focused: Bool
    public let selected: Bool
    public let offscreen: Bool
    public let secure: Bool
    public let depth: Int
    public let frame: Rect2D?
    /// Opaque index propagated from AXNodeSnapshot.sourceId for mapping refs back to AXUIElement handles.
    public let sourceId: Int?

    public init(
        ref: String,
        role: String,
        subrole: String?,
        label: String?,
        value: String?,
        identifier: String?,
        actions: [String],
        enabled: Bool,
        focused: Bool,
        selected: Bool,
        offscreen: Bool,
        secure: Bool,
        depth: Int,
        frame: Rect2D?,
        sourceId: Int? = nil
    ) {
        self.ref = ref
        self.role = role
        self.subrole = subrole
        self.label = label
        self.value = value
        self.identifier = identifier
        self.actions = actions
        self.enabled = enabled
        self.focused = focused
        self.selected = selected
        self.offscreen = offscreen
        self.secure = secure
        self.depth = depth
        self.frame = frame
        self.sourceId = sourceId
    }
}

public struct ReducedTree: Equatable, Sendable {
    public let text: String
    public let elements: [ReducedElement]
    public let omitted: Int
    public let truncated: Bool

    public init(text: String, elements: [ReducedElement], omitted: Int, truncated: Bool) {
        self.text = text
        self.elements = elements
        self.omitted = omitted
        self.truncated = truncated
    }
}

private enum AXTreeReducer {
    static let structuralRoles: Set<String> = [
        "AXGroup", "AXGenericElement", "AXSplitGroup", "AXLayoutArea", "AXLayoutItem",
    ]

    struct Candidate {
        let element: ReducedElement
        let line: String
    }

    static func clean(_ value: String) -> String {
        value.split(whereSeparator: { $0.isWhitespace }).joined(separator: " ")
    }

    static func truncate(_ value: String, to limit: Int) -> String {
        guard value.count > limit else { return value }
        let prefix = String(value.prefix(max(0, limit - 1)))
        return prefix + "…"
    }

    static func isSecure(_ node: AXNodeSnapshot) -> Bool {
        node.role == "AXSecureTextField" || node.subrole == "AXSecureTextField"
    }

    static func fields(of node: AXNodeSnapshot) -> (label: String?, value: String?) {
        let rawLabel = [node.title, node.description, node.identifier]
            .compactMap { $0.map(clean) }
            .first { !$0.isEmpty }
        let label = rawLabel.map { truncate($0, to: 160) }
        let value: String?
        if isSecure(node) {
            value = (node.value?.isEmpty == false) ? "••••" : nil
        } else if let raw = node.value.map(clean), !raw.isEmpty {
            value = truncate(raw, to: 120)
        } else {
            value = nil
        }
        return (label, value)
    }

    static func displayRole(_ role: String) -> String {
        let stripped = role.hasPrefix("AX") ? String(role.dropFirst(2)) : role
        return stripped.lowercased()
    }

    static func line(for element: ReducedElement, rawRole: String) -> String {
        let indent = String(repeating: "  ", count: element.depth)
        var parts = [element.ref, displayRole(rawRole)]
        if let label = element.label { parts.append("\"\(label.replacingOccurrences(of: "\"", with: "\\\""))\"" ) }
        if let value = element.value {
            parts.append("value=\"\(value.replacingOccurrences(of: "\"", with: "\\\""))\"")
        }
        var flags: [String] = []
        flags.append(element.enabled ? "enabled" : "disabled")
        if element.focused { flags.append("focused") }
        if element.selected { flags.append("selected") }
        if element.offscreen { flags.append("offscreen") }
        flags.append(contentsOf: element.actions)
        parts.append("[\(flags.joined(separator: ", "))]")
        return indent + parts.joined(separator: "  ")
    }

    static func visit(
        _ node: AXNodeSnapshot,
        depth: Int,
        windowBounds: Rect2D,
        candidates: inout [Candidate]
    ) {
        let labelCandidate = [node.title, node.description, node.identifier]
            .compactMap { $0.map(clean) }
            .first { !$0.isEmpty }
        let structural = structuralRoles.contains(node.role)
        if structural && labelCandidate == nil && node.value == nil && node.actions.isEmpty {
            for child in node.children {
                visit(child, depth: depth, windowBounds: windowBounds, candidates: &candidates)
            }
            return
        }

        let ref = "e\(candidates.count + 1)"
        let secure = isSecure(node)
        let (label, value) = fields(of: node)
        let offscreen: Bool
        if let frame = node.frame {
            offscreen = !frame.intersects(windowBounds)
        } else {
            offscreen = false
        }
        let element = ReducedElement(
            ref: ref,
            role: node.role,
            subrole: node.subrole,
            label: label,
            value: value,
            identifier: node.identifier,
            actions: node.actions,
            enabled: node.enabled,
            focused: node.focused,
            selected: node.selected,
            offscreen: offscreen,
            secure: secure,
            depth: depth,
            frame: node.frame,
            sourceId: node.sourceId
        )
        let rawRole = secure ? "AXSecureTextField" : node.role
        candidates.append(Candidate(element: element, line: line(for: element, rawRole: rawRole)))
        for child in node.children {
            visit(child, depth: depth + 1, windowBounds: windowBounds, candidates: &candidates)
        }
    }
}

public func reduceAXTree(
    root: AXNodeSnapshot,
    windowBounds: Rect2D,
    limits: TreeLimits = .compact
) -> ReducedTree {
    var candidates: [Candidate] = []
    if root.children.isEmpty && root.role != "AXWindow" {
        AXTreeReducer.visit(root, depth: 0, windowBounds: windowBounds, candidates: &candidates)
    } else {
        for child in root.children {
            AXTreeReducer.visit(child, depth: 0, windowBounds: windowBounds, candidates: &candidates)
        }
    }

    var lines: [String] = []
    var elements: [ReducedElement] = []
    var charCount = 0

    for candidate in candidates {
        if elements.count >= limits.maxNodes { break }
        let extra = candidate.line.count + (lines.isEmpty ? 0 : 1)
        if charCount + extra > limits.maxChars { break }
        lines.append(candidate.line)
        elements.append(candidate.element)
        charCount += extra
    }

    let omitted = max(0, candidates.count - elements.count)
    var text = lines.joined(separator: "\n")
    if omitted > 0 {
        let note = "… \(omitted) more element(s) omitted"
        text = text.isEmpty ? note : text + "\n" + note
    }
    return ReducedTree(text: text, elements: elements, omitted: omitted, truncated: omitted > 0)
}

private typealias Candidate = AXTreeReducer.Candidate
