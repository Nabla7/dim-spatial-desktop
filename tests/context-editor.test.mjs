import test from 'node:test';
import assert from 'node:assert/strict';
import {changeTarget, collections, draftPlan, reorder, repeatExample} from '../frontend/src/data/routine-editor.js';
import {readMenu} from '../frontend/src/data/context-actions.js';

const make = (verb, target) => ({verb, target});
const offer = (verb, target, from, produces) => ({
  verb, target, object_name: target, label: verb, requires: [from], produces,
});
const workpiece = (id, x) => ({
  target: id, name: id, position: [x, 0, 0], distance_m: 0.6,
  collection: 'on_mat', destinations: {side: id + '_out', original: id + '_home'},
});
const pair = [workpiece('brass', 0), workpiece('steel', 0.2)];
const context = {state: 'ready', revision: '1', objects: pair, offers: pair.flatMap(({target}) => [
  offer('pick', target, 'ready', 'holding_' + target),
  offer('place', target + '_out', 'holding_' + target, 'ready'),
  offer('place', target + '_home', 'holding_' + target, 'ready'),
])};
const loop = {for_each: 'on_mat', steps: [make('pick', 'item'), make('place', 'side')]};
const expanded = [make('pick','brass'), make('place','brass_out'), make('pick','steel'), make('place','steel_out')];

test('the palette groups verbs, then asks for the specific object or surface', () => {
  const {next} = draftPlan(context, {steps: []});
  assert.deepEqual(next.map(g => g.verb), ['pick']);
  assert.deepEqual(next[0].options.map(o => o.offer.target), ['brass','steel']);
  const pickOne = draftPlan(context, {steps: [expanded[0]]});
  assert.deepEqual(pickOne.next.map(g => g.verb), ['place']);
  assert.deepEqual(pickOne.next[0].options.map(o => o.offer.target), ['brass_out', 'brass_home']);
});

test('one loop body works for two observed objects and excludes unrelated props', () => {
  const other = {...workpiece('other', 2), collection: null};
  const scene = {...context, objects: [pair[0], other, pair[1]]};
  assert.deepEqual(collections(scene).get('on_mat'), pair);
  const partial = draftPlan(scene, {...loop, steps: loop.steps.slice(0,1)});
  assert.match(partial.reason, /each item/);
  assert.deepEqual(partial.next[0].options.map(o => o.offer.target), ['side','original']);
  const result = draftPlan(scene, loop);
  assert.equal(result.reason, null);
  assert.deepEqual(result.resolved, expanded);
  assert.deepEqual(draftPlan({...context, objects: [pair[1]]}, loop).resolved, expanded.slice(2));
  assert.ok(draftPlan({...context, objects: []}, loop).reason);
});

test('a concrete example can be generalized only with unambiguous per-object roles', () => {
  const lifted = repeatExample(context, expanded.slice(2));
  assert.deepEqual(lifted.steps, loop.steps);
  assert.deepEqual(draftPlan(context, lifted).resolved, expanded);
  assert.equal(repeatExample(context, expanded), null);
  assert.equal(repeatExample(context, [expanded[0]]), null);
  assert.equal(repeatExample(context, [expanded[0], expanded[3]]), null);
  const ambiguous = {...pair[0], destinations:{...pair[0].destinations, extra:'brass_out'}};
  assert.equal(repeatExample({...context, objects:[ambiguous,pair[1]]}, expanded.slice(0,2)),null);
});

test('the loop cannot borrow a missing destination or the wrong hand from another object', () => {
  const missing = {...pair[1], destinations: {original: 'steel_home'}};
  const result = draftPlan({...context, objects: [pair[0], missing]}, loop);
  assert.ok(result.reason);
  const wrong = context.offers.map(o => o.target === 'steel_out' ? {...o, requires: ['holding_brass']} : o);
  assert.ok(draftPlan({...context, offers: wrong}, loop).reason);
  assert.ok(draftPlan(context, {...loop, steps: Array(5).fill(loop.steps).flat()}).reason);
});

test('retargeting keeps a relative destination, and reordering is non-destructive', () => {
  const steps = expanded.slice(0,2);
  assert.deepEqual(changeTarget(context, {steps}, 0, expanded[2]), expanded.slice(2));
  assert.deepEqual(steps, expanded.slice(0,2));
  const reversed = reorder(expanded, 1, 0);
  assert.ok(draftPlan(context, {steps: reversed}).reason);
  assert.deepEqual(reorder(reversed, 0, 1), expanded);
  assert.deepEqual(reorder(steps, 1, -1), steps);
});

test('a provider-declared route stays visible as its own step before placement', () => {
  const carry = offer('carry', 'counter', 'holding_brass', 'at_counter');
  const place = {...offer('place', 'counter', 'at_counter', 'ready'), via: make('carry','counter')};
  const scene = {...context, offers: [...context.offers, carry, place]};
  const options = s => draftPlan(s, {steps: [expanded[0]]}).next.find(g => g.verb === 'place').options;
  assert.deepEqual(options(scene).at(-1).steps, [make('carry','counter'), make('place','counter')]);
  assert.equal(options({...scene, offers: [...context.offers, place]}).length, 2);
});

test('preserve older menus and validate the object identities and preview from a provider', () => {
  const older = {version: 2, context: {revision: 'r', state: 'ready', offers: []}, routines: []};
  assert.deepEqual(readMenu(JSON.stringify(older)), older);
  const routine = {...loop, id: 'spread', name: 'Spread', version: 2, resolved: expanded};
  const read = (objects, r = routine) => readMenu(JSON.stringify({...older, context: {...context, objects}, routines: [r]}));
  assert.deepEqual(read(pair).routines[0], routine);
  assert.throws(() => read([pair[0], pair[0]]));
  assert.throws(() => read([{...pair[1], position: [1,2]}]));
  assert.throws(() => read(pair, {...routine, resolved: []}));
  assert.equal(read([], {...routine, resolved: null, reason: 'No matches'}).routines[0].reason, 'No matches');
});

test('results must match the resolved step and cannot claim a pending action',()=>{
  const action={verb:'pick',target:'cup'}, step={action,id:'one',state:'succeeded',detail:'Lifted'};
  const menu={version:2,context:{revision:'abc',state:'idle',offers:[]},routines:[],
    run:{id:'job',step:1,total:1,steps:[action],results:[step]}};
  assert.deepEqual(readMenu(JSON.stringify(menu)).run.results,[step]);
  for (const bad of [{...step,action:{...action,target:'glass'}},{...step,state:'running'},null]) {
    menu.run.results=[bad];
    assert.throws(()=>readMenu(JSON.stringify(menu)),/step results/);
  }
  menu.run.results=[step];menu.run.step=0;
  assert.throws(()=>readMenu(JSON.stringify(menu)),/step results/);
});
