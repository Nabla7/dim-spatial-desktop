import ARKit
import Foundation
import GameController
import Observation
import QuartzCore
import RealityKit
import Spatial
import simd

struct ControllerReading: Identifiable {
    let id: UUID
    let name: String
    let side: String
    let locations: [String]
    var trackingState = "Waiting for pose"
    var position: [Float] = []
    var quaternion: [Float] = []
    var aim: [String: Any] = [:]
    var timestamp: TimeInterval = 0
    var receivedAt: TimeInterval = 0
    var rateHz: Double = 0
    var inputs: [String: Float] = [:]

    var ageDescription: String {
        receivedAt == 0 ? "no sample" : String(format: "%.0f ms", (CACurrentMediaTime() - receivedAt) * 1000)
    }
    var poseDescription: String {
        guard position.count == 3 else { return "Position unavailable" }
        return String(format: "xyz %.3f %.3f %.3f m\nqxyzw %.3f %.3f %.3f %.3f",
                      position[0], position[1], position[2], quaternion[0], quaternion[1], quaternion[2], quaternion[3])
    }
    var inputDescription: String {
        inputs.keys.sorted().map { String(format: "%@: %.2f", $0, inputs[$0]!) }.joined(separator: "\n")
    }
}

/// Native acquisition only. No robot coordinates, bindings, RPCs or command publishing.
@MainActor @Observable
final class AccessoryTracker {
    var status = "Ready. Start tracking after pairing both controllers."
    var controllers: [ControllerReading] = []
    @ObservationIgnored var onSnapshot: (([String: Any]) -> Void)?
    @ObservationIgnored private var session = ARKitSession()
    @ObservationIgnored private var generation = 0
    @ObservationIgnored private var enabled = false
    @ObservationIgnored private var observers: [NSObjectProtocol] = []
    @ObservationIgnored private var trackingTask: Task<Void, Never>?
    @ObservationIgnored private var eventTask: Task<Void, Never>?
    @ObservationIgnored private var snapshotTask: Task<Void, Never>?
    @ObservationIgnored private var devices: [UUID: GCController] = [:]
    @ObservationIgnored private var latest: [UUID: ControllerReading] = [:]
    @ObservationIgnored private var counts: [UUID: (start: TimeInterval, count: Int)] = [:]
    @ObservationIgnored private var world: WorldTrackingProvider?
    @ObservationIgnored private var accessoryProvider: AccessoryTrackingProvider?
    @ObservationIgnored private var trackingOrigin: Entity?
    @ObservationIgnored private var sequence = 0
    @ObservationIgnored private var lastUIUpdate: TimeInterval = 0
    @ObservationIgnored private let bridgeID = UUID().uuidString
    @ObservationIgnored private var acquisitionTiming = NativeTiming()

