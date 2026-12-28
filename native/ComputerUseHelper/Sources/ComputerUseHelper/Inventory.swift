import Foundation
import AppKit
import CoreGraphics
import ComputerUseCore

struct WindowInfo: Sendable {
    let windowId: UInt32
    let pid: Int32
    let title: String
    let bounds: Rect2D
    let layer: Int
    let onScreen: Bool
    let ownerName: String
}

enum Inventory {
    static func processStartIdentity(pid: Int32) -> String {
        let launch = NSRunningApplication(processIdentifier: pid)?.launchDate?.timeIntervalSince1970 ?? 0
        return "\(pid):\(launch)"
    }

    static func cgWindows(optionOnScreenOnly: Bool) -> [WindowInfo] {
        let options: CGWindowListOption = optionOnScreenOnly
            ? [.optionOnScreenOnly, .excludeDesktopElements]
            : [.optionAll, .excludeDesktopElements]
        guard let raw = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] else {
            return []
        }
        return raw.compactMap { info in
            guard let windowNumber = info[kCGWindowNumber as String] as? NSNumber,
                  let ownerPID = info[kCGWindowOwnerPID as String] as? NSNumber,
                  let boundsDict = info[kCGWindowBounds as String] as? NSDictionary,
                  let bounds = CGRect(dictionaryRepresentation: boundsDict) else {
                return nil
            }
            let layer = (info[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0
            let title = (info[kCGWindowName as String] as? String)
                ?? (info[kCGWindowOwnerName as String] as? String)
                ?? ""
            let ownerName = (info[kCGWindowOwnerName as String] as? String) ?? ""
            let onScreen = (info[kCGWindowIsOnscreen as String] as? NSNumber)?.boolValue ?? false
            return WindowInfo(
                windowId: windowNumber.uint32Value,
                pid: ownerPID.int32Value,
                title: title,
                bounds: Rect2D(cgRect: bounds),
                layer: layer,
                onScreen: onScreen,
                ownerName: ownerName
            )
        }
    }

    static func normalWindows(forPid pid: Int32, onScreenOnly: Bool = true) -> [WindowInfo] {
        cgWindows(optionOnScreenOnly: onScreenOnly).filter { info in
            info.pid == pid
                && info.layer == 0
                && info.bounds.width > 1
                && info.bounds.height > 1
                && (!onScreenOnly || info.onScreen)
        }
    }

    static func backingScale(for bounds: Rect2D) -> CGFloat {
        let center = CGPoint(x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2)
        return NSScreen.screens.first(where: { screen in
            screen.frame.contains(center)
        })?.backingScaleFactor ?? NSScreen.main?.backingScaleFactor ?? 2.0
    }

    static func window(pid: Int32, windowId: UInt32, onScreenOnly: Bool = true) -> WindowInfo? {
        normalWindows(forPid: pid, onScreenOnly: onScreenOnly).first { $0.windowId == windowId }
    }

    static func runningApps() -> [HelperAppInfo] {
        let apps = NSWorkspace.shared.runningApplications.filter { app in
            app.activationPolicy == .regular && app.processIdentifier != getpid()
        }
        return apps.compactMap { app in
            guard let bundleId = app.bundleIdentifier else { return nil }
            let pid = app.processIdentifier
            let windows = normalWindows(forPid: pid, onScreenOnly: true).map(\.windowId)
            return HelperAppInfo(
                bundleId: bundleId,
                name: app.localizedName ?? bundleId,
                pid: pid,
                processStartIdentity: processStartIdentity(pid: pid),
                active: app.isActive,
                hidden: app.isHidden,
                windowIds: windows
            )
        }
    }

    private static func bundleInfo(at path: String) -> (bundleId: String, name: String, path: String)? {
        let url = URL(fileURLWithPath: path)
        guard let bundle = Bundle(url: url),
              let bundleId = bundle.bundleIdentifier, !bundleId.isEmpty else {
            return nil
        }
        let display = bundle.localizedInfoDictionary?["CFBundleDisplayName"] as? String
        let nameValue = bundle.localizedInfoDictionary?["CFBundleName"] as? String
        let plainDisplay = bundle.infoDictionary?["CFBundleDisplayName"] as? String
        let plainName = bundle.infoDictionary?["CFBundleName"] as? String
        let name = [display, nameValue, plainDisplay, plainName]
            .compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty }
            ?? url.deletingPathExtension().lastPathComponent
        return (bundleId, name, path)
    }

    private static func runningApp(bundleId: String) -> NSRunningApplication? {
        NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
            .filter { $0.processIdentifier != getpid() }
            .sorted { lhs, rhs in
                if lhs.isActive != rhs.isActive { return lhs.isActive }
                return lhs.processIdentifier < rhs.processIdentifier
            }
            .first
    }

