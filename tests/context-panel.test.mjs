import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const hook = registerHooks({resolve(specifier, context, next) {
  if (specifier === 'three') return {url: new URL('../frontend/vendor/three/three.module.min.js', import.meta.url).href, shortCircuit: true};
  if (specifier.startsWith('three/addons/')) return {url: new URL('../frontend/vendor/' + specifier, import.meta.url).href, shortCircuit: true};
  return next(specifier, context);
}});
const {openControl} = await import('../frontend/src/panels/control.js');
const {Rect} = await import('../frontend/src/ui/rect.js');
const THREE = await import('three');
const {ActionView} = await import('../frontend/src/scene/action-view.js');
hook.deregister();

test('the compact controls keep Arm and emergency stop available, swap safely and disarm on close', () => {
  const calls = [], buttons = new Map(), messages = [];
  let panel;
  const controls = Object.assign(new EventTarget(), {
    statuses: [], tasks: {tasks: [{value: {fault_reason: 'Lost tracking'}}], providers: []}, contextual: {available: true},
    xr: {}, goals: [], drives: [], actions: [], joints: [], switches: [], numbers: [], any: true, armed: false,
    stop: () => calls.push('stop'), disarm: () => calls.push('disarm'),
    arm(on) { this.armed = on; calls.push(on); }, watchStatus: on => calls.push('watch ' + on),
  });
  const app = {
    controls, blueprint: {running: true}, xr: new EventTarget(),
    dock: {
      has: () => !!panel, get: () => panel, sideHeight: n => n,
      open(next) { panel = next; },
      swap(next) { const old = panel; panel = next; old.dispose(); },
      close() { panel.dispose(); panel = null; },
    },
    panel(options) {
      const life = new AbortController();
      return {...options, invalidate() {}, signal: life.signal, dispose() { life.abort(); this.onDispose(); }};
    },
  };
  const draw = () => {
    buttons.clear();
    panel.draw({tone: key => key, button(rect, text, press, opts) { buttons.set(opts.id, press); },
      wrap(message) { messages.push(message); return 25; }}, new Rect(0, 0, 530, 213));
  };
  openControl(app, {compact: true});
  draw(); buttons.get('arm')();
  assert.ok(messages.includes('Lost tracking'));
  panel.tools.find(t => t.id === 'size').onClick();
  draw();
  assert.ok(buttons.has('restart-stack'));
  assert.ok(buttons.has('stop'));
  panel.tools.find(t => t.id === 'size').onClick();
  draw(); buttons.get('stop')();
  assert.deepEqual(calls, ['watch true', true, 'stop']);
  openControl(app);
  assert.deepEqual(calls.slice(-2), ['disarm', 'watch false']);
});

test('the cue follows the measured transform, points to distant targets and clears the active grasp', () => {
  const view = Object.create(ActionView.prototype);
  const target = {verb: 'pick', target: 'object', label: 'Pick', object_name: 'Object', position: [1, 0, 0], distance_m: 2};
  const context = {frame_id: 'sensor', offers: [target]};
  const model = {available: true, context, choice: target, reason: () => null};
  const pose = new THREE.Matrix4().makeRotationZ(Math.PI / 2);
  pose.setPosition(0, 1, 0);
  const viewCenter = new THREE.Vector3();
  const tf = {root: 'map', knows: () => true, rootOf: () => 'map', lookup: () => pose};
  const stage = {view: {center: viewCenter, scale: 0.4}, clipping: true, radius: 0.5};
  Object.assign(view, {model, layers: {tf}, app: {stage}, draw() {}, active: true,
    outline: new THREE.LineLoop(), anchor: new THREE.Group(), badge: new THREE.Sprite(), arrow: new THREE.Mesh(), ring: new THREE.Mesh()});
  view.update(0.01);
  assert.ok(view.arrow.visible && !view.ring.visible);
  assert.ok(Math.abs(view.arrow.rotation.z - Math.PI / 2) < 1e-6);
  assert.ok(view.anchor.position.y < stage.radius / stage.view.scale);
  assert.deepEqual(target.position, [1, 0, 0]);
  viewCenter.y = 1.8;
  view.update(0.01);
  assert.ok(view.anchor.visible && view.ring.visible && !view.arrow.visible);
  assert.equal(view.anchor.position.y, 2);
  context.current = {state: 'running', action: target};
  view.update(0.01); assert.equal(view.anchor.visible, false);
  context.current = null; tf.root = 'other';
  view.update(0.01); assert.equal(view.anchor.visible, false);
});

test('a scene hit previews the nearest offered point in a rotated frame, and disappears on expiry', () => {
  const view = Object.create(ActionView.prototype);
  const surface = [0,1,2].map(i=>({verb:'place', target:'rack-' + i, region:'shelf', label:'Store',
    position:[0.1, i / 100, 0.3], footprint:[[-0.1,-0.1],[0.1,-0.1],[0,0.1]]}));
  const context = {revision:'r3',frame_id:'rack',offers:surface};
  const calls = [], model = {available:true, context, choice:surface[0], options:surface,
    choose: (o,r) => calls.push([o.target,r]), reason: () => null};
  const pose = new THREE.Matrix4().makeRotationZ(Math.PI / 2);
  pose.setPosition(0,0.2,0);
  const tf = {root:'base',knows:()=>true,rootOf:()=> 'base',lookup:()=>pose};
  const root = new THREE.Group();
  root.position.set(1,2,3); root.scale.setScalar(0.5); root.updateMatrixWorld();
  const colors = {primary:new THREE.Color('cyan'),fg:new THREE.Color('white')};
  let click;
  const app = {stage:{view:{center:new THREE.Vector3(),scale:0.4},radius:1},dock:{has:()=>true},
    theme:{three:colors}, pointers:{pick(_dots, h){click=h.onClick;}}};
  Object.assign(view, {model, layers:{tf,root}, app, draw() {}, active:true,
    outline:new THREE.LineLoop(),anchor:new THREE.Group(),badge:new THREE.Sprite(),arrow:new THREE.Mesh(),ring:new THREE.Mesh()});
  view.update(0.01);
  assert.ok(view.spots.visible && view.outline.visible && !view.ring.visible);
  const hit = {point:root.localToWorld(new THREE.Vector3(-0.018,0.3,0.318))};
  click(hit);
  assert.deepEqual(calls, [['rack-2','r3']]);
  model.stale = true; view.update(0.01);
  assert.ok(!view.spots.visible && !view.anchor.visible && !view.outline.visible);
  click(hit);
  assert.equal(calls.length, 1);
});
