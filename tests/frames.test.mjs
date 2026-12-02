import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const hook = registerHooks({resolve(specifier, context, next) {
  return next(specifier === 'three' ? new URL('../frontend/vendor/three/three.module.min.js', import.meta.url).href : specifier, context);
}});
const THREE = await import('three');
const {FramesLayer} = await import('../frontend/src/scene/viz/frames.js');
hook.deregister();

test('renders before TF arrives, after it arrives, and after the tree is cleared', () => {
  const poses = new Map([['world', new THREE.Matrix4()], ['base', new THREE.Matrix4().makeTranslation(1, 2, 3)]]);
  const tf = {version: 0, root: 'world', frames: new Map(), lookup: name => poses.get(name)};
  const layer = new FramesLayer({tf, stage: {clip: material => material}, theme: {three: {
    muted: new THREE.Color(), axisX: new THREE.Color(), axisY: new THREE.Color(), axisZ: new THREE.Color(),
  }}});

  layer.update();
  assert.equal(layer.axes.geometry.drawRange.count, 0);
  assert.equal(layer.links.geometry.drawRange.count, 0);
  assert.equal(layer.bounds(), null);

  tf.frames.set('base', {parent: 'world'}); tf.version++;
  layer.update();
  assert.equal(layer.axes.geometry.drawRange.count, 6);
  assert.equal(layer.links.geometry.drawRange.count, 2);
  assert.deepEqual([...layer.axes.geometry.attributes.position.array.slice(0, 3)], [1, 2, 3]);

  tf.frames.clear(); tf.version++;
  layer.update();
  assert.equal(layer.axes.geometry.drawRange.count, 0);
  assert.equal(layer.links.geometry.drawRange.count, 0);
  assert.equal(layer.bounds(), null);
});
