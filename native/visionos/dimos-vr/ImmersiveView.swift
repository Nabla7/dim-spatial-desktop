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
        // Render the existing application scene as native stereo geometry.
        RealityView { content in
            let origin = Entity()
            content.add(origin)
            origin.addChild(appModel.spatialScene.root)
            appModel.tracker.start(origin: origin)
        }
            .onDisappear { appModel.tracker.stop(); appModel.spatialScene.reset() }
    }
}

#Preview(immersionStyle: .full) {
    ImmersiveView()
        .environment(AppModel())
}
