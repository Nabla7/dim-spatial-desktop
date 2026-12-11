import SwiftUI
import WebKit
import Security

/// Embeds Desktop and supplies native input to its existing control adapter.
struct WebViewHost: UIViewRepresentable {
    let url: URL
    let tracker: AccessoryTracker
    let reportPage: (String) -> Void
    let reportError: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(reportPage: reportPage, reportError: reportError) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        // Capability announcement only. It grants no command rights and contains no poses.
        configuration.userContentController.addUserScript(WKUserScript(
            source: "window.dimosNativeHost = 2;", injectionTime: .atDocumentStart, forMainFrameOnly: false))
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.isInspectable = true
        context.coordinator.webView = webView
        tracker.onSnapshot = { [weak coordinator = context.coordinator] snapshot in
            coordinator?.send(snapshot)
        }
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        guard context.coordinator.loadedURL != url else { return }
        context.coordinator.loadedURL = url
        webView.load(URLRequest(url: url))
    }

    static func dismantleUIView(_ webView: WKWebView, coordinator: Coordinator) {
        webView.stopLoading()
        webView.navigationDelegate = nil
        coordinator.webView = nil
    }

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate {
        weak var webView: WKWebView?
        var loadedURL: URL?
        var inFlight = false
        var tlsFailure: String?
        let reportPage: (String) -> Void
        let reportError: (String) -> Void
        init(reportPage: @escaping (String) -> Void, reportError: @escaping (String) -> Void) {
            self.reportPage = reportPage; self.reportError = reportError
        }

        func webView(_ webView: WKWebView, respondTo challenge: URLAuthenticationChallenge) async
            -> (URLSession.AuthChallengeDisposition, URLCredential?) {
            guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
                  let offered = challenge.protectionSpace.serverTrust else { return (.performDefaultHandling, nil) }
            if SecTrustEvaluateWithError(offered, nil) { return (.performDefaultHandling, nil) }
            guard let file = Bundle.main.url(forResource: "DesktopDevelopment", withExtension: "cer"),
                  let data = try? Data(contentsOf: file) else {
                tlsFailure = "Bundled Desktop certificate is missing."
                return (.cancelAuthenticationChallenge, nil)
            }
            guard let trusted = DesktopCertificate.trusted(offered, host: challenge.protectionSpace.host,
                                                           certificateData: data, reportFailure: { tlsFailure = $0 }) else {
                return (.cancelAuthenticationChallenge, nil)
            }
            tlsFailure = "Desktop certificate validated; TLS credential supplied."
            return (.useCredential, URLCredential(trust: trusted))
        }

        func send(_ snapshot: [String: Any]) {
            guard !inFlight, let webView, let actual = webView.url, let expected = loadedURL,
                  actual.scheme == expected.scheme, actual.host == expected.host, actual.port == expected.port else { return }
            inFlight = true
            // Typed arguments avoid interpolating native strings into JavaScript source.
            Task { [weak self, weak webView] in
                defer { self?.inFlight = false }
                guard let webView else { return }
                do {
                    _ = try await webView.callAsyncJavaScript("""
                        function deliver(target) {
                            try {
                                if (target.location.origin !== location.origin) return;
                                if (target.location.pathname.startsWith('/apps/dim-spatial-desktop/')) {
                                    const sample = {...snapshot, receivedAtMs: target.performance.now(),
                                        bridgeAgeMs: Date.now() - snapshot.capturedAtMs};
                                    target.dimosNativeInput = sample;
                                    target.dispatchEvent(new target.CustomEvent('dimos-native-input', {detail: sample}));
                                }
                                for (let i = 0; i < target.frames.length; i++) deliver(target.frames[i]);
                            } catch (_) { /* A different-origin frame is not an input recipient. */ }
                        }
                        deliver(window);
                        """, arguments: ["snapshot": snapshot], in: nil, contentWorld: .page)
                } catch { self?.reportError("Native bridge: \(error.localizedDescription)") }
                }
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            reportError("Could not load \(loadedURL?.absoluteString ?? "Desktop"): \(error.localizedDescription)")
            savePage(["state": "failed", "error": error.localizedDescription, "tls": tlsFailure ?? "No trust challenge received"])
        }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            reportError("Desktop: \(error.localizedDescription)")
        }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            reportError("")
            Task { [weak self, weak webView] in
                guard let self, let webView else { return }
                do {
                    let result = try await webView.callAsyncJavaScript("""
                        const modes = {};
                        for (const mode of ['immersive-vr', 'immersive-ar']) {
                            try { modes[mode] = navigator.xr ? await navigator.xr.isSessionSupported(mode) : false; }
                            catch (error) { modes[mode] = error.name; }
                        }
                        return {state: 'loaded', origin: location.origin, secure: window.isSecureContext,
                            xrApi: !!navigator.xr, modes};
                        """, arguments: [:], in: nil, contentWorld: .page)
                    if let page = result as? [String: Any] {
                        self.savePage(page)
                        self.reportPage("Loaded \(page["origin"] ?? "") · Secure context: \((page["secure"] as? Bool) == true ? "yes" : "no") · WebXR API: \((page["xrApi"] as? Bool) == true ? "available" : "unavailable")")
                    }
                } catch { self.reportPage("Could not inspect loaded page: \(error.localizedDescription)") }
            }
        }

        private func savePage(_ page: [String: Any]) {
            var report = page
            report["at"] = Date().timeIntervalSince1970
            // One bounded diagnostic record in the prototype's own sandbox; no URL paths or queries.
            if let data = try? JSONSerialization.data(withJSONObject: report, options: [.sortedKeys]),
               let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first {
                try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                try? data.write(to: folder.appendingPathComponent("browser-status.json"), options: .atomic)
            }
        }
    }
}
