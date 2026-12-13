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
  collections: ['on_mat'], destinations: {side: id + '_out', original: id + '_home'},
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
  const other = {...workpiece('other', 2), collections: []};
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

function crossing() {
  const objects = pair.map(o => ({...o, destinations: {...o.destinations, bench: o.target + '_bench'}}));
  return {state: 'ready', revision: '2', objects, offers: objects.flatMap(({target, destinations}) => {
    const load = 'holding_' + target, reached = load + '_there';
    return [
      {...offer('approach', target, 'ready', 'ready'), requires: ['ready', 'across']},
      {...offer('pick', target, 'ready', load), via: make('approach', target)},
      offer('navigate', destinations.bench, load, reached),
      {...offer('place', destinations.bench, reached, 'across'), via: make('navigate', destinations.bench)},
    ];
  })};
}

test('repeating a pickup across the room includes every visit and crossing in the draft', () => {
  const scene = crossing(), draft = {for_each: 'on_mat', steps: []};
  const option = verb => draftPlan(scene, draft).next.find(g => g.verb === verb).options[0];
  const visit = option('pick');
  assert.equal(visit.via.verb, 'approach');
  assert.deepEqual(visit.steps, [make('approach', 'item'), make('pick', 'item')]);
  draft.steps.push(...visit.steps);
  const delivery = option('place');
  assert.equal(delivery.via.verb, 'navigate');
  assert.deepEqual(delivery.steps, [make('navigate', 'bench'), make('place', 'bench')]);
  draft.steps.push(...delivery.steps);
  const full = draftPlan(scene, draft);
  assert.equal(full.reason, null);
  assert.deepEqual(full.resolved, scene.objects.flatMap(({target, destinations}) => [
    make('approach', target), make('pick', target),
    make('navigate', destinations.bench), make('place', destinations.bench),
  ]));
  assert.deepEqual(repeatExample(scene, full.resolved.slice(0,4)).steps, draft.steps);
  // A concrete, already reachable object still needs just one click.
  const first = draftPlan(scene, {steps: []}).next.find(g => g.verb === 'pick');
  assert.deepEqual(first.options[0].steps, [make('pick','brass')]);
});

test('one object cannot supply the route for a different object', () => {
  for (const route of [null, make('navigate', 'brass_bench'), make('carry', 'steel_bench')]) {
    const scene = crossing();
    scene.offers.at(-1).via = route;
    const plan = draftPlan(scene, {for_each: 'on_mat', steps: [make('approach','item'), make('pick','item')]});
    assert.ok(!plan.next.some(g => g.verb === 'place'));
    assert.ok(plan.next.some(g => g.verb === 'navigate'));
  }
});

test('repeating an in-reach example previews its return visit and never edits the example', () => {
  const scene = crossing();
  const steps = [make('pick', 'steel'), make('navigate', 'steel_bench'), make('place', 'steel_bench')];
  const loop = repeatExample(scene, steps);
  assert.deepEqual(loop.visit, make('approach', 'item'));
  assert.deepEqual(loop.steps, [loop.visit, make('pick', 'item'), make('navigate', 'bench'), make('place', 'bench')]);
  assert.equal(steps.length, 3);
  assert.equal(draftPlan(scene, loop).resolved.length, 8);
  assert.equal(repeatExample(scene, steps.slice(0, 1)), null);
  scene.offers.find(o => o.verb === 'pick' && o.target === 'steel').via = null;
  assert.equal(repeatExample(scene, steps), null);
});

test('a repeated visit must connect on every object and fit the review limit', () => {
  const scene = crossing();
  const steps = [make('pick', 'brass'), make('navigate', 'brass_bench'), make('place', 'brass_bench')];
  const other = scene.offers.find(o => o.verb === 'approach' && o.target === 'steel');
  other.requires = ['ready'];
  assert.equal(repeatExample(scene, steps), null);
  other.requires.push('across');
  assert.equal(repeatExample(scene, [...steps, make('approach','brass'), ...steps, make('approach','brass'), ...steps]), null);
});

test('one object belongs to both a measured surface and a smaller sorting area', () => {
  const part = {...pair[0], collections: ['on_mat', 'inside_guide']};
  const scene = {...context, objects: [part, pair[1]]};
  assert.deepEqual([...collections(scene)], [['on_mat', [part, pair[1]]], ['inside_guide', [part]]]);
  assert.deepEqual(draftPlan(scene, loop).resolved, expanded);
  assert.deepEqual(draftPlan(scene, {...loop, for_each:'inside_guide'}).resolved, expanded.slice(0, 2));
  assert.equal(repeatExample(scene, expanded.slice(0, 2)).for_each, 'on_mat');

  // Do not quietly omit a blocked member by narrowing the selection.
  const unavailable = {...scene, objects: [part, {...pair[1], destinations: {}}]};
  assert.equal(repeatExample(unavailable, expanded.slice(0, 2)), null);
  assert.match(draftPlan(unavailable, loop).reason, /destination|available|item|target|action/i);
});
