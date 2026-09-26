// The frame codec and the handshake gate (docs/ARCHITECTURE.md §5.21).
import XCTest
@testable import HelperCore

final class WireTests: XCTestCase {
  func frame(_ json: String) -> [UInt8] {
    let body = Array(json.utf8)
    let n = UInt32(body.count)
    return [UInt8(n >> 24 & 0xff), UInt8(n >> 16 & 0xff), UInt8(n >> 8 & 0xff), UInt8(n & 0xff)] + body
  }

  func testRoundTrip() throws {
    var decoder = FrameDecoder()
    let bytes = try encodeFrame(["id": 7, "m": "hello", "p": ["protocol": 1, "appVersion": "0.1.0"]])
    let frames = try decoder.push(bytes)
    XCTAssertEqual(frames.count, 1)
    let request = try XCTUnwrap(parseRequest(frames[0]))
    XCTAssertEqual(request.id, 7)
    XCTAssertEqual(request.method, "hello")
    XCTAssertEqual(request.params["appVersion"] as? String, "0.1.0")
    XCTAssertEqual(decoder.pending, 0)
  }

  func testFramesSplitAcrossReadsAndSeveralInOneRead() throws {
    var decoder = FrameDecoder()
    let all = frame(#"{"id":1,"m":"ping"}"#) + frame(#"{"id":2,"m":"status","extra":{"ignored":true}}"#)
    var got: [[String: Any]] = []
    for byte in all.prefix(5) { got += try decoder.push([byte]) }   // one byte at a time for the first frame's head
    XCTAssertTrue(got.isEmpty)
    got += try decoder.push(Array(all.dropFirst(5)))
    XCTAssertEqual(got.compactMap { parseRequest($0)?.method }, ["ping", "status"])
  }

  func testOversizeIsRefusedFromTheHeaderAlone() {
    var decoder = FrameDecoder()
    let n = UInt32(Wire.maxFrameBytes + 1)
    let head: [UInt8] = [UInt8(n >> 24 & 0xff), UInt8(n >> 16 & 0xff), UInt8(n >> 8 & 0xff), UInt8(n & 0xff)]
    XCTAssertThrowsError(try decoder.push(head)) { XCTAssertEqual($0 as? FrameError, .oversize(Wire.maxFrameBytes + 1)) }
  }

  func testExactlyTheLimitIsNotOversize() throws {
    let exact = #"{"id":1,"m":"pi"}"#
    var decoder = FrameDecoder(max: exact.utf8.count)
    XCTAssertEqual(try decoder.push(frame(exact)).count, 1)
    XCTAssertThrowsError(try decoder.push(frame(#"{"id":1,"m":"pin"}"#)))   // one byte over
  }

  func testNonObjectAndBadJSONEndTheConnection() {
    var a = FrameDecoder()
    XCTAssertThrowsError(try a.push(frame("[1,2]"))) { XCTAssertEqual($0 as? FrameError, .notObject) }
    var b = FrameDecoder()
    XCTAssertThrowsError(try b.push(frame("\"hi\""))) { XCTAssertEqual($0 as? FrameError, .notObject) }
    var c = FrameDecoder()
    XCTAssertThrowsError(try c.push(frame("{nope"))) { XCTAssertEqual($0 as? FrameError, .badJSON) }
  }

  func testRequestsWithoutANumericIdCannotBeAnswered() {
    XCTAssertNil(parseRequest(["m": "ping"]))
    XCTAssertNil(parseRequest(["id": "1", "m": "ping"]))
    XCTAssertNil(parseRequest(["id": true, "m": "ping"]))
    XCTAssertEqual(parseRequest(["id": 3])?.method, "")   // answered bad_request
  }

  func testHello() {
    XCTAssertNil(checkHello(["protocol": 1, "appVersion": "0.1.0"], helperVersion: "0.1.0", build: .release))
    XCTAssertEqual(checkHello(["protocol": 2, "appVersion": "0.1.0"], helperVersion: "0.1.0", build: .release)?.0, .version)
    XCTAssertEqual(checkHello(["protocol": 1, "appVersion": "0.2.0"], helperVersion: "0.1.0", build: .release)?.0, .version)
    XCTAssertNil(checkHello(["protocol": 1, "appVersion": "0.2.0"], helperVersion: "0.1.0", build: .dev))   // dev tolerates it
    XCTAssertEqual(checkHello(["protocol": 1.5, "appVersion": "0.1.0"], helperVersion: "0.1.0", build: .dev)?.0, .badRequest)
    XCTAssertEqual(checkHello(["protocol": true, "appVersion": "0.1.0"], helperVersion: "0.1.0", build: .dev)?.0, .badRequest)
    XCTAssertEqual(checkHello(["protocol": 1], helperVersion: "0.1.0", build: .dev)?.0, .badRequest)
  }

  func testGate() {
    let f = phaseAFeatures
    XCTAssertNil(gate(method: "hello", helloDone: false, responsibleSelf: false, features: f))
    XCTAssertNil(gate(method: "quit", helloDone: false, responsibleSelf: true, features: f))      // a refused hello can still be told to go
    XCTAssertEqual(gate(method: "ping", helloDone: false, responsibleSelf: true, features: f)?.0, .badRequest)
    XCTAssertEqual(gate(method: "", helloDone: true, responsibleSelf: true, features: f)?.0, .badRequest)
    XCTAssertNil(gate(method: "status", helloDone: true, responsibleSelf: true, features: f))
    XCTAssertNil(gate(method: "status", helloDone: true, responsibleSelf: nil, features: f))      // unknown is reported, not refused
    XCTAssertEqual(gate(method: "status", helloDone: true, responsibleSelf: false, features: f)?.0, .notAuthorized)
    XCTAssertEqual(gate(method: "ping", helloDone: true, responsibleSelf: false, features: f)?.0, .notAuthorized)
    XCTAssertNil(gate(method: "quit", helloDone: true, responsibleSelf: false, features: f))
    XCTAssertEqual(gate(method: "screenshot", helloDone: true, responsibleSelf: true, features: f)?.0, .unknownMethod)
    XCTAssertEqual(gate(method: "requestPermission", helloDone: true, responsibleSelf: true, features: f)?.0, .unknownMethod)
  }
}
