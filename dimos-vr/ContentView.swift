import SwiftUI

struct ContentView: View {
    @Environment(AppModel.self) private var appModel
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dismissImmersiveSpace) private var dismissImmersiveSpace
    @AppStorage("desktopAddress") private var desktopAddress = ""
    @State private var desktopURL: URL?
    @State private var desktopLoadID = UUID()
    @State private var navigationError = ""
    @State private var pageStatus = ""
    @State private var requestedInitialTracking = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Spatial Desktop · native controllers").font(.title2)
                Spacer()
                ToggleImmersiveSpaceButton()
            }
            Text(appModel.tracker.status)
            Text("Start tracking here, then use Control → Arm / Activate → Enable Headset in Spatial Desktop. The robot’s controller bindings are shown there. This build still displays Desktop in a window.")
                .font(.caption).foregroundStyle(.secondary)
            HStack {
                TextField("Desktop URL (http:// or https://)", text: $desktopAddress)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                    .onSubmit(loadDesktop)
                Button("Open Desktop", action: loadDesktop)
            }
            if !navigationError.isEmpty { Text(navigationError).foregroundStyle(.red) }
            if !pageStatus.isEmpty { Text(pageStatus).font(.caption).foregroundStyle(.secondary) }
            HStack(alignment: .top, spacing: 16) {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        if appModel.tracker.controllers.isEmpty {
                            Text("Pair both PSVR2 Sense controllers in Vision Pro Settings → Bluetooth, then start tracking.")
                        }
                        TimelineView(.periodic(from: .now, by: 0.1)) { _ in
                            ForEach(appModel.tracker.controllers) { controller in
                                VStack(alignment: .leading, spacing: 5) {
                                    Text("\(controller.side.uppercased()) · \(controller.name)").font(.headline)
                                    Text(controller.trackingState)
                                    Text(controller.poseDescription).monospaced()
                                    Text(String(format: "%.0f Hz · last update %@ ago", controller.rateHz,
                                                controller.ageDescription)).font(.caption)
                                    Text(controller.inputDescription).font(.caption).monospaced()
                                    Text("Locations: \(controller.locations.joined(separator: ", "))")
                                        .font(.caption).foregroundStyle(.secondary)
                                }
                                Divider()
                            }
                        }
                    }
                }.frame(width: 320)
                if let desktopURL {
                    WebViewHost(url: desktopURL, tracker: appModel.tracker, spatialScene: appModel.spatialScene,
                                requestTracking: { appModel.requestTracking($0) },
                                reportPage: { pageStatus = $0 }) { navigationError = $0 }
                        .id(desktopLoadID)
                } else {
                    ContentUnavailableView("Open your Desktop", systemImage: "network",
                        description: Text("Enter the Mac’s Desktop address above. The existing app, login and gateway stay on your Mac."))
                }
            }
        }
        .overlay(alignment: .bottom) { Text(appModel.spatialScene.status).font(.caption).padding(6) }
        .padding(20)
        .onAppear {
            if desktopURL == nil && !desktopAddress.isEmpty { loadDesktop() }
            if !requestedInitialTracking {
                requestedInitialTracking = true
                appModel.requestTracking(true)
            }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .background {
                appModel.tracker.stop()
                if appModel.immersiveSpaceState == .open {
                    Task { await dismissImmersiveSpace() }
                }
            }
        }
    }

    private func loadDesktop() {
        guard let url = URL(string: desktopAddress.trimmingCharacters(in: .whitespacesAndNewlines)),
              ["http", "https"].contains(url.scheme?.lowercased() ?? ""),
              url.host != nil, url.user == nil, url.password == nil else {
            navigationError = "Enter a complete http:// or https:// address without embedded credentials."
            return
        }
        navigationError = ""
        pageStatus = "Opening \(url.host ?? "Desktop")…"
        desktopURL = url
        // A failed new navigation must not leave the old HTTP page behind an HTTPS address.
        // Recreate the view on every explicit Open, including retries of the same address.
        desktopLoadID = UUID()
    }
}