    private static func normalizedPath(_ url: URL) -> String {
        url.resolvingSymlinksInPath().standardizedFileURL.path
    }

    private static func runningAppMatchingPath(_ rawPath: String) -> NSRunningApplication? {
        let target = normalizedPath(URL(fileURLWithPath: rawPath))
        let running = NSWorkspace.shared.runningApplications.filter {
            $0.activationPolicy == .regular && $0.processIdentifier != getpid()
        }
        return running.first { app in
            if let executable = app.executableURL, normalizedPath(executable) == target { return true }
            if let bundle = app.bundleURL, normalizedPath(bundle) == target { return true }
            return false
        }
    }

    private static func installedAppPaths() -> [String] {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let directories = [
            "/Applications",
            "/Applications/Utilities",
            "/System/Applications",
            "/System/Applications/Utilities",
            "\(home)/Applications",
        ]
        var paths: [String] = []
        for directory in directories {
            guard let entries = try? FileManager.default.contentsOfDirectory(atPath: directory) else { continue }
            for entry in entries.sorted() where entry.lowercased().hasSuffix(".app") {
                paths.append("\(directory)/\(entry)")
            }
        }
        return paths
    }

    static func resolveApp(_ rawSpec: String) throws -> ResolvedApp {
        let spec = rawSpec.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !spec.isEmpty else {
            throw RPCError(code: "invalid_request", message: "app must be a non-empty name, bundle ID, pid:N, or .app path")
        }

        // Explicit .app path (or an executable path for a running non-bundle process).
        if spec.hasPrefix("/") || spec.hasPrefix("~") || spec.lowercased().hasSuffix(".app") {
            let path = (spec as NSString).expandingTildeInPath
            if let info = bundleInfo(at: path) {
                if let running = runningApp(bundleId: info.bundleId) {
                    return ResolvedApp(
                        bundleId: info.bundleId,
                        name: running.localizedName ?? info.name,
                        running: true,
                        pid: running.processIdentifier,
                        processStartIdentity: processStartIdentity(pid: running.processIdentifier),
                        appPath: running.bundleURL?.path ?? info.path
                    )
                }
                return ResolvedApp(bundleId: info.bundleId, name: info.name, running: false, appPath: info.path)
            }
            if let running = runningAppMatchingPath(path) {
                let pid = running.processIdentifier
                let bundleId = running.bundleIdentifier ?? "pid:\(pid)"
                return ResolvedApp(
                    bundleId: bundleId,
                    name: running.localizedName ?? URL(fileURLWithPath: path).lastPathComponent,
                    running: true,
                    pid: pid,
                    processStartIdentity: processStartIdentity(pid: pid),
                    appPath: running.executableURL?.path ?? path
                )
            }
            throw RPCError(code: "app_not_found", message: "Could not resolve app bundle at \(path)")
        }

        // pid:N
        if spec.lowercased().hasPrefix("pid:"), let pid = Int32(spec.dropFirst(4)) {
            guard let app = NSRunningApplication(processIdentifier: pid), app.processIdentifier != getpid() else {
                throw RPCError(code: "app_not_found", message: "No running app with pid \(pid)")
            }
            let bundleId = app.bundleIdentifier ?? "pid:\(pid)"
            return ResolvedApp(
                bundleId: bundleId,
                name: app.localizedName ?? bundleId,
                running: true,
                pid: pid,
                processStartIdentity: processStartIdentity(pid: pid),
                appPath: app.bundleURL?.path
            )
        }

        // Running apps by exact bundle ID or case-insensitive name.
        let running = NSWorkspace.shared.runningApplications.filter {
            $0.activationPolicy == .regular && $0.processIdentifier != getpid()
        }
        if let app = running.first(where: { $0.bundleIdentifier == spec }) {
            let bundleId = app.bundleIdentifier ?? spec
            return ResolvedApp(
                bundleId: bundleId,
                name: app.localizedName ?? bundleId,
                running: true,
                pid: app.processIdentifier,
                processStartIdentity: processStartIdentity(pid: app.processIdentifier),
                appPath: app.bundleURL?.path
            )
        }
        let lowered = spec.lowercased()
        if let app = running
            .filter({ ($0.localizedName ?? "").lowercased() == lowered })
            .sorted(by: { lhs, rhs in
                if lhs.isActive != rhs.isActive { return lhs.isActive }
                return lhs.processIdentifier < rhs.processIdentifier
            })
            .first {
            let bundleId = app.bundleIdentifier ?? spec
            return ResolvedApp(
                bundleId: bundleId,
                name: app.localizedName ?? bundleId,
                running: true,
                pid: app.processIdentifier,
                processStartIdentity: processStartIdentity(pid: app.processIdentifier),
                appPath: app.bundleURL?.path
            )
        }

        // Bundle ID lookup via LaunchServices.
        if spec.contains(".") && !spec.contains(" "),
           let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: spec),
           let info = bundleInfo(at: url.path) {
            if let app = runningApp(bundleId: info.bundleId) {
                return ResolvedApp(
                    bundleId: info.bundleId,
                    name: app.localizedName ?? info.name,
                    running: true,
                    pid: app.processIdentifier,
                    processStartIdentity: processStartIdentity(pid: app.processIdentifier),
                    appPath: app.bundleURL?.path ?? info.path
                )
            }
            return ResolvedApp(bundleId: info.bundleId, name: info.name, running: false, appPath: info.path)
        }

