import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

registerHooks({resolve(specifier, context, next) {
  if (specifier === 'three') return {url: new URL('../frontend/vendor/three/three.module.min.js', import.meta.url).href, shortCircuit: true};
  if (specifier.startsWith('three/addons/')) return {url: new URL(`../frontend/vendor/${specifier}`, import.meta.url).href, shortCircuit: true};
  return next(specifier, context);
}});
const THREE = await import('three');
const {GLTFLoader} = await import('three/addons/loaders/GLTFLoader.js');
const {RobotLayer} = await import('../frontend/src/scene/viz/robot.js');
const {Layers} = await import('../frontend/src/scene/layers.js');
const {gateway} = await import('../frontend/src/data/gateway.js');

test('hidden and non-live tables release visual streams, retain choices and resume once per key', t => {
  const doc = globalThis.document = Object.assign(new EventTarget(), {hidden: true});
  t.after(() => delete globalThis.document);
  const subscriptions = [], bus = Object.assign(new EventTarget(), {live: true});
  bus.subscribeDecoded = bus.subscribe = (key, options, receive) => {
    const sub = {key, receive, close() { this.closed = true; }};
    subscriptions.push(sub);
    return sub;
  };
  const active = () => subscriptions.filter(sub => !sub.closed).map(sub => sub.key).sort();
  const show = value => { doc.hidden = !value; doc.dispatchEvent(new Event('visibilitychange')); layers.feeds.update(performance.now()); };
  const blueprint = Object.assign(new EventTarget(), {name: 'test', runId: 'one', running: true,
    topics: new Map(['tf', 'tf_static', 'scan', 'raw'].map(key => [key, {key, topic: '/' + key,
      type: key.startsWith('tf') ? 'tf2_msgs.TFMessage' : 'sensor_msgs.PointCloud2'}]))});
  const layers = new Layers({bus, blueprint, stage: {world: new THREE.Group(), materials: new Set(), clip: m => m},
    theme: {three: {muted: new THREE.Color()}}});
  t.after(() => layers.feeds.dispose());
  layers.sync();
  assert.deepEqual(active(), []);
  assert.equal(layers.get('scan').visible, true);
  assert.equal(layers.get('raw').visible, false);
  show(true);
  const original = subscriptions.find(sub => sub.key === 'tf');
  const sample = {transforms: [{child_frame_id: 'base', header: {frame_id: 'world'},
    transform: {translation: new THREE.Vector3(), rotation: new THREE.Quaternion()}}]};
  original.receive(sample); assert(layers.tf.has('base'));
  layers.sync(); bus.dispatchEvent(new Event('state'));
  assert.equal(subscriptions.length, 3);
  show(false); assert.deepEqual(active(), []); assert(!layers.tf.has('base'));
  layers.toggle('scan', false); layers.toggle('raw', true);
  assert.deepEqual(active(), []);
  layers.feeds.setXrVisibility(true);
  assert.deepEqual(active(), ['raw', 'tf', 'tf_static']);
  original.receive(sample); assert(!layers.tf.has('base'));
  show(true); show(false); assert.equal(subscriptions.length, 6);
  layers.setTableVisible(false); assert.deepEqual(active(), []);
  layers.feeds.setXrVisibility(null); show(true);
  assert.deepEqual(active(), []);
  layers.setTableVisible(true); assert.deepEqual(active(), ['raw', 'tf', 'tf_static']);
  subscriptions.findLast(sub => sub.key === 'tf').receive(sample);
  assert(layers.tf.has('base'));
  blueprint.runId = 'two'; layers.sync();
  assert(!layers.tf.has('base')); assert.deepEqual(active(), ['raw', 'tf', 'tf_static']);
  layers.setTableVisible(false); assert.deepEqual(active(), []);
});

test('a publishing source does not cancel the gateway negotiation of a quiet viewer', () => {
  const app = {bus: new EventTarget(), blueprint: new EventTarget(),
    stage: {world: new THREE.Group()}, theme: {}};
  app.blueprint.topics = new Map([['camera', {hz: 30}]]);
  const layers = new Layers(app); layers.framed = true; layers.autoFollow = false;
  let restarts = 0;
  layers.layers.set('camera', {visible: true, topic: {key: 'camera'}, subscriptions: [],
    lastAt: 0, shownAt: 0, update() {}, restart() { restarts++; }});
  layers.update(0.02, 30000);
  layers.update(0.02, 60000);
  assert.equal(restarts, 0);
});