    func start(origin: Entity) {
        guard !enabled else { return }
        guard AccessoryTrackingProvider.isSupported else {
            status = "Accessory tracking is unavailable here. Run on a physical Vision Pro with visionOS 26+."
            publishSnapshot()
            return
        }
        enabled = true
        trackingOrigin = origin
        for name in [Notification.Name.GCControllerDidConnect, .GCControllerDidDisconnect] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                guard let self else { return }
                Task { @MainActor in self.reconfigure() }
            })
        }
        snapshotTask = Task { [weak self] in
            while !Task.isCancelled {
                self?.publishSnapshot()
                try? await Task.sleep(for: .milliseconds(16))
            }
        }
        reconfigure()
    }

    func stop() {
        enabled = false
        generation += 1
        trackingTask?.cancel(); eventTask?.cancel(); snapshotTask?.cancel()
        trackingTask = nil; eventTask = nil; snapshotTask = nil
        session.stop()
        world = nil; accessoryProvider = nil; trackingOrigin = nil
        observers.forEach(NotificationCenter.default.removeObserver)
        observers.removeAll()
        devices.removeAll(); latest.removeAll(); counts.removeAll(); controllers.removeAll()
        status = "Tracking stopped."
        publishSnapshot()
    }

    func refreshConnections() { reconfigure() }

    private func reconfigure() {
        guard enabled else { return }
        generation += 1
        let current = generation
        acquisitionTiming = NativeTiming()
        trackingTask?.cancel(); eventTask?.cancel(); session.stop()
        session = ARKitSession()
        world = nil; accessoryProvider = nil
        devices.removeAll(); latest.removeAll(); counts.removeAll(); controllers.removeAll()
        let connected = GCController.controllers().filter { $0.productCategory == GCProductCategorySpatialController }
        status = connected.isEmpty ? "No spatial controllers connected. Pair both PSVR2 Sense controllers in Settings → Bluetooth." : "Requesting accessory tracking…"
        let activeSession = session
        eventTask = Task { [weak self] in
            for await event in activeSession.events {
                guard let self, self.generation == current, !Task.isCancelled else { return }
                switch event {
                case .authorizationChanged(_, let authorization) where authorization == .denied:
                    self.status = "Accessory tracking permission denied. Enable it for this app in Settings → Privacy & Security."
                    self.invalidatePoses("Permission denied")
                case .dataProviderStateChanged(_, let state, let error):
                    if let error { self.status = "ARKit: \(error.localizedDescription)" }
                    else if state == .running && connected.isEmpty {
                        self.status = "Headset tracking active. Wake or pair both Sense controllers in Bluetooth."
                    } else { self.status = "Native tracking: \(state)" }
                    if state != .running { self.invalidatePoses("Provider: \(state)") }
                default: break
                }
            }
        }
        trackingTask = Task { [weak self] in
            guard let self else { return }
            do {
                var accessories: [Accessory] = []
                for controller in connected {
                    let accessory = try await Accessory(device: controller)
                    guard self.generation == current, !Task.isCancelled else { return }
                    accessories.append(accessory)
                    self.devices[accessory.id] = controller
                    self.latest[accessory.id] = ControllerReading(
                        id: accessory.id, name: accessory.name, side: accessory.inherentChirality.description,
                        locations: accessory.locations.map(\.rawValue))
                }
                let provider = accessories.isEmpty ? nil : AccessoryTrackingProvider(accessories: accessories)
                let world = WorldTrackingProvider()
                self.world = world
                self.accessoryProvider = provider
                var providers: [any DataProvider] = [world]
                if let provider { providers.append(provider) }
                try await activeSession.run(providers)
                guard self.generation == current, !Task.isCancelled else { return }
                guard provider != nil else {
                    self.status = "Headset tracking started. No spatial controllers connected; check the Sense controllers in Bluetooth."
                    return
                }
                self.status = "Tracking \(accessories.count) controllers. Move each hand and press its controls."

            } catch {
                guard self.generation == current, !Task.isCancelled else { return }
                self.status = "Cannot start accessory tracking: \(error.localizedDescription)"
                self.latest.removeAll(); self.controllers.removeAll()
            }
        }
    }

    // latestAnchors includes the most recent inertial data. anchorUpdates is the
    // lower-rate optical stream and can already be >100 ms old when delivered.
    // Use current, uncorrected grip poses; do not extrapolate robot targets into
    // the future or extend the existing frontend freshness limit.
    private func sampleAccessories(at now: TimeInterval) {
        guard let provider = accessoryProvider, provider.state == .running else {
            invalidatePoses("Accessory provider is not running")
            return
        }
        let anchors = Dictionary(provider.latestAnchors.map { ($0.accessory.id, $0) }, uniquingKeysWith: { _, latest in latest })
        for id in Array(latest.keys) {
            guard var reading = latest[id] else { continue }
            reading.position = []; reading.quaternion = []; reading.receivedAt = 0; reading.aim = [:]
            guard let anchor = anchors[id] else {
                reading.trackingState = "Waiting for current grip pose"
                latest[id] = reading
                continue
            }
            reading.trackingState = anchor.trackingState.description
            let changed = reading.timestamp != anchor.timestamp
            reading.timestamp = anchor.timestamp
            reading.receivedAt = now
            // Explicitly convert accessory world-reference space into the same
            // immersive origin used by DeviceAnchor. Never use accessory origin
            // as grip origin or rendered display correction for robot input.
            if anchor.trackingState == .positionOrientationTracked,
               anchor.accessory.locations.contains(.grip),
               let origin = trackingOrigin, origin.scene != nil,
               let converted = try? origin.transform(from: anchor.coordinateSpace(for: .grip, correction: .none)) {
                let transform = converted.matrix
                let p = transform.columns.3
                let q = simd_quatf(transform).vector
                reading.position = [p.x, p.y, p.z]
                reading.quaternion = [q.x, q.y, q.z, q.w]
            }
            if anchor.trackingState == .positionOrientationTracked,
               anchor.accessory.locations.contains(.aim),
               let origin = trackingOrigin, origin.scene != nil,
               let converted = try? origin.transform(from: anchor.coordinateSpace(for: .aim, correction: .none)) {
                let m = converted.matrix, p = m.columns.3, q = simd_quatf(m).vector
                reading.aim = ["position": [p.x, p.y, p.z], "quaternion": [q.x, q.y, q.z, q.w],
                               "ageMs": max(0, now - anchor.timestamp) * 1000]
            }
            var count = counts[id] ?? (start: now, count: 0)
            if changed { count.count += 1 }
            if now - count.start >= 1 {
                reading.rateHz = Double(count.count) / (now - count.start)
                count = (start: now, count: 0)
            }
            counts[id] = count
            latest[id] = reading
        }
    }

    func publishSnapshot() {
        let now = CACurrentMediaTime()
        // Poses/ages below refer to this instant. Stamping after acquisition
        // would hide its duration from the receiver's freshness calculation.
        let capturedAtMs = Date().timeIntervalSince1970 * 1000
        acquisitionTiming.begin(at: now)
        if enabled { sampleAccessories(at: now) }
        var frames: [[String: Any]] = []
        for (id, device) in devices {
            guard var reading = latest[id] else { continue }
            let input = device.input.capture()
            var values: [String: Float] = [:]
            for button in input.buttons {
                let name = button.aliases.sorted().first ?? button.localizedName ?? "button"
                values[name] = button.pressedInput.value
            }
            for pad in input.dpads {
                let name = pad.aliases.sorted().first ?? pad.localizedName ?? "stick"
                values[name + ".x"] = pad.xAxis.value
                values[name + ".y"] = pad.yAxis.value
            }
            reading.inputs = values
            latest[id] = reading
            // Apple physical inputs -> the existing xr-standard layout. Apple stick Y is
            // positive up; WebXR stick Y is positive down. No robot bindings live here.
            let primary = input.buttons[reading.side == "left" ? .x : .a] ?? input.buttons[.a]
            let secondary = input.buttons[reading.side == "left" ? .y : .b] ?? input.buttons[.b]
            let trigger = input.buttons[.trigger], grip = input.buttons[.grip]
            let stickClick = input.buttons[.thumbstickButton], stick = input.dpads[.thumbstick]
            let menu = input.buttons[.menu] ?? input.buttons[.options] ?? input.buttons[.share]
            let controlsReady = primary != nil && secondary != nil && trigger != nil && grip != nil && stickClick != nil && stick != nil
            let buttons: [Float] = [trigger?.pressedInput.value ?? 0, grip?.pressedInput.value ?? 0, 0,
                                   stickClick?.pressedInput.value ?? 0, primary?.pressedInput.value ?? 0,
                                   secondary?.pressedInput.value ?? 0, menu?.pressedInput.value ?? 0]
            frames.append(["id": id.uuidString, "side": reading.side, "name": reading.name,
                           "trackingState": reading.trackingState,
                           "ageMs": reading.receivedAt == 0 ? -1 : max(now - reading.receivedAt, now - reading.timestamp) * 1000,
                           "position": reading.position, "quaternion": reading.quaternion, "aim": reading.aim,
                           "controlsReady": controlsReady, "buttons": buttons,
                           "axes": [0, 0, stick?.xAxis.value ?? 0, -(stick?.yAxis.value ?? 0)]])
        }
        if now - lastUIUpdate >= 0.1 {
            controllers = latest.values.sorted { $0.side == $1.side ? $0.id.uuidString < $1.id.uuidString : $0.side < $1.side }
            lastUIUpdate = now
        }
        var head: [String: Any] = [:]
        if world?.state == .running, trackingOrigin?.scene != nil,
           let anchor = world?.queryDeviceAnchor(atTimestamp: now), anchor.isTracked {
            let p = anchor.originFromAnchorTransform.columns.3
            let q = simd_quatf(anchor.originFromAnchorTransform).vector
            head = ["position": [p.x, p.y, p.z], "quaternion": [q.x, q.y, q.z, q.w], "ageMs": 0]
        }
        sequence += 1
        acquisitionTiming.finish(at: CACurrentMediaTime())
        onSnapshot?([
            "version": 2, "active": enabled, "sessionID": "\(bridgeID)-\(generation)", "sequence": sequence,
            "coordinateSpace": "arkit-immersive", "poseLocation": "grip", "capturedAtMs": capturedAtMs,
            "acquisitionTiming": acquisitionTiming.report,
            "head": head, "controllers": frames, "status": status,
            "connectedDevices": GCController.controllers().map { ["name": $0.vendorName ?? "Unknown", "category": $0.productCategory] }
        ])
    }

    private func invalidatePoses(_ reason: String) {
        for id in Array(latest.keys) {
            latest[id]?.position = []
            latest[id]?.quaternion = []
            latest[id]?.receivedAt = 0
            latest[id]?.rateHz = 0
            latest[id]?.trackingState = reason
        }
        controllers = Array(latest.values)
    }
}
