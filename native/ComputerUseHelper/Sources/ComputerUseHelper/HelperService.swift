import Foundation
import AppKit
import ApplicationServices
import ComputerUseCore

@MainActor
final class HelperService {
    let leaseState = LeaseState()
    let snapshots = SnapshotStore<AXUIElement>()
    private let startedAt = Date()
    var onShutdown: (@Sendable () -> Void)?

    private var version: String {
        (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String) ?? "0.1.0"
    }

    private var build: String {
        (Bundle.main.infoDictionary?["CUHelperBuild"] as? String) ?? "dev"
    }

    private func encode<T: Encodable>(_ value: T) throws -> JSONValue {
        let data = try JSONEncoder().encode(value)
        return try JSONDecoder().decode(JSONValue.self, from: data)
    }

    private func decode<T: Decodable>(_ type: T.Type, _ params: JSONValue?) throws -> T {
        let data = try JSONEncoder().encode(params ?? .object([:]))
        do {
            return try JSONDecoder().decode(type, from: data)
        } catch {
            throw RPCError(code: "invalid_request", message: "Invalid parameters for request: \(error.localizedDescription)")
        }
    }

    private func string(_ key: String, from params: JSONValue?) -> String? {
        params?.objectValue?[key]?.stringValue
    }

    private func permissionsJSON() throws -> JSONValue {
        try encode(Permissions.status())
    }

    func handle(method: String, params: JSONValue?) async -> Result<JSONValue, RPCError> {
        do {
            switch method {
            case "ping":
                let status = Permissions.status()
                return .success(.object([
                    "version": .string(version),
                    "build": .string(build),
                    "pid": .number(Double(getpid())),
                    "uptimeSeconds": .number(Date().timeIntervalSince(startedAt)),
                    "permissions": try encode(status),
                ]))

            case "permissions.status":
                return .success(try permissionsJSON())

            case "permissions.request":
                Permissions.requestAccessibility()
                _ = Permissions.requestScreenRecording()
                return .success(try permissionsJSON())

            case "permissions.openSettings":
                guard let which = string("which", from: params) else {
                    throw RPCError(code: "invalid_request", message: "permissions.openSettings needs which")
                }
                try Permissions.openSettings(which: which)
                return .success(.object(["ok": .bool(true)]))

            case "apps.list":
                return .success(.object(["apps": try encode(Inventory.runningApps())]))

            case "app.resolve":
                guard let app = string("app", from: params) else {
                    throw RPCError(code: "invalid_request", message: "app.resolve needs app")
                }
                return .success(try encode(Inventory.resolveApp(app)))

            case "app.open":
                guard let lease = string("lease", from: params) else {
                    throw RPCError(code: "invalid_request", message: "app.open needs lease")
                }
                guard let app = string("app", from: params) else {
                    throw RPCError(code: "invalid_request", message: "app.open needs app")
                }
                let target = try await Inventory.openApp(lease: lease, appSpec: app, leaseState: leaseState)
                return .success(try encode(target))

            case "app.activate":
                guard let lease = string("lease", from: params) else {
                    throw RPCError(code: "invalid_request", message: "app.activate needs lease")
                }
                try Inventory.activate(lease: lease, leaseState: leaseState)
                return .success(.object(["ok": .bool(true)]))

            case "release":
                if let lease = string("lease", from: params) {
                    leaseState.removeTarget(for: lease)
                    snapshots.release(lease: lease)
                }
                return .success(.object(["ok": .bool(true)]))

            case "shutdown":
                let callback = onShutdown
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) {
                    callback?()
                }
                return .success(.object(["ok": .bool(true)]))

            default:
                return .failure(RPCError(code: "method_not_found", message: "Unknown helper method: \(method)"))
            }
        } catch let error as RPCError {
            return .failure(error)
        } catch {
            return .failure(RPCError(code: "helper_error", message: error.localizedDescription))
        }
    }
}
