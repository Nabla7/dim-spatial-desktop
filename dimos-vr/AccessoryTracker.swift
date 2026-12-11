import ARKit
import Foundation
import GameController
import Observation
import QuartzCore
import simd

struct ControllerReading: Identifiable {
    let id: UUID
    let name: String
    let side: String
    let locations: [String]
    var trackingState = "Waiting for pose"
    var position: [Float] = []
    var quaternion: [Float] = []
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

    func start() {
        guard !enabled else { return }
        guard AccessoryTrackingProvider.isSupported else {
            status = "Accessory tracking is unavailable here. Run on a physical Vision Pro with visionOS 26+."
            return
        }
        enabled = true
        for name in [Notification.Name.GCControllerDidConnect, .GCControllerDidDisconnect] {
            observers.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                guard let self else { return }
                Task { @MainActor in self.reconfigure() }
            })
        }
        snapshotTask = Task { [weak self] in
            while !Task.isCancelled {
                self?.publishDiagnosticSnapshot()
                try? await Task.sleep(for: .milliseconds(100))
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
        observers.forEach(NotificationCenter.default.removeObserver)
        observers.removeAll()
        devices.removeAll(); latest.removeAll(); counts.removeAll(); controllers.removeAll()
        status = "Tracking stopped."
        onSnapshot?(["version": 1, "active": false, "controllers": []])
    }

    private func reconfigure() {
        guard enabled else { return }
        generation += 1
        let current = generation
        trackingTask?.cancel(); eventTask?.cancel(); session.stop()
        session = ARKitSession()
        devices.removeAll(); latest.removeAll(); counts.removeAll(); controllers.removeAll()
        let connected = GCController.controllers().filter { $0.productCategory == GCProductCategorySpatialController }
        status = connected.isEmpty ? "No spatial controllers connected. Pair both PSVR2 Sense controllers in Settings → Bluetooth." : "Requesting accessory tracking…"
        guard !connected.isEmpty else { return }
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
                    else { self.status = "Accessory provider: \(state)" }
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
                let provider = AccessoryTrackingProvider(accessories: accessories)
                try await activeSession.run([provider])
                guard self.generation == current, !Task.isCancelled else { return }
                self.status = "Tracking \(accessories.count) controllers. Move each hand and press its controls."
                for await update in provider.anchorUpdates {
                    guard self.generation == current, !Task.isCancelled else { return }
                    let anchor = update.anchor
                    let id = anchor.accessory.id
                    guard var reading = self.latest[id] else { continue }
                    let now = CACurrentMediaTime()
                    if update.event == .removed {
                        reading.trackingState = "Removed"
                        reading.position = []; reading.quaternion = []; reading.receivedAt = 0
                    } else {
                        reading.trackingState = anchor.trackingState.description
                        reading.timestamp = anchor.timestamp
                        reading.receivedAt = now
                        // Native accessory origin, NOT a calibrated WebXR grip pose.
                        let transform = anchor.originFromAnchorTransform
                        let p = transform.columns.3
                        let q = simd_quatf(transform).vector
                        if anchor.trackingState == .positionOrientationTracked {
                            reading.position = [p.x, p.y, p.z]
                            reading.quaternion = [q.x, q.y, q.z, q.w]
                        } else {
                            reading.position = []; reading.quaternion = []
                        }
                        var count = self.counts[id] ?? (start: now, count: 0)
                        count.count += 1
                        if now - count.start >= 1 {
                            reading.rateHz = Double(count.count) / (now - count.start)
                            count = (start: now, count: 0)
                        }
                        self.counts[id] = count
                    }
                    self.latest[id] = reading
                }
            } catch {
                guard self.generation == current, !Task.isCancelled else { return }
                self.status = "Cannot start accessory tracking: \(error.localizedDescription)"
                self.latest.removeAll(); self.controllers.removeAll()
            }
        }
    }

    private func publishDiagnosticSnapshot() {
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
        }
        controllers = latest.values.sorted { $0.side == $1.side ? $0.id.uuidString < $1.id.uuidString : $0.side < $1.side }
        onSnapshot?([
            "version": 1, "active": enabled, "diagnosticOnly": true,
            "coordinateSpace": "arkit-world-reference", "poseLocation": "accessory-origin",
            "controllers": controllers.map { reading -> [String: Any] in
                ["id": reading.id.uuidString, "side": reading.side, "name": reading.name,
                 "trackingState": reading.trackingState, "timestamp": reading.timestamp,
                 "ageMs": reading.receivedAt == 0 ? -1 : (CACurrentMediaTime() - reading.receivedAt) * 1000,
                 "position": reading.position, "quaternion": reading.quaternion, "inputs": reading.inputs]
            }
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
