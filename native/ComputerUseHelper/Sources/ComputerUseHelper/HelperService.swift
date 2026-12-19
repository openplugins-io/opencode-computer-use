import Foundation
import AppKit
import ApplicationServices
import CoreGraphics
import ComputerUseCore

struct ObserveParams: Decodable {
    var lease: String
    var app: String?
    var window: String?
    var tree: String?
    var screenshot: Bool?
    var maxElements: Int?
}

struct FrameParams: Decodable {
    var lease: String
    var maxWidth: Int?
}

@MainActor
final class HelperService {
    let leaseState = LeaseState()
    let snapshots = SnapshotStore<AXUIElement>()
    let overlay = OverlayManager()
    let pidSerializer = PidSerializer()
    private let startedAt = Date()
    private var cleanupTask: Task<Void, Never>?
    var onShutdown: (@Sendable () -> Void)?

    init() {
        cleanupTask = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 60_000_000_000)
                guard let self else { return }
                self.cleanupStaleLeases()
            }
        }
    }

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

    private func withPidLock<T: Sendable>(
        _ key: PidSerializer.Key,
        _ operation: () async throws -> T
    ) async rethrows -> T {
        await pidSerializer.acquire(key)
        do {
            let value = try await operation()
            await pidSerializer.release(key)
            return value
        } catch {
            await pidSerializer.release(key)
            throw error
        }
    }

    private func pidKey(_ pid: Int32?, fallback: String) -> PidSerializer.Key {
        if let pid { return .pid(pid) }
        return .named(fallback)
    }

    private func observeLockKey(_ params: ObserveParams) -> PidSerializer.Key {
        let lease = params.lease.trimmingCharacters(in: .whitespacesAndNewlines)
        if let appSpec = params.app,
           let resolved = try? Inventory.resolveApp(appSpec),
           resolved.running,
           let pid = resolved.pid {
            return .pid(pid)
        }
        if let target = leaseState.target(for: lease) {
            return .pid(target.pid)
        }
        return .named("observe:\(lease)")
    }

    private func cleanupStaleLeases() {
        for lease in leaseState.cleanupStale() {
            snapshots.release(lease: lease)
            overlay.release(lease: lease)
        }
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
                let activateKey = pidKey(leaseState.target(for: lease)?.pid, fallback: "activate:\(lease)")
                try await withPidLock(activateKey) {
                    try Inventory.activate(lease: lease, leaseState: leaseState)
                }
                return .success(.object(["ok": .bool(true)]))

            case "observe":
                let observeParams = try decode(ObserveParams.self, params)
                let observeKey = observeLockKey(observeParams)
                let observation = try await withPidLock(observeKey) {
                    try await ObservationEngine.observe(
                        observeParams,
                        snapshots: snapshots,
                        leaseState: leaseState,
                        overlay: overlay
                    )
                }
                return .success(try encode(observation))

            case "frame":
                let frameParams = try decode(FrameParams.self, params)
                let lease = frameParams.lease.trimmingCharacters(in: .whitespacesAndNewlines)
                let frameKey = pidKey(leaseState.target(for: lease)?.pid, fallback: "frame:\(lease)")
                let frame = try await withPidLock(frameKey) {
                    try await ObservationEngine.frame(frameParams, leaseState: leaseState)
                }
                return .success(try encode(frame))

            case "preflight":
                let preflightParams = try decode(PreflightParams.self, params)
                let lease = preflightParams.lease.trimmingCharacters(in: .whitespacesAndNewlines)
                let preflightKey = pidKey(leaseState.target(for: lease)?.pid, fallback: "preflight:\(lease)")
                let result = try await withPidLock(preflightKey) {
                    try await PreflightService.preflight(
                        preflightParams,
                        snapshots: snapshots,
                        leaseState: leaseState
                    )
                }
                return .success(try encode(result))

            case "act":
                let actParams = try decode(ActParams.self, params)
                let lease = actParams.lease.trimmingCharacters(in: .whitespacesAndNewlines)
                let actKey = pidKey(leaseState.target(for: lease)?.pid, fallback: "act:\(lease)")
                let result = try await withPidLock(actKey) {
                    try await ActionService.act(
                        actParams,
                        snapshots: snapshots,
                        leaseState: leaseState,
                        overlay: overlay
                    )
                }
                return .success(try encode(result))

            case "overlay.configure":
                guard let lease = string("lease", from: params), !lease.isEmpty else {
                    throw RPCError(code: "invalid_request", message: "overlay.configure needs lease")
                }
                guard let enabled = params?.objectValue?["enabled"]?.boolValue else {
                    throw RPCError(code: "invalid_request", message: "overlay.configure needs enabled")
                }
                overlay.configure(lease: lease, enabled: enabled, leaseState: leaseState)
                return .success(.object(["ok": .bool(true)]))

            case "release":
                if let lease = string("lease", from: params) {
                    let releaseKey = pidKey(leaseState.target(for: lease)?.pid, fallback: "release:\(lease)")
                    await withPidLock(releaseKey) {
                        overlay.release(lease: lease)
                        leaseState.removeTarget(for: lease)
                        snapshots.release(lease: lease)
                    }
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

struct AppScope {
    let pid: Int32
    let bundleId: String
    let appName: String
    let identity: String
}

private struct ResolvedTarget {
    let scope: AppScope
    let window: WindowInfo
    let scale: Double

    var snapshotIdentity: String {
        "\(scope.pid):\(scope.identity):\(window.windowId):\(scope.bundleId)"
    }

    func targetInfo(title: String) -> HelperTargetInfo {
        HelperTargetInfo(
            bundleId: scope.bundleId,
            appName: scope.appName,
            pid: scope.pid,
            processStartIdentity: scope.identity,
            windowId: window.windowId,
            title: title,
            logicalWidth: window.bounds.width,
            logicalHeight: window.bounds.height,
            originX: window.bounds.x,
            originY: window.bounds.y,
            scale: scale
        )
    }
}

private enum TreeMode {
    case compact
    case full
    case none
}

/// Nonisolated async entry points: heavy AX traversal and ScreenCaptureKit work run off the main actor
/// so `ping` and other fast requests stay responsive while an observation is in flight.
enum ObservationEngine {
    static let snapshotMaxLongEdge: Double = 1600
    static let defaultFrameWidth: Int = 960

    static func observe(
        _ params: ObserveParams,
        snapshots: SnapshotStore<AXUIElement>,
        leaseState: LeaseState,
        overlay: OverlayManager
    ) async throws -> ObservationResult {
        let lease = params.lease.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !lease.isEmpty else {
            throw RPCError(code: "invalid_request", message: "lease must be a non-empty string")
        }

        let treeMode: TreeMode
        switch (params.tree ?? "compact").trimmingCharacters(in: .whitespacesAndNewlines) {
        case "compact": treeMode = .compact
        case "full": treeMode = .full
        case "none": treeMode = .none
        default:
            throw RPCError(code: "invalid_request", message: "tree must be compact, full, or none")
        }

        let screenshot = params.screenshot ?? true
        if let maxElements = params.maxElements, !(1...1000).contains(maxElements) {
            throw RPCError(code: "invalid_request", message: "maxElements must be between 1 and 1000")
        }
        if let app = params.app, app.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            throw RPCError(code: "invalid_request", message: "app must not be empty")
        }
        if let window = params.window, window.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            throw RPCError(code: "invalid_request", message: "window must not be empty")
        }

        if screenshot && !CGPreflightScreenCaptureAccess() {
            throw permissionMissing("screenRecording")
        }
        if treeMode != .none && !AXIsProcessTrusted() {
            throw permissionMissing("accessibility")
        }

        let resolved = try resolveObserveTarget(
            lease: lease,
            appSpec: params.app,
            windowSelector: params.window,
            leaseState: leaseState
        )

        var image: ObservationImage?
        if screenshot {
            let captured = try await Capture.captureWindowImage(
                windowId: resolved.window.windowId,
                pid: resolved.scope.pid,
                logicalWidth: resolved.window.bounds.width,
                logicalHeight: resolved.window.bounds.height,
                sizing: .maxLongEdge(snapshotMaxLongEdge),
                format: .png
            )
            image = ObservationImage(
                pngBase64: captured.data.base64EncodedString(),
                imageWidth: captured.pixelWidth,
                imageHeight: captured.pixelHeight,
                logicalWidth: resolved.window.bounds.width,
                logicalHeight: resolved.window.bounds.height
            )
        }

        var treeText = ""
        var elements: [ObservationElement] = []
        var refs: [String: AXUIElement] = [:]
        var truncated = false
        var omitted = 0
        var secureFieldFocused = false
        var hasSecureFields = false
        var systemDialog = AXReader.isHandoffBundle(resolved.scope.bundleId)
        var finalTitle = resolved.window.title

        if treeMode != .none {
            let baseLimits: TreeLimits = treeMode == .full ? .full : .compact
            let limits: TreeLimits
            if let maxElements = params.maxElements {
                limits = TreeLimits(maxNodes: min(maxElements, 1000), maxChars: baseLimits.maxChars)
            } else {
                limits = baseLimits
            }
            let read = AXReader.readWindow(
                pid: resolved.scope.pid,
                bundleId: resolved.scope.bundleId,
                windowId: resolved.window.windowId,
                expectedBounds: resolved.window.bounds,
                expectedTitle: resolved.window.title
            )
            if let axTitle = read.windowTitle, !axTitle.isEmpty {
                finalTitle = axTitle
            }
            let reduced = reduceAXTree(root: read.root, windowBounds: resolved.window.bounds, limits: limits)
            treeText = reduced.text
            elements = reduced.elements.map { ObservationElement($0, windowBounds: resolved.window.bounds) }
            truncated = reduced.truncated
            omitted = reduced.omitted
            if read.rawTruncated {
                truncated = true
                let note = "… tree truncated by AX safety limit"
                treeText = treeText.isEmpty ? note : treeText + "\n" + note
            }
            for element in reduced.elements {
                if let sourceId = element.sourceId, sourceId >= 0, sourceId < read.rawElements.count {
                    refs[element.ref] = read.rawElements[sourceId]
                }
            }
            secureFieldFocused = read.focusedRole == "AXSecureTextField"
                || read.focusedSubrole == "AXSecureTextField"
                || reduced.elements.contains { $0.secure && $0.focused }
            hasSecureFields = read.hasSecureFields || reduced.elements.contains { $0.secure }
            systemDialog = read.windowSubrole == "AXSystemDialog"
                || AXReader.isHandoffBundle(resolved.scope.bundleId)
        }

        let target = resolved.targetInfo(title: finalTitle)
        let leaseTarget = LeaseTarget(
            pid: resolved.scope.pid,
            processStartIdentity: resolved.scope.identity,
            bundleId: resolved.scope.bundleId,
            appName: resolved.scope.appName,
            windowId: resolved.window.windowId,
            windowTitle: finalTitle,
            windowBounds: resolved.window.bounds,
            scale: resolved.scale
        )
        let snapshot = snapshots.storeSnapshot(
            lease: lease,
            targetIdentity: resolved.snapshotIdentity,
            windowId: resolved.window.windowId,
            windowBounds: resolved.window.bounds,
            refs: refs
        )
        leaseState.setTarget(leaseTarget, for: lease)
        leaseState.touch(lease)
        await overlay.targetChanged(lease: lease, target: leaseTarget, cursor: leaseState.cursor(for: lease))

        return ObservationResult(
            snapshotId: snapshot.id,
            target: target,
            treeText: treeText,
            elements: elements,
            truncated: truncated,
            omitted: omitted,
            secureFieldFocused: secureFieldFocused,
            hasSecureFields: hasSecureFields,
            systemDialog: systemDialog,
            image: image
        )
    }

    static func frame(_ params: FrameParams, leaseState: LeaseState) async throws -> FrameResult {
        let lease = params.lease.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !lease.isEmpty else {
            throw RPCError(code: "invalid_request", message: "lease must be a non-empty string")
        }
        if let maxWidth = params.maxWidth, !(1...4096).contains(maxWidth) {
            throw RPCError(code: "invalid_request", message: "maxWidth must be between 1 and 4096")
        }
        guard let target = leaseState.target(for: lease) else {
            throw RPCError(code: "no_target", message: "No target is open for lease \(lease); call app.open or observe first")
        }
        let scope = try verifiedScope(for: target)
        guard let window = Inventory.window(pid: scope.pid, windowId: target.windowId, onScreenOnly: true) else {
            throw RPCError(code: "window_not_found", message: "The target window for \(target.appName) is no longer available")
        }
        guard CGPreflightScreenCaptureAccess() else {
            throw permissionMissing("screenRecording")
        }
        let captured = try await Capture.captureWindowImage(
            windowId: window.windowId,
            pid: scope.pid,
            logicalWidth: window.bounds.width,
            logicalHeight: window.bounds.height,
            sizing: .maxWidth(Double(params.maxWidth ?? defaultFrameWidth)),
            format: .jpeg
        )
        return FrameResult(
            jpegBase64: captured.data.base64EncodedString(),
            width: captured.pixelWidth,
            height: captured.pixelHeight,
            logicalWidth: window.bounds.width,
            logicalHeight: window.bounds.height,
            cursor: leaseState.cursor(for: lease)
        )
    }

    // MARK: - Target resolution

    private static func resolveObserveTarget(
        lease: String,
        appSpec: String?,
        windowSelector: String?,
        leaseState: LeaseState
    ) throws -> ResolvedTarget {
        let existingLeaseTarget = leaseState.target(for: lease)
        var scope: AppScope?
        if let appSpec {
            scope = try runningScope(appSpec: appSpec)
        } else if let existingLeaseTarget {
            scope = try verifiedScope(for: existingLeaseTarget)
        }

        if let rawSelector = windowSelector {
            let selector = rawSelector.trimmingCharacters(in: .whitespacesAndNewlines)
            if !selector.isEmpty, selector.allSatisfy({ $0.isNumber }) {
                guard let windowId = UInt32(selector), windowId > 0 else {
                    throw RPCError(code: "window_not_found", message: "No window with id \(selector)")
                }
                if let scope {
                    let windows = Inventory.normalWindows(forPid: scope.pid, onScreenOnly: true)
                    guard let match = windows.first(where: { $0.windowId == windowId }) else {
                        throw RPCError(code: "window_not_found", message: "No on-screen window \(windowId) for \(scope.appName)")
                    }
                    return try resolvedTarget(scope: scope, window: match)
                }
                let matches = Inventory.cgWindows(optionOnScreenOnly: true).filter { window in
                    window.layer == 0
                        && window.bounds.width > 1
                        && window.bounds.height > 1
                        && window.windowId == windowId
                }
                guard let match = matches.first else {
                    throw RPCError(code: "window_not_found", message: "No on-screen window with id \(windowId)")
                }
                let ownerScope = try scopeForWindowOwner(match)
                return try resolvedTarget(scope: ownerScope, window: match)
            }

            guard let scope else {
                throw RPCError(code: "no_target", message: "Pass app or open a target before selecting a window by title")
            }
            let windows = Inventory.normalWindows(forPid: scope.pid, onScreenOnly: true)
            let lowered = selector.lowercased()
            let matches = windows.filter { $0.title.lowercased().contains(lowered) }
            guard !matches.isEmpty else {
                throw RPCError(code: "window_not_found", message: "No window matching title '\(selector)' for \(scope.appName)")
            }
            let chosen = AXReader.preferredWindow(pid: scope.pid, windows: matches) ?? matches[0]
            return try resolvedTarget(scope: scope, window: chosen)
        }

        if appSpec != nil, let scope {
            let windows = Inventory.normalWindows(forPid: scope.pid, onScreenOnly: true)
            guard !windows.isEmpty else {
                throw RPCError(code: "window_not_found", message: "\(scope.appName) has no visible window")
            }
            let chosen = AXReader.preferredWindow(pid: scope.pid, windows: windows) ?? windows[0]
            return try resolvedTarget(scope: scope, window: chosen)
        }

        guard let existingLeaseTarget, let scope else {
            throw RPCError(code: "no_target", message: "No target is open for lease \(lease); call app.open or pass app/window")
        }
        guard let match = Inventory.window(pid: scope.pid, windowId: existingLeaseTarget.windowId, onScreenOnly: true) else {
            throw RPCError(code: "window_not_found", message: "The target window for \(existingLeaseTarget.appName) is no longer available")
        }
        return try resolvedTarget(scope: scope, window: match)
    }

    private static func resolvedTarget(scope: AppScope, window: WindowInfo) throws -> ResolvedTarget {
        guard window.pid == scope.pid, window.layer == 0, window.bounds.width > 1, window.bounds.height > 1 else {
            throw RPCError(code: "window_not_found", message: "Window \(window.windowId) is not a valid normal window")
        }
        let scale = Double(Inventory.backingScale(for: window.bounds))
        return ResolvedTarget(scope: scope, window: window, scale: scale)
    }

    private static func runningScope(appSpec: String) throws -> AppScope {
        let resolved = try Inventory.resolveApp(appSpec)
        guard resolved.running, let pid = resolved.pid else {
            throw RPCError(code: "app_not_running", message: "\(resolved.name) is not running; call open first")
        }
        guard let app = NSRunningApplication(processIdentifier: pid) else {
            throw RPCError(code: "app_not_running", message: "\(resolved.name) is no longer running")
        }
        let bundleId = app.bundleIdentifier ?? resolved.bundleId
        return AppScope(
            pid: pid,
            bundleId: bundleId,
            appName: app.localizedName ?? resolved.name,
            identity: Inventory.processStartIdentity(pid: pid)
        )
    }

    private static func scopeForWindowOwner(_ window: WindowInfo) throws -> AppScope {
        guard let app = NSRunningApplication(processIdentifier: window.pid) else {
            throw RPCError(code: "app_not_running", message: "The window's app is no longer running")
        }
        let bundleId = app.bundleIdentifier ?? "pid:\(window.pid)"
        return AppScope(
            pid: window.pid,
            bundleId: bundleId,
            appName: app.localizedName ?? window.ownerName,
            identity: Inventory.processStartIdentity(pid: window.pid)
        )
    }

    private static func verifiedScope(for target: LeaseTarget) throws -> AppScope {
        guard let app = NSRunningApplication(processIdentifier: target.pid) else {
            throw RPCError(code: "app_not_running", message: "\(target.appName) is no longer running")
        }
        let bundleId = app.bundleIdentifier ?? target.bundleId
        guard bundleId == target.bundleId else {
            throw RPCError(code: "target_changed", message: "The target app changed; observe again")
        }
        let currentIdentity = Inventory.processStartIdentity(pid: target.pid)
        guard identitiesMatch(currentIdentity, target.processStartIdentity) else {
            throw RPCError(code: "target_changed", message: "\(target.appName) was relaunched; observe again")
        }
        return AppScope(
            pid: target.pid,
            bundleId: target.bundleId,
            appName: app.localizedName ?? target.appName,
            identity: target.processStartIdentity
        )
    }

    static func identitiesMatch(_ lhs: String, _ rhs: String) -> Bool {
        if lhs == rhs { return true }
        func parse(_ value: String) -> (pid: Int32, time: Double)? {
            let parts = value.split(separator: ":", maxSplits: 1).map(String.init)
            guard parts.count == 2, let pid = Int32(parts[0]), let time = Double(parts[1]) else { return nil }
            return (pid, time)
        }
        guard let left = parse(lhs), let right = parse(rhs), left.pid == right.pid else { return false }
        return abs(left.time - right.time) < 1.0
    }

    static func permissionMissing(_ permission: String) -> RPCError {
        let message: String
        switch permission {
        case "accessibility":
            message = "Accessibility permission is missing. Open System Settings > Privacy & Security > Device Control and Data Access (Accessibility), enable 'ComputerUseHelper' (OpenCode Computer Use), then try again."
        default:
            message = "Screen Recording permission is missing. Open System Settings > Privacy & Security > Screen & System Audio Recording, enable 'ComputerUseHelper' (OpenCode Computer Use), then try again."
        }
        return RPCError(
            code: "permission_missing",
            message: message,
            details: ["permission": .string(permission)]
        )
    }
}
