import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const hook = registerHooks({resolve(specifier, context, next) {
  return next(specifier === 'three' ? new URL('../frontend/vendor/three/three.module.min.js', import.meta.url).href : specifier, context);
}});
const THREE = await import('three');
const {NativeScene} = await import('../frontend/src/xr/native-scene.js');
hook.deregister();

function setup() {
  const scene = new THREE.Scene(), app = {scene, xr: {native: true}, theme: {three: {primary: new THREE.Color(1, 1, 1)}}};
  const bridge = new NativeScene(app, () => 0); bridge.available = true; bridge.session = new EventTarget();
  return {scene, app, bridge};
}

test('native scene exports actual 3D geometry, instancing, transforms and removes hidden nodes', () => {
  const {scene, bridge} = setup();
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 2, 3), new THREE.MeshBasicMaterial(), 2);
  mesh.position.x = 2; mesh.setMatrixAt(1, new THREE.Matrix4().makeTranslation(3, 0, 0)); scene.add(mesh);
  const first = bridge.packet('host');
  assert.equal(first.nodes.length, 2); assert.equal(first.geometries.length, 1);
  assert.equal(first.nodes[0].matrix[12], 2); assert.equal(first.nodes[1].matrix[12], 5);
  assert(Buffer.from(first.geometries[0].positions, 'base64').length > 0);
  const next = bridge.packet('host'); assert.equal(next.geometries.length, 0, 'unchanged meshes are not resent');
  mesh.visible = false; assert.equal(bridge.packet('host').nodes.length, 0);
  mesh.visible = true; assert.equal(bridge.packet('host').geometries.length, 1, 'reappearing geometry is restored');
  assert.equal(bridge.packet('new-host').geometries.length, 1, 'host reset receives complete resources');
});

test('native scene respects geometry draw ranges and refreshes changed points', () => {
  const {scene, bridge} = setup();
  const geometry = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([1,2,3,4,5,6,7,8,9], 3));
  geometry.setDrawRange(0, 2);
  scene.add(new THREE.Points(geometry, new THREE.PointsMaterial()));
  const first = bridge.packet('host');
  assert.equal(Buffer.from(first.geometries[0].positions, 'base64').length, 2 * 3 * 4);
  assert.equal(bridge.packet('host').geometries.length, 0);
  bridge.clock = () => 200;
  geometry.attributes.position.setX(0, 9); geometry.attributes.position.needsUpdate = true;
  assert.equal(bridge.packet('host').geometries.length, 1);
});

test('native scene reports unsupported shaders and never substitutes their undeformed meshes', () => {
  const {scene, bridge} = setup();
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.ShaderMaterial()));
  const packet = bridge.packet('host'); assert.equal(packet.nodes.length, 0); assert.equal(packet.diagnostics.unsupported, 1);
});

test('native panel image corners align with the existing canvas pointer hit regions', () => {
  const {scene, bridge} = setup();
  const texture = new THREE.CanvasTexture({width: 200, height: 100});
  bridge.packet('host');
  bridge.textures.set(texture.uuid, {version: texture.version, at: 0, sent: true});
  const plane = new THREE.PlaneGeometry(2, 1);
  scene.add(new THREE.Mesh(plane, new THREE.MeshBasicMaterial({map: texture})));
  const data = Buffer.from(bridge.packet('host').geometries[0].uv, 'base64');
  const pixelCorners = [];
  for (let i = 0; i < plane.attributes.uv.count; i++) {
    const u = data.readFloatLE(i * 8), v = data.readFloatLE(i * 8 + 4);
    pixelCorners.push([u * 200, (1 - v) * 100]);
  }
  assert.deepEqual(pixelCorners, [[0, 0], [200, 0], [0, 100], [200, 100]],
    'top-row labels must appear on the top-row hit regions, without vertical or horizontal reflection');
});

test('native data-texture rows retain their explicit non-flipped Three orientation', () => {
  const {scene, bridge} = setup();
  const texture = new THREE.DataTexture(new Uint8Array(16), 2, 2);
  bridge.packet('host');
  bridge.textures.set(texture.uuid, {version: texture.version, at: 0, sent: true});
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial({map: texture})));
  const data = Buffer.from(bridge.packet('host').geometries[0].uv, 'base64');
  assert.equal(data.readFloatLE(4), 0, 'the top vertex samples the opposite image row for raw data textures');
  assert.equal(data.readFloatLE(20), 1);
});

test('native canvas encoding is asynchronous and retains the last delivered texture', async t => {
  const savedDocument = globalThis.document, callbacks = [], jobs = [];
  globalThis.document = {createElement: () => ({width: 0, height: 0,
    getContext: () => ({drawImage() {}}),
    toDataURL() { throw new Error('Synchronous image compression must not block controller input'); },
    toBlob(callback) { callbacks.push(callback); },
  })};
  t.after(() => { globalThis.document = savedDocument; });
  const {scene, bridge} = setup();
  bridge.schedule = fn => jobs.push(fn);
  const texture = new THREE.Texture({width: 128, height: 128}); texture.needsUpdate = true;
  scene.add(new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial({map: texture})));
  assert.equal(bridge.packet('host').nodes.length, 0, 'a pending initial image is not shown as a blank opaque panel');
  assert.equal(callbacks.length, 0, 'canvas preparation is deferred out of the input/render call');
  jobs.shift()();
  assert.equal(callbacks.length, 1);
  await callbacks.shift()(new Blob(['image-one']));
  texture.needsUpdate = true; bridge.clock = () => 200;
  const ready = bridge.packet('host');
  assert.equal(ready.nodes.length, 1); assert.equal(ready.textures.length, 1);
  assert.equal(Buffer.from(ready.textures[0].data, 'base64').toString(), 'image-one');
  jobs.shift()();
  assert.equal(callbacks.length, 1, 'a new encoding can follow delivery without losing the completed image');
  const pending = bridge.packet('host'); assert.equal(pending.nodes.length, 1); assert.equal(pending.textures.length, 0);
});
