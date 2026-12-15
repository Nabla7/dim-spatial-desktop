import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';

const hook = registerHooks({resolve(specifier, context, next) {
  if (specifier === 'three') return {url: new URL('../frontend/vendor/three/three.module.min.js', import.meta.url).href, shortCircuit: true};
  if (specifier.startsWith('three/addons/')) return {url: new URL('../frontend/vendor/' + specifier, import.meta.url).href, shortCircuit: true};
  return next(specifier, context);
}});
const {App, sizeScreen} = await import('../frontend/src/app.js');
hook.deregister();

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
