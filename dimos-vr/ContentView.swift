//
//  ContentView.swift
//  dimos-vr
//
//  Created by Pim Van den Bosch on 11/12/2026.
//

import SwiftUI
import RealityKit

struct ContentView: View {

    var body: some View {
        VStack {
            ToggleImmersiveSpaceButton()
        }
    }
}

#Preview(windowStyle: .automatic) {
    ContentView()
        .environment(AppModel())
}
