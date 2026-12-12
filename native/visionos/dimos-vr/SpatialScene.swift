import Foundation
import ImageIO
import Observation
import RealityKit
import UIKit
import simd

/// A presentation sink for Spatial Desktop's existing scene. No robot API or
/// control bindings belong here. RealityKit supplies stereoscopic rendering.
@MainActor @Observable
final class SpatialScene {
    let root = Entity()
    var status = "Waiting for Spatial Desktop scene"
    @ObservationIgnored var epoch = UUID().uuidString
    @ObservationIgnored private var entities: [String: ModelEntity] = [:]
    @ObservationIgnored private var meshes: [String: MeshResource] = [:]
    @ObservationIgnored private var textures: [String: TextureResource] = [:]
    @ObservationIgnored private var meshRevisions: [String: Int] = [:]
    @ObservationIgnored private var modelKeys: [String: String] = [:]
    @ObservationIgnored private var sequence = -1
    @ObservationIgnored private var lastStatusUpdate = Date.distantPast

    func reset() {
        root.children.removeAll()
        entities.removeAll(); meshes.removeAll(); textures.removeAll()
        meshRevisions.removeAll(); modelKeys.removeAll()
        epoch = UUID().uuidString; sequence = -1
        status = "Waiting for Spatial Desktop scene"
    }

