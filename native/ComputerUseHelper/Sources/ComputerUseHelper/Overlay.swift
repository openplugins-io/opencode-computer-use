import Foundation
import AppKit
import ComputerUseCore

@MainActor
final class OverlayManager {
    @MainActor
    private final class Entry {
        let panel: OverlayPanel
        let view: OverlayView
        var fadeWorkItem: DispatchWorkItem?

        init() {
            view = OverlayView(frame: .zero)
            panel = OverlayPanel(
                contentRect: .zero,
                styleMask: [.borderless, .nonactivatingPanel],
                backing: .buffered,
                defer: false
            )
            panel.isOpaque = false
            panel.backgroundColor = .clear
            panel.ignoresMouseEvents = true
            panel.hasShadow = false
            panel.level = .floating
            panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
            panel.hidesOnDeactivate = false
            panel.animationBehavior = .none
            panel.isReleasedWhenClosed = false
            panel.contentView = view
            panel.alphaValue = 0
        }
    }

    private var enabledLeases: Set<String> = []
    private var entries: [String: Entry] = [:]

    func configure(lease: String, enabled: Bool, leaseState: LeaseState) {
        if enabled {
            enabledLeases.insert(lease)
            if let target = leaseState.target(for: lease) {
                update(lease: lease, target: target, cursor: leaseState.cursor(for: lease))
            }
        } else {
            enabledLeases.remove(lease)
            hide(lease: lease)
        }
    }

    func targetChanged(lease: String, target: LeaseTarget, cursor: HelperCursor?) {
        guard enabledLeases.contains(lease) else { return }
        update(lease: lease, target: target, cursor: cursor)
    }

    func cursorChanged(lease: String, target: LeaseTarget, cursor: HelperCursor) {
        guard enabledLeases.contains(lease) else { return }
        update(lease: lease, target: target, cursor: cursor)
    }

    func release(lease: String) {
        enabledLeases.remove(lease)
        guard let entry = entries.removeValue(forKey: lease) else { return }
        entry.fadeWorkItem?.cancel()
        entry.fadeWorkItem = nil
        entry.panel.orderOut(nil)
        entry.panel.close()
    }

    func releaseAll() {
        for lease in Array(entries.keys) {
            release(lease: lease)
        }
        enabledLeases.removeAll()
    }

    private func hide(lease: String) {
        guard let entry = entries[lease] else { return }
        entry.fadeWorkItem?.cancel()
        entry.fadeWorkItem = nil
        entry.panel.orderOut(nil)
    }

    private func update(lease: String, target: LeaseTarget, cursor: HelperCursor?) {
        guard enabledLeases.contains(lease) else { return }
        guard let window = Inventory.window(pid: target.pid, windowId: target.windowId, onScreenOnly: true) else {
            hide(lease: lease)
            return
        }
        let entry = entries[lease] ?? makeEntry(for: lease)
        let bounds = window.bounds
        entry.panel.setFrame(appKitFrame(for: bounds), display: true)
        entry.view.windowSize = (bounds.width, bounds.height)
        entry.view.cursor = cursor.map { Point2D(x: $0.x, y: $0.y) }
        entry.view.needsDisplay = true
        entry.panel.alphaValue = 1.0
        entry.panel.orderFrontRegardless()

        entry.fadeWorkItem?.cancel()
        let work = DispatchWorkItem { [weak entry] in
            guard let entry else { return }
            NSAnimationContext.runAnimationGroup { context in
                context.duration = 0.35
                entry.panel.animator().alphaValue = 0.0
            }
        }
        entry.fadeWorkItem = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.0, execute: work)
    }

    private func makeEntry(for lease: String) -> Entry {
        let entry = Entry()
        entries[lease] = entry
        return entry
    }

    private func appKitFrame(for bounds: Rect2D) -> NSRect {
        let primaryHeight = NSScreen.screens.first(where: { $0.frame.origin == .zero })?.frame.height
            ?? NSScreen.screens.first?.frame.height
            ?? 0
        return NSRect(
            x: bounds.x,
            y: primaryHeight - (bounds.y + bounds.height),
            width: bounds.width,
            height: bounds.height
        )
    }
}

private final class OverlayPanel: NSPanel {
    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }
}

private final class OverlayView: NSView {
    var windowSize: (width: Double, height: Double) = (0, 0)
    var cursor: Point2D?

    override var isFlipped: Bool { true }
    override func hitTest(_ point: NSPoint) -> NSView? { nil }

    override func draw(_ dirtyRect: NSRect) {
        super.draw(dirtyRect)
        let insetRect = bounds.insetBy(dx: 1.5, dy: 1.5)
        let border = NSBezierPath(roundedRect: insetRect, xRadius: 10, yRadius: 10)
        border.lineWidth = 2.0
        NSColor.controlAccentColor.withAlphaComponent(0.9).setStroke()
        border.stroke()

        if let cursor {
            drawCursor(at: NSPoint(x: cursor.x, y: cursor.y))
        }
    }

    private func drawCursor(at point: NSPoint) {
        let arrow = NSBezierPath()
        arrow.move(to: NSPoint(x: point.x, y: point.y))
        arrow.line(to: NSPoint(x: point.x, y: point.y + 18))
        arrow.line(to: NSPoint(x: point.x + 5, y: point.y + 13.5))
        arrow.line(to: NSPoint(x: point.x + 9.5, y: point.y + 22))
        arrow.line(to: NSPoint(x: point.x + 12.5, y: point.y + 20.5))
        arrow.line(to: NSPoint(x: point.x + 8, y: point.y + 12))
        arrow.line(to: NSPoint(x: point.x + 15, y: point.y + 12))
        arrow.close()
        NSColor.controlAccentColor.setFill()
        NSColor.white.setStroke()
        arrow.lineWidth = 1.5
        arrow.fill()
        arrow.stroke()

        let text = "OpenCode" as NSString
        let attributes: [NSAttributedString.Key: Any] = [
            .font: NSFont.systemFont(ofSize: 11, weight: .semibold),
            .foregroundColor: NSColor.white,
        ]
        let size = text.size(withAttributes: attributes)
        let tagRect = NSRect(
            x: point.x + 18,
            y: point.y + 20,
            width: size.width + 12,
            height: size.height + 6
        )
        let tagPath = NSBezierPath(roundedRect: tagRect, xRadius: 5, yRadius: 5)
        NSColor.controlAccentColor.withAlphaComponent(0.92).setFill()
        tagPath.fill()
        text.draw(at: NSPoint(x: tagRect.minX + 6, y: tagRect.minY + 3), withAttributes: attributes)
    }
}
