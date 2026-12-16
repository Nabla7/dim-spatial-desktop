import test from 'node:test';
import assert from 'node:assert/strict';
import {actionProviders, bindingPreview, groupOffers, nearbyRoutines, preview, readMenu, regionSamples, sampleGrid, sceneChoices} from '../frontend/src/data/context-actions.js';
import {Episodes} from '../frontend/src/data/episodes.js';
import {Controls} from '../frontend/src/data/controls.js';
import {gateway} from '../frontend/src/data/gateway.js';

const action = (verb, target, requires, produces) => ({verb, target, requires: [requires], produces, object_name: target, label: verb});
const pick = action('grasp', 'crate', 'empty', 'loaded');
const unload = action('release', 'shelf', 'loaded', 'empty');
const other = {...unload, target: 'bench'};
const menu = {version: 2, context: {revision: 'r1', state: 'empty', offers: [pick, unload, other]}, routines: []};
const provider = {id: 'arm', name: 'Owner', streams: [{key: 'menu', name: 'action_menu', topic: '/menu', type: 'std_msgs.String', direction: 'out'}],
  rpcs: Object.entries({run_action: ['verb', 'target', 'revision'], run_routine: ['routine_id', 'revision'],
    save_routine: ['name', 'steps'], cancel_run: ['run_id']}).map(([name, params]) => ({name, params: params.map(p => ({name: p, required: true}))}))};

