import Foundation

/// Web origins compare normalized scheme/host and effective ports, never URL spelling.
struct DesktopOrigin: Equatable {
    let scheme: String
    let host: String
    let port: Int

    init?(scheme: String?, host: String?, port: Int?) {
        guard let scheme = scheme?.lowercased(), ["http", "https"].contains(scheme),
              let host = host?.lowercased(), !host.isEmpty else { return nil }
        self.scheme = scheme; self.host = host
        self.port = port ?? (scheme == "https" ? 443 : 80)
    }

    init?(_ url: URL) { self.init(scheme: url.scheme, host: url.host, port: url.port) }
}
