import SwiftUI
import WebKit
import Security
import RealityKit
import QuartzCore

/// Embeds Desktop and supplies native input to its existing control adapter.
struct WebViewHost: UIViewRepresentable {
    let url: URL
    let tracker: AccessoryTracker
    let spatialScene: SpatialScene
    let requestTracking: (Bool) -> Void
    let reportPage: (String) -> Void
    let reportError: (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(tracker: tracker, spatialScene: spatialScene, requestTracking: requestTracking, reportPage: reportPage, reportError: reportError) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        // Capability announcement only. It grants no command rights and contains no poses.
        configuration.userContentController.addUserScript(WKUserScript(
            source: "window.dimosNativeHost = 2; window.dimosNativeSceneHost = 1;", injectionTime: .atDocumentStart, forMainFrameOnly: false))
        configuration.userContentController.add(context.coordinator, name: "dimosNativeTracking")
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.isInspectable = true
        context.coordinator.webView = webView
        tracker.onSnapshot = { [weak coordinator = context.coordinator] snapshot in
            coordinator?.send(snapshot)
        }
        context.coordinator.startSceneUpdates()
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
        webView.configuration.userContentController.removeScriptMessageHandler(forName: "dimosNativeTracking")
        coordinator.webView = nil
        coordinator.sceneTask?.cancel()
        coordinator.sceneTask = nil
        coordinator.spatialScene.reset()
    }

    @MainActor final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        weak var webView: WKWebView?
        var loadedURL: URL?
        var inFlight = false
        var tlsFailure: String?
        weak var tracker: AccessoryTracker?
        let spatialScene: SpatialScene
        var sceneTask: Task<Void, Never>?
        let requestTracking: (Bool) -> Void
        var bridgeReport: [String: Any] = [:]
        var lastBridgeReport: TimeInterval = 0
        var bridgeTiming = NativeTiming()
        var sceneExportTiming = NativeTiming()
        var sceneApplyTiming = NativeTiming()
        var skippedInFlight = 0
        let reportPage: (String) -> Void
        let reportError: (String) -> Void
        init(tracker: AccessoryTracker, spatialScene: SpatialScene, requestTracking: @escaping (Bool) -> Void,
             reportPage: @escaping (String) -> Void, reportError: @escaping (String) -> Void) {
            self.tracker = tracker; self.requestTracking = requestTracking
            self.spatialScene = spatialScene
            self.reportPage = reportPage; self.reportError = reportError
        }