function setup(t, answer = () => ({ok: true, result: 'ticket'})) {
  const handlers = new EventTarget(), calls = [], notices = [];
  let receive = null;
  const previous = {document: globalThis.document, addEventListener: globalThis.addEventListener};
  globalThis.document = new EventTarget(); globalThis.addEventListener = handlers.addEventListener.bind(handlers);
  t.after(() => { for (const [k,v] of Object.entries(previous)) {
    if (v === undefined) delete globalThis[k]; else globalThis[k] = v;
  } });
  t.mock.method(gateway, 'callRpc', async (id, method, kwargs) => { calls.push({id, method, kwargs}); return answer(method); });
  const bus = Object.assign(new EventTarget(), {live: true, client: {}, subscribeDecoded(key, options, take) {
    assert.equal(key, 'menu'); receive = take; return {close() { receive = null; }};
  }});
  const blueprint = Object.assign(new EventTarget(), {runId: 'live', running: true, modules: [provider]});
  const app = {bus, blueprint, dock: {has: id => id === 'context:deck'}, text: {active: false}, replay: {}, scenes: {},
    toast: text => notices.push(text)};
  const controls = new Controls(app);
  const post = data => receive({data: JSON.stringify(data)});
  const x = extra => handlers.dispatchEvent(Object.assign(new Event('keydown'), {code: 'KeyX', ...extra}));
  return {app, calls, controls, model: controls.contextual, post, x, notices};
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('a provider is discovered by its output and entire typed operation surface', () => {
  assert.equal(actionProviders([provider])[0].module, provider);
  assert.deepEqual(actionProviders([{...provider, rpcs: provider.rpcs.slice(1)}]), []);
  assert.deepEqual(actionProviders([{...provider, streams: [{...provider.streams[0], direction: 'in'}]}]), []);
  assert.throws(() => readMenu('{"version":3}'));
  assert.throws(() => readMenu('{"version":2,"context":{}}'));
  assert.throws(() => readMenu(JSON.stringify({...menu, context: {...menu.context, offers: [{...pick, requires: 'empty'}]}})));
  assert.throws(() => readMenu(JSON.stringify({...menu, routines: [{id:'a', version:1, steps:[]}]})));
});

test('the editor only offers compatible successors and preserves target choices', () => {
  const {offers} = menu.context;
  assert.deepEqual(preview(offers, [pick]).next, [unload, other]);
  assert.deepEqual(preview(offers, [pick, other]).next, [pick]);
  assert.match(preview(offers, [pick, pick]).reason, /requires/);
  assert.match(preview(offers, [pick, action('place', 'missing_shelf')]).reason, /Step 2 unavailable.*place.*missing shelf/);
  assert.deepEqual(preview(offers, Array(8).fill([pick, other]).flat()).next, []);
});

test('opening a menu, typing, motion, replay, stale data and headset ownership never start the robot', async t => {
  const {app, controls, x, post, calls, model} = setup(t);
  post(menu); x(); controls.arm(true);
  for (const flag of ['ctrlKey', 'metaKey', 'repeat', 'altKey', 'shiftKey', 'isComposing']) x({[flag]: true});
  for (const field of [app.text, app.replay, app.scenes]) { field.active = true; x(); field.active = false; }
  controls.xr.enabled = true; x(); controls.xr.enabled = false;
  controls.setInput('keys', 1, 0, 0); x(); controls.setInput('keys', 0, 0, 0);
  model.received -= 1500; x();
  post({...menu, context: {...menu.context, offers: [{...pick, reason: 'Out of reach'}]}}); x();
  await model.start(pick, 'r1');
  post({...menu, context: {...menu.context, revision: 'r2'}}); await model.start(pick, 'r1');
  assert.equal(calls.length, 0);
  x(); x(); await tick();
  assert.deepEqual(calls, [{id: 'arm', method: 'run_action', kwargs: {verb: 'grasp', target: 'crate', revision: 'r2'}}]);
  controls.disarm(); await tick();
  assert.deepEqual(calls.at(-1), {id: 'arm', method: 'cancel_run', kwargs: {run_id: 'ticket'}});
});

test('a disarm ahead of a late acknowledgement cancels exactly the acknowledged run', async t => {
  let ack;
  const {calls, controls, post, x} = setup(t, method => method === 'run_action' ? new Promise(r => { ack = r; }) : {ok: true});
  post(menu); controls.arm(true); x(); controls.disarm();
  ack({ok:true, result:'late'}); await tick();
  assert.deepEqual(calls.map(c => c.method), ['run_action', 'cancel_run']);
  assert.deepEqual(calls[1].kwargs, {run_id: 'late'});
});

test('a stopped stack cannot replay input on reconnect or cancel another operator', async t => {
  const {app, controls, model, post, calls, x} = setup(t);
  post({...menu, run: {id:'theirs', steps:[pick], state:'running'}}); controls.arm(true); x(); controls.disarm();
  assert.equal(calls.length, 0);
  app.bus.live = false; app.bus.dispatchEvent(new Event('state'));
  app.blueprint.runId = 'later'; app.blueprint.dispatchEvent(new Event('modules'));
  app.bus.live = true; app.bus.dispatchEvent(new Event('state'));
  controls.arm(true); x(); await tick(); assert.equal(calls.length, 0);
  assert.ok(model.stale);
  post(menu); await tick(); assert.equal(calls.length, 0);
});

test('saving never starts, and running binds the immutable recipe and the edited targets', async t => {
  const {model, calls, controls, post} = setup(t);
  post(menu); const steps = [pick, other].map(({verb,target}) => ({verb,target}));
  await model.save('Store', steps); assert.deepEqual(calls.map(c=>c.method), ['save_routine']);
  controls.arm(true); await model.start(pick, 'r1', {id:'frozen', steps});
  assert.deepEqual(calls[1].kwargs, {routine_id:'frozen', revision:'r1', targets:['crate','bench']});
  post({...menu, run:{id:'ticket', state:'succeeded', steps}});
  controls.disarm(); assert.equal(calls.length, 2);
});

test('keyboard cycling previews a different supported surface and never moves until X', async t => {
  const {post, controls, calls, model, x, app} = setup(t);
  post({...menu, context: {...menu.context, state: 'loaded'}});
  controls.arm(true);
  assert.equal(model.choice.target, 'shelf');
  app.text.active = true; x({code: 'BracketRight'}); app.text.active = false;
  x({code: 'BracketRight', repeat: true});
  assert.equal(model.choice.target, 'shelf');
  x({code: 'BracketLeft'});
  assert.equal(model.choice.target, 'bench');
  x({code: 'BracketRight'});
  assert.equal(model.choice.target, 'shelf');
  x({code: 'BracketRight'});
  assert.equal(calls.length, 0);
  x(); await tick();
  x(); await tick(); // ack preceded the first streamed run
  assert.deepEqual(calls.map(c => c.kwargs.target), ['bench']);
  post({...menu, run: {id: 'ticket', state: 'running', steps: [other]}});
  x(); await tick(); assert.equal(calls.length, 1);
  post({...menu, run: {id: 'ticket', state: 'succeeded', steps: [other]}});
  assert.equal(model.reason(), null);
});

test('acceptance and completion may both arrive before the RPC response', async t => {
  let ack;
  const {calls, controls, post, x, model} = setup(t, () => new Promise(resolve => { ack = resolve; }));
  post(menu); controls.arm(true); x();
  post({...menu, run: {id: 'quick', steps: [pick], state: 'succeeded'}});
  ack({ok: true, result: 'quick'}); await tick();
  assert.equal(model.owned, null);
  controls.disarm(); assert.equal(calls.length, 1);
});

test('a set-down needs a return to stance before the next pickup', t => {
  const {post, model} = setup(t);
  const place = {...unload, produces: 'set_down'};
  const align = {...action('align', 'station', 'empty', 'empty'), requires: ['empty', 'set_down']};
  const offers = [pick, place, align];
  assert.deepEqual(preview(offers, [pick, place]).next, [align]);
  assert.match(preview(offers, [pick, place, pick]).reason, /requires empty/);
  assert.equal(preview(offers, [align, pick, place, align, pick]).reason, null);
  post({...menu, context: {...menu.context, offers, state: 'set_down'}});
  assert.deepEqual(model.choices, [align]);
});

const spots = Array.from({length: 5}, (_, i) => ({...unload, target:'rack-' + i, region:'rack',
  position: [1, i / 10, 0.8], footprint: [[-0.1,-0.1],[0.1,-0.1],[0.1,0.1],[-0.1,0.1]],
  reason: i === 0 ? 'Too close' : null}));
const loaded = offers => ({...menu, context: {...menu.context, state:'loaded', offers}});

test('the panel, keyboard, and stored routine all bind one sample by target, never by row number', async t => {
  const {post, controls, calls, model, x, app} = setup(t);
  const items = [pick, unload, ...spots];
  post(loaded(items)); controls.arm(true);
  assert.deepEqual(groupOffers(items), [pick, unload, spots[4]]);
  assert.deepEqual(regionSamples(items, spots[1]), spots);
  assert.deepEqual(model.choices, [unload, spots[4]]);
  x({code:'BracketRight'});
  assert.equal(model.choice.target, 'rack-4');
  x({code:'Period'}); // no wrap
  assert.equal(model.choice.target, 'rack-4');
  x({code:'Comma'});
  assert.equal(model.choice.target, 'rack-3');
  app.text.active = true; x({code:'Comma'}); app.text.active = false;
  x({code:'Comma', repeat:true}); x({code:'Period', shiftKey:true});
  assert.equal(model.choice.target, 'rack-3');
  model.choose(spots[0], 'old'); assert.equal(model.choice.target, 'rack-3');
  model.choose(spots[1], 'r1');
  post(loaded([pick, unload, spots[4], spots[1], spots[3]]));
  assert.equal(model.choice.target, 'rack-1');
  assert.equal(model.reason(spots[3]), null); // different sample in a saved routine
  assert.equal(calls.length, 0);
  x(); await tick();
  assert.deepEqual(calls.map(c=>c.kwargs), [{verb:'release',target:'rack-1',revision:'r1'}]);
});

test('the first offered point can be the default in the middle of a row', async t => {
  const {post, controls, calls, model, x} = setup(t);
  const [left, middle, right] = spots.slice(1, 4);
  const row = [middle, right, left];
  post(loaded(row)); controls.arm(true);
  assert.equal(model.choices.length, 1);
  assert.equal(model.choice.target, middle.target);
  assert.deepEqual(sampleGrid(row), [[left, middle, right]]);
  x({code:'Comma'});
  assert.equal(model.choice.target, left.target);
  x({code:'Period'}); x({code:'Period'});
  assert.equal(model.choice.target, right.target);
  assert.equal(calls.length, 0);
  x(); await tick();
  assert.deepEqual(calls.map(c=>c.kwargs), [{verb:'release',target:right.target,revision:'r1'}]);
});

test('missing or newly obstructed samples never silently turn into another placement', async t => {
  const {post, controls, calls, model, x} = setup(t);
  post(loaded(spots)); controls.arm(true);
  model.choose(spots[2]);
  post(loaded(spots.map((o,i) => i === 2 ? {...o, reason:'Occupied'} : o)));
  assert.match(model.reason(), /Occupied/); x();
  post(loaded(spots.slice(3)));
  assert.match(model.reason(), /unavailable/); x(); await tick();
  assert.equal(calls.length, 0);
  x({code:'BracketRight'});
  assert.equal(model.choice.target, 'rack-3');
  assert.equal(model.reason(), null);
});

test('reject ambiguous placements and invalid or missing scene anchors', () => {
  for (const offers of [[spots[0],spots[0]], [{...spots[0],position:[1,2]}],
      [{...spots[0],position:null}], [{...spots[0],footprint:[[1,2],[null,0],[1,1]]}]]) {
    assert.throws(() => readMenu(JSON.stringify(loaded(offers))));
  }
});

test('a live failure is shown once while the next prompt tracks new measurements', t => {
  const {post, notices, model} = setup(t);
  const run = {id: 'walk', steps: [pick], state: 'running'};
  post({...menu, run});
  const failed = {...menu, run: {...run, state: 'failed', detail: 'Load slipped'}};
  post(failed); post(failed);
  post({...failed, context: {...menu.context, offers: [{...pick, reason: 'Too far away'}]}});
  assert.deepEqual(notices, ['Load slipped']);
  assert.equal(model.reason(), 'Too far away');
});

test('retargeting keeps verbs, rejects dead ends and pauses on ambiguous replacements', () => {
  const routine = [{verb: 'grasp', target: 'previous'}, {verb: 'release', target: 'oldRack'}];
  const blocked = action('grasp', 'fastened', 'empty', 'stuck');
  const offers = [blocked, pick, unload, other];
  const plan = bindingPreview(offers, routine);
  assert.deepEqual(plan.chain, [pick]);
  assert.deepEqual(plan.options, [[pick], [unload, other]]);
  assert.equal(plan.complete, false);
  const review = bindingPreview(offers, routine, [pick, other]);
  assert.deepEqual(review.chain, [pick, other]);
  assert.equal(review.complete, true);
  assert.equal(routine[0].target, 'previous');
  assert.equal(bindingPreview([blocked, other], routine), null);
  assert.equal(bindingPreview([pick, unload], routine, [pick, other]), null);
  assert.equal(bindingPreview([pick, unload], [...routine, {verb:'drive',target:'door'}]), null);
  assert.deepEqual(bindingPreview(offers, [pick, unload]).chain, [pick, unload]);
});


test('Saved lists sequences for these targets first and keeps pointer order on contact loss', () => {
  const away = {steps: [{...pick, target: 'another'}]};
  const a = {steps: [pick, unload]}, b = {steps: [pick, other]};
  const routines = [away, a, b];
  for (const reason of [null, 'Tracking lost']) {
    const result = nearbyRoutines([{...pick, reason}, unload, other], routines);
    assert.deepEqual(result.map(item => item.routine), [a, b, away]);
    assert.equal(result[0].chain[0].reason, reason);
    assert.match(result.at(-1).reason, /unavailable/);
  }
  assert.deepEqual(routines, [away, a, b]);
});


test('only distinct offered positions get markers and a placement strip keeps its own handles', () => {
  const box = {...pick, position: [1, 2, 0.75]};
  const glass = {...box, target: 'glass', position: [1.18, 2, 0.75]};
  const choices = [box, glass, {...glass, verb: 'look'}, {...box, target: 'near', position: [1.04, 2, 0.75]},
    {...box, target: 'unknown', position: null}, {...box, target: 'far', reason: 'Too far', position: [2,3,0]}];
  assert.deepEqual(sceneChoices(choices, box), [glass]);
  const spot = {...box, verb:'place', target:'spot'};
  const next = {...spot, target:'out', position:[1.085,2,0.75]};
  assert.deepEqual(sceneChoices([spot,next],spot), [next]);
  assert.deepEqual(sceneChoices(choices, {...box, region: 'slot'}), []);
  assert.deepEqual(sceneChoices(choices, pick), []);
  assert.throws(() => readMenu(JSON.stringify({...menu, context: {...menu.context, offers: [{...pick, position: [0,1]}]}})));
});

test('driving clears an old preview in the same scene without triggering the next choice', async t => {
  const {post,controls,model,calls,x} = setup(t);
  const approach = {...pick, verb:'line_up', target:'edge'};
  post({...menu,context:{...menu.context,offers:[approach,pick]}});
  controls.arm(true);
  model.choose(pick, 'r1');
  controls.dispatchEvent(new Event('drive'));
  assert.equal(model.choice.target, 'crate');
  controls.moving = true;
  controls.dispatchEvent(new Event('drive'));
  post({...menu,context:{...menu.context,offers:[approach,{...pick,reason:'Outside approach'}]}});
  assert.equal(model.choice.target, 'edge');
  assert.match(model.reason(), /driving/);
  controls.moving = false;
  await tick(); assert.equal(calls.length, 0);
  x(); await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kwargs.target, 'edge');
});

