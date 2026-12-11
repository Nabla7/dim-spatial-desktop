import test from 'node:test';
import assert from 'node:assert/strict';
import {Controls} from '../frontend/src/data/controls.js';
import {gateway} from '../frontend/src/data/gateway.js';

const provider = id => ({id, name: id, streams: [], rpcs: [
  {name: 'set_estop', params: [{name: 'estopped', type: 'bool', required: true}]},
]});
function setup(t, modules = [provider('body'), provider('hand')]) {
  const previous = {document: globalThis.document, addEventListener: globalThis.addEventListener};
  globalThis.document = new EventTarget(); globalThis.addEventListener = () => {};
  t.after(() => { for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete globalThis[key]; else globalThis[key] = value;
  } });
  const notices = [], calls = [];
  const app = {blueprint: Object.assign(new EventTarget(), {modules, running: true, runId: 'first'}),
    toast: (...args) => notices.push(args), bus: {live: false, client: {}}};
  t.mock.method(gateway, 'callRpc', async (...args) => { calls.push(args); return {ok: true, result: true}; });
  return {controls: new Controls(app), app, notices, calls};
}

test('unarmed STOP reaches every estop provider without XR or a publishing lease', async t => {
  const {controls, calls} = setup(t);
  assert.deepEqual(calls, []);
  await controls.stop();
  assert.deepEqual(calls, ['body', 'hand'].map(id => [id, 'set_estop', {estopped: true}, {timeout: 3000}]));
  assert.match(controls.estopStatus, /acknowledged by 2/);
  assert.equal(controls.armed, false);
});

test('STOP clears held input immediately and refuses rearming until a new run', async t => {
  const {controls, app} = setup(t); let finish;
  t.mock.method(gateway, 'callRpc', () => new Promise(resolve => { finish = resolve; }));
  app.blueprint.modules = [provider('body')]; controls.discover();
  controls.arm(true); controls.inputs.pad[0] = 1; controls.held.add('KeyW');
  const stopping = controls.stop();
  assert.equal(controls.armed, false); assert.equal(controls.inputs.pad[0], 0); assert.equal(controls.held.size, 0);
  controls.arm(true); assert.equal(controls.armed, false);
  finish({ok: true, result: true}); await stopping;
  controls.arm(true); assert.equal(controls.armed, false);
  app.blueprint.runId = 'second'; controls.discover(); controls.arm(true);
  assert.equal(controls.armed, true); assert.equal(controls.estopStatus, null);
});

test('one failing stop does not prevent the others, and failure stays unconfirmed', async t => {
  const {controls} = setup(t); const attempted = [];
  t.mock.method(gateway, 'callRpc', async id => { attempted.push(id); if (id === 'body') throw Error('timed out'); return {ok: true, result: false}; });
  await controls.stop();
  assert.deepEqual(attempted, ['body', 'hand']);
  assert.match(controls.estopStatus, /UNCONFIRMED.*body: timed out.*hand: stop refused/);
  controls.arm(true); assert.equal(controls.armed, false);
});

test('an ordinary stop RPC is never presented as a confirmed emergency stop', async t => {
  const {controls, calls} = setup(t, [{id: 'ordinary', name: 'ordinary', streams: [], rpcs: [{name: 'stop', params: []}]}]);
  await controls.stop();
  assert.deepEqual(calls, []); assert.match(controls.estopStatus, /E-stop unavailable/);
});
