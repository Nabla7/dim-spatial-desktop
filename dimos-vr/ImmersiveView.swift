//
//  ImmersiveView.swift
//  dimos-vr
//
//  Created by Pim Van den Bosch on 11/12/2026.
//

import SwiftUI
import RealityKit

struct ImmersiveView: View {
    @Environment(AppModel.self) var appModel

    var body: some View {
        // Keep the Desktop window visible while the native tracking space is open.
        RealityView { content in
            let origin = Entity()
            content.add(origin)
            appModel.tracker.start(origin: origin)
        }
            .onDisappear { appModel.tracker.stop() }
    }
}

#Preview(immersionStyle: .full) {
    ImmersiveView()
        .environment(AppModel())
}