test('a scene selection only previews, follows the menu revision and needs a fresh X gesture', async t => {
  const {post, controls, model, calls, x} = setup(t);
  const crate = {...pick, position: [1, 1, 0.75]};
  const cup = {...pick, target: 'cup', position: [1.22, 1, 0.75]};
  const show = revision => post({...menu, context: {...menu.context, revision, offers: [crate, cup]}});
  show('r1'); controls.arm(true);
  const [offer] = sceneChoices(model.choices, model.choice);
  show('r2'); model.choose(offer, 'r1');
  assert.equal(model.choice.target, 'crate');
  model.choose(offer, 'r2');
  assert.equal(model.choice.target, 'cup');
  await tick();
  assert.equal(calls.length, 0);
  x(); await tick();
  assert.deepEqual(calls.map(c => c.kwargs), [{verb:'grasp', target:'cup', revision:'r2'}]);
});


const patch = [0,-1,1].flatMap(d => spots.map((s, i) => ({...s,
  target: d ? s.target + '-' + d : s.target, position:[1+d*0.05, i/10, 0.8]})));

test('the first placement row retains its shortcuts while shift changes depth and X confirms', async t => {
  const {post,controls,calls,model,x} = setup(t);
  post(loaded(patch)); controls.arm(true);
  assert.equal(model.choice.target, 'rack-4');
  x({code:'Comma'}); x({code:'Comma',shiftKey:true});
  assert.equal(model.choice.target, 'rack-3--1');
  x({code:'Comma',shiftKey:true}); // stop at the edge
  assert.equal(model.choice.target, 'rack-3--1');
  x({code:'Period',shiftKey:true}); x({code:'Period',shiftKey:true});
  assert.equal(model.choice.target, 'rack-3-1');
  x({shiftKey:true});
  assert.equal(calls.length, 0);
  x(); await tick();
  assert.deepEqual(calls.map(c=>c.kwargs), [{verb:'release',target:'rack-3-1',revision:'r1'}]);
});

