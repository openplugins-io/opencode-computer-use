import Foundation
import CoreGraphics

public enum KeyChordError: Error, Equatable, Sendable {
    case empty
    case modifierOnly
    case multipleKeys
    case unknownKey(String)
}

public struct ParsedChord: Equatable, Sendable {
    public let keyCode: CGKeyCode
    public let flags: CGEventFlags
    public let normalized: String

    public init(keyCode: CGKeyCode, flags: CGEventFlags, normalized: String) {
        self.keyCode = keyCode
        self.flags = flags
        self.normalized = normalized
    }
}

private let modifierNames: [String: (CGEventFlags, String)] = [
    "cmd": (.maskCommand, "cmd"),
    "command": (.maskCommand, "cmd"),
    "shift": (.maskShift, "shift"),
    "option": (.maskAlternate, "option"),
    "alt": (.maskAlternate, "option"),
    "ctrl": (.maskControl, "ctrl"),
    "control": (.maskControl, "ctrl"),
    "fn": (.maskSecondaryFn, "fn"),
]

private let modifierOrder = ["cmd", "shift", "option", "ctrl", "fn"]

private let keyTable: [String: (CGKeyCode, String)] = [
    "a": (0, "a"), "s": (1, "s"), "d": (2, "d"), "f": (3, "f"), "h": (4, "h"),
    "g": (5, "g"), "z": (6, "z"), "x": (7, "x"), "c": (8, "c"), "v": (9, "v"),
    "b": (11, "b"), "q": (12, "q"), "w": (13, "w"), "e": (14, "e"), "r": (15, "r"),
    "y": (16, "y"), "t": (17, "t"),
    "1": (18, "1"), "2": (19, "2"), "3": (20, "3"), "4": (21, "4"), "6": (22, "6"),
    "5": (23, "5"), "=": (24, "="), "equal": (24, "="), "plus": (24, "+"),
    "9": (25, "9"), "7": (26, "7"), "-": (27, "-"), "minus": (27, "-"),
    "8": (28, "8"), "0": (29, "0"), "]": (30, "]"), "bracketright": (30, "]"),
    "o": (31, "o"), "u": (32, "u"), "[": (33, "["), "bracketleft": (33, "["),
    "i": (34, "i"), "p": (35, "p"),
    "return": (36, "return"), "enter": (36, "return"),
    "l": (37, "l"), "j": (38, "j"), "'": (39, "'"), "quote": (39, "'"),
    "k": (40, "k"), ";": (41, ";"), "semicolon": (41, ";"),
    "\\": (42, "\\"), "backslash": (42, "\\"),
    ",": (43, ","), "comma": (43, ","),
    "/": (44, "/"), "slash": (44, "/"),
    "n": (45, "n"), "m": (46, "m"), ".": (47, "."), "period": (47, "."),
    "tab": (48, "tab"), "space": (49, "space"),
    "`": (50, "`"), "grave": (50, "`"), "backtick": (50, "`"),
    "delete": (51, "delete"), "backspace": (51, "delete"),
    "escape": (53, "escape"), "esc": (53, "escape"),
    "f5": (96, "f5"), "f6": (97, "f6"), "f7": (98, "f7"), "f3": (99, "f3"),
    "f8": (100, "f8"), "f9": (101, "f9"), "f11": (103, "f11"),
    "f10": (109, "f10"), "f12": (111, "f12"), "f4": (118, "f4"),
    "home": (115, "home"), "pageup": (116, "pageup"), "forwarddelete": (117, "forwarddelete"),
    "forward_delete": (117, "forwarddelete"), "end": (119, "end"),
    "f2": (120, "f2"), "pagedown": (121, "pagedown"), "f1": (122, "f1"),
    "left": (123, "left"), "arrowleft": (123, "left"),
    "right": (124, "right"), "arrowright": (124, "right"),
    "down": (125, "down"), "arrowdown": (125, "down"),
    "up": (126, "up"), "arrowup": (126, "up"),
]

public func parseKeyChord(_ keys: [String]) -> Result<ParsedChord, KeyChordError> {
    if keys.isEmpty { return .failure(.empty) }

    var flags: CGEventFlags = []
    var modifiers = Set<String>()
    var nonModifier: (keyCode: CGKeyCode, canonical: String, raw: String)?

    for rawKey in keys {
        let token = rawKey.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if let modifier = modifierNames[token] {
            flags.insert(modifier.0)
            modifiers.insert(modifier.1)
            continue
        }
        if let existing = nonModifier {
            _ = existing
            return .failure(.multipleKeys)
        }
        guard let entry = keyTable[token] else {
            return .failure(.unknownKey(rawKey.trimmingCharacters(in: .whitespacesAndNewlines)))
        }
        nonModifier = (entry.0, entry.1, rawKey)
    }

    guard let key = nonModifier else {
        return .failure(modifiers.isEmpty ? .empty : .modifierOnly)
    }

    let orderedModifiers = modifierOrder.filter { modifiers.contains($0) }
    let normalized = (orderedModifiers + [key.canonical]).joined(separator: "+")
    return .success(ParsedChord(keyCode: key.keyCode, flags: flags, normalized: normalized))
}
