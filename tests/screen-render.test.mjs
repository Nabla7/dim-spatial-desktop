import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

const hook = registerHooks({resolve(specifier, context, next) {
  if (specifier === 'three') return {url: new URL('../frontend/vendor/three/three.module.min.js', import.meta.url).href, shortCircuit: true};
  if (specifier.startsWith('three/addons/')) return {url: new URL('../frontend/vendor/' + specifier, import.meta.url).href, shortCircuit: true};
  return next(specifier, context);
}});
const {App, sizeScreen} = await import('../frontend/src/app.js');
const THREE = await import('three');
const {Dock} = await import('../frontend/src/ui/dock.js');
const {Pointers} = await import('../frontend/src/input/pointers.js');
hook.deregister();

test('a pinned camera cannot push Control behind Modules in a split window', t => {
  globalThis.innerHeight = 857;
  t.after(() => delete globalThis.innerHeight);
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(50, 1489 / 1525, 0.02, 200);
  scene.add(camera);
  const dock = new Dock({scene, camera});
  const add = (id, slot, width, height, kept = false) => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(width, height), new THREE.MeshBasicMaterial());
    const panel = {id, group: new THREE.Group(), mesh, width, height, kept, dw: width * 1000, dh: height * 1000,
      update() {}, close() { this.closing = 1; }};
    panel.group.add(mesh);
    mesh.userData.panel = panel;
    return dock.open(panel, slot);
  };
  const update = () => { dock.update(1, 0.02); scene.updateMatrixWorld(true); };
  const project = (panel, x, y = 0) => new THREE.Vector3(x, y, 0).applyMatrix4(panel.mesh.matrixWorld).project(camera);
  const edges = panel => [-1, 1].map(side => project(panel, side * panel.width / 2).x);
  const bar = add('bar', 'bar', 1.14, 0.068);
  update();
  assert(edges(bar)[0] >= -1);
  add('head', 'head', 1.14, 0.05);
  const modules = add('modules', 'left', 0.4, 0.7);
  const video = add('camera', 'right', 0.44, 0.38, true);
  const control = add('control', 'right', 0.46, 0.7);
  const checkHit = () => {
    update();
    for (const panel of dock.panels) {
      const [left, right] = edges(panel);
      assert(!panel.closing && left >= -1 && right <= 1, panel.id);
    }
    assert(edges(modules)[1] < edges(control)[0]);
    assert(edges(control)[1] < edges(video)[0]);
    const mouse = new THREE.Raycaster();
    mouse.setFromCamera(project(control, -0.09, control.height / 2 - 0.068), camera);
    const hit = Pointers.prototype.cast.call({dock, raycaster: new THREE.Raycaster(), picks: new Map()}, mouse);
    assert.equal(hit?.panel.id, 'control');
    assert(Math.abs(hit.x - 140) < 0.001 && Math.abs(hit.y - 68) < 0.001);
  };
  checkHit();
  dock.setMode('room');
  for (const panel of dock.panels) assert.equal(panel.group.scale.x, 1);
  dock.setMode('hud');
  checkHit();
  camera.aspect = 2992 / 1525;
  camera.updateProjectionMatrix();
  dock.layout(true);
  checkHit();
  for (const panel of dock.panels) assert.equal(panel.group.scale.x, 1);
});

test('zoom and resize preserve native resolution without moving pointer or layout coordinates', () => {
  const renderer = {domElement: {style: {}}, setDrawingBufferSize(w, h, ratio) {
    this.width = Math.floor(w * ratio); this.height = Math.floor(h * ratio);
  }};
  for (const [w, h, density] of [[1512, 857, 2], [2257, 1279, 1.34], [3840, 2160, 2], [480, 300, 3]]) {
    sizeScreen(renderer, w, h, density);
    assert.deepEqual(renderer.domElement.style, {width: w + 'px', height: h + 'px'});
    assert.equal(renderer.width, Math.floor(w * density));
    assert.equal(renderer.height, Math.floor(h * density));
    assert(Math.abs(renderer.width / renderer.height - w / h) < 0.003);
  }
  assert.equal(renderer.width, 1440);
});

test('screen draw cadence survives fractional refresh, backgrounding and XR transitions', t => {
  const app = Object.assign(new App(), {xr: {}, controls: {}});
  let focused = true;
  globalThis.document = {hidden: false, hasFocus: () => focused};
  t.after(() => delete globalThis.document);
  for (const hz of [60, 90, 120, 144]) {
    app.nextDraw = null;
    const draws = Array.from({length: hz}, (_, i) => app.drawDue(i * 1000 / hz));
    assert.equal(draws.filter(Boolean).length, 60);
  }
  focused = false;
  assert(app.drawDue(1000)); assert(!app.drawDue(1017));
  app.controls.armed = true;
  assert(app.drawDue(1020)); assert(app.drawDue(1037));
  document.hidden = true;
  assert(!app.drawDue(1040));
  assert(app.drawDue(1041, {})); assert(app.drawDue(1045, {}));
  app.xr.presenting = true; assert(app.drawDue(1046));
  app.xr.presenting = false; document.hidden = false;
  assert(app.drawDue(4000)); assert(!app.drawDue(4002));
});

test('skipping screen draws never skips pointer, native, XR or drive servicing', t => {
  globalThis.document = {hidden: false, hasFocus: () => true};
  t.after(() => delete globalThis.document);
  const calls = {}, count = key => () => { calls[key] = (calls[key] || 0) + 1; };
  const app = Object.assign(new App(), {
    last: 0, lastDraw: 0, toasts: [], xr: {}, sceneView: {walk: {}}, scenes: {}, theme: {three: {}},
    renderer: {xr: {getReferenceSpace() {}}}, controls: {tick: count('drive'), xr: {frame: count('xr')}},
    nativeScene: {update: count('native')}, pointers: {update: count('pointer')},
    diagnostics: {frame: count('frame'), submitted: count('submitted')},
    replay: {tick() {}}, stage: {update: count('stage')}, renderFlat: count('draw'),
    orbit: {update() {}}, layers: {update() {}, feeds: {setInteractive() {}, update() {}}}, actionView: {update() {}}, dock: {update() {}}, backdrop: {update() {}},
  });
  for (let i = 0; i < 120; i++) app.frame(i * 1000 / 120);
  assert.deepEqual(calls, {drive: 120, xr: 120, native: 120, pointer: 120, draw: 60, frame: 60, submitted: 60, stage: 60});
});
