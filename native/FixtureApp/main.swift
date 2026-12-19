import AppKit
import CoreGraphics

final class FlippedView: NSView {
    override var isFlipped: Bool { true }
}

final class DragPad: NSView {
    var onDrag: ((CGFloat) -> Void)?
    override var isFlipped: Bool { true }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        setAccessibilityElement(true)
        setAccessibilityRole(.group)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.controlAccentColor.withAlphaComponent(0.22).setFill()
        NSBezierPath(roundedRect: bounds.insetBy(dx: 1, dy: 1), xRadius: 6, yRadius: 6).fill()
        let text = "Drag Pad" as NSString
        text.draw(at: NSPoint(x: 8, y: 8), withAttributes: [
            .font: NSFont.systemFont(ofSize: 12),
            .foregroundColor: NSColor.labelColor,
        ])
    }

    private func report(_ event: NSEvent) {
        let point = convert(event.locationInWindow, from: nil)
        onDrag?(point.x)
    }

    override func mouseDown(with event: NSEvent) { report(event) }
    override func mouseDragged(with event: NSEvent) { report(event) }
}

final class DangerZone: NSView {
    var onActiveClick: (() -> Void)?
    override var isFlipped: Bool { true }

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        setAccessibilityElement(false)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.systemOrange.withAlphaComponent(0.25).setFill()
        NSBezierPath(roundedRect: bounds.insetBy(dx: 1, dy: 1), xRadius: 6, yRadius: 6).fill()
        let text = "Custom Zone" as NSString
        text.draw(at: NSPoint(x: 8, y: 8), withAttributes: [
            .font: NSFont.systemFont(ofSize: 12),
            .foregroundColor: NSColor.labelColor,
        ])
    }

    override func mouseDown(with event: NSEvent) {
        if NSApp.isActive {
            onActiveClick?()
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate, NSTextFieldDelegate {
    private var window: NSWindow!
    private var secondWindow: NSWindow!
    private var textField: NSTextField!
    private var secureField: NSSecureTextField!
    private var incrementButton: NSButton!
    private var incrementRow: NSStackView!
    private var countValue = 0
    private var deleted = false
    private var customClicks = 0

    private var textState: NSTextField!
    private var countLabel: NSTextField!
    private var deletedLabel: NSTextField!
    private var secureState: NSTextField!
    private var dragState: NSTextField!
    private var sliderState: NSTextField!
    private var customState: NSTextField!
    private var keyState: NSTextField!

    private func label(_ text: String, id: String) -> NSTextField {
        let field = NSTextField(labelWithString: text)
        field.setAccessibilityIdentifier(id)
        return field
    }

    private func row(_ views: [NSView]) -> NSStackView {
        let stack = NSStackView(views: views)
        stack.orientation = .horizontal
        stack.alignment = .centerY
        stack.spacing = 10
        return stack
    }

    private func buildMenu() {
        let mainMenu = NSMenu()
        let appItem = NSMenuItem()
        mainMenu.addItem(appItem)
        let appMenu = NSMenu()
        appItem.submenu = appMenu
        appMenu.addItem(withTitle: "Quit Fixture", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")

        let fixtureItem = NSMenuItem(title: "Fixture", action: nil, keyEquivalent: "")
        mainMenu.addItem(fixtureItem)
        let fixtureMenu = NSMenu(title: "Fixture")
        fixtureItem.submenu = fixtureMenu
        let recordItem = NSMenuItem(title: "Record Key", action: #selector(recordKey), keyEquivalent: "k")
        recordItem.keyEquivalentModifierMask = [.command]
        recordItem.target = self
        fixtureMenu.addItem(recordItem)
        NSApp.mainMenu = mainMenu
    }

    private func buildUI() {
        let content = NSView()
        let stack = NSStackView()
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 6
        stack.translatesAutoresizingMaskIntoConstraints = false
        content.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: content.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(lessThanOrEqualTo: content.trailingAnchor, constant: -16),
            stack.topAnchor.constraint(equalTo: content.topAnchor, constant: 12),
            stack.bottomAnchor.constraint(lessThanOrEqualTo: content.bottomAnchor, constant: -12),
        ])

        textField = NSTextField(string: "hello")
        textField.setAccessibilityIdentifier("fixture-text")
        textField.delegate = self
        textField.widthAnchor.constraint(equalToConstant: 320).isActive = true
        textState = label("text: hello", id: "fixture-text-state")
        stack.addArrangedSubview(row([label("Text", id: "fixture-text-caption"), textField, textState]))

        countLabel = label("count: 0", id: "fixture-count")
        incrementButton = makeIncrementButton()
        incrementRow = row([incrementButton, countLabel])
        stack.addArrangedSubview(incrementRow)

        let deleteButton = NSButton(title: "Delete", target: self, action: #selector(deleteItem))
        deleteButton.setAccessibilityIdentifier("fixture-delete")
        deletedLabel = label("deleted: no", id: "fixture-deleted")
        stack.addArrangedSubview(row([deleteButton, deletedLabel]))

        let moveButton = NSButton(title: "Move Window", target: self, action: #selector(moveWindow))
        moveButton.setAccessibilityIdentifier("fixture-move")
        let replaceButton = NSButton(title: "Replace View", target: self, action: #selector(replaceView))
        replaceButton.setAccessibilityIdentifier("fixture-replace")
        stack.addArrangedSubview(row([moveButton, replaceButton]))

        secureField = NSSecureTextField(string: "")
        secureField.setAccessibilityIdentifier("fixture-secure")
        secureField.delegate = self
        secureField.widthAnchor.constraint(equalToConstant: 200).isActive = true
        secureState = label("secure: empty", id: "fixture-secure-state")
        stack.addArrangedSubview(row([label("Secret", id: "fixture-secure-caption"), secureField, secureState]))

        let scrollView = NSScrollView()
        scrollView.setAccessibilityIdentifier("fixture-scroll")
        scrollView.hasVerticalScroller = true
        scrollView.autohidesScrollers = false
        scrollView.borderType = .bezelBorder
        scrollView.heightAnchor.constraint(equalToConstant: 130).isActive = true
        scrollView.widthAnchor.constraint(equalToConstant: 560).isActive = true
        let doc = FlippedView(frame: NSRect(x: 0, y: 0, width: 540, height: 40 * 22))
        doc.setAccessibilityIdentifier("fixture-scroll-doc")
        for index in 1...40 {
            let rowLabel = NSTextField(labelWithString: "Row \(index)")
            rowLabel.frame = NSRect(x: 8, y: CGFloat((index - 1) * 22), width: 480, height: 20)
            rowLabel.setAccessibilityIdentifier("fixture-row-\(index)")
            doc.addSubview(rowLabel)
        }
        scrollView.documentView = doc
        stack.addArrangedSubview(scrollView)

        let slider = NSSlider(value: 0, minValue: 0, maxValue: 100, target: self, action: #selector(sliderChanged(_:)))
        slider.setAccessibilityIdentifier("fixture-slider")
        slider.widthAnchor.constraint(equalToConstant: 220).isActive = true
        sliderState = label("slider: 0", id: "fixture-slider-state")
        stack.addArrangedSubview(row([slider, sliderState]))

        let dragPad = DragPad(frame: NSRect(x: 0, y: 0, width: 220, height: 44))
        dragPad.setAccessibilityIdentifier("fixture-dragpad")
        dragPad.widthAnchor.constraint(equalToConstant: 220).isActive = true
        dragPad.heightAnchor.constraint(equalToConstant: 44).isActive = true
        dragPad.onDrag = { [weak self] x in
            self?.dragState.stringValue = "drag: \(Int(x.rounded()))"
        }
        dragState = label("drag: none", id: "fixture-drag-state")
        stack.addArrangedSubview(row([dragPad, dragState]))

        let danger = DangerZone(frame: NSRect(x: 0, y: 0, width: 180, height: 40))
        danger.widthAnchor.constraint(equalToConstant: 180).isActive = true
        danger.heightAnchor.constraint(equalToConstant: 40).isActive = true
        danger.onActiveClick = { [weak self] in
            guard let self else { return }
            self.customClicks += 1
            self.customState.stringValue = "custom-clicks: \(self.customClicks)"
        }
        customState = label("custom-clicks: 0", id: "fixture-custom-state")
        stack.addArrangedSubview(row([danger, customState]))

        keyState = label("key: none", id: "fixture-key-state")
        stack.addArrangedSubview(keyState)

        let win = NSWindow(
            contentRect: NSRect(x: 240, y: 100, width: 760, height: 640),
            styleMask: [.titled, .closable, .miniaturizable, .resizable],
            backing: .buffered,
            defer: false
        )
        win.title = "Computer Use Fixture"
        win.isReleasedWhenClosed = false
        win.contentView = content
        window = win

        let second = NSWindow(
            contentRect: NSRect(x: 1020, y: 140, width: 320, height: 180),
            styleMask: [.titled, .closable, .miniaturizable],
            backing: .buffered,
            defer: false
        )
        second.title = "Computer Use Fixture"
        second.isReleasedWhenClosed = false
        let secondContent = NSView()
        let secondLabel = label("second-window", id: "second-window")
        secondLabel.frame = NSRect(x: 20, y: 80, width: 200, height: 22)
        secondContent.addSubview(secondLabel)
        second.contentView = secondContent
        secondWindow = second
    }

    private func makeIncrementButton() -> NSButton {
        let button = NSButton(title: "Increment", target: self, action: #selector(increment))
        button.setAccessibilityIdentifier("fixture-increment")
        return button
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        buildMenu()
        buildUI()
        secondWindow.orderFrontRegardless()
        window.orderFrontRegardless()
    }

    @objc private func increment() {
        countValue += 1
        countLabel.stringValue = "count: \(countValue)"
    }

    @objc private func deleteItem() {
        deleted = true
        deletedLabel.stringValue = "deleted: yes"
    }

    @objc private func moveWindow() {
        let origin = window.frame.origin
        window.setFrameOrigin(NSPoint(x: origin.x + 20, y: origin.y + 20))
    }

    @objc private func replaceView() {
        guard let row = incrementRow, let old = incrementButton else { return }
        let replacement = makeIncrementButton()
        if let index = row.arrangedSubviews.firstIndex(of: old) {
            row.removeArrangedSubview(old)
            old.removeFromSuperview()
            row.insertArrangedSubview(replacement, at: index)
        }
        incrementButton = replacement
    }

    @objc private func sliderChanged(_ sender: NSSlider) {
        sliderState.stringValue = "slider: \(Int(sender.doubleValue.rounded()))"
    }

    @objc private func recordKey() {
        keyState.stringValue = "key: cmd+k"
    }

    func controlTextDidChange(_ obj: Notification) {
        guard let field = obj.object as? NSTextField else { return }
        if field === textField {
            textState.stringValue = "text: \(field.stringValue)"
        } else if field === secureField {
            secureState.stringValue = field.stringValue.isEmpty ? "secure: empty" : "secure: set"
        }
    }
}

let application = NSApplication.shared
let delegate = AppDelegate()
application.delegate = delegate
application.setActivationPolicy(.regular)
application.run()
