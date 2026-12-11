import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const hook = registerHooks({resolve(specifier, context, next) {
  return next(specifier === 'three' ? new URL('../frontend/vendor/three/three.module.min.js', import.meta.url).href : specifier, context);
}});
const {openStats} = await import('../frontend/src/panels/stats.js');
const {Rect} = await import('../frontend/src/ui/rect.js');
const {Ui} = await import('../frontend/src/ui/holo.js');
const {gateway} = await import('../frontend/src/data/gateway.js');
hook.deregister();

test('all Stats tabs draw measured/missing values; freeze and close remain read-only', () => {
  const original = gateway.log, originalCall = gateway.callRpc;
  gateway.log = () => new Promise(() => {});
  globalThis.Path2D = class { constructor(value) { assert.ok(!value.includes('NaN')); } };
  const labels = [], calls = [];
  const ctx = new Proxy({}, {get(target, key) {
    if (key in target) return target[key];
    if (key === 'measureText') return value => ({width: String(value).length * 7});
    if (key === 'fillText') return label => labels.push(String(label));
    if (key === 'createLinearGradient') return () => ({addColorStop(){}});
    return (...args) => { if (['translate', 'scale', 'rect'].includes(key)) args.forEach(n => assert.ok(Number.isFinite(n))); };
  }});
  gateway.callRpc = (...args) => { calls.push(args); throw new Error('Stats must not invoke module RPCs'); };
  let panel;
  const blueprint = {running: true, runId: 'test', name: 'test', ratesUp: true, stats: {up: true, workers: [], coordinator: {cpu_percent: 5}},
    modules: [{id:'a',name:'A'}, {id:'b',name:'B'}], topics: new Map([['dimos/test', {key:'dimos/test',topic:'/test',type:null,readers:['b'],writers:['a'],hz:null,bps:null}]])};
  const app = {blueprint, diagnostics:{clients:[],id:'view'},dock:{has:()=>false,open:p=>p},panel:options => {
    panel = {...options,ctx,theme:{font:{sans:'sans',mono:'mono'},label:x=>x,c:()=>'',mix:()=>''},hots:new Map(),presses:new Map(),scrolls:new Map(),regions:[],invalidate(){},signal:new AbortController().signal}; return panel;
  }};
  try {
    openStats(app);
    const draw = () => { labels.length=0; panel.regions=[]; panel.draw(new Ui(panel),new Rect(0,0,1000,800)); };
    draw(); assert.ok(labels.some(x => x.includes('test · 2 modules'))); // initial sample must survive an in-flight log request
    for(const tab of ['system','processes','streams','events','graph']) {
      panel.regions.find(r => r.id === `stats-tab:${tab}`).onClick(); draw();
      assert.ok(panel.regions.some(r=>r.id==='stats-freeze'));
    }
    panel.regions.find(r=>r.id==='stats-freeze').onClick(); draw();
    assert.ok(labels.some(x=>x.startsWith('FROZEN')));
    assert.ok(labels.some(x=>x.includes('2 modules')));
    panel.onDispose();
    assert.deepEqual(calls,[]);
  } finally { gateway.log=original; gateway.callRpc=originalCall; delete globalThis.Path2D; }
});
