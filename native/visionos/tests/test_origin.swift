import Foundation

@main struct OriginChecks {
    static func main() {
        let saved = URL(string: "https://Pims-MacBook-Pro-3.local:5443/apps/dim-spatial-desktop/")!
        let loaded = URL(string: "https://pims-macbook-pro-3.local:5443/apps/dim-spatial-desktop/")!
        precondition(saved.host != loaded.host, "reproduce the old rejection")
        precondition(DesktopOrigin(saved) == DesktopOrigin(loaded))
        precondition(DesktopOrigin(URL(string: "https://EXAMPLE.com/")!) == DesktopOrigin(URL(string: "https://example.com:443/")!))
        precondition(DesktopOrigin(saved) != DesktopOrigin(URL(string: "http://pims-macbook-pro-3.local:5443/")!))
        precondition(DesktopOrigin(saved) != DesktopOrigin(URL(string: "https://pims-macbook-pro-3.local:5444/")!))
        precondition(DesktopOrigin(saved) != DesktopOrigin(URL(string: "https://different.local:5443/")!))
        precondition(DesktopOrigin(URL(string: "file:///tmp/index.html")!) == nil)
        print("Origin checks passed: case/default port accepted; scheme/host/port changes rejected")
    }
}