        // Installed apps by name.
        for path in installedAppPaths() {
            guard let info = bundleInfo(at: path) else { continue }
            let base = URL(fileURLWithPath: path).deletingPathExtension().lastPathComponent
            if base.lowercased() == lowered || info.name.lowercased() == lowered {
                if let app = runningApp(bundleId: info.bundleId) {
                    return ResolvedApp(
                        bundleId: info.bundleId,
                        name: app.localizedName ?? info.name,
                        running: true,
                        pid: app.processIdentifier,
                        processStartIdentity: processStartIdentity(pid: app.processIdentifier),
                        appPath: app.bundleURL?.path ?? info.path
                    )
                }
                return ResolvedApp(bundleId: info.bundleId, name: info.name, running: false, appPath: info.path)
            }
        }

        throw RPCError(code: "app_not_found", message: "Could not resolve app: \(spec)")
    }

    static func openApp(lease: String, appSpec: String, leaseState: LeaseState) async throws -> LeaseTarget {
        let resolved = try resolveApp(appSpec)
        var running: NSRunningApplication?

        if resolved.running, let pid = resolved.pid {
            running = NSRunningApplication(processIdentifier: pid)
            if running == nil {
                throw RPCError(code: "app_not_running", message: "\(resolved.name) is no longer running")
            }
        } else {
            guard let appPath = resolved.appPath else {
                throw RPCError(code: "app_not_found", message: "No application bundle found for \(resolved.name)")
            }
            let configuration = NSWorkspace.OpenConfiguration()
            configuration.activates = false
            configuration.createsNewApplicationInstance = false
            configuration.addsToRecentItems = false
            do {
                let launched = try await NSWorkspace.shared.openApplication(
                    at: URL(fileURLWithPath: appPath),
                    configuration: configuration
                )
                running = launched
            } catch {
                throw RPCError(code: "app_launch_failed", message: "Could not launch \(resolved.name): \(error.localizedDescription)")
            }
        }

        guard let app = running else {
            throw RPCError(code: "app_launch_failed", message: "Could not launch \(resolved.name)")
        }
        let pid = app.processIdentifier
        let bundleId = app.bundleIdentifier ?? resolved.bundleId
        let appName = app.localizedName ?? resolved.name
        let identity = processStartIdentity(pid: pid)

        let deadline = Date().addingTimeInterval(10)
        var chosen: WindowInfo?
        while Date() < deadline {
            if let window = normalWindows(forPid: pid, onScreenOnly: true).first {
                chosen = window
                break
            }
            try? await Task.sleep(nanoseconds: 100_000_000)
            if NSRunningApplication(processIdentifier: pid) == nil {
                throw RPCError(code: "app_not_running", message: "\(appName) quit before opening a window")
            }
        }
        guard let window = chosen else {
            throw RPCError(
                code: "window_not_found",
                message: "\(appName) is running but no normal window appeared within 10s"
            )
        }
        let scale = backingScale(for: window.bounds)

        let target = LeaseTarget(
            pid: pid,
            processStartIdentity: identity,
            bundleId: bundleId,
            appName: appName,
            windowId: window.windowId,
            windowTitle: window.title,
            windowBounds: window.bounds,
            scale: Double(scale)
        )
        leaseState.setTarget(target, for: lease)
        return target
    }

    static func activate(lease: String, leaseState: LeaseState) throws {
        guard let target = leaseState.target(for: lease) else {
            throw RPCError(code: "no_target", message: "No target app for lease \(lease)")
        }
        guard NSRunningApplication(processIdentifier: target.pid) != nil else {
            throw RPCError(code: "app_not_running", message: "\(target.appName) is no longer running")
        }
        do {
            try Foreground.activate(pid: target.pid)
        } catch let error as RPCError {
            throw RPCError(
                code: error.code,
                message: "Could not bring \(target.appName) to the front: \(error.message)"
            )
        }
    }
}
