//
//  dimos_vrApp.swift
//  dimos-vr
//
//  Created by Pim Van den Bosch on 11/12/2026.
//

import SwiftUI

@main
struct dimos_vrApp: App {
    
    @State private var appModel = AppModel()
    
    var body: some Scene {
        WindowGroup {
            ContentView().environment(appModel)
        }
        .defaultSize(width: 1100, height: 750)
        
        ImmersiveSpace(id: appModel.immersiveSpaceID) {
            ImmersiveView()
                .environment(appModel)
                .onAppear {
                    appModel.immersiveSpaceState = .open
                }
                .onDisappear {
                    appModel.immersiveSpaceState = .closed
                    appModel.tracker.stop()
                }
        }
        .immersionStyle(selection: .constant(.mixed), in: .mixed)
    }
}
