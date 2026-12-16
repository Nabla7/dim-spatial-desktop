import test from 'node:test';
import assert from 'node:assert/strict';
import {ArmHome, armHomeProvider} from '../frontend/src/data/arm-home.js';
import {gateway} from '../frontend/src/data/gateway.js';

const provider = {id: 'generic-coordinator', rpcs: ['home_arms', 'cancel_arm_home', 'get_arm_home_status'].map(name => ({name}))};
function setup(t) {
  const calls = [], controls = {armed: true, xr: {stop: reason => calls.push(reason)}, setInput() {}, emit() {}, app: {toast() {}}};
  t.mock.method(gateway, 'callRpc', async (_id, method) => { calls.push(method); return {ok: true, result: {state: method === 'cancel_arm_home' ? 'cancelled' : 'reached'}}; });
  const home = new ArmHome(controls); home.discover([provider]);
  t.after(() => clearTimeout(home.timer));
  return {home, calls, controls};
}
test('home is discovered by protocol without actuating; unarmed press cannot move', async t => {
  const {home, calls, controls} = setup(t);
  assert.equal(armHomeProvider([{...provider, rpcs: provider.rpcs.slice(1)}]), null);
  controls.armed = false; await home.start();
  assert.deepEqual(calls, []);
});
test('home stops tracking before requesting motion and never automatically enables it', async t => {
  const {home, calls} = setup(t);
  await home.start();
  assert.deepEqual(calls, ['returning_home', 'home_arms', 'get_arm_home_status']);
  assert.equal(home.active, false);
});
test('STOP racing a pending home request cancels again after its acknowledgement', async t => {
  const {home, calls} = setup(t);
  let finish;
  t.mock.method(gateway, 'callRpc', (_id, method) => {
    calls.push(method);
    return method === 'home_arms' ? new Promise(resolve => { finish = resolve; }) : Promise.resolve({ok: true, result: {state: 'cancelled'}});
  });
  const starting = home.start();
  await home.cancel();
  finish({ok: true, result: {state: 'moving'}});
  await starting;
  assert.deepEqual(calls, ['returning_home', 'home_arms', 'cancel_arm_home', 'cancel_arm_home']);
  assert.equal(home.active, false);
});
test('home cannot move when it cannot acquire the existing headset command lease', async t => {
  const {home, calls, controls} = setup(t);
  controls.xr.binding = {pose: {key: 'pose'}, joy: {key: 'joy'}};
  controls.claim = async () => {}; controls.lease = {status: 'taken'};
  await home.start();
  assert(!calls.includes('home_arms'));
  assert.match(home.error, /acquire/);
});

test('Home remains available off headset and without any routine or current action', async t => {
  const {home, calls, controls} = setup(t);
  const claims = [];
  controls.drive = {key: 'twist'};
  controls.lease = {status: 'off'};
  controls.claim = async keys => { claims.push(keys); controls.lease.status = 'held'; };
  assert.equal(home.enabled, true);
  await home.start();
  assert.deepEqual(claims, [['twist']]);
  assert.deepEqual(calls, ['returning_home', 'home_arms', 'get_arm_home_status']);
  controls.estopLatched = true;
  await home.start();
  controls.estopLatched = false;
  controls.app.replay = {active: true};
  await home.start();
  assert.equal(calls.filter(s => s === 'home_arms').length, 1);
});

test('a refused move keeps Home visible, shows the reason, and never announces motion', async t => {
  const {home, controls} = setup(t);
  const notices = [], calls = [];
  controls.app.toast = message => notices.push(message);
  t.mock.method(gateway, 'callRpc', async (_module, method) => {
    calls.push(method);
    return {ok: true, result: {state: 'blocked', reason: 'Hands carrying a load'}};
  });
  await home.start();
  assert.deepEqual(calls, ['home_arms']);
  assert.deepEqual(notices, ['Hands carrying a load']);
  assert.equal(home.active, false);
  assert.equal(home.enabled, true);
  assert.equal(home.message, 'Hands carrying a load');
});

test('an acknowledgement from the previous stack cannot act on a replacement with the same id', async t => {
  const {home, controls} = setup(t);
  const calls = [];
  let release;
  controls.app.blueprint = {runId: 'original'};
  home.discover([provider]);
  t.mock.method(gateway, 'callRpc', async (_module, method, kwargs, {runId}) => {
    calls.push([method, runId]);
    return new Promise(resolve => { release = resolve; });
  });
  const pending = home.start();
  controls.app.blueprint.runId = 'next';
  home.discover([provider]);
  release({ok: true, result: {state: 'moving', id: 'previous'}});
  await pending;
  assert.equal(home.enabled, true);
  assert.equal(home.active, false);
  assert.equal(home.status, null);
  assert.deepEqual(calls, [['home_arms', 'original']]);
});

test('Home cancellation names the same execution when the provider supports it', async t => {
  const {home} = setup(t);
  const scoped = {...provider, rpcs: provider.rpcs.map(r => ({...r, params: r.name === 'cancel_arm_home' ? [{name: 'execution_id'}] : []}))};
  home.discover([scoped]);
  const calls = [];
  t.mock.method(gateway, 'callRpc', async (_module, method, args) => {
    calls.push([method, args]);
    return {ok: true, result: {state: method.startsWith('cancel') ? 'cancelled' : 'moving', id: 'chosen'}};
  });
  await home.start();
  await home.start();
  assert.equal(home.active, true);
  await home.cancel();
  assert.deepEqual(calls, [['home_arms', {}], ['get_arm_home_status', {}], ['cancel_arm_home', {execution_id: 'chosen'}]]);
  assert.equal(home.active, false);
});

test('Home cancels the local routine before taking over and never starts after disarm', async t => {
  const {home, calls, controls} = setup(t);
  let resolve;
  controls.contextual = {owned: {id: 'mine'}, disarm: reason => {
    calls.push(reason);
    return new Promise(finish => { resolve = finish; });
  }};
  const pending = home.start();
  assert.deepEqual(calls, ['returning_home', 'Returning arms home']);
  controls.armed = false;
  await home.cancel();
  resolve();
  await pending;
  assert.equal(home.active, false);
  assert(!calls.includes('home_arms'));
});

test('Home waits for a scoped acknowledgement before cancelling the return it started', async t => {
  const {home, calls} = setup(t);
  home.discover([{...provider, rpcs: provider.rpcs.map(r => ({...r,
    params: r.name === 'cancel_arm_home' ? [{name: 'execution_id'}] : []}))}]);
  let finish;
  t.mock.method(gateway, 'callRpc', async (_module, method, args) => {
    calls.push([method, args]);
    if (method === 'home_arms') return new Promise(resolve => { finish = resolve; });
    return {ok: true, result: {state: 'cancelled'}};
  });
  const pending = home.start();
  await home.cancel();
  assert.deepEqual(calls, ['returning_home', ['home_arms', {}]]);
  finish({ok: true, result: {id: 'mine', state: 'moving'}});
  await pending;
  assert.deepEqual(calls.at(-1), ['cancel_arm_home', {execution_id: 'mine'}]);
  assert.equal(home.active, false);
});

test('Home never reports success from a different execution', async t => {
  const {home, controls} = setup(t);
  const notices = [];
  controls.app.toast = message => notices.push(message);
  t.mock.method(gateway, 'callRpc', async (_module, method) => ({ok: true,
    result: method === 'home_arms' ? {id: 'first', state: 'moving'} : {id: 'other', state: 'reached'}}));
  await home.start();
  assert.equal(home.active, false);
  assert.deepEqual(notices, []);
});
