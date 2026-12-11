//
//  ToggleImmersiveSpaceButton.swift
//  dimos-vr
//
//  Created by Pim Van den Bosch on 11/12/2026.
//

import SwiftUI

struct ToggleImmersiveSpaceButton: View {

    @Environment(AppModel.self) private var appModel

    @Environment(\.dismissImmersiveSpace) private var dismissImmersiveSpace
    @Environment(\.openImmersiveSpace) private var openImmersiveSpace

    var body: some View {
        Button {
            appModel.requestTracking(appModel.immersiveSpaceState != .open)
        } label: {
            Text(appModel.immersiveSpaceState == .open ? "Stop controller tracking" : "Start controller tracking")
        }
        .disabled(appModel.immersiveSpaceState == .inTransition)
        .animation(.none, value: 0)
        .fontWeight(.semibold)
        .onChange(of: appModel.trackingRequestID) { _, _ in
            Task { @MainActor in
                if appModel.immersiveSpaceState == .open && appModel.trackingRequested {
                    appModel.tracker.refreshConnections()
                    return
                }
                if appModel.immersiveSpaceState == .closed && !appModel.trackingRequested { return }
                appModel.tracker.status = appModel.trackingRequested ? "Opening native tracking space…" : "Stopping native tracking…"
                appModel.tracker.publishSnapshot()
                switch appModel.immersiveSpaceState {
                    case .open:
                        guard !appModel.trackingRequested else { return }
                        appModel.immersiveSpaceState = .inTransition
                        await dismissImmersiveSpace()
                        // Don't set immersiveSpaceState to .closed because there
                        // are multiple paths to ImmersiveView.onDisappear().
                        // Only set .closed in ImmersiveView.onDisappear().

                    case .closed:
                        guard appModel.trackingRequested else { return }
                        appModel.immersiveSpaceState = .inTransition
                        switch await openImmersiveSpace(id: appModel.immersiveSpaceID) {
                            case .opened:
                                if !appModel.trackingRequested { await dismissImmersiveSpace() }
                                // Don't set immersiveSpaceState to .open because there
                                // may be multiple paths to ImmersiveView.onAppear().
                                // Only set .open in ImmersiveView.onAppear().
                                break

                            case .userCancelled, .error:
                                appModel.tracker.status = "Tracking space was canceled or could not open. Try again."
                                appModel.tracker.publishSnapshot()
                                // On error, we need to mark the immersive space
                                // as closed because it failed to open.
                                fallthrough
                            @unknown default:
                                // On unknown response, assume space did not open.
                                appModel.immersiveSpaceState = .closed
                        }

                    case .inTransition:
                        // This case should not ever happen because button is disabled for this case.
                        break
                }
            }
        }
    }
}
