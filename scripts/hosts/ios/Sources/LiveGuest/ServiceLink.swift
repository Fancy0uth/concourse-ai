import Foundation

public enum LinkError: Error {
    case invalidOrigin
    case invalidAddress
}

struct ServiceLink {
    let origin: URL
    let address: URL

    init(origin: URL, address: URL) throws {
        guard origin.scheme == "https", origin.host != nil,
              origin.user == nil, origin.password == nil,
              origin.absoluteString == "https://" + (origin.host ?? "") + (origin.port.map { ":" + String($0) } ?? "") else {
            throw LinkError.invalidOrigin
        }
        let prefix = origin.absoluteString + "/p/"
        let value = address.absoluteString
        guard value.hasPrefix(prefix), value.utf8.count == prefix.utf8.count + 24,
              String(value.dropFirst(prefix.count)).range(of: "^[a-zA-Z0-9_-]{24}$", options: .regularExpression) != nil
        else { throw LinkError.invalidAddress }
        self.origin = origin
        self.address = address
    }
}
