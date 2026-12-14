import {test} from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const hook = registerHooks({resolve(specifier, context, next) {
  if (specifier === 'three') return {url: new URL('../frontend/vendor/three/three.module.min.js', import.meta.url).href, shortCircuit: true};
  if (specifier.startsWith('three/addons/')) return {url: new URL('../frontend/vendor/' + specifier, import.meta.url).href, shortCircuit: true};
  return next(specifier, context);
}});
const {openControl} = await import('../frontend/src/panels/control.js');
const {openActions, watchActions, drawActionControls} = await import('../frontend/src/panels/context-actions.js');
const {cameraScreens} = await import('../frontend/src/panels/screen.js');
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
  controls.tasks.tasks[0].value = {tracker: 'sparse_global', dry_run: false, simulation: true, control_state: 'control'};
  controls.contextual.context = {source: 'rgbd_dex1'};
  draw();
  assert.ok(messages.includes('sparse global  ·  Simulation'));
  controls.tasks.tasks[0].value.dry_run = true;
  draw();
  assert.ok(messages.includes('sparse global  ·  Simulation · dry run'));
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
  Object.assign(view, {model, layers: {tf}, app: {stage, dock: {has: () => false}}, pins: new Map(), draw() {}, active: true,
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

test('a blocked stance points in the registered direction, shows range and reuses the geometry on approach', () => {
  const view = Object.create(ActionView.prototype);
  const target = {verb:'approach', target:'edge', label:'Line up', object_name:'Edge', reason:'Turn left',
    position:[0,0,0], distance_m:0.72, footprint:[[0.21,0],[0.08,0.15],[-0.12,0.15],[-0.12,-0.15],[0.08,-0.15]]};
  const context = {frame_id:'aisle',offers:[target]};
  const model = {available:true,context,choice:target,options:[target],reason:()=>target.reason};
  const pose = new THREE.Matrix4().makeRotationZ(Math.PI / 2);
  const tf = {root:'map',knows:()=>true,rootOf:()=> 'map',lookup:()=>pose};
  const colors = {warn:new THREE.Color('orange'),primary:new THREE.Color('cyan')};
  const app = {stage:{view:{center:new THREE.Vector3(),scale:0.4},radius:1},dock:{has:()=>false},theme:{three:colors}};
  const labels = [];
  Object.assign(view, {model, layers:{tf}, app, pins:new Map(), draw(label){labels.push(label);}, active:true,
    outline:new THREE.LineLoop(),fill:new THREE.Mesh(),anchor:new THREE.Group(),badge:new THREE.Sprite(),arrow:new THREE.Mesh(),ring:new THREE.Mesh()});
  view.outline.add(view.fill);
  view.update(0.01);
  const geometry = view.fill.geometry;
  assert.equal(geometry.index.count, 9);
  const nose = view.fill.localToWorld(new THREE.Vector3(0.21,0,0));
  assert.ok(Math.abs(nose.y - 0.21) < 1e-6);
  assert.ok(view.fill.material.color.equals(colors.warn));
  target.reason = null;
  view.update(0.01);
  assert.equal(geometry, view.fill.geometry);
  assert.ok(view.fill.material.color.equals(colors.primary));
  assert.deepEqual(labels, ['Edge · 0.7 m', 'X   Line up']);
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
  app.controls = {};
  Object.assign(view, {model, layers:{tf,root}, app, pins: new Map(), draw() {}, active:true,
    outline:new THREE.LineLoop(),fill:new THREE.Mesh(),anchor:new THREE.Group(),badge:new THREE.Sprite(),arrow:new THREE.Mesh(),ring:new THREE.Mesh()});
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

test('Room follows the path without rocking the world on each footfall', () => {
  const follow = hz => {
    const target = {center:new THREE.Vector3(0,0,0.44), yaw:-0.72};
    const matrix = new THREE.Matrix4();
    const layers = {framed:true, follow:'body', tf:{knows:name=>name==='body', lookup:()=>matrix}};
    const view = Object.assign(Object.create(ActionView.prototype), {
      active:true, room:{span:1.35}, app:{stage:{target}, xr:{}}, layers,
      model:{available:true, context:{frame_id:'other'}}, pins:new Map(), anchor:{}, outline:{}
    });
    let wobble = 0, lag = 0;
    for (let i = 0; i < 6*hz; i++) {
      const t = i/hz, wobblePhase = Math.sin(2*Math.PI*t);
      const x = t * 0.2, y = 0.05 * wobblePhase;
      matrix.makeRotationZ(0.03*wobblePhase).setPosition(x,y,0.75);
      // Layers writes the measured base each frame. Keep the model there.
      target.center.set(x,y,0.44);
      view.update(1/hz);
      assert.equal(matrix.elements[12],x);
      assert.equal(matrix.elements[13],y);
      assert.equal(target.center.z,0.44);
      if (t > 2) wobble = Math.max(wobble,Math.abs(target.center.y));
      lag = Math.max(lag,Math.abs(target.center.x - x));
      assert.ok(Math.abs(target.yaw+0.72)<1e-8);
    }
    const last = target.center.x;
    assert.ok(lag < 0.065 && wobble < 0.012);
    // A quick change in the path stays within the wide view.
    matrix.setPosition(last,0.6,0.75);
    view.update(1/hz);
    assert.ok(Math.abs(target.center.y-0.6)<=0.122);
    layers.follow = null;
    target.center.set(3,4,0.2);
    view.update(1/hz);
    assert.deepEqual(target.center.toArray(),[3,4,0.2]);
    assert.equal(view.room.track,null);
    return last;
  };
  assert.ok(Math.abs(follow(30)-follow(90))<0.004);
});

test('Room pans continuously through the heading wrap and resets on a new frame', () => {
  const target = {center:new THREE.Vector3(), yaw:-Math.PI-0.72};
  const layers = {follow:'body'};
  const view = Object.assign(Object.create(ActionView.prototype), {
    room:{span:1.3}, layers, app:{stage:{target}}
  });
  const matrix = new THREE.Matrix4();
  const start = target.yaw;
  for (let i = 0; i < 180; i++) {
    const old = target.yaw;
    view.followRoom(matrix.makeRotationZ(Math.PI-0.01+Math.min(i/200,0.4)).elements,1/60);
    assert.ok(old - target.yaw >= 0 && old - target.yaw < 0.008);
  }
  assert.ok(start - target.yaw > 0.34);
  layers.follow = 'tool';
  view.followRoom(matrix.setPosition(0.2,0.1,0.3).elements,1/60);
  assert.deepEqual(target.center.toArray(),[0.2,0.1,0]);
});

test('Room preserves the operator view, follows a robot and yields to XR and manual changes', () => {
  const view = Object.create(ActionView.prototype);
  const target = {scale: 0.3, center: new THREE.Vector3(1, 2, 0.12), yaw: 0.2};
  const stage = {target, table: {visible: true}, clipping: true, setClipping(on) { this.clipping = on; }};
  const size = new THREE.Box3(new THREE.Vector3(-0.2, -0.3, 0), new THREE.Vector3(0.2, 0.3, 1.5));
  const layers = {framed: true, follow: null, autoFollow: true, emit() {}, robotModel: () => ({bounds: () => size}),
    setFollow(on) { this.follow = on ? 'base' : null; this.autoFollow = false; }};
  const model = {available: true, stale: true, emit() {}};
  Object.assign(view, {model, layers, app: {stage, xr: {}}, pins: new Map(), active: true, anchor: {}, outline: {}});
  view.widen(true);
  assert.equal(layers.follow, 'base');
  assert.equal(stage.table.visible, false);
  assert.equal(stage.clipping, false);
  assert.ok(target.scale > 0.3);
  // Room must leave the step-back mark above two decks, including Record.
  const eye = new THREE.PerspectiveCamera(50, 1.66, 0.02, 200);
  eye.position.set(0, 0.98, 1.42); eye.lookAt(0, 0.06, 0); eye.updateMatrixWorld();
  const marker = new THREE.Vector3(0, (0.12 - target.center.z) * target.scale, 0.35 * target.scale);
  const head = new THREE.Vector3(0, (1.62 - target.center.z) * target.scale, 0);
  assert.ok(marker.project(eye).y > -0.46);
  assert.ok(head.project(eye).y < 0.86);
  const camera = new THREE.PerspectiveCamera(54, 2, 0.02, 200);
  camera.position.z = 1.8;
  camera.add(new THREE.Group());
  stage.root = new THREE.Group();
  stage.view = target;
  const cut = view.worldCamera(camera);
  assert.ok(cut.near > 1 && cut.near < 1.25);
  assert.equal(camera.near, 0.02);
  assert.equal(cut.children.length, 0);
  cut.updateMatrixWorld(); camera.updateMatrixWorld();
  const hand = new THREE.Vector3(0.13, 0.27, 0.14);
  const a = hand.clone().project(cut), b = hand.clone().project(camera);
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 1e-12);
  camera.position.z = 0.5;
  assert.equal(view.worldCamera(camera), camera);
  camera.position.z = 1.8;
  target.center.x = 2.4; target.yaw = 1.7;
  view.app.xr.presenting = true;
  view.update(0.01);
  assert.equal(stage.clipping, true);
  assert.equal(stage.table.visible, true);
  assert.equal(target.scale, 0.3);
  assert.equal(target.center.z, 0.12);
  assert.equal(layers.follow, null);
  assert.equal(layers.autoFollow, true);
  assert.equal(target.center.x, 1);
  assert.equal(target.yaw, 0.2);
  assert.equal(view.canWiden, false);
  assert.equal(view.worldCamera(camera), camera);
  view.app.xr.presenting = false;
  view.widen(true);
  layers.setFollow(false);
  assert.equal(view.worldCamera(camera), camera);
  target.scale = 0.4;
  target.yaw = -0.5;
  target.center.z = 0.15;
  view.widen(false);
  assert.equal(target.scale, 0.4);
  assert.equal(target.center.z, 0.15);
  assert.equal(target.yaw, -0.5);
  assert.equal(layers.autoFollow, false);
});


test('other scene choices are selectable in TF, and release cannot cross a revision or a provider', () => {
  const view = Object.create(ActionView.prototype), calls = [], handlers = new Map();
  const offer = {verb:'slide', target:'can', position:[0.1, 0.2, 0.3]};
  const model = {context:{revision:'r1'}, provider:{}, emit() {}, choose: (o,r) => calls.push([o.target,r])};
  const layers = {root:new THREE.Group()};
  const app = {pointers:{pick:(o,h)=>handlers.set(o,h),unpick:o=>handlers.delete(o)},
    stage:{view:{scale:0.4}},theme:{three:{bg:new THREE.Color('black'),primary:new THREE.Color('cyan')}}};
  Object.assign(view, {model, layers, app, pins:new Map()});
  const pose = new THREE.Matrix4().makeRotationZ(Math.PI / 2);
  const draw = (limit=1) => view.refreshPins(pose, [offer], new THREE.Vector3(), limit);
  draw();
  const [mesh, first] = [...handlers][0];
  assert.ok(mesh.position.distanceTo(new THREE.Vector3(-0.2,0.1,0.3)) < 1e-8);
  first.onHover(true); assert.equal(view.hovered.offer.target, 'can');
  first.onClick(); assert.deepEqual(calls, [['can','r1']]);
  model.context.revision = 'r2'; draw();
  assert.ok(!handlers.has(mesh) && !view.hovered);
  first.onClick();
  const second = [...handlers.values()][0];
  model.provider = {}; draw(); second.onClick();
  draw(0.1);
  [...handlers.values()][0].onClick();
  assert.equal(calls.length, 1);
  view.refreshPins(null, []);
  assert.equal(layers.root.children.length, 0);
  assert.equal(handlers.size, 0);
});


test('deck names the selected spot, scrubs in two dimensions and surfaces a later interruption', () => {
  const points = [0,1,2].flatMap(x => [0,1,2].map(y => ({
    verb:'place', target:x + '-' + y, position:[x,y,0], label:'14.5 cm left · 5 cm closer',
  })));
  const calls = [], text = [], buttons = new Map(), life = new AbortController();
  const context = {state:'held', revision:'c7', offers:points};
  const model = Object.assign(new EventTarget(), {
    recent: [],
    available:true, choice:points[0], choices:[points[0]], samples:points, context, reason:() => null,
    choose: (o,r) => calls.push(['choose',o.target,r]), start: (o,r) => calls.push(['start',o.target,r]),
  });
  let panel, spot;
  const app = {
    controls:Object.assign(new EventTarget(), {armed:true,contextual:model}),
    blueprint:Object.assign(new EventTarget(), {running:true}), replay:new EventTarget(), scenes:new EventTarget(),
    dock:Object.assign(new EventTarget(), {has:()=>false,open:p=>{panel=p;}}),
    actionView:{available:true, canWiden:true},
    panel: opts=>({...opts,signal:life.signal,invalidate(){}}),
  };
  const ui = {tone:k=>k, text:t=>text.push(t), ctx:{fillRect(){}},
    button:(_box,label,cb,opts)=>buttons.set(opts.id,{label,cb}),
    region:(rect,opts)=>{spot={rect,...opts};},
  };
  watchActions(app, () => {});
  try {
    model.dispatchEvent(new Event('change'));
    panel.draw(ui,new Rect(0,0,1650,72));
    assert.ok(text.includes(points[0].label));
    const {rect,onDown,onDrag} = spot;
    assert.equal(rect.h,72);
    onDown(rect.x+1,rect.y+1); onDrag(rect.r-1,rect.b-1);
    assert.deepEqual(calls, [['choose','0-0','c7'],['choose','2-2','c7']]);
    assert.match(buttons.get('act:place:0-0:c7').label,/X\s+Confirm/);
    const recovery = {verb:'recover', target:'bench',label:'Reset stance',object_name:'Bench'};
    model.run = {state:'succeeded'};
    model.choice = recovery; model.choices = [recovery]; model.samples = [];
    context.current = {state:'cancelled', detail:'Lost bilateral grasp'};
    model.receipt = context.current;
    panel.draw(ui,new Rect(0,0,1650,72));
    assert.ok(text.includes(context.current.detail));
    assert.ok(text.some(t=>t.includes('CANCELLED')));
    assert.match(buttons.get('act:recover:bench:c7').label,/Reset stance/);
    model.authoring = true;
    model.receipt = context.current;
    model.run = {state:'failed', step:3, total:4, detail:'Outside the entry band'};
    panel.draw(ui,new Rect(0,0,1650,72));
    assert.ok(text.some(t=>t.includes('FAILED') && t.includes('2 of 4 complete')));
    assert.ok(text.includes(model.run.detail));
    assert.equal(buttons.get('act:recover:bench:c7').label, 'Reset stance');
  } finally { life.abort(); }
});


test('Detail magnifies a fixed spot and yields to driving, manual zoom and headset mode', () => {
  const view = Object.create(ActionView.prototype);
  const target = {scale: 0.3, center: new THREE.Vector3(1,2,0), yaw: 0};
  const stage = {target, table: {visible:true}, clipping:true, setClipping(on) { this.clipping = on; }};
  const size = new THREE.Box3(new THREE.Vector3(-0.2,-0.3,0), new THREE.Vector3(0.2,0.3,1.5));
  const layers = {framed:true, follow:'robot', robotModel:() => ({bounds:()=>size})};
  const model = {available:true, stale:false, emit() {}};
  const app = {stage, xr:{}, controls:{moving:false}};
  Object.assign(view, {model, layers, app, active:true});
  view.widen(true);
  const wide = target.scale, z = target.center.z;
  view.inspect(true);
  assert.ok(!view.closeup);
  view.nearby = new THREE.Vector3(1.1,2,0);
  view.stance = true;
  view.inspect(true);
  assert.ok(target.scale > 2 * wide);
  view.frameDetail();
  assert.ok(target.center.z < 0.2);
  view.nearby = new THREE.Vector3(1.3,2,0.76);
  view.stance = false;
  view.frameDetail();
  assert.equal(target.center.x, 1.3);
  assert.ok(target.center.z > 0.76);
  view.nearby.x = 1.5;
  view.frameDetail();
  assert.equal(target.center.x, 1.3);
  assert.ok(target.center.z > 0.76);
  app.controls.moving = true;
  view.frameDetail();
  assert.ok(!view.closeup);
  assert.equal(target.scale, wide);
  assert.equal(target.center.z, z);
  app.controls.moving = false;
  view.inspect(true);
  target.scale = 0.9;
  view.frameDetail();
  assert.equal(target.scale, 0.9);
  assert.ok(!view.closeup);
  view.inspect(true);
  app.xr.presenting = true;
  view.widen(false);
  assert.equal(target.center.z, 0);
  assert.equal(target.scale, 0.9);
  assert.ok(!view.closeup && !view.canInspect);
});


test('reviewing recent choices only copies editable steps and Save stays outside the scroller', async () => {
  const life = new AbortController(), buttons = new Map(), calls = [];
  const offers = [
    {verb:'pick',target:'cup',label:'Pick',requires:['empty'],produces:'held'},
    {verb:'place',target:'tray',label:'Place',requires:['held'],produces:'empty'},
  ];
  const recent = offers.map(({verb,target})=>({verb,target}));
  const model = Object.assign(new EventTarget(), {
    recent, providers:[{}], provider:{}, choices:[], samples:[], context:{state:'empty',revision:'a',offers},
    menu:{routines:[]}, save: async (name,steps)=>{calls.push({name,steps});return {id:'123456789',name};},
  });
  let panel, chips, input, scrolled;
  const app = {
    controls:Object.assign(new EventTarget(), {contextual:model}),
    dock:Object.assign(new EventTarget(), {has:()=>false,sideHeight:()=>0.6,open:p=>{panel=p;}}),
    panel: opts=>({...opts,signal:life.signal,invalidate(){}}),toast(){},
  };
  const ui = {
    tone:k=>k, text(){}, heading(){}, chips:(_b,_opts,_tab,cb)=>{chips=cb;},
    ctx:{fillRect(){},fill(){},stroke(){}},isHot:()=>false,region(){},hair(){},chamfer(){},icon(){},measure:s=>s.length*10,
    field:(_b,_v,opts)=>{input=opts.onInput;}, scroll:(box,_id,body)=>{scrolled=true;body(box);},
    button:(_box,label,cb,opts)=>buttons.set(opts.id,{label,cb,scrolled,...opts}),
  };
  function draw() { scrolled=false; buttons.clear(); panel.draw(ui,new Rect(0,0,800,860)); }
  openActions(app);
  try {
    draw(); chips('build'); draw();
    const stale = buttons.get('reuse');
    model.recent = recent.slice();
    stale.cb(); draw();
    assert.ok(buttons.has('reuse'));
    buttons.get('reuse').cb(); draw();
    assert.equal(buttons.has('reuse'),false);
    assert.equal(buttons.get('save').enabled,false);
    input('Set cup down'); draw();
    assert.equal(buttons.get('save').scrolled,false);
    assert.equal(buttons.get('save').enabled,true);
    assert.equal(calls.length,0);
    await buttons.get('save').cb(); draw();
    assert.deepEqual(calls, [{name:'Set cup down', steps:recent}]);
    assert.notEqual(calls[0].steps, model.recent);
    assert.equal(buttons.get('save').enabled,false);
    buttons.get('undo').cb(); draw();
    assert.equal(model.recent.length,2);
    assert.equal(buttons.get('save').enabled,true);
    model.provider={}; draw();
    assert.equal(buttons.has('save'),false);
  } finally { life.abort(); }
});


test('Map opens on the surroundings and remembers a different zoom from the task table', () => {
  const view = Object.create(ActionView.prototype);
  const target = {scale: 0.4, yaw: 0};
  const stage = {target, radius:0.5};
  const cloud = {kind:'cloud',key:'map',visible:false,setVisible(value) { this.visible = value; }};
  const size = new THREE.Box3(new THREE.Vector3(-0.2, -0.3, 0), new THREE.Vector3(0.2, 0.3, 1.5));
  const layers = {framed:true, choices:{}, saveChoices() {}, emit() {}, list:()=>[cloud],get:()=>cloud,
    robotModel:()=>({bounds:()=>size}), follow:'base'};
  const model = {available: true, emit() {}};
  Object.assign(view, {model, layers, app:{stage,blueprint:{name:'room'},xr:{}}, available:true, active:true,
    saved:new Map([[cloud,true]]), yaw:0, viewScale:{map:0.31,focus:0.4}});
  view.toggle();
  assert.equal(cloud.visible,true);
  assert.equal(target.scale,0.5/4.5);
  target.scale=0.16;
  view.toggle();
  assert.equal(cloud.visible,false);
  assert.equal(target.scale,0.4);
  target.scale=0.46;
  view.toggle();
  assert.equal(target.scale,0.16);
  view.toggle();
  assert.equal(target.scale,0.46);
  view.app.xr.presenting = true;
  target.scale=0.6;
  view.toggle();
  assert.equal(target.scale,0.6);
});

function routinePanel(t) {
  const life = new AbortController(), buttons = new Map(), handles = new Map(), calls = [], labels = [];
  t.after(() => life.abort());
  const objects = ['cup','glass'].map(target => ({target, name:target, collections:['table_objects', 'centre_strip'], distance_m:0.6,
    destinations:{tray:target + '_tray', original:target + '_home'}}));
  const offer = (verb,target,from,to) => ({verb,target,label:verb,object_name:target,requires:[from],produces:to,
    position:[0,0,1],method:'Supported by gripper'});
  const offers = objects.flatMap(({target, destinations}) => [offer('pick',target,'ready',target),
    offer('place',destinations.tray,target,'ready'),offer('place',destinations.original,target,'ready')]);
  const model = Object.assign(new EventTarget(), {
    recent:[], providers:[{}], provider:{}, objects, choices:[], samples:[], menu:{routines:[]},
    context:{objects,state:'ready',revision:'a',offers}, reason:()=>null, emit() {},
    save: async (name,steps,for_each)=>{calls.push({name,steps,for_each});return {id:'123456789',name};},
    start:(...args)=>calls.push(args),
  });
  let panel, chips, input;
  const app = {
    controls:Object.assign(new EventTarget(), {contextual:model}),
    dock:Object.assign(new EventTarget(), {has:()=>false,sideHeight:()=>0.6,open:p=>{panel=p;}}),
    panel: opts=>({...opts,signal:life.signal,invalidate(){}}),toast(){},
  };
  const ui = {
    tone:k=>k, text:t=>labels.push(t), heading:(_box,text,sub)=>labels.push(text,sub), chips:(_b,_opts,_tab,cb)=>{chips=cb;},
    ctx:{fillRect(){},fill(){},stroke(){}},isHot:()=>false,hair(){},chamfer(){},icon(){},measure:s=>s.length*10,
    region:(rect,opts)=>handles.set(opts.id,{rect,...opts}), shift:34, wrap:s=>{labels.push(s);return 28;},
    field:(_b,_v,opts)=>{input=opts.onInput;}, scroll:(box,_id,body)=>body(box),
    button:(_box,label,cb,opts)=>buttons.set(opts.id,{label,cb,...opts}),
  };
  function draw() {
    buttons.clear(); handles.clear(); labels.length=0;
    panel.draw(ui,new Rect(0,0,800,1300));
  }
  openActions(app); draw();
  const tap = id => {const button = buttons.get(id); assert.ok(button && button.enabled !== false,id);button.cb();draw();};
  return {draw,buttons,handles,model,labels,calls,tap,shift:ui.shift,
    name:value=>{input(value);draw();},tab:value=>{chips(value);draw();}};
}

test('scene arguments only edit the expected slot, including future destinations', t => {
  const {draw,buttons,model,calls,tap,labels} = routinePanel(t);
  assert.ok(buttons.has('for-each:table_objects'));
  assert.ok(buttons.has('for-each:centre_strip'));
  tap('skill:pick');
  const pin = model.editor.targets[1];
  model.editor.select(pin,'previous'); draw();
  assert.ok(!buttons.has('node:0'));
  model.editor.select(pin,'a'); draw();
  assert.ok(labels.includes('glass'));
  tap('skill:place');
  const places = model.editor.targets;
  assert.deepEqual(places.map(o=>o.target),['glass_tray','glass_home']);
  model.editor.select(pin,'a'); draw();
  assert.ok(!buttons.has('node:1'));
  model.editor.select(places[0],'a'); draw();
  assert.ok(labels.includes('glass_tray'));
  assert.ok(!calls.length);
  tap('repeat:table_objects');
  assert.ok(labels.includes('Item') && labels.includes('Tray'));
  tap('node:1');
  assert.equal(labels.filter(t=>t==='Supported by gripper').length,2);
  assert.ok(!calls.length);
});

test('grip drag in a scrolled panel invalidates an impossible loop and Undo restores the template',async t=>{
  const {draw,buttons,handles,shift,name,tap,calls} = routinePanel(t);
  tap('for-each:table_objects'); tap('skill:pick'); tap('skill:place'); tap('argument:place:tray');
  name('Clear table');
  assert.equal(buttons.get('save').enabled,true);
  const a=handles.get('grip:0'), b=handles.get('grip:1');
  a.onDown(); a.onDrag(b.rect.cx,b.rect.cy-shift); draw(); a.onUp(); draw();
  assert.equal(buttons.get('node:0').label,'Place');
  assert.equal(buttons.get('save').enabled,false);
  tap('undo');
  assert.equal(buttons.get('node:0').label,'Pick');
  await buttons.get('save').cb();
  assert.deepEqual(calls,[{name:'Clear table',for_each:'table_objects',
    steps:[{verb:'pick',target:'item'},{verb:'place',target:'tray'}]}]);
});

test('review freezes membership, separates unrelated routines and starts only the reviewed objects',t=>{
  const {draw,buttons,model,tab,tap,calls,labels} = routinePanel(t);
  const steps=[{verb:'pick',target:'item'},{verb:'place',target:'tray'}];
  const resolved=model.objects.flatMap(o=>[{verb:'pick',target:o.target},{verb:'place',target:o.destinations.tray}]);
  const saved={version:2,id:'abc',name:'Clear table',for_each:'table_objects',steps,resolved};
  model.menu.routines=[saved,{version:1,id:'old',name:'Walk home',steps:[{verb:'walk',target:'home'}]}];
  tab('saved');
  assert.ok(!buttons.has('edit:old'));
  tap('other-routines'); assert.ok(buttons.has('edit:old'));
  assert.equal(buttons.get('edit:abc').sub,'Table objects · 2 actions each');
  tap('retarget:abc'); assert.ok(buttons.has('run-bound:abc:a'));
  assert.ok(labels.includes('Table objects'));
  assert.ok(labels.includes('2 items · 4 actions'));
  model.menu.routines=[{...saved,resolved:resolved.slice(2)}]; draw();
  assert.ok(!buttons.has('run-bound:abc:a'));
  assert.ok(labels.some(t=>t.includes('selection changed')));
  assert.ok(!calls.length);
  tap('back'); tap('retarget:abc'); tap('run-bound:abc:a');
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0][2].resolved,resolved.slice(2));
});

test('step results name the completed object, stopped attempt and untouched destination', t=>{
  const {draw,model,tap,tab,labels} = routinePanel(t);
  const steps=model.objects.flatMap(o=>[{verb:'pick',target:o.target},{verb:'place',target:o.destinations.tray}]);
  const results=steps.slice(0,3).map((action,i)=>({action,id:String(i+1),state:i===2?'cancelled':'succeeded',
    detail:['Lift verified','On tray','Grip lost'][i]}));
  model.run={id:'batch',name:'Clear table',state:'failed',total:4,step:3,steps,results,detail:'Grip lost'};
  tab('saved');
  assert.ok(labels.some(label=>label.includes('Step 3 of 4')));
  tap('results:batch');
  assert.ok(labels.includes('On tray'));
  assert.equal(labels.filter(x=>x==='Confirmed').length,2);
  assert.ok(labels.includes('Stopped') && labels.includes('Not run'));
  model.run={...model.run,id:'another'};
  draw();
  assert.ok(!labels.includes('On tray'));
});

test('Add on an observed object edits a compatible flow without running the live choice',t=>{
  const {draw,buttons,model,tab,tap,labels,calls}=routinePanel(t);
  model.choice=model.context.offers[3];
  model.choices=[model.choice];
  model.focus=model.objects[1];
  tab('now');tap('add:pick:glass:a');
  assert.ok(labels.includes('glass') && buttons.has('node:0'));
  assert.equal(calls.length,0);
  tab('now');draw();
  assert.ok(!buttons.has('add:pick:glass:a'));
  assert.ok(buttons.has('run:pick:glass:a'));
});

test('hiding screens preserves other panels and an old camera selection cannot cross runs',()=>{
  const keys=['front','left','right'],closed=[];
  const app={blueprint:{runId:'one'},dock:{panels:[{id:'control'},...keys.map(k=>({id:'feed:'+k}))],
    close:id=>closed.push(id)},layers:{list:()=>assert.fail('stale topics')}};
  const hide=cameraScreens(app);
  assert.equal(hide.label,'Hide feeds');
  hide.toggle();
  assert.deepEqual(closed,keys.map(k=>'feed:'+k));
  app.dock.panels=[{id:'control'}];
  const show=cameraScreens(app);
  assert.equal(show.label,'Show feeds');
  app.blueprint.runId='two';
  show.toggle();
  assert.equal(cameraScreens(app),null);
});

test('a later bilateral loss stays visible alongside the confirmed pickup', t => {
  const {draw, model, labels, tap, tab} = routinePanel(t);
  const action = {verb:'pick', target:model.objects[0].target};
  const pickup = {id:'step', action, state:'succeeded', detail:'Lift verified'};
  model.run = {id:'lift', name:'Pick', state:'succeeded', total:1, step:1, steps:[action], results:[pickup]};
  model.receipt = pickup;
  model.holdInterrupted = true;
  model.context.possession = model.possession = {pickup, gripper:'both', state:'unconfirmed', grip_n:0,
    detail:'Grip interrupted', acquired_at:4, observed_at:5};
  tab('saved');
  assert.ok(labels.some(label => label.includes('GRIP UNCONFIRMED')));
  model.possession.state = 'lost';
  draw();
  assert.ok(labels.some(label => label.includes('GRIP LOST')));
  tap('results:lift');
  assert.ok(labels.includes('Confirmed') && labels.includes('Lift verified'));
  assert.ok(labels.some(label => label.includes('Both hands') && label.includes('weaker grip 0.0 N')));
});

test('a held object keeps the live trip and destination visible after the pickup offer retires', t => {
  const {draw, model, labels} = routinePanel(t);
  const steps = [{verb:'pick',target:'cup'}, {verb:'navigate',target:'cup_tray'}, {verb:'place',target:'cup_tray'}];
  model.run = {name:'Unload',state:'running',step:2,total:3,steps,detail:'turn'};
  model.running = true;
  model.receipt = {state:'running',detail:'Starting the crossing'};
  model.context.detail = 'Turning toward the tray';
  model.possession = {state:'held',detail:'Cup held'};
  draw();
  assert.ok(labels.includes('Turning toward the tray') && !labels.includes('Starting the crossing'));
  assert.ok(labels.some(label => label.includes('Step 2 of 3') && label.includes('cup → Tray')));
  assert.ok(!labels.some(label => label.includes('cup_tray')));
  model.holdInterrupted = true;
  model.possession = {state:'lost',detail:'Cup dropped'};
  draw();
  assert.ok(labels.includes('Cup dropped') && !labels.includes('Turning toward the tray'));
});

test('the compact destination button selects a trip without starting it', () => {
  const choices = [{verb:'navigate',label:'Walk to',object_name:'Bench',target:'bench'}];
  const calls = [], buttons = new Map();
  const contextual = {choices,reason:()=>null,context:{revision:'a',offers:choices},
    choose:(o,r)=>calls.push(['choose',o,r]),start:()=>calls.push(['start'])};
  const draw = () => {
    buttons.clear();
    drawActionControls({controls:{contextual},dock:{has:()=>false}}, {
      button:(box,label,cb,options)=>buttons.set(options.id,{cb,label,...options}), wrap(){}
    },new Rect(0,0,500,165));
  };
  draw();
  const button = buttons.get('preview:navigate:bench:a');
  assert.equal(button.sub,'Bench');
  button.cb();
  assert.deepEqual(calls,[['choose',choices[0],'a']]);
  contextual.stale=true;
  draw();
  assert.ok(!buttons.has('preview:navigate:bench:a'));
});