test('follow keeps the robot base centered without changing view scale, yaw or floor', t => {
  const app = {bus: new EventTarget(), blueprint: new EventTarget(),
    stage: {world: new THREE.Group(), target: {center: new THREE.Vector3(0, 0, -0.08), scale: .2, yaw: .4}},
    theme: {three: {primary: new THREE.Color()}}};
  app.blueprint.topics = new Map();
  const layers = new Layers(app); layers.framed = true;
  const robot = new RobotLayer(layers, {files: {}, request: {}});
  t.after(() => robot.dispose());
  robot.visible = true;
  robot.model = {links: ['arm', 'base'].map(link => ({link}))};
  layers.layers.set('model', robot);
  const transform = (parent, child, x, y) => ({header: {frame_id: parent}, child_frame_id: child,
    transform: {translation: {x, y, z: 0}, rotation: {x: 0, y: 0, z: 0, w: 1}}});
  layers.tf.add({transforms: [transform('world', 'base', 2, 3), transform('base', 'arm', .8, 0)]}, 0);

  layers.setFollow(true); layers.update(.02, 1);
  assert.equal(layers.follow, 'base');
  assert.deepEqual(app.stage.target.center.toArray(), [2, 3, -.08]);
  layers.tf.add({transforms: [transform('world', 'base', 4, 5)]}, 2);
  layers.update(.02, 2);
  assert.deepEqual(app.stage.target.center.toArray(), [4, 5, -.08]);
  assert.equal(app.stage.target.scale, .2); assert.equal(app.stage.target.yaw, .4);

  app.stage.onManualMove();
  layers.tf.add({transforms: [transform('world', 'base', 8, 9)]}, 3);
  layers.update(.02, 3);
  assert.equal(layers.follow, null);
  assert.deepEqual(app.stage.target.center.toArray(), [4, 5, -.08]);
  layers.setFollow(true); layers.update(.02, 4);
  assert.deepEqual(app.stage.target.center.toArray(), [8, 9, -.08]);
});

test('a live USD body follows TF and keeps the source solid material', async t => {
  const pose = new THREE.Matrix4().makeTranslation(2, 3, 4);
  const layers = {bus: {}, tf: {knows: frame => frame === 'robot/arm', lookup: () => pose},
    stage: {clip: value => value, materials: new Set()}, theme: {three: {primary: new THREE.Color()}}, emit() {}};
  const layer = new RobotLayer(layers, {files: {}, request: {}});
  const scene = new THREE.Group(), solid = new THREE.MeshStandardMaterial();
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(), solid);
  mesh.userData.frame = 'robot/arm'; scene.add(mesh);
  t.mock.method(GLTFLoader.prototype, 'loadAsync', async () => ({scene}));
  t.mock.method(gateway.liveModel, 'file', () => 'model.glb');
  t.after(() => layer.dispose());

  await layer.loadUsd(async () => ({id: 'model', ready: true, frames: ['robot/arm']}));
  layer.update(0);

  assert.equal(layer.links.get('robot/arm').visible, true);
  assert.deepEqual(layer.links.get('robot/arm').matrix.elements, pose.elements);
  assert.equal(mesh.parent.rotation.x, Math.PI / 2);
  assert.equal(mesh.userData.materials.solid, solid);
  layer.setStyle('solid');
  assert.equal(mesh.material, solid);
  assert.equal(layer.pending.size, 0);
});

function loadingLayer(t) {
  const layers = {bus: {}, tf: {}, stage: {materials: new Set()}, theme: {}, emit() {}};
  const layer = new RobotLayer(layers, {files: {}, request: {}, hardware: true});
  layer.files = {};
  layer.names = [];
  let now = 100;
  t.mock.method(performance, 'now', () => now);
  const requests = [];
  t.mock.method(layer, 'ask', uri => { requests.push(uri); layer.pending.set(uri, now); });
  t.after(() => layer.dispose());
  return {layer, requests, tick(ms) { now += ms; layer.requestUsdAssets(now); }};
}

const assetReply = uri => ({uri, data: new Uint8Array([128, 42])});

test('a camera without a housing completes once and never requests a missing GLB', async t => {
  const {layer, requests, tick} = loadingLayer(t);
  const prepare = t.mock.method(gateway.liveModel, 'prepare', async () => ({
    id: 'sensor', ready: true, frames: [], shapes: 0, cameraOnly: true
  }));
  const file = t.mock.method(gateway.liveModel, 'file', () => 'missing.glb');
  layer.pending.set('root.usda', 100);
  layer.receive(assetReply('root.usda'));
  await new Promise(resolve => setImmediate(resolve));
  for (let i = 0; i < 6; i++) {
    tick(2600); layer.pump();
    layer.receive(assetReply('root.usda'));
  }
  assert.equal(prepare.mock.calls.length, 1);
  assert.equal(file.mock.calls.length, 0);
  assert.equal(layer.usdLoading, false);
  assert.equal(layer.pending.size, 0);
  assert.deepEqual(requests, []);
  assert.equal(layer.detail, 'Camera frame only');
});

const incomplete = n => ({id: 'room', ready: false,
  assets: Array.from({length: n}, (_, i) => ({name: 'tex' + i, key: 'id' + i}))});