test('patch layout is invariant to TF origin and yaw, with gaps instead of invented targets', () => {
  const surface=patch.filter((_,i)=>i!==6);
  for (const yaw of [0, Math.PI/2, 1.172, Math.PI]) {
    const c=Math.cos(yaw), s=Math.sin(yaw);
    const turned=surface.map(p=>{
      const [x,y,z]=p.position;
      return {...p,position:[2+x*c-y*s,-4+y*c+x*s,z]};
    });
    const grid=sampleGrid(turned);
    assert.deepEqual(grid.map(row=>row.map(o=>o?.target ?? null)),[
      ['rack-0--1',null,'rack-2--1','rack-3--1','rack-4--1'],
      spots.map(o=>o.target), spots.map(o=>o.target+'-1')]);
  }
});

test('a hole in a patch stops keyboard selection and a blocked depth never moves', async t => {
  const {post,controls,calls,model,x} = setup(t);
  post(loaded(patch.filter((_,i)=>i!==9).map((p,i)=>i===13?{...p,reason:'Obstruction'}:p)));
  controls.arm(true);
  x({code:'Comma',shiftKey:true});
  assert.equal(model.choice.target, 'rack-4');
  x({code:'Period',shiftKey:true});
  assert.equal(model.choice.target, 'rack-4-1');
  assert.match(model.reason(),/Obstruction/);
  x(); await tick();
  assert.equal(calls.length, 0);
});


test('switching verbs on one object is a preview and requires a separate X', async t => {
  const {controls, x, model, post, calls} = setup(t);
  const position = [1,2,0.75];
  const box = {...pick, position}, tin = {...box, target: 'tin'};
  const slide = {...box, verb: 'slide', label: 'Slide right'};
  const offers = [box, tin, {...box, verb:'inspect', reason:'Too far'},
    {...box, verb:'approach', position:[1, 2.4, 0.75]}, slide];
  post({...menu, context: {...menu.context, offers}});
  const z = extra => x({code:'KeyZ', ...extra});
  z(); controls.arm(true); z({repeat:true}); z({shiftKey:true});
  assert.equal(model.choice.verb, 'grasp');
  assert.equal(model.alternative.label, 'Slide right');
  z();
  assert.equal(model.choice.target, box.target);
  assert.equal(model.choice.verb, slide.verb);
  assert.equal(model.alternative.verb, 'grasp');
  await tick();
  assert.equal(calls.length, 0);
  x(); await tick();
  assert.deepEqual(calls.map(c=>c.kwargs), [{verb:'slide',target:'crate',revision:'r1'}]);
});

test('fresh evidence controls which other actions are available at a marker', t => {
  const {controls, x, model, post} = setup(t);
  const slide = {...pick, verb:'slide'};
  const show = offers => post({...menu, context:{...menu.context, offers}});
  show([pick,slide]); controls.arm(true);
  x({code:'KeyZ'});
  show([pick,{...slide,reason:'Obstructed'}]);
  assert.equal(model.choice.reason, 'Obstructed');
  x({code:'KeyZ'});
  assert.equal(model.choice.verb, 'grasp');
  assert.equal(model.alternative, null);
  show([pick,slide]); model.received = -Infinity;
  assert.equal(model.alternative, null);
});


test('C switches the visible camera even before arming and never calls control', t => {
  const {app, x, calls} = setup(t);
  let count = 0;
  app.actionView = {canInspect:true, inspect() { count++; }};
  const press = extra => x({code:'KeyC', ...extra});
  press({ctrlKey:true}); press({repeat:true});
  app.text.active = true; press();
  assert.equal(count, 0);
  app.text.active = false; press();
  assert.equal(count, 1);
  assert.deepEqual(calls, []);
});


const resultFor = (id, step, state = 'succeeded') => ({
  ...menu, context: {...menu.context, state: step.produces},
  run: {id, state, steps: [step], total: 1, step: 1},
});

test('a local draft uses only chosen steps with matching completion, including an early result', async t => {
  let n = 0, ack;
  const {post, model, controls, calls, x} = setup(t, () => ++n === 1
    ? new Promise(resolve => { ack = resolve; }) : {ok:true, result:'second'});
  post(menu); controls.arm(true); x();
  post(resultFor('first', pick));
  assert.deepEqual(model.recent, []);
  ack({ok:true, result:'first'}); await tick();
  x(); await tick();
  post(resultFor('second', unload, 'running'));
  assert.equal(model.recent.length, 1);
  post(resultFor('second', unload));
  post(resultFor('second', unload));
  controls.disarm();
  assert.deepEqual(model.recent, [{verb:'grasp', target:'crate'}, {verb:'release', target:'shelf'}]);
  assert.deepEqual(calls.map(c => c.method), ['run_action','run_action']);
  post(resultFor('neighbor', pick));
  assert.deepEqual(model.recent, []);
});

test('a saved routine, a failed step, and an unrelated result cannot become new local choices', async t => {
  let n = 0;
  const {post, controls, model, x} = setup(t, () => ({ok:true, result:String(++n)}));
  post(menu); controls.arm(true);
  await model.start(pick, 'r1', {id:'saved', steps:[pick]});
  post(resultFor('1', pick));
  assert.deepEqual(model.recent, []);
  x(); await tick(); post(resultFor('2', unload));
  assert.equal(model.recent.length, 1);
  x(); await tick(); post(resultFor('3', pick, 'failed'));
  assert.deepEqual(model.recent, []);
  x(); await tick(); post(resultFor('4', other));
  assert.deepEqual(model.recent, []);
});

