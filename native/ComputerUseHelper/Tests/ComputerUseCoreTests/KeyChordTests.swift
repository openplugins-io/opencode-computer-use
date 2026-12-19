import XCTest
@testable import ComputerUseCore

final class KeyChordTests: XCTestCase {
    private func parsed(_ keys: [String], file: StaticString = #filePath, line: UInt = #line) -> ParsedChord {
        switch parseKeyChord(keys) {
        case .success(let chord):
            return chord
        case .failure(let error):
            XCTFail("Expected \(keys) to parse, got \(error)", file: file, line: line)
            return ParsedChord(keyCode: 0, flags: [], normalized: "")
        }
    }

    private func error(_ keys: [String]) -> KeyChordError? {
        if case .failure(let error) = parseKeyChord(keys) { return error }
        return nil
    }

    func testCommandShiftT() {
        let chord = parsed(["cmd", "shift", "t"])
        XCTAssertEqual(chord.keyCode, 17)
        XCTAssertTrue(chord.flags.contains(.maskCommand))
        XCTAssertTrue(chord.flags.contains(.maskShift))
        XCTAssertFalse(chord.flags.contains(.maskAlternate))
        XCTAssertFalse(chord.flags.contains(.maskControl))
        XCTAssertEqual(chord.normalized, "cmd+shift+t")
    }

    func testNormalizesModifierOrderAndCase() {
        XCTAssertEqual(parsed(["shift", "CMD", "T"]).normalized, "cmd+shift+t")
        XCTAssertEqual(parsed(["command", "k"]).keyCode, 40)
        XCTAssertEqual(parsed(["alt", "tab"]).normalized, "option+tab")
        XCTAssertTrue(parsed(["ctrl", "x"]).flags.contains(.maskControl))
        XCTAssertTrue(parsed(["fn", "f1"]).flags.contains(.maskSecondaryFn))
    }

    func testNamedKeys() {
        XCTAssertEqual(parsed(["Return"]).keyCode, 36)
        XCTAssertEqual(parsed(["enter"]).normalized, "return")
        XCTAssertEqual(parsed(["escape"]).keyCode, 53)
        XCTAssertEqual(parsed(["f1"]).keyCode, 122)
        XCTAssertEqual(parsed(["f12"]).keyCode, 111)
        XCTAssertEqual(parsed(["delete"]).keyCode, 51)
        XCTAssertEqual(parsed(["backspace"]).keyCode, 51)
        XCTAssertEqual(parsed(["forwarddelete"]).keyCode, 117)
        XCTAssertEqual(parsed(["up"]).keyCode, 126)
        XCTAssertEqual(parsed(["arrowdown"]).keyCode, 125)
        XCTAssertEqual(parsed(["space"]).keyCode, 49)
        XCTAssertEqual(parsed(["tab"]).keyCode, 48)
        XCTAssertEqual(parsed(["pageup"]).keyCode, 116)
        XCTAssertEqual(parsed(["pagedown"]).keyCode, 121)
        XCTAssertEqual(parsed(["home"]).keyCode, 115)
        XCTAssertEqual(parsed(["end"]).keyCode, 119)
    }

    func testDigitsAndPunctuation() {
        XCTAssertEqual(parsed(["0"]).keyCode, 29)
        XCTAssertEqual(parsed(["9"]).keyCode, 25)
        XCTAssertEqual(parsed(["a"]).keyCode, 0)
        XCTAssertEqual(parsed(["z"]).keyCode, 6)
        XCTAssertEqual(parsed(["comma"]).keyCode, 43)
        XCTAssertEqual(parsed(["period"]).keyCode, 47)
        XCTAssertEqual(parsed(["slash"]).keyCode, 44)
        XCTAssertEqual(parsed(["minus"]).keyCode, 27)
        XCTAssertEqual(parsed(["plus"]).keyCode, 24)
        XCTAssertEqual(parsed(["["]).keyCode, 33)
    }

    func testInvalidChords() {
        XCTAssertEqual(error([]), .empty)
        XCTAssertEqual(error(["cmd", "shift"]), .modifierOnly)
        XCTAssertEqual(error(["a", "b"]), .multipleKeys)
        XCTAssertEqual(error(["cmd", "a", "b"]), .multipleKeys)
        XCTAssertEqual(error(["notakey"]), .unknownKey("notakey"))
        XCTAssertEqual(error(["🚀"]), .unknownKey("🚀"))
        XCTAssertEqual(error([""]), .unknownKey(""))
    }
}