test('simultaneous live models leave HTTP connections for controls, including on failure or a hidden layer', async t => {
  const layers = Array.from({length: 8}, () => loadingLayer(t).layer);
  const started = [], pending = [];
  t.mock.method(console, 'warn', () => {});
  t.mock.method(gateway.liveModel, 'prepare', ([id]) => new Promise((resolve, reject) => {
    started.push(id);
    pending.push({resolve, reject});
  }));
  for (const [id, layer] of layers.entries()) layer.receive({uri: 'root.usda', data: new Uint8Array([id])});
  assert.deepEqual(started, [0, 1, 2]);
  layers[4].stop();
  pending.shift().reject(Error('upload failed'));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started, [0, 1, 2, 3]);
  assert.match(layers[0].detail, /upload failed/);
  while (pending.length) {
    assert.ok(pending.length <= 3);
    pending.shift().resolve({id: 'sensor', ready: true, frames: [], cameraOnly: true});
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.deepEqual(started, [0, 1, 2, 3, 5, 6, 7]);
  assert.equal(layers[4].model, null);
  for (const i of started.slice(1)) assert.ok(layers[i].model.cameraOnly);
});

test('USD assets share the model transfer limit and cannot trigger a build after stop', async t => {
  const {layer} = loadingLayer(t);
  const waiting = [];
  const asset = t.mock.method(gateway.liveModel, 'asset', () => new Promise(resolve => waiting.push(resolve)));
  const build = t.mock.method(gateway.liveModel, 'build', async () => ({ready: true, cameraOnly: true}));
  await layer.loadUsd(async () => incomplete(3));
  for (const file of ['tex0', 'tex1', 'tex2']) layer.receive(assetReply(file));
  assert.equal(asset.mock.callCount(), 3);
  const next = loadingLayer(t).layer;
  const prepare = t.mock.method(gateway.liveModel, 'prepare', async () => ({ready: true, cameraOnly: true}));
  next.receive(assetReply('root.usda'));
  assert.equal(prepare.mock.callCount(), 0);
  layer.stop();
  for (const finish of waiting) finish();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(build.mock.callCount(), 0);
  assert.equal(prepare.mock.callCount(), 1);
  assert.ok(next.model.cameraOnly);
});

test('missing USD dependencies stay retryable and complete one build after late and duplicate replies', async t => {
  const {layer, requests, tick} = loadingLayer(t);
  const uploads = [];
  t.mock.method(gateway.liveModel, 'asset', async (id, key) => uploads.push([id, key]));
  const build = t.mock.method(gateway.liveModel, 'build', async id => ({id, ready: true, frames: []}));
  t.mock.method(gateway.liveModel, 'file', () => 'room.glb');
  t.mock.method(GLTFLoader.prototype, 'loadAsync', async () => ({scene: new THREE.Group()}));
  await layer.loadUsd(async () => incomplete(67));
  assert.deepEqual(requests, ['tex0', 'tex1', 'tex2']);
  layer.receive({uri: 'tex0', data: new Uint8Array()});
  layer.receive(assetReply('tex66')); // broadcast to another viewer
  // Drop the first file. Each successful upload frees one slot.
  for (let i = 1; i < 67; i++) {
    assert.ok(layer.pending.size <= 3);
    const uri = 'tex' + i;
    assert.ok(layer.pending.has(uri));
    layer.receive(assetReply(uri));
    layer.receive(assetReply(uri));
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(uploads.length, 66);
  assert.equal(build.mock.callCount(), 0);
  assert.match(layer.detail, /66\/67/);
  tick(3999);
  assert.equal(requests.length, 67);
  for (const wait of [1,8000,16000,32000,32000]) tick(wait);
  assert.equal(requests.filter(name => name === 'tex0').length, 6);
  assert.equal(layer.pending.size, 1);
  layer.receive(assetReply('tex0'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(build.mock.callCount(), 1);
  assert.equal(uploads.length, 67);
  assert.equal(layer.usdLoading, false);
  assert.equal(layer.usdAssets.size, 0);
  assert.equal(layer.pending.size, 0);
});

test('stopping a USD load discards pending and late uploads before a new scene', async t => {
  const {layer} = loadingLayer(t);
  let done;
  t.mock.method(gateway.liveModel, 'asset', () => new Promise(resolve => { done = resolve; }));
  const build = t.mock.method(gateway.liveModel, 'build', async () => incomplete(1));
  await layer.loadUsd(async () => incomplete(10));
  layer.receive(assetReply('tex0'));
  layer.stop();
  assert.equal(layer.usdAssets.size, 0);
  assert.equal(layer.pending.size, 0);
  await layer.loadUsd(async () => ({...incomplete(1), id: 'other'}));
  done();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(build.mock.callCount(), 0);
  assert.equal(layer.usdAssets.size, 1);
  assert.equal(layer.usdLoading, true);
});

test('failed uploads clear incomplete USD state and leave the layer ready to request the root', async t => {
  const {layer} = loadingLayer(t);
  t.mock.method(console, 'warn', () => {});
  t.mock.method(gateway.liveModel, 'asset', async () => { throw Error('connection lost'); });
  await layer.loadUsd(async () => incomplete(3));
  layer.receive(assetReply('tex1'));
  await new Promise(resolve => setImmediate(resolve));
  assert.match(layer.detail, /connection lost/);
  assert.equal(layer.usdLoading, false);
  assert.equal(layer.usdAssets.size, 0);
  assert.equal(layer.pending.size, 0);
  await layer.loadUsd(async () => incomplete(2));
  assert.equal(layer.pending.size, 2);
});
