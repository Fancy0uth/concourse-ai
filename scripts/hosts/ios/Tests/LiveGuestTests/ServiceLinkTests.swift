import XCTest
@testable import LiveGuest

final class ServiceLinkTests: XCTestCase {
    func testPinnedLink() throws {
        let host = "https://support.example.com"
        let origin = try XCTUnwrap(URL(string: host))
        let path = "/p/abcdefghijklmnopqrst-x_1"
        let legal = try XCTUnwrap(URL(string: host + path))
        XCTAssertNoThrow(try ServiceLink(origin: origin, address: legal))
        for value in [host + path + "#x", host + path + "?x", host + ".invalid" + path,
                      "https://service.example.com" + path, host + path + "/api/start"] {
            let target = try XCTUnwrap(URL(string: value))
            XCTAssertThrowsError(try ServiceLink(origin: origin, address: target))
        }
    }
}