test('driving, a telemetry gap and a disconnect interrupt a teachable sequence', async t => {
  let n = 0;
  const {app, post, controls, model, x} = setup(t, () => ({ok:true, result:String(++n)}));
  post(menu); controls.arm(true);
  x(); await tick(); post(resultFor('1', pick));
  controls.moving = true; controls.dispatchEvent(new Event('drive')); controls.moving = false;
  assert.deepEqual(model.recent, []);
  x(); await tick(); model.received = -Infinity; post(resultFor('2', unload));
  assert.deepEqual(model.recent, []);
  x(); await tick(); post(resultFor('3', pick));
  assert.equal(model.recent.length, 1);
  app.bus.live = false; app.bus.dispatchEvent(new Event('state'));
  assert.deepEqual(model.recent, []);
});

test('repeated single clicks retain only the last 16 confirmed actions', async t => {
  let n = 0;
  const {post, controls, model, x} = setup(t, () => ({ok:true, result:String(++n)}));
  post(menu); controls.arm(true);
  for (let i=0; i<17; i++) {
    x(); await tick(); post(resultFor(String(n), i % 2 ? unload : pick));
  }
  assert.equal(model.recent.length, 16);
  assert.equal(model.recent[0].verb, 'release');
});


test('a one-off recovery missing from the new menu leaves no unusable draft', async t => {
  const {post, controls, model, x} = setup(t);
  const recover = action('reset', 'shelf', 'fault', 'empty');
  post({...menu, context:{revision:'reset',state:'fault',offers:[recover]}});
  controls.arm(true); x(); await tick();
  post(resultFor('ticket', recover));
  assert.deepEqual(model.recent, []);
  assert.equal(model.owned, null);
});


test('a stream receipt for this press lets disarm cancel before an HTTP acknowledgement', async t => {
  let reply;
  const {post, x, controls, calls, model, notices} = setup(t, method => method === 'run_action'
    ? new Promise((resolve, reject) => { reply = reject; }) : {ok: true});
  post({...menu, menu_time_ms: 5100}); controls.arm(true); x();
  const id = calls[0].kwargs.request_id;
  assert.match(id, /^[a-f0-9-]{36}$/);
  assert.equal(calls[0].kwargs.menu_time_ms, 5100);
  post({...menu, menu_time_ms: 5400, run: {id:'ours', request_id:id, state:'running', steps:[pick]}});
  assert.equal(model.pending, null);
  controls.disarm();
  assert.deepEqual(calls[1].kwargs, {run_id:'ours'});
  reply(new TypeError('no reply')); await tick();
  assert.equal(model.error, null);
  assert.equal(notices.includes('no reply'), false);
  assert.equal(calls.length, 2);
});

test('a lost routine reply stays pending until live evidence, with no automatic retry', async t => {
  const {post, x, controls, calls, model} = setup(t, method => {
    if (method === 'run_routine') throw Object.assign(new Error('timeout'), {status:0});
    return {ok:true};
  });
  post({...menu, menu_time_ms:2100}); controls.arm(true);
  await model.start(pick, 'r1', {id:'version', steps:[pick, unload]});
  assert.ok(model.pending); x(); assert.equal(calls.length, 1);
  post({...menu, menu_time_ms:3100});
  assert.ok(model.pending);
  const request = calls[0].kwargs.request_id;
  post({...menu, menu_time_ms:5600, run:{id:'saved', request_id:request, steps:[pick,unload], state:'running'}});
  assert.equal(model.owned.id, 'saved');
  assert.equal(model.error,null);
  controls.disarm();
  assert.deepEqual(calls.at(-1).kwargs,{run_id:'saved'});
  assert.equal(calls.length, 2);
});

test('another operator choosing the same item cannot fill in our missing receipt', async t => {
  const {post, x, controls, calls, model} = setup(t, () => { throw new TypeError('unreachable'); });
  post({...menu, menu_time_ms:0}); controls.arm(true); x(); await tick();
  controls.disarm();
  post({...menu, menu_time_ms:1400, run:{id:'theirs',request_id:'different',steps:[pick],state:'running'}});
  assert.equal(model.pending, null);
  assert.equal(model.owned, null);
  assert.equal(calls.length, 1);
  assert.match(model.error,/No matching start/);
  assert.throws(() => readMenu(JSON.stringify({...menu,menu_time_ms:-1})),/menu time/);
});

test('send the blueprint run ID outside the action arguments', async t => {
  const old = globalThis.location;
  globalThis.location = {href:'http://localhost/apps/test/'};
  t.after(() => { if (old) globalThis.location = old; else delete globalThis.location; });
  let message;
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    message = JSON.parse(opts.body);
    return new Response('{"ok":true,"result":"run"}');
  });
  await gateway.callRpc('owner','run_action',{verb:'pick'},{runId:'blueprint'});
  assert.deepEqual(message, {kwargs:{verb:'pick'},run_id:'blueprint'});
});


// Attach the actual episode observer to the same controls that handle X.
function recording(t, reply) {
  const view = setup(t, reply);
  const episodes = new Episodes({...view.app, controls: view.controls});
  view.post(menu);
  const signal = (state, saved = 0, discarded = 0) => episodes.take({state, saved, discarded,
    event: state === 'recording' ? 'start' : 'save', ts: 100 + saved + discarded}, true);
  signal('idle');
  view.controls.arm(true);
  return {...view, episodes, signal};
}

function linked(id, step, state = 'succeeded', outcome = state) {
  const packet = resultFor(id, step, state);
  packet.run.action_id = 'action-' + id;
  packet.context.source = 'camera';
  packet.context.current = {id: packet.run.action_id, action: step, state: outcome, detail: 'evidence ' + outcome};
  return packet;
}

