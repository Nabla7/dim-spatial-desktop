// Presentation adapter only: export the existing scene, never robot topics or commands.
// RealityKit owns stereo projection/compositing. JavaScript retains layout, hit testing,
// panels, visualization state and the normal Controls lease/arming path.
import * as THREE from 'three';

const binary = array => {
  const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(text);
};
const attribute = (attr, size) => {
  const values = new Float32Array(attr.count * size);
  for (let i = 0; i < attr.count; i++) for (let c = 0; c < size; c++) values[i * size + c] = attr.getComponent(i, c);
  return values;
};

export class NativeScene {
  constructor(app, clock = () => performance.now(), schedule = fn => setTimeout(fn, 16)) {
    this.clock = clock; this.schedule = schedule; this.textureJobs = [];
    this.app = app; this.available = globalThis.dimosNativeSceneHost === 1;
    this.epoch = null; this.geometries = new Map(); this.textures = new Map(); this.geometryTimes = new Map();
    this.session = null; this.buttons = new Map(); this.sequence = 0;
    this.diagnostics = {state: 'waiting', meshes: 0, unsupported: 0};
  }

  update(dt) {
    if (!this.available) return null;
    const app = this.app, input = app.nativeInput, frame = input.frame();
    if (!frame) {
      if (this.session) {
        this.session.dispatchEvent(new Event('end')); this.session = null; this.buttons.clear();
        app.xr.presenting = false; app.xr.session = null; app.xr.native = false;
        app.onSessionEnd(); app.xr.dispatchEvent(new Event('change'));
      }
      return null;
    }
    if (frame.session !== this.session) {
      this.session?.dispatchEvent(new Event('end')); this.buttons.clear(); this.session = frame.session;
      app.xr.native = true; app.xr.presenting = true; app.xr.mode = 'immersive-ar';
      app.xr.passthrough = true; app.xr.session = frame.session; app.xr.needsPlacement = true;
      app.onSessionStart(frame.session, input.reference);
      app.xr.dispatchEvent(new Event('change'));
    }
    const head = frame.getViewerPose();
    if (head) {
      app.camera.position.copy(head.transform.position); app.camera.quaternion.copy(head.transform.orientation);
      if (app.xr.needsPlacement) {
        const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(app.camera.quaternion);
        if (Math.hypot(forward.x, forward.z) > 0.1) {
          app.placeAround(app.camera.position, Math.atan2(-forward.x, -forward.z)); app.xr.needsPlacement = false;
        }
      }
    }
    // Same rays, hit regions, panel grabs and scroll/drive arbitration as WebXR.
    app.pointers.update(dt, frame, app.theme.three.primary, true);
    for (const source of frame.session.inputSources) {
      const tracked = !!frame.getPose(source.targetRaySpace);
      const state = this.buttons.get(source) ?? {values: [false, false], blocked: true};
      const current = [0, 1].map(index => source.gamepad.buttons[index]?.pressed === true);
      if (!tracked) {
        const pointer = app.pointers.sources.get(source);
        if (pointer) { app.pointers.cancel(pointer); app.pointers.hover(pointer, null); }
        state.blocked = true;
      }
      if (tracked && !current.some(Boolean)) state.blocked = false;
      const before = state.values;
      if (!tracked || state.blocked) { this.buttons.set(source, {values: current, blocked: true}); continue; }
      for (let i = 0; i < 2; i++) if (current[i] !== before[i]) {
        const event = new Event(`${i ? 'squeeze' : 'select'}${current[i] ? 'start' : 'end'}`);
        event.inputSource = source; event.frame = frame; frame.session.dispatchEvent(event);
      }
      this.buttons.set(source, {values: current, blocked: false});
    }
    return frame;
  }

  queueTexture(work) {
    this.textureJobs.push(work);
    if (this.textureJobs.length !== 1) return;
    const next = () => {
      const job = this.textureJobs[0];
      try { job?.(); } finally {
        this.textureJobs.shift();
        if (this.textureJobs.length) this.schedule(next);
      }
    };
    this.schedule(next);
  }