        func startSceneUpdates() {
            sceneTask?.cancel()
            sceneTask = Task { [weak self] in
                while !Task.isCancelled {
                    if let self, self.spatialScene.root.scene != nil,
                       let webView = self.webView, let actual = webView.url, let expected = self.loadedURL,
                       let origin = DesktopOrigin(expected), DesktopOrigin(actual) == origin {
                        self.sceneExportTiming.begin(at: CACurrentMediaTime())
                        do {
                            let packet = try await webView.callAsyncJavaScript("""
                                function read(target) {
                                    try {
                                        if (target.location.origin !== location.origin) return null;
                                        if (target.location.pathname.startsWith('/apps/dim-spatial-desktop/') && target.spatial?.nativeScene)
                                            return target.spatial.nativeScene.packet(epoch);
                                        for (let i = 0; i < target.frames.length; i++) { const packet = read(target.frames[i]); if (packet) return packet; }
                                    } catch (error) { return {error: error.message}; }
                                    return null;
                                }
                                return read(window);
                                """, arguments: ["epoch": self.spatialScene.epoch], in: nil, contentWorld: .page)
                            self.sceneExportTiming.finish(at: CACurrentMediaTime())
                            if let error = (packet as? [String: Any])?["error"] as? String { self.spatialScene.status = "Scene export: \(error)" }
                            else if let packet {
                                self.sceneApplyTiming.begin(at: CACurrentMediaTime())
                                try await self.spatialScene.apply(packet)
                                self.sceneApplyTiming.finish(at: CACurrentMediaTime())
                            }
                            self.bridgeReport["scene"] = self.spatialScene.status
                        } catch {
                            self.sceneExportTiming.finish(at: CACurrentMediaTime())
                            self.sceneApplyTiming.finish(at: CACurrentMediaTime())
                            self.spatialScene.reset()
                            self.spatialScene.status = "Scene rendering: \(error.localizedDescription)"
                        }
                    }
                    // This is a separate, bounded presentation loop. There is only one
                    // scene request in flight; it never queues controller samples.
                    try? await Task.sleep(for: .milliseconds(50))
                }
            }
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            let origin = message.frameInfo.securityOrigin
            guard message.webView === webView, let expectedURL = loadedURL, let expected = DesktopOrigin(expectedURL),
                  DesktopOrigin(scheme: origin.protocol, host: origin.host, port: origin.port == 0 ? nil : origin.port) == expected,
                  let sender = message.frameInfo.request.url,
                  sender.path == "/apps/dim-spatial-desktop" || sender.path.hasPrefix("/apps/dim-spatial-desktop/"),
                  let body = message.body as? [String: Any], let action = body["action"] as? String,
                  ["start", "stop"].contains(action) else { return }
            bridgeReport["request"] = action
            bridgeReport["requestedAt"] = Date().timeIntervalSince1970
            saveBridge(force: true)
            requestTracking(action == "start")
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
            if inFlight { skippedInFlight += 1; return }
            guard let webView, let actual = webView.url, let expected = loadedURL else { return }
            bridgeReport["actualHost"] = actual.host
            bridgeReport["expectedHost"] = expected.host
            bridgeReport["sequence"] = snapshot["sequence"]
            bridgeReport["tracking"] = snapshot["active"]
            bridgeReport["status"] = snapshot["status"]
            bridgeReport["controllers"] = (snapshot["controllers"] as? [Any])?.count ?? 0
            bridgeReport["headTracked"] = !((snapshot["head"] as? [String: Any])?.isEmpty ?? true)
            bridgeReport["connectedDevices"] = snapshot["connectedDevices"]
            guard let expectedOrigin = DesktopOrigin(expected), DesktopOrigin(actual) == expectedOrigin else {
                bridgeReport["state"] = "blocked_origin"; saveBridge(); return
            }
            inFlight = true
            bridgeTiming.begin(at: CACurrentMediaTime())
            var payload = snapshot
            payload["hostTiming"] = timingReport
            let sample = payload
            // Typed arguments avoid interpolating native strings into JavaScript source.
            Task { [weak self, weak webView] in
                defer {
                    self?.bridgeTiming.finish(at: CACurrentMediaTime())
                    self?.bridgeReport["timing"] = self?.timingReport
                    self?.inFlight = false
                    self?.saveBridge(force: (snapshot["active"] as? Bool) != true)
                }
                guard let webView else { return }
                do {
                    let result = try await webView.callAsyncJavaScript("""
                        const recipients = [];
                        function deliver(target) {
                            try {
                                if (target.location.origin !== location.origin) return;
                                if (target.location.pathname.startsWith('/apps/dim-spatial-desktop/')) {
                                    const sample = {...snapshot, receivedAtMs: target.performance.now(),
                                        bridgeAgeMs: Date.now() - snapshot.capturedAtMs};
                                    target.dimosNativeInput = sample;
                                    target.dispatchEvent(new target.CustomEvent('dimos-native-input', {detail: sample}));
                                    recipients.push(target.spatial?.nativeInput?.diagnostics ?? {state: 'page_initializing'});
                                }
                                for (let i = 0; i < target.frames.length; i++) deliver(target.frames[i]);
                            } catch (_) { /* A different-origin frame is not an input recipient. */ }
                        }
                        deliver(window);
                        return {recipients};
                        """, arguments: ["snapshot": sample], in: nil, contentWorld: .page)
                    self?.bridgeReport["state"] = "delivered"
                    self?.bridgeReport["result"] = result
                } catch {
                    self?.bridgeReport["state"] = "error"; self?.bridgeReport["error"] = error.localizedDescription
                    self?.reportError("Native bridge: \(error.localizedDescription)")
                }
                }
        }

        private var timingReport: [String: Any] {
            ["scope": "since host created; durations describe last completed calls",
             "bridge": bridgeTiming.report, "skippedInFlight": skippedInFlight,
             "sceneExport": sceneExportTiming.report, "sceneApply": sceneApplyTiming.report]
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
            tracker?.publishSnapshot()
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

        private func saveBridge(force: Bool = false) {
            let now = Date().timeIntervalSince1970
            guard force || now - lastBridgeReport >= 1 else { return }
            lastBridgeReport = now; bridgeReport["at"] = now
            if let data = try? JSONSerialization.data(withJSONObject: bridgeReport, options: [.sortedKeys]),
               let folder = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first {
                try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                try? data.write(to: folder.appendingPathComponent("native-input-status.json"), options: .atomic)
            }
        }
    }
}