test('Record can open the same two choices for review after both successes, without replay or automatic saving', async t => {
  let n = 0;
  const {post, episodes, x, signal, calls, controls} = recording(t, () => ({ok:true, result:String(++n)}));
  signal('recording');
  for (const [id, step] of [['1', pick], ['2', unload]]) {
    x(); await tick();
    post(linked(id, step, 'running'));
    post(linked(id, step));
    post(linked(id, step));
  }
  signal('idle', 1);
  const saved = episodes.log[0];
  assert.deepEqual(episodes.outcomes.map(r => [r.id, r.state]), [['action-1', 'succeeded'], ['action-2', 'succeeded']]);
  assert.deepEqual(episodes.review(saved), [{verb:'grasp', target:'crate'}, {verb:'release', target:'shelf'}]);
  assert.deepEqual(calls.map(c => c.method), ['run_action','run_action']);
  controls.setInput('keys', 1, 0, 0);
  assert.equal(episodes.review(saved), null);
  controls.setInput('keys', 0, 0, 0);
});

test('a later lost hold corrects the observed pickup, even if the run already reported success', async t => {
  const {post, model, episodes, signal, x} = recording(t);
  signal('recording');
  x(); await tick();
  post(linked('ticket', pick, 'running'));
  post(linked('ticket', pick));
  assert.equal(model.recent.length, 1);
  post(linked('ticket', pick, 'succeeded', 'failed'));
  signal('idle', 1);
  assert.equal(episodes.log[0].result, 'saved');
  assert.deepEqual(model.recent, []);
  assert.equal(episodes.outcomes.length, 1);
  assert.equal(episodes.outcomes[0].state, 'failed');
  assert.equal(episodes.review(episodes.log[0]), null);
});

test('a prior pickup and an adjacent run are not evidence of this new step', async t => {
  const {post, model, episodes, signal, x} = recording(t);
  post(linked('prior', pick));
  signal('recording');
  post(linked('prior', pick));
  x(); await tick();
  const wrong = linked('ticket', unload);
  wrong.context.current.id = 'action-prior';
  post(wrong);
  signal('idle', 1);
  assert.deepEqual(model.recent, []);
  assert.equal(episodes.outcomes, undefined);
});

test('the first observation of a terminal action cannot teach and a discard forgets the next take', async t => {
  const {post, episodes, signal, x} = recording(t);
  signal('recording');
  x(); await tick();
  post(linked('ticket', pick));
  signal('idle', 1);
  assert.equal(episodes.outcomes[0].started, false);
  assert.equal(episodes.review(episodes.log[0]), null);
  signal('recording', 1);
  post(linked('external', unload, 'running'));
  assert.equal(episodes.outcomes.length, 1);
  signal('idle', 1, 1);
  assert.equal(episodes.outcomes, undefined);
  assert.equal(episodes.review(episodes.log[1]), null);
});

test('a new take separates two clicks, and status duplicates cannot erase the new observation', async t => {
  let n = 0;
  const {post, episodes, signal, x} = recording(t, () => ({ok:true, result:String(++n)}));
  signal('recording');
  x(); await tick(); post(linked('1', pick, 'running')); post(linked('1', pick));
  signal('recording', 1);
  post(linked('1', pick));
  x(); await tick(); post(linked('2', unload, 'running'));
  signal('recording', 1);
  post(linked('2', unload));
  signal('idle', 2);
  assert.deepEqual(episodes.log.map(entry => entry.outcomes.map(a => a.id)), [['action-2'], ['action-1']]);
  assert.deepEqual(episodes.review(episodes.log[0]), [{verb:'release', target:'shelf'}]);
});


test('compact Control polls the tracker and speed settings without starting invisible module queries', async t => {
  const {controls, calls} = setup(t);
  let poll, detailed = false, tasks = 0, speeds = 0;
  t.mock.method(globalThis, 'setInterval', fn => { poll = fn; return 42; });
  t.mock.method(controls.tasks, 'refresh', async () => { tasks++; });
  t.mock.method(controls.motionSpeeds, 'refresh', async () => { speeds++; });
  controls.statuses = [{module: {id:'arm'}, rpc: {name:'status'}}];
  controls.watchStatus(true, () => detailed);
  await tick();
  assert.equal(tasks, 1);
  assert.equal(speeds, 1);
  assert.equal(calls.length, 0);
  detailed = true;
  await poll();
  assert.deepEqual(calls.map(q => q.method), ['status']);
  controls.watchStatus(false);
});

test('one stalled module cannot queue another pass or populate a new run', async t => {
  let reply, poll;
  const {controls, calls, app} = setup(t, () => new Promise(resolve => { reply = resolve; }));
  t.mock.method(globalThis, 'setInterval', fn => { poll = fn; return 43; });
  controls.statuses = ['a', 'b'].map(id => ({module:{id},rpc:{name:'status'}}));
  controls.watchStatus(true);
  await tick();
  assert.equal(calls.length, 1);
  poll(); poll(); await tick();
  assert.equal(calls.length, 1);
  app.blueprint.runId = 'different';
  reply({ok:true,result:'old'});
  await tick();
  assert.equal(controls.statuses[0].value, undefined);
  assert.equal(calls.length, 1);
  controls.watchStatus(false);
});

test('looking at another object cannot activate a nearby grasp or send motion from the editor', async t => {
  const {app, controls, model, post, x, calls} = setup(t);
  const crate = {target:'crate', name:'Crate', position:[0.5,0,0.7], distance_m:0.5};
  const tote = {target:'tote', name:'Tote', position:[2,0,0.6], distance_m:2, hint:'Walk closer'};
  post({...menu, context:{...menu.context, objects:[crate,tote]}});
  controls.arm(true);
  app.actionView = {hovered:{mesh:{visible:true}, offer:{...tote, object:true}, revision:'r1'}};
  x(); x();
  assert.equal(model.focus.name, 'Tote');
  assert.ok(!model.choice);
  model.focusObject('crate','old');
  assert.equal(model.focus.name, 'Tote');
  model.focusObject('crate','r1');
  app.actionView.hovered = null;
  model.editor = {active:true};
  x();
  assert.equal(calls.length, 0);
  model.editor = null;
  x(); await tick();
  assert.deepEqual(calls.map(c => c.method), ['run_action']);
});

