//
//  AppModel.swift
//  dimos-vr
//
//  Created by Pim Van den Bosch on 11/12/2026.
//

import SwiftUI

/// Maintains app-wide state
@MainActor
@Observable
class AppModel {
    let tracker = AccessoryTracker()
    let spatialScene = SpatialScene()
    let immersiveSpaceID = "ImmersiveSpace"
    enum ImmersiveSpaceState {
        case closed
        case inTransition
        case open
    }
    var immersiveSpaceState = ImmersiveSpaceState.closed
    var trackingRequested = false
    var trackingRequestID = UUID()

    func requestTracking(_ enabled: Bool) {
        trackingRequested = enabled
        trackingRequestID = UUID()
    }
}