    func apply(_ value: Any) async throws {
        guard let packet = value as? [String: Any], packet["version"] as? Int == 1 else { return }
        guard packet["active"] as? Bool == true else { root.isEnabled = false; return }
        guard packet["epoch"] as? String == epoch,
              let serial = packet["sequence"] as? Int, serial > sequence,
              let nodes = packet["nodes"] as? [[String: Any]], nodes.count <= 4096 else { return }
        for item in packet["geometries"] as? [[String: Any]] ?? [] {
            guard let id = item["id"] as? String else { continue }
            var positions: [Float] = try buffer(item["positions"])
            var indices: [UInt32] = try buffer(item["indices"])
            if item["primitive"] as? String == "points" {
                guard positions.count <= 12000 * 3, positions.count % 3 == 0 else { throw SceneError.invalidGeometry }
                let source = positions, radius = min(0.05, max(0.002, (item["radius"] as? NSNumber)?.floatValue ?? 0.01))
                positions = []; indices = []
                positions.reserveCapacity(source.count * 4); indices.reserveCapacity(source.count * 4)
                let offsets: [SIMD3<Float>] = [SIMD3(1,1,1),SIMD3(-1,-1,1),SIMD3(-1,1,-1),SIMD3(1,-1,-1)]
                for i in stride(from: 0, to: source.count, by: 3) {
                    let base = UInt32(positions.count / 3)
                    for offset in offsets { positions += [source[i]+offset.x*radius, source[i+1]+offset.y*radius, source[i+2]+offset.z*radius] }
                    indices += [0,2,1,0,1,3,0,3,2,1,2,3].map { base + $0 }
                }
                if positions.isEmpty { meshes.removeValue(forKey: id); continue }
            }
            guard positions.count <= 6_000_000, positions.count % 3 == 0, !indices.isEmpty,
                  indices.count % 3 == 0, positions.allSatisfy(\.isFinite),
                  indices.allSatisfy({ Int($0) < positions.count / 3 }) else { throw SceneError.invalidGeometry }
            var descriptor = MeshDescriptor(name: id)
            descriptor.positions = MeshBuffers.Positions(stride(from: 0, to: positions.count, by: 3).map {
                SIMD3<Float>(positions[$0], positions[$0+1], positions[$0+2])
            })
            descriptor.primitives = .triangles(indices)
            if item["normals"] is String {
                let values: [Float] = try buffer(item["normals"])
                if values.count == positions.count && values.allSatisfy(\.isFinite) {
                    descriptor.normals = MeshBuffers.Normals(stride(from: 0, to: values.count, by: 3).map { SIMD3<Float>(values[$0], values[$0+1], values[$0+2]) })
                }
            }
            if item["uv"] is String {
                let values: [Float] = try buffer(item["uv"])
                if values.count == positions.count / 3 * 2 && values.allSatisfy(\.isFinite) {
                    descriptor.textureCoordinates = MeshBuffers.TextureCoordinates(stride(from: 0, to: values.count, by: 2).map { SIMD2<Float>(values[$0], values[$0+1]) })
                }
            }
            meshes[id] = try MeshResource.generate(from: [descriptor])
            meshRevisions[id] = serial
            await Task.yield()
        }
        for item in packet["textures"] as? [[String: Any]] ?? [] {
            guard let id = item["id"] as? String, let encoded = item["data"] as? String,
                  encoded.utf8.count <= 16_000_000, let data = Data(base64Encoded: encoded),
                  let source = CGImageSourceCreateWithData(data as CFData, nil),
                  let image = CGImageSourceCreateImageAtIndex(source, 0, nil), image.width <= 1536, image.height <= 1536 else { continue }
            if let texture = textures[id] {
                try texture.replace(withImage: image, options: .init(semantic: .color))
            } else {
                textures[id] = try TextureResource.generate(from: image, options: .init(semantic: .color))
            }
        }
        await Task.yield()
        var seen = Set<String>(), usedMeshes = Set<String>(), usedTextures = Set<String>()
        for node in nodes {
            guard let id = node["id"] as? String, let meshID = node["geometry"] as? String, let mesh = meshes[meshID],
                  let values = node["matrix"] as? [Double], values.count == 16, values.allSatisfy(\.isFinite),
                  let rgba = node["color"] as? [Double], rgba.count == 4, rgba.allSatisfy(\.isFinite) else { continue }
            let entity = entities[id] ?? ModelEntity()
            if entities[id] == nil { entities[id] = entity; root.addChild(entity) }
            seen.insert(id); usedMeshes.insert(meshID)
            let m = values.map(Float.init)
            entity.transform = Transform(matrix: simd_float4x4(
                SIMD4(m[0],m[1],m[2],m[3]), SIMD4(m[4],m[5],m[6],m[7]),
                SIMD4(m[8],m[9],m[10],m[11]), SIMD4(m[12],m[13],m[14],m[15])))
            let textureID = node["texture"] as? String
            if let textureID { usedTextures.insert(textureID) }
            let modelKey = "\(meshID):\(meshRevisions[meshID] ?? 0):\(rgba):\(textureID ?? ""):\(textureID.flatMap { textures[$0] } != nil):\(node["unlit"] ?? false):\(node["doubleSided"] ?? false)"
            if modelKeys[id] == modelKey { continue }
            modelKeys[id] = modelKey
            let texture = textureID.flatMap { textures[$0] }.map(MaterialParameters.Texture.init)
            let color = UIColor(red: CGFloat(rgba[0]), green: CGFloat(rgba[1]), blue: CGFloat(rgba[2]), alpha: CGFloat(rgba[3]))
            // Canvas panels keep their exact pixels, including camera imagery and hit
            // regions. They are distinct 3D surfaces, not a screenshot of the window.
            if node["unlit"] as? Bool == true {
                var material = UnlitMaterial()
                material.color = .init(tint: color, texture: texture)
                material.faceCulling = node["doubleSided"] as? Bool == true ? .none : .back
                material.blending = .transparent(opacity: .init(floatLiteral: Float(rgba[3])))
                entity.model = ModelComponent(mesh: mesh, materials: [material])
            } else {
                var material = PhysicallyBasedMaterial()
                material.baseColor = .init(tint: color, texture: texture)
                material.roughness = .init(floatLiteral: 0.65)
                material.faceCulling = node["doubleSided"] as? Bool == true ? .none : .back
                if rgba[3] < 1 { material.blending = .transparent(opacity: .init(floatLiteral: Float(rgba[3]))) }
                entity.model = ModelComponent(mesh: mesh, materials: [material])
            }
        }
        for id in Array(entities.keys) where !seen.contains(id) { entities.removeValue(forKey: id)?.removeFromParent(); modelKeys.removeValue(forKey: id) }
        meshes = meshes.filter { usedMeshes.contains($0.key) }
        meshRevisions = meshRevisions.filter { usedMeshes.contains($0.key) }
        textures = textures.filter { usedTextures.contains($0.key) }
        root.isEnabled = true; sequence = serial
        if Date().timeIntervalSince(lastStatusUpdate) >= 0.5 {
            let diagnostics = packet["diagnostics"] as? [String: Any] ?? [:]
            status = "Native immersive scene: \(entities.count) objects · frame \(serial) · unsupported \(diagnostics["unsupported"] ?? 0) · loading \(diagnostics["loading"] ?? 0) · limited \(diagnostics["limited"] ?? 0)"
            lastStatusUpdate = Date()
        }
    }

    private func buffer<T>(_ value: Any?) throws -> [T] {
        guard let value = value as? String, value.utf8.count <= 32_000_000,
              let data = Data(base64Encoded: value), data.count % MemoryLayout<T>.stride == 0 else { throw SceneError.invalidGeometry }
        return data.withUnsafeBytes { bytes in
            stride(from: 0, to: data.count, by: MemoryLayout<T>.stride).map { bytes.loadUnaligned(fromByteOffset: $0, as: T.self) }
        }
    }

    enum SceneError: Error { case invalidGeometry }
}