test('one application of a saved loop submits its complete reviewed binding and no local step calls', async t => {
  const {controls, model, post, calls} = setup(t);
  const template = [{verb:'grasp', target:'item'}, {verb:'release',target:'shelf'}];
  const resolved = [pick,unload,pick,other].map(({verb,target})=>({verb,target}));
  const routine = {id:'loop',name:'Sort',version:2,for_each:'boxes',steps:template,resolved};
  post({...menu, routines:[routine]});
  await model.save('Sort', template, 'boxes');
  assert.deepEqual(calls[0].kwargs, {name:'Sort', steps:template,for_each:'boxes'});
  assert.equal(calls.length,1);
  controls.arm(true);
  await model.start(pick,'r1',routine);
  assert.deepEqual(calls[1].kwargs, {routine_id:'loop',revision:'r1',targets:['crate','shelf','crate','bench']});
  assert.deepEqual(calls.map(c => c.method),['save_routine','run_routine']);
});

test('hiding Desktop cancels its own action and explains that interruption only on that run', async t => {
  const {controls, model, post, calls, x} = setup(t);
  const run = {id:'ticket', name:'Move', state:'running', step:1, total:1, steps:[pick]};
  post(menu); controls.arm(true); x(); await tick();
  post({...menu, run});
  document.visibilityState = 'hidden';
  document.dispatchEvent(new Event('visibilitychange'));
  await tick();
  assert.equal(controls.armed,false);
  assert.deepEqual(calls.at(-1), {id:'arm', method:'cancel_run', kwargs:{run_id:'ticket'}});
  post({...menu, run:{...run, state:'cancelled'}});
  assert.equal(model.cancelReason,'Desktop was hidden');
  post({...menu, run:{...run, id:'other', state:'cancelled'}});
  assert.equal(model.cancelReason,null);
});

test('the same module refresh keeps a draft while a new robot run invalidates its owner', t => {
  const {model, post, app} = setup(t);
  post(menu);
  const before = model.provider;
  model.discover([structuredClone(provider)]);
  assert.equal(model.provider,before);
  assert.equal(model.providers[0],before);
  app.blueprint.runId = 'replacement';
  model.discover([structuredClone(provider)]);
  assert.notEqual(model.provider,before);
  assert.equal(model.menu,null);
});

test('X over another placement marker previews that destination before dispatch', async t => {
  const {app,controls,model,post,calls,x}=setup(t);
  post({...menu,context:{...menu.context,state:'loaded'}});
  controls.arm(true);
  assert.equal(model.choice.target,unload.target);
  app.actionView = {hovered:{mesh:{visible:true},offer:other,revision:'r1'}};
  x();await tick();
  assert.equal(model.choice.target, other.target);
  assert.equal(calls.length,0);
  app.actionView.hovered=null;
  x();await tick();
  assert.equal(calls[0].kwargs.target,other.target);
});

test('a provider reserving the stance explains drive once and keeps the selected placement',async t=>{
  const {post,controls,model,notices,calls,x}=setup(t);
  const drive_reason='Place the load first';
  post({...menu,context:{...menu.context,state:'loaded',drive_reason}});
  controls.arm(true);
  model.choose(other,'r1');
  controls.moving=true;
  for(let i=0;i<5;i++) controls.dispatchEvent(new Event('drive'));
  assert.equal(model.reason(),drive_reason);
  assert.deepEqual(notices.filter(x=>x===drive_reason), [drive_reason]);
  assert.equal(model.choice.target,other.target);
  x();await tick();
  assert.equal(calls.length,0);
  controls.moving=false; controls.dispatchEvent(new Event('drive'));
  x();await tick();
  assert.equal(calls[0].kwargs.target,other.target);
});

test('driving clears object focus as well as a manually selected action',t=>{
  const {post,controls,model}=setup(t);
  const crate={target:'crate',name:'Crate',position:[0,0,1],distance_m:0.6};
  post({...menu,context:{...menu.context,objects:[crate]}});
  model.focusObject('crate','r1');
  assert.equal(model.focusId,'crate');
  controls.moving=true;controls.dispatchEvent(new Event('drive'));
  assert.equal(model.focusId,null);
});

test('a later contact loss keeps the successful pickup and breaks a draft once', async t => {
  const {post, model, notices, episodes, signal, x, calls} = recording(t);
  signal('recording');
  x(); await tick();
  post(linked('ticket', pick, 'running'));
  const packet = linked('ticket', pick);
  const evidence = {pickup: packet.context.current, acquired_at: 21, observed_at: 25,
    detail: 'Grip below minimum', state: 'unconfirmed'};
  const show = patch => post({...packet, context: {...packet.context, possession: {...evidence, ...patch}}});
  show({state: 'held'});
  assert.equal(model.recent.length, 1);
  show({pickup: {...evidence.pickup, id: 'a-prior-pickup'}});
  assert.equal(model.possession, null);
  assert.deepEqual(notices, []);
  show({}); show({state: 'lost'}); show({state: 'lost'});
  assert.equal(model.holdInterrupted, true);
  assert.deepEqual(notices, ['Grip below minimum']);
  assert.deepEqual(model.recent, []);
  assert.equal(model.receipt.state, 'succeeded');
  assert.equal(episodes.outcomes.at(-1).state, 'succeeded');
  assert.deepEqual(calls.map(c => c.method), ['run_action']);
});

test('focused cylinder explains the pickup and follows its approach before an unrelated slide', t => {
  const {post, model, calls} = setup(t);
  const object = {target:'can',name:'Can',position:[0,0,1],distance_m:0.6};
  const slide = action('slide','can','empty','empty');
  const approach = action('approach','can','empty','empty');
  const pinch = {...action('pick','can','empty','loaded'),reason:'Line up',via:{verb:'approach',target:'can'}};
  const show = offers => post({...menu,context:{...menu.context,objects:[object],offers}});
  show([slide,pinch,approach]);
  model.focusObject('can','r1');
  assert.equal(model.choice.verb,'approach');
  show([{...slide,reason:'Outside strip'},{...pinch,reason:'Palm blocked',via:null}]);
  assert.equal(model.choice.reason,'Palm blocked');
  assert.equal(calls.length,0);
});

test('a stopped placement shows only its own hold readings and preserves the earlier lift', t => {
  const {post,model,notices} = setup(t);
  const pickup = linked('lift',pick).context.current;
  const place = linked('set-down',unload,'cancelled');
  const hold = {pickup,acquired_at:21,observed_at:25,detail:'Tin tipped past 8°',state:'unconfirmed'};
  const show = id => post({...place, context:{...place.context, possession:{...hold,observed_action_id:id}}});
  show('a-different-placement');
  assert.equal(model.possession,null);
  show(place.context.current.id);
  assert.equal(model.possession.pickup.state,'succeeded');
  assert.equal(model.receipt.state,'cancelled');
  assert.deepEqual(notices,['Tin tipped past 8°']);
});

