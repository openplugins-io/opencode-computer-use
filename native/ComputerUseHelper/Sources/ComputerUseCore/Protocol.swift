import Foundation
import CoreGraphics

public struct PermissionStatus: Codable, Equatable, Sendable {
    public var accessibility: Bool
    public var screenRecording: Bool

    public init(accessibility: Bool, screenRecording: Bool) {
        self.accessibility = accessibility
        self.screenRecording = screenRecording
    }
}

public struct HelperAppInfo: Codable, Equatable, Sendable {
    public var bundleId: String
    public var name: String
    public var pid: Int32
    public var processStartIdentity: String
    public var active: Bool
    public var hidden: Bool
    public var windowIds: [UInt32]

    public init(bundleId: String, name: String, pid: Int32, processStartIdentity: String, active: Bool, hidden: Bool, windowIds: [UInt32]) {
        self.bundleId = bundleId
        self.name = name
        self.pid = pid
        self.processStartIdentity = processStartIdentity
        self.active = active
        self.hidden = hidden
        self.windowIds = windowIds
    }
}

public struct ResolvedApp: Codable, Equatable, Sendable {
    public var bundleId: String
    public var name: String
    public var running: Bool
    public var pid: Int32?
    public var processStartIdentity: String?
    public var appPath: String?

    public init(bundleId: String, name: String, running: Bool, pid: Int32? = nil, processStartIdentity: String? = nil, appPath: String? = nil) {
        self.bundleId = bundleId
        self.name = name
        self.running = running
        self.pid = pid
        self.processStartIdentity = processStartIdentity
        self.appPath = appPath
    }
}

public struct HelperCursor: Codable, Equatable, Sendable {
    public var x: Double
    public var y: Double
    public var seq: Int
    public var action: String?

    public init(x: Double, y: Double, seq: Int, action: String? = nil) {
        self.x = x
        self.y = y
        self.seq = seq
        self.action = action
    }
}

public struct WindowFlags: Codable, Equatable, Sendable {
    public var secureFieldFocused: Bool
    public var hasSecureFields: Bool
    public var systemDialog: Bool

    public init(secureFieldFocused: Bool, hasSecureFields: Bool, systemDialog: Bool) {
        self.secureFieldFocused = secureFieldFocused
        self.hasSecureFields = hasSecureFields
        self.systemDialog = systemDialog
    }
}

public struct PreflightTarget: Codable, Equatable, Sendable {
    public var ref: String?
    public var role: String?
    public var label: String?
    public var title: String?
    public var description: String?
    public var identifier: String?
    public var valueSummary: String?
    public var secure: Bool
    public var enabled: Bool?
    public var frame: Rect2D?

    public init(
        ref: String? = nil,
        role: String? = nil,
        label: String? = nil,
        title: String? = nil,
        description: String? = nil,
        identifier: String? = nil,
        valueSummary: String? = nil,
        secure: Bool = false,
        enabled: Bool? = nil,
        frame: Rect2D? = nil
    ) {
        self.ref = ref
        self.role = role
        self.label = label
        self.title = title
        self.description = description
        self.identifier = identifier
        self.valueSummary = valueSummary
        self.secure = secure
        self.enabled = enabled
        self.frame = frame
    }
}

public struct PreflightResult: Codable, Equatable, Sendable {
    public var preflightId: String
    public var resolved: Bool
    public var targets: [PreflightTarget]
    public var focus: PreflightTarget?
    public var windowFlags: WindowFlags
    public var windowTitle: String

    public init(preflightId: String, resolved: Bool, targets: [PreflightTarget], focus: PreflightTarget?, windowFlags: WindowFlags, windowTitle: String) {
        self.preflightId = preflightId
        self.resolved = resolved
        self.targets = targets
        self.focus = focus
        self.windowFlags = windowFlags
        self.windowTitle = windowTitle
    }
}

public struct ImagePayload: Codable, Equatable, Sendable {
    public var dataBase64: String
    public var format: String
    public var width: Int
    public var height: Int
    public var logicalWidth: Double
    public var logicalHeight: Double

    public init(dataBase64: String, format: String, width: Int, height: Int, logicalWidth: Double, logicalHeight: Double) {
        self.dataBase64 = dataBase64
        self.format = format
        self.width = width
        self.height = height
        self.logicalWidth = logicalWidth
        self.logicalHeight = logicalHeight
    }
}

public struct ActResult: Codable, Equatable, Sendable {
    public var ok: Bool
    public var unverified: Bool?
    public var cursor: HelperCursor

    public init(ok: Bool, unverified: Bool? = nil, cursor: HelperCursor) {
        self.ok = ok
        self.unverified = unverified
        self.cursor = cursor
    }
}

public struct ActionPoint: Codable, Equatable, Sendable {
    public var ref: String?
    public var x: Double?
    public var y: Double?

    public init(ref: String? = nil, x: Double? = nil, y: Double? = nil) {
        self.ref = ref
        self.x = x
        self.y = y
    }
}

public struct UIAction: Codable, Equatable, Sendable {
    public var type: String
    public var ref: String?
    public var x: Double?
    public var y: Double?
    public var button: String?
    public var count: Int?
    public var modifiers: [String]?
    public var text: String?
    public var clear: Bool?
    public var keys: [String]?
    public var direction: String?
    public var amount: Int?
    public var from: ActionPoint?
    public var to: ActionPoint?
    public var durationMs: Int?
    public var ms: Int?

    public init(
        type: String,
        ref: String? = nil,
        x: Double? = nil,
        y: Double? = nil,
        button: String? = nil,
        count: Int? = nil,
        modifiers: [String]? = nil,
        text: String? = nil,
        clear: Bool? = nil,
        keys: [String]? = nil,
        direction: String? = nil,
        amount: Int? = nil,
        from: ActionPoint? = nil,
        to: ActionPoint? = nil,
        durationMs: Int? = nil,
        ms: Int? = nil
    ) {
        self.type = type
        self.ref = ref
        self.x = x
        self.y = y
        self.button = button
        self.count = count
        self.modifiers = modifiers
        self.text = text
        self.clear = clear
        self.keys = keys
        self.direction = direction
        self.amount = amount
        self.from = from
        self.to = to
        self.durationMs = durationMs
        self.ms = ms
    }
}

public enum JSONValue: Codable, Equatable, Sendable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case object([String: JSONValue])
    case array([JSONValue])
    case null

    public init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else if let value = try? container.decode([String: JSONValue].self) {
            self = .object(value)
        } else {
            throw DecodingError.dataCorruptedError(in: container, debugDescription: "Unsupported JSON value")
        }
    }

    public func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .string(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .bool(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .null: try container.encodeNil()
        }
    }

    public var stringValue: String? {
        if case .string(let value) = self { return value }
        return nil
    }

    public var doubleValue: Double? {
        if case .number(let value) = self { return value }
        return nil
    }

    public var boolValue: Bool? {
        if case .bool(let value) = self { return value }
        return nil
    }

    public var objectValue: [String: JSONValue]? {
        if case .object(let value) = self { return value }
        return nil
    }
}

public struct RPCError: Error, Codable, Equatable, Sendable {
    public var code: String
    public var message: String
    public var details: [String: JSONValue]?

    public init(code: String, message: String, details: [String: JSONValue]? = nil) {
        self.code = code
        self.message = message
        self.details = details
    }
}
