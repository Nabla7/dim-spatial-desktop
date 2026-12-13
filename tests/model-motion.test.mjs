import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const hook = registerHooks({resolve(specifier, context, next) {
  if (specifier === 'three') return {url: new URL('../frontend/vendor/three/three.module.min.js', import.meta.url).href, shortCircuit: true};
  if (specifier.startsWith('three/addons/')) return {url: new URL('../frontend/vendor/' + specifier, import.meta.url).href, shortCircuit: true};
  return next(specifier, context);
}});
const {MODEL_DELAY_MS, TfTree} = await import('../frontend/src/scene/tf.js');
const {Layers} = await import('../frontend/src/scene/layers.js');
const {RobotLayer} = await import('../frontend/src/scene/viz/robot.js');
const THREE = await import('three');
hook.deregister();

function add(tree, time, x, angle = 0, parent = 'world') {
  const rotation = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle);
  tree.add({transforms: [{child_frame_id: '/base', header: {frame_id: parent},
    transform: {translation: {x, y: 0, z: 0}, rotation}}]}, time);
}

const close = (x, y) => assert.ok(Math.abs(x - y) < 1e-8, x + ' ≠ ' + y);
const xAt = (tree, at) => tree.modelPose('base', at).elements[12];

test('a moving parent rotates the whole limb at the chosen display time, without changing TF', () => {
  const tf = new TfTree();
  add(tf, 0, 0);
  tf.add({transforms: [{header: {frame_id: 'base'}, child_frame_id: 'tip',
    transform: {translation: {x: 1, y: 0, z: 0}, rotation: new THREE.Quaternion()}}]}, 0);
  tf.modelPose('tip', 0);
  add(tf, 20, 0.1, Math.PI / 3);
  add(tf, 40, 0.2, 2 * Math.PI / 3);
  const latest = tf.lookup('tip');
  const layer = {links: new Map([['tip', new THREE.Group()]]), tf,
    uniforms: {time: {value: 0}}, layers: {modelDelay: MODEL_DELAY_MS}};
  RobotLayer.prototype.update.call(layer, 10 + MODEL_DELAY_MS);
  const {matrix} = layer.links.get('tip');
  close(matrix.elements[12], 0.05 + Math.cos(Math.PI / 6));
  close(matrix.elements[13], 0.5);
  assert.equal(tf.lookup('tip'), latest);
  close(latest.elements[12], -0.3);
  close(latest.elements[13], Math.sin(2 * Math.PI / 3));
  close(tf.frames.get('base').at, 40);
  layer.layers.modelDelay = 0;
  RobotLayer.prototype.update.call(layer, 43);
  assert.deepEqual(matrix.elements, latest.elements);
});

test('the model holds the newest sample on silence and breaks at discontinuities', () => {
  const tf = new TfTree();
  add(tf, 0, 0); xAt(tf, 0);
  add(tf, 20, 0.1);
  close(xAt(tf, 10), 0.05);
  close(xAt(tf, 50), 0.1);
  add(tf, 1020, 0.2);
  close(xAt(tf, 1010), 0.2);
  add(tf, 1040, 0.3, 0, 'map');
  close(xAt(tf, 1030), 0.3);
  add(tf, 1060, 1, 0, 'map');
  close(xAt(tf, 1050), 1);
  add(tf, 1080, 1.1, Math.PI, 'map');
  close(xAt(tf, 1070), 1.1);
  add(tf, 1100, 1.2, Math.PI, 'map');
  close(xAt(tf, 1090), 1.15);
  tf.resetHistory();
  close(xAt(tf, 1090), 1.2);
  add(tf, 1120, 1.1, Math.PI, 'map');
  close(xAt(tf, 1110), 1.1);
  tf.clear();
  assert.equal(tf.knows('base'), false);
  assert.deepEqual(tf.modelPose('base', 1110).elements, new THREE.Matrix4().elements);
});

test('a model refreshes even on an identical render timestamp and rejects transform cycles', () => {
  const tf = new TfTree();
  add(tf, 0, 0); xAt(tf, 0);
  add(tf, 20, 0.05);
  close(xAt(tf, 20), 0.05);
  add(tf, 20, 0.08);
  close(xAt(tf, 20), 0.08);
  add(tf, 40, 0.1);
  tf.add({transforms: [{header: {frame_id: 'base'}, child_frame_id: 'world',
    transform: {translation: {x: 0, y: 0, z: 0}, rotation: new THREE.Quaternion()}}]}, 40);
  assert.equal(tf.modelPose('base', 30), null);
  assert.equal(tf.lookup('base'), null);
});

test('Room and inspection have independent motion preferences on each blueprint', () => {
  const layers = Object.create(Layers.prototype);
  const view = {room: null};
  layers.app = {actionView: view, blueprint: {name: 'kitchen'}, xr: {presenting: false}};
  layers.choices = {}; layers.saveChoices = layers.emit = () => {};
  assert.equal(layers.modelDelay, 0);
  view.room = {};
  assert.equal(layers.modelDelay, MODEL_DELAY_MS);
  view.closeup = true;
  assert.equal(layers.modelDelay, 0);
  view.closeup = false;
  layers.app.xr.presenting = true;
  assert.equal(layers.modelDelay, 0);
  layers.app.xr.presenting = false;
  layers.setSmoothModels(false);
  assert.equal(layers.modelDelay, 0);
  view.room = null; layers.setSmoothModels(true);
  assert.equal(layers.modelDelay, MODEL_DELAY_MS);
  view.room = {};
  assert.equal(layers.modelDelay, 0);
  layers.app.blueprint.name = 'office';
  assert.equal(layers.modelDelay, MODEL_DELAY_MS);
});

test('a 90 Hz display draws a continuous path between 50 Hz samples and holds the last pose', () => {
  const tree = new TfTree();
  let tick = 0;
  for (let frame = 0; frame <= 100; frame++) {
    const now = frame * 1000 / 90;
    while (tick <= Math.min(now, 1000)) {
      add(tree, tick, tick * 0.0002);
      tick += 20;
    }
    const at = now - MODEL_DELAY_MS;
    close(xAt(tree, at), Math.max(0, Math.min(1000, at)) * 0.0002);
    close(tree.lookup('base').elements[12], (tick - 20) * 0.0002);
  }
  assert.ok(tree.frames.get('base').history.length <= 4);
});