test('a changing placement cannot turn X into an unrequested walk', async t => {
  const {controls, model, post, x, calls} = setup(t);
  const walk = action('navigate', 'bench', 'loaded', 'there');
  const bench = {target: 'bench', name: 'Bench', position: [1,2,1], distance_m: 2};
  const publish = place => post({...menu, context: {...menu.context, state: 'loaded', objects: [bench], offers: [walk, place]}});
  publish(unload);
  controls.arm(true);
  assert.equal(model.choice.target, 'shelf');
  publish({...unload, reason: 'Waiting for support'});
  assert.notEqual(model.choice?.verb, 'navigate');
  model.focusObject('bench', 'r1');
  assert.notEqual(model.choice?.verb, 'navigate');
  x(); await tick();
  assert.equal(calls.length, 0);
  model.choose(walk, 'r1');
  assert.equal(model.choice.target, 'bench');
  x(); await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].kwargs.verb, 'navigate');
});

test('direct pickup skips a redundant approach on the controls and keeps it available to recipes', t => {
  const {post, model, calls} = setup(t);
  const approach = action('approach','can','empty','empty');
  const other = action('approach','jar','empty','empty');
  const pick = {...action('pick','can','empty','loaded'),via:{verb:'approach',target:'can'}};
  const publish = reason => post({...menu,context:{...menu.context,offers:[approach,{...pick,reason},other]}});
  publish(null);
  assert.equal(model.choice.verb,'pick');
  assert.deepEqual(model.choices.map(o=>o.target),['can','jar']);
  assert.equal(model.options[0].verb,'approach');
  publish('Line up first');
  assert.equal(model.choice.verb,'approach');
  assert.equal(calls.length,0);
});

test('a running step keeps its reviewed name when the offer retires, without restoring the command', t => {
  const {post, model} = setup(t);
  const target = {...unload,object_name:'Workshop shelf'};
  post({...menu,context:{...menu.context,offers:[target]}});
  const result = linked('trip',unload,'running');
  result.context.offers=[];
  post(result);
  assert.deepEqual(model.stepNames,['Workshop shelf']);
  assert.deepEqual(model.choices,[]);
  post({...result,run:{...result.run,id:'replacement'}});
  assert.equal(model.stepNames[0],undefined);
});

test('observed collections are ordered and unambiguous through a menu update', () => {
  const item = {target:'cup', name:'Cup', position:[0,0,0], distance_m:0.6};
  const read = fields => readMenu(JSON.stringify({...menu, context:{...menu.context, objects:[{...item,...fields}]}}))
    .context.objects[0].collections;
  assert.deepEqual(read({collections:['table','guide']}), ['table','guide']);
  assert.deepEqual(read({collection:'tray'}), ['tray']);
  for (const collections of ['tray', [1], ['tray','tray'], ['']])
    assert.throws(() => read({collections}), /observed objects/);
  assert.throws(() => read({collection:'tray', collections:['table']}), /observed objects/);
});

test('X follows the focused pickup’s current surface before a second grasp', async t => {
  const {post, model, controls, calls, x} = setup(t);
  const object = {target:'crate',name:'Crate',position:[2,0,1],distance_m:0.6};
  const pickup = {...action('pick','crate','empty','loaded'),reason:'Line up',
    via:{verb:'approach',target:'shelf'}};
  const shelf = action('approach','shelf','placed','empty');
  const unrelated = action('approach','bench','placed','empty');
  const show = (step,link=pickup) => post({...menu,context:{...menu.context,
    state:'placed',objects:[object],offers:[unrelated,link,step]}});
  controls.arm(true);
  show(shelf);
  model.focusObject('crate','r1');
  assert.equal(model.choice?.target,'shelf');
  show({...shelf,reason:'Hand still touching'});
  x(); await tick();
  show({...shelf,verb:'navigate'}, {...pickup,via:{verb:'navigate',target:'shelf'}});
  x(); await tick();
  assert.equal(calls.length,0);
  show(shelf);
  x(); await tick();
  assert.deepEqual(calls.map(c => c.kwargs),[{verb:'approach',target:'shelf',revision:'r1'}]);
  const receipt = resultFor('ticket',shelf);
  post({...receipt,context:{...menu.context,revision:'r2',objects:[object],
    offers:[action('slide','other','empty','empty'),{...pickup,reason:null}]}});
  await tick();
  assert.equal(model.focusId,'crate');
  assert.equal(model.choice?.verb,'pick');
  assert.equal(calls.length,1);
  x(); await tick();
  assert.deepEqual(calls[1].kwargs,{verb:'pick',target:'crate',revision:'r2'});
});

test('direct pickup wins over its line-up even when the surface has another ID', async t => {
  const {post, model, controls, calls, x} = setup(t);
  const object = {target:'bin',name:'Bin',position:[0,0,1],distance_m:0.6};
  const step = {...action('pick','bin','empty','loaded'), via:{verb:'approach',target:'bench'}};
  post({...menu,context:{...menu.context,objects:[object],offers:[action('approach','bench','empty','empty'),step]}});
  controls.arm(true);
  model.focusObject('bin','r1');
  x(); await tick();
  assert.deepEqual(calls.map(c => c.kwargs),[{verb:'pick',target:'bin',revision:'r1'}]);
});

test('a dedicated Home control replaces only its equivalent manual shortcut', t => {
  const {controls, model, post} = setup(t);
  const recover = {...action('recover', 'place', 'empty', 'empty'), operator_rpc: 'home_arms'};
  const other = action('recover', 'elsewhere', 'empty', 'empty');
  post({...menu, context: {...menu.context, offers: [recover, other]}});
  assert.deepEqual(model.choices, [recover, other]);
  controls.armHome.discover([{id: 'motion', rpcs: ['home_arms', 'cancel_arm_home', 'get_arm_home_status'].map(name => ({name}))}]);
  assert.deepEqual(model.choices, [other]);
  assert.equal(model.context.offers.length, 2);
});
