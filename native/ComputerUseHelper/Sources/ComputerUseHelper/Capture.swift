import Foundation
import CoreGraphics
import ImageIO
import ScreenCaptureKit
import ComputerUseCore

enum CaptureSizing {
    case maxLongEdge(Double)
    case maxWidth(Double)
}

enum CaptureFormat {
    case png
    case jpeg
}

struct CapturedImage {
    let data: Data
    let pixelWidth: Int
    let pixelHeight: Int
}

enum Capture {
    static func captureWindowImage(
        windowId: UInt32,
        pid: Int32,
        logicalWidth: Double,
        logicalHeight: Double,
        sizing: CaptureSizing,
        format: CaptureFormat
    ) async throws -> CapturedImage {
        guard CGPreflightScreenCaptureAccess() else {
            throw screenRecordingPermissionError()
        }

        let output: (width: Int, height: Int)
        switch sizing {
        case .maxLongEdge(let limit):
            output = Geometry.imageScaledSize(logical: (logicalWidth, logicalHeight), maxLongEdge: limit)
        case .maxWidth(let limit):
            output = Geometry.frameImageSize(logical: (logicalWidth, logicalHeight), maxWidth: limit)
        }
        let outputWidth = max(1, output.width)
        let outputHeight = max(1, output.height)

        let window = try await findWindow(windowId: windowId, pid: pid)
        let filter = SCContentFilter(desktopIndependentWindow: window)
        let configuration = SCStreamConfiguration()
        configuration.width = outputWidth
        configuration.height = outputHeight
        configuration.showsCursor = false
        configuration.capturesAudio = false
        configuration.scalesToFit = true
        configuration.ignoreShadowsSingleWindow = true

        let captured: CGImage
        do {
            captured = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
        } catch {
            throw mapCaptureError(error)
        }

        let rendered = try render(captured, width: outputWidth, height: outputHeight)
        let data = try encode(rendered, format: format)
        return CapturedImage(data: data, pixelWidth: outputWidth, pixelHeight: outputHeight)
    }

    private static func findWindow(windowId: UInt32, pid: Int32) async throws -> SCWindow {
        for attempt in 0..<2 {
            do {
                let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
                if let match = content.windows.first(where: { window in
                    guard window.windowID == windowId else { return false }
                    guard let owner = window.owningApplication else { return true }
                    return owner.processID == pid
                }) {
                    return match
                }
            } catch {
                throw mapCaptureError(error)
            }
            if attempt == 0 {
                try? await Task.sleep(nanoseconds: 150_000_000)
            }
        }
        throw RPCError(code: "capture_failed", message: "Window \(windowId) is not available to ScreenCaptureKit")
    }

    private static func mapCaptureError(_ error: Error) -> RPCError {
        if !CGPreflightScreenCaptureAccess() {
            return screenRecordingPermissionError()
        }
        let nsError = error as NSError
        if nsError.domain == SCStreamErrorDomain {
            // SCStreamErrorUserDeclined (-3801) / SCStreamErrorMissingEntitlements (-3803)
            if nsError.code == -3801 || nsError.code == -3803 {
                return screenRecordingPermissionError()
            }
        }
        return RPCError(
            code: "capture_failed",
            message: "ScreenCaptureKit capture failed: \(nsError.localizedDescription)",
            details: ["domain": .string(nsError.domain), "code": .number(Double(nsError.code))]
        )
    }

    private static func screenRecordingPermissionError() -> RPCError {
        RPCError(
            code: "permission_missing",
            message: "Screen Recording permission is missing. Open System Settings > Privacy & Security > Screen & System Audio Recording, enable 'ComputerUseHelper' (OpenCode Computer Use), then try again.",
            details: ["permission": .string("screenRecording")]
        )
    }

    private static func render(_ image: CGImage, width: Int, height: Int) throws -> CGImage {
        if image.width == width && image.height == height {
            return image
        }
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
        guard let context = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: bitmapInfo
        ) else {
            throw RPCError(code: "capture_failed", message: "Could not create image rendering context")
        }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        guard let result = context.makeImage() else {
            throw RPCError(code: "capture_failed", message: "Could not render captured image")
        }
        return result
    }

    private static func encode(_ image: CGImage, format: CaptureFormat) throws -> Data {
        let data = NSMutableData()
        let type: CFString
        let properties: CFDictionary?
        switch format {
        case .png:
            type = "public.png" as CFString
            properties = nil
        case .jpeg:
            type = "public.jpeg" as CFString
            properties = [kCGImageDestinationLossyCompressionQuality: 0.65] as CFDictionary
        }
        guard let destination = CGImageDestinationCreateWithData(data, type, 1, nil) else {
            throw RPCError(code: "capture_failed", message: "Could not create image encoder")
        }
        CGImageDestinationAddImage(destination, image, properties)
        guard CGImageDestinationFinalize(destination) else {
            throw RPCError(code: "capture_failed", message: "Could not encode captured image")
        }
        return data as Data
    }
}
