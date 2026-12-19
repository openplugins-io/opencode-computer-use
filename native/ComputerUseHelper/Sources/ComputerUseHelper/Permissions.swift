import Foundation
import AppKit
import ApplicationServices
import CoreGraphics
import ComputerUseCore

@MainActor
enum Permissions {
    static func status() -> PermissionStatus {
        PermissionStatus(
            accessibility: AXIsProcessTrusted(),
            screenRecording: CGPreflightScreenCaptureAccess()
        )
    }

    @discardableResult
    static func requestAccessibility() -> Bool {
        // Equivalent to kAXTrustedCheckOptionPrompt ("AXTrustedCheckOptionPrompt");
        // the SDK global is not concurrency-safe under Swift 6.
        let options = ["AXTrustedCheckOptionPrompt": true] as CFDictionary
        return AXIsProcessTrustedWithOptions(options)
    }

    @discardableResult
    static func requestScreenRecording() -> Bool {
        CGRequestScreenCaptureAccess()
    }

    static func openSettings(which: String) throws {
        let pane: String
        switch which {
        case "accessibility":
            pane = "Privacy_Accessibility"
        case "screenRecording":
            pane = "Privacy_ScreenCapture"
        default:
            throw RPCError(code: "invalid_request", message: "which must be accessibility or screenRecording")
        }
        guard let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?\(pane)") else {
            throw RPCError(code: "helper_error", message: "Could not build System Settings URL")
        }
        NSWorkspace.shared.open(url)
    }
}
