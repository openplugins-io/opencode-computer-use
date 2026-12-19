import Foundation

public struct JSONRPCRequest: Decodable, Sendable {
    public let jsonrpc: String?
    public let id: JSONValue?
    public let method: String
    public let params: JSONValue?

    public init(jsonrpc: String? = "2.0", id: JSONValue?, method: String, params: JSONValue? = nil) {
        self.jsonrpc = jsonrpc
        self.id = id
        self.method = method
        self.params = params
    }
}

public enum JSONRPC {
    public static func encodeSuccess(id: JSONValue?, result: JSONValue) throws -> Data {
        var object: [String: JSONValue] = [
            "jsonrpc": .string("2.0"),
            "id": id ?? .null,
            "result": result,
        ]
        object["jsonrpc"] = .string("2.0")
        return try JSONEncoder().encode(JSONValue.object(object))
    }

    public static func encodeError(id: JSONValue?, code: Int, message: String, dataCode: String, details: [String: JSONValue]? = nil) throws -> Data {
        var data: [String: JSONValue] = ["code": .string(dataCode)]
        if let details {
            for (key, value) in details {
                data[key] = value
            }
        }
        let error: JSONValue = .object([
            "code": .number(Double(code)),
            "message": .string(message),
            "data": .object(data),
        ])
        return try JSONEncoder().encode(JSONValue.object([
            "jsonrpc": .string("2.0"),
            "id": id ?? .null,
            "error": error,
        ]))
    }

    public static func numericCode(for stableCode: String) -> Int {
        switch stableCode {
        case "method_not_found": return -32601
        case "invalid_request": return -32602
        default: return -32000
        }
    }
}
