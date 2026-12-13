// The transform tree, from every tf2_msgs.TFMessage on the bus. Layers ask where a frame is in the
// fixed frame (the root that most frames hang from) and are placed there.
import * as THREE from 'three';

const clean = name => String(name || '').replace(/^\/+/, '');
const _scale = new THREE.Vector3(1, 1, 1);

// The model can play a short distance behind incoming TF. Use arrival times on
// the render clock, even when two publishers use different source clocks.
export const MODEL_DELAY_MS = 32;
const MAX_HISTORY = 4; // enough for a 125 Hz source at this delay
const mixed = new THREE.Matrix4(), position = new THREE.Vector3(), rotation = new THREE.Quaternion();

function remember(frame, parent, t, r, now) {
  const values = frame.history;
  if (!values) { frame.history = undefined; return; }
  const gap = now - frame.at;
  // Never draw through a reconnect, reparent, room reset or large pose jump.
  if (!(gap > 0 && gap <= 2 * MODEL_DELAY_MS) || parent !== frame.parent
      || frame.position.distanceToSquared(t) > 0.25 ** 2 || Math.abs(rotation.set(r.x, r.y, r.z, r.w).normalize().dot(frame.quaternion)) < Math.SQRT1_2) {
    values.length = 0;
    return;
  }
  const sample = values.length === MAX_HISTORY ? values.pop()
    : {position: new THREE.Vector3(), quaternion: new THREE.Quaternion()};
  sample.at = frame.at;
  sample.position.copy(frame.position); sample.quaternion.copy(frame.quaternion);
  values.unshift(sample);
}

// Interpolate in each joint's own frame, then compose down the chain. Moving
// each link separately in world space would shorten limbs on a turn.
function relativePose(frame, at) {
  if (frame.history === null) return frame.matrix; // Waiting for this connection's first sample.
  const values = frame.history ??= [];
  if (at >= frame.at || !values.length) return frame.matrix;
  let end = frame;
  for (const start of values) {
    if (at >= start.at) {
      const t = (at - start.at) / (end.at - start.at);
      position.lerpVectors(start.position, end.position, t);
      rotation.slerpQuaternions(start.quaternion, end.quaternion, t);
      return mixed.compose(position, rotation, _scale);
    }
    end = start;
  }
  return mixed.compose(end.position, end.quaternion, _scale);
}

export class TfTree {
  constructor() {
    this.frames = new Map();   // child -> {parent, matrix, at}
    this.parents = new Set();  // every frame something hangs from
    this.version = 0; this.cache = new Map(); this.cacheVersion = -1; this.fixed = ''; this.fixedVersion = -1;
    this.display = new Map(); this.displayAt = null; this.displayVersion = -1;
    this.structure = 0; this.depth = 0;  // structure counts changes to who hangs from whom
  }

  clear() { this.frames.clear(); this.parents.clear(); this.version++; this.structure++; }

  resetHistory() {
    this.display.clear();
    for (const frame of this.frames.values()) frame.history = null;
  }

  // One decoded TFMessage.
  add(message, now) {
    for (const stamped of message.transforms || []) {
      const child = clean(stamped.child_frame_id), parent = clean(stamped.header?.frame_id);
      if (!child || child === parent) continue;
      const t = stamped.transform?.translation, r = stamped.transform?.rotation;
      if (!t || !r) continue;
      let frame = this.frames.get(child);
      if (!frame) { frame = {parent, matrix: new THREE.Matrix4(), position: new THREE.Vector3(), quaternion: new THREE.Quaternion(), at: now}; this.frames.set(child, frame); this.structure++; }
      else remember(frame, parent, t, r, now);
      if (frame.parent !== parent) { frame.parent = parent; this.structure++; }
      this.parents.add(parent);
      frame.position.set(t.x, t.y, t.z); frame.quaternion.set(r.x, r.y, r.z, r.w).normalize();
      frame.matrix.compose(frame.position, frame.quaternion, _scale); frame.at = now;
    }
    this.version++;
  }

  get size() { return this.frames.size; }

  // The root with the most frames under it: "world", "map", "odom", whatever this robot calls it.
  get root() {
    if (this.fixedVersion === this.structure) return this.fixed;
    const counts = new Map();
    for (const child of this.frames.keys()) { const root = this.rootOf(child); counts.set(root, (counts.get(root) || 0) + 1); }
    this.fixed = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] || ''; this.fixedVersion = this.structure;
    return this.fixed;
  }

  rootOf(name) {
    let frame = clean(name), guard = 0;
    while (this.frames.has(frame) && guard++ < 256) frame = this.frames.get(frame).parent;
    return frame;
  }

  // The frame's pose in the fixed frame, or null while the tree does not reach it. A frame the tree has
  // never heard of is taken to be the fixed frame itself (a cloud stamped "world" with no tf at all).
  lookup(name) {
    if (this.cacheVersion !== this.version) { this.cache.clear(); this.cacheVersion = this.version; }
    return this.resolve(clean(name), this.cache, null);
  }

  // Only for drawing a model. Measurement, picking, diagnostics and controls
  // use lookup(), which always returns the latest received transforms.
  modelPose(name, at) {
    if (this.displayVersion !== this.version || this.displayAt !== at) {
      this.display.clear(); this.displayVersion = this.version; this.displayAt = at;
    }
    return this.resolve(clean(name), this.display, at);
  }

  resolve(frame, cache, at) {
    if (cache.has(frame)) return cache.get(frame);
    let result;
    const entry = this.frames.get(frame);
    if (!entry) result = IDENTITY;
    else {
      // A cycle in the tree (two publishers disagreeing) ends here instead of recursing forever.
      let parent = null;
      if (this.depth < 256) { this.depth++; parent = this.resolve(entry.parent, cache, at); this.depth--; }
      result = parent ? new THREE.Matrix4().multiplyMatrices(parent, at === null ? entry.matrix : relativePose(entry, at)) : null;
    }
    cache.set(frame, result);
    return result;
  }

  has(name) { return this.frames.has(clean(name)); }
  // In the tree at all: as a child, or as a root that other frames hang from.
  knows(name) { const frame = clean(name); return this.frames.has(frame) || this.parents.has(frame); }
}

const IDENTITY = new THREE.Matrix4();