  // The host polls with one in-flight request. Resources are sent only when changed;
  // transforms are snapshots, so rendering can drop frames without building a queue.
  packet(epoch) {
    if (!this.available || !this.app.xr.native || !this.session) return {version: 1, active: false};
    if (epoch !== this.epoch) { this.epoch = epoch; this.geometries.clear(); this.textures.clear(); this.geometryTimes.clear(); }
    const app = this.app, geometries = [], textures = [], nodes = [], usedGeometry = new Set(), usedTexture = new Set();
    let unsupported = 0, limited = 0, loading = 0, geometryBytes = 0, textureMs = 0, geometryMs = 0;
    const started = this.clock();
    const scratch = new THREE.Matrix4(), world = new THREE.Matrix4();
    app.scene.updateMatrixWorld(true);
    app.scene.traverseVisible(object => {
      if (!object.geometry || !(object.isMesh || object.isLine || object.isPoints)) return;
      const geometry = object.geometry, positions = geometry.attributes.position;
      if (!positions?.count || object.isSkinnedMesh) { unsupported++; return; }
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      const groups = geometry.groups.length && Array.isArray(object.material) ? geometry.groups : [{start: 0, count: Infinity, materialIndex: 0}];
      for (let gi = 0; gi < groups.length; gi++) {
        const group = groups[gi], material = materials[group.materialIndex];
        if (!material?.visible || material.opacity === 0) continue;
        // Arbitrary shader programs (e.g. GPU depth reprojection) are not portable.
        // Canvas UI and point geometry have explicit presentation equivalents here.
        if (material.isShaderMaterial && !object.userData.panel && !object.isPoints && !material.userData.nativeSurface) { unsupported++; continue; }
        const map = material.map ?? material.uniforms?.map?.value;
        let texture = null;
        if (map?.image) {
          texture = map.uuid; usedTexture.add(texture);
          const previous = this.textures.get(texture), now = this.clock();
          const textureStarted = this.clock();
          if (previous?.ready) { textures.push({id: texture, data: previous.ready}); previous.ready = null; previous.sent = true; }
          if (!previous || (!previous.pending && previous.version !== map.version && now - previous.at >= 80)) {
            const entry = {version: map.version, at: now, pending: true, sent: previous?.sent ?? false, ready: null};
            this.textures.set(texture, entry);
            this.queueTexture(() => {
            try {
              const image = map.image, canvas = document.createElement('canvas');
              const width = image.videoWidth || image.naturalWidth || image.width, height = image.videoHeight || image.naturalHeight || image.height;
              if (!width || !height) throw new Error('Texture is not decoded yet');
              const scale = Math.min(1, 1536 / Math.max(width, height));
              canvas.width = Math.max(1, Math.round(width * scale)); canvas.height = Math.max(1, Math.round(height * scale));
              const ctx = canvas.getContext('2d');
              if (map.isDataTexture && image.data instanceof Uint8Array && image.data.length === image.width * image.height * 4) {
                const raw = document.createElement('canvas'); raw.width = image.width; raw.height = image.height;
                raw.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(image.data), image.width, image.height), 0, 0);
                ctx.drawImage(raw, 0, 0, canvas.width, canvas.height);
              } else ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
              // toDataURL synchronously PNG-encoded whole camera/panel canvases on
              // the same JS thread as control input. toBlob lets the browser do
              // encoding asynchronously; keep the prior texture until it is ready.
              canvas.toBlob(async blob => {
                try { if (blob) entry.ready = binary(new Uint8Array(await blob.arrayBuffer())); }
                finally { entry.pending = false; if (!entry.ready) entry.version = -1; }
              }, object.userData.panel || material.transparent ? 'image/png' : 'image/jpeg', 0.85);
            } catch (error) { entry.pending = false; entry.version = -1; entry.error = error.message; }
            });
          }
          const ready = this.textures.get(texture);
          if (ready?.ready) { textures.push({id: texture, data: ready.ready}); ready.ready = null; ready.sent = true; }
          textureMs += this.clock() - textureStarted;
          if (!ready?.sent) { loading++; continue; }
        }
        const key = `${geometry.uuid}:${gi}:${object.type}:${!!map && map.flipY !== false}`;
        usedGeometry.add(key);
        const start = Math.max(group.start, geometry.drawRange.start);
        const end = Math.min(group.start + group.count, geometry.drawRange.start + geometry.drawRange.count, geometry.index?.count ?? positions.count);
        const clipVersion = object.isPoints && material.clippingPlanes?.length ? [...object.matrixWorld.elements, ...material.clippingPlanes.flatMap(plane => [...plane.normal.toArray(), plane.constant])].map(value => value.toFixed(3)).join(',') : '';
        const version = [positions.version, geometry.attributes.normal?.version, geometry.attributes.uv?.version, geometry.index?.version, start, end, clipVersion].join(':');
        if (this.geometries.get(key) !== version && (geometryBytes >= 1024 * 1024 || (geometryBytes > 0 && this.clock() - started > 8))) {
          loading++;
          if (!this.geometries.has(key)) continue;
        } else if (this.geometries.get(key) !== version && (!object.isPoints || !this.geometries.has(key) || this.clock() - (this.geometryTimes.get(key) ?? 0) >= 100)) {
          const geometryStarted = this.clock();
          let p, indices, normals = null, uv = null, primitive = null;
          if (object.isMesh) {
            p = attribute(positions, 3);
            indices = new Uint32Array(Math.max(0, Math.floor((end - start) / 3) * 3));
            for (let i = 0; i < indices.length; i++) indices[i] = geometry.index ? geometry.index.getX(start + i) : start + i;
            if (geometry.attributes.normal) normals = attribute(geometry.attributes.normal, 3);
            if (geometry.attributes.uv) {
              uv = attribute(geometry.attributes.uv, 2);
              // RealityKit's CGImage texture import already matches ordinary Three
              // images/canvases. Flipping those UVs again inverts the visible panel
              // relative to its unchanged pointer hit regions. Only textures that
              // disable Three's image flip (e.g. data textures) need compensation.
              if (map?.flipY === false) for (let i = 1; i < uv.length; i += 2) uv[i] = 1 - uv[i];
            }
          } else if (object.isPoints) {
            // Transfer each point once; expansion into native triangles belongs on
            // the receiving side. Evenly sample the whole cloud, not its first slice.
            primitive = 'points';
            const values = [], stride = Math.max(1, Math.ceil((end-start)/12000));
            if (stride > 1) limited++;
            const point = new THREE.Vector3();
            for (let i=start; i<end; i+=stride) {
              const index = geometry.index ? geometry.index.getX(i) : i;
              point.fromBufferAttribute(positions, index).applyMatrix4(object.matrixWorld);
              if (material.clippingPlanes?.some(plane => plane.distanceToPoint(point) < 0)) continue;
              values.push(positions.getX(index), positions.getY(index), positions.getZ(index));
            }
            p = new Float32Array(values); indices = new Uint32Array();
          } else {
            // Native triangle equivalents for lines; no WebGL framebuffer copy.
            const vertices = [], faces = [], get = i => new THREE.Vector3().fromBufferAttribute(positions, geometry.index ? geometry.index.getX(i) : i);
            const count = Math.min(end - start, 40000);
            if (count < end - start) limited++;
            const step = object.isLineSegments ? 2 : 1;
            for (let i = start; i < start + count; i += step) {
              const a = get(i), base = vertices.length / 3;
              if (i + 1 < start + count) {
                const b = get(i + 1), direction = b.clone().sub(a).normalize();
                const side = new THREE.Vector3(Math.abs(direction.y) < 0.9 ? 0 : 1, Math.abs(direction.y) < 0.9 ? 1 : 0, 0).cross(direction).normalize().multiplyScalar(0.0015);
                const up = direction.clone().cross(side);
                for (const center of [a,b]) for (const v of [side,side.clone().negate(),up,up.clone().negate()]) vertices.push(center.x+v.x,center.y+v.y,center.z+v.z);
                for (const j of [0,1,4,1,5,4,2,3,6,3,7,6]) faces.push(base+j);
              }
            }
            p = new Float32Array(vertices); indices = new Uint32Array(faces);
          }
          if ((!indices.length && primitive !== 'points') || !p.every(Number.isFinite)) continue;
          geometries.push({id: key, primitive, radius: object.isPoints ? Math.max(0.002, Math.min(0.05, (material.uniforms?.uSize?.value ?? 0.04) / 3)) : null, positions: binary(p), indices: binary(indices), normals: normals && binary(normals), uv: uv && binary(uv)});
          geometryBytes += p.byteLength + indices.byteLength + (normals?.byteLength ?? 0) + (uv?.byteLength ?? 0);
          this.geometries.set(key, version); this.geometryTimes.set(key, this.clock()); geometryMs += this.clock() - geometryStarted;
        }
        const color = object.userData.panel ? new THREE.Color(1,1,1) : material.color ?? material.uniforms?.base?.value ?? material.uniforms?.tint?.value ?? app.theme.three.primary;
        const rgba = [color.r, color.g, color.b, material.uniforms?.opacity?.value ?? material.opacity ?? 1];
        const count = object.isInstancedMesh ? object.count : 1;
        for (let i = 0; i < count; i++) {
          if (nodes.length >= 4096) { limited++; break; }
          world.copy(object.matrixWorld);
          if (object.isInstancedMesh) { object.getMatrixAt(i, scratch); world.multiply(scratch); }
          nodes.push({id: `${object.uuid}:${gi}:${i}`, geometry: key, matrix: [...world.elements], color: rgba, texture,
            unlit: !!(material.isMeshBasicMaterial || (material.isShaderMaterial && !material.userData.nativeSurface) || !object.isMesh), doubleSided: !object.isMesh || material.side === THREE.DoubleSide});
        }
      }
    });
    for (const key of this.geometries.keys()) if (!usedGeometry.has(key)) { this.geometries.delete(key); this.geometryTimes.delete(key); }
    for (const key of this.textures.keys()) if (!usedTexture.has(key)) this.textures.delete(key);
    this.diagnostics = {state: 'streaming', meshes: nodes.length, unsupported, limited, loading, exportMs: this.clock() - started, geometryBytes, textureMs, geometryMs, sequence: ++this.sequence};
    return {version: 1, active: true, epoch, sequence: this.sequence, nodes, geometries, textures, diagnostics: this.diagnostics};
  }
}
