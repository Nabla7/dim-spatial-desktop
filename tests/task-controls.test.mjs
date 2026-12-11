import test from 'node:test';
import assert from 'node:assert/strict';
import {TaskControls} from '../frontend/src/data/task-controls.js';
import {gateway} from '../frontend/src/data/gateway.js';

function setup(t) {
  const calls = [];
  const controls = {armed: false, estopLatched: false, emit() {}, app: {blueprint: {runId: 'one'}, toast() {}}};
  const tasks = new TaskControls(controls);
  const provider = {id: 'coordinator', rpcs: ['list_tasks', 'describe_task', 'task_invoke'].map(name => ({name}))};
  let status = {control_state: 'unarmed', armed: false, dry_run: true, fault_reason: null};
  t.mock.method(gateway, 'callRpc', async (id, method, args) => {
    calls.push({id, method, args});
    if (method === 'list_tasks') return {ok: true, result: ['balance']};
    if (method === 'describe_task') return {ok: true, result: {commands: {activate: {}, disarm: {}, status: {}}}};
    return {ok: true, result: args.method === 'status' ? status : true};
  });
  tasks.discover([provider]);
  return {tasks, controls, calls, provider, setStatus(value) { status = value; }};
}

test('discovery only reads the declared task API and does not actuate', async t => {
  const {tasks, calls} = setup(t);
  assert.deepEqual(calls, []);
  await tasks.refresh();
  assert.deepEqual(calls.map(c => [c.method, c.args.method]), [
    ['list_tasks', undefined], ['describe_task', undefined], ['task_invoke', 'status'],
  ]);
  assert.equal(tasks.tasks[0].name, 'balance');
  await tasks.invoke(tasks.tasks[0], 'activate');
  assert.equal(calls.length, 3);
});

test('explicit activation targets the selected task and never clears estop', async t => {
  const {tasks, controls, calls} = setup(t);
  await tasks.refresh(); controls.armed = true;
  assert.equal(await tasks.invoke(tasks.tasks[0], 'activate'), true);
  assert.deepEqual(calls.find(c => c.args.method === 'activate'), {
    id: 'coordinator', method: 'task_invoke', args: {task_name: 'balance', method: 'activate', kwargs: {}},
  });
  assert.ok(calls.every(c => c.method !== 'set_estop'));
});

test('latched stop, backend fault, stale status and undeclared commands block activation', async t => {
  const {tasks, controls, calls, setStatus} = setup(t);
  await tasks.refresh(); controls.armed = true;
  const task = tasks.tasks[0];
  controls.estopLatched = true;
  assert.equal(await tasks.invoke(task, 'activate'), false);
  controls.estopLatched = false;
  setStatus({fault_reason: 'operator stop'}); await tasks.refresh();
  assert.equal(await tasks.invoke(task, 'activate'), false);
  setStatus({armed: false}); await tasks.refresh(); task.updatedAt = -Infinity;
  assert.equal(await tasks.invoke(task, 'activate'), false);
  await tasks.refresh();
  assert.equal(await tasks.invoke(task, 'invented_command'), false);
  assert.ok(calls.every(c => c.args.method !== 'activate'));
});

test('old run discovery cannot populate a restarted stack', async t => {
  const {tasks, controls, provider} = setup(t);
  let finish;
  t.mock.method(gateway, 'callRpc', () => new Promise(resolve => { finish = resolve; }));
  const pending = tasks.refresh();
  controls.app.blueprint.runId = 'two'; tasks.discover([provider]);
  finish({ok: true, result: []}); await pending;
  assert.deepEqual(tasks.tasks, []); assert.equal(tasks.loaded, false);
});

test('a backend refusal stays visible and is not reported as successful', async t => {
  const {tasks, controls} = setup(t);
  await tasks.refresh(); controls.armed = true;
  t.mock.method(gateway, 'callRpc', async () => ({ok: false, error: 'feedback stale'}));
  assert.equal(await tasks.invoke(tasks.tasks[0], 'activate'), false);
  assert.equal(tasks.tasks[0].actionError, 'feedback stale');
  assert.equal(tasks.tasks[0].busy, false);
});

test('finite task modes come from metadata and require an explicit armed selection', async t => {
  const {tasks, controls, calls} = setup(t);
  await tasks.refresh();
  const task = tasks.tasks[0];
  task.commands.set_mode = {parameters: [{name: 'mode', required: true, choices: ['hold', 'walk', 'three_point']}]};
  assert.deepEqual(tasks.modeChoices(task), ['hold', 'walk', 'three_point']);
  assert.equal(await tasks.invoke(task, 'set_mode', {mode: 'walk'}), false);
  assert.ok(calls.every(call => call.args.method !== 'set_mode'));
  controls.armed = true;
  assert.equal(await tasks.invoke(task, 'set_mode', {mode: 'walk'}), true);
  assert.deepEqual(calls.find(call => call.args.method === 'set_mode').args,
    {task_name: 'balance', method: 'set_mode', kwargs: {mode: 'walk'}});
  task.commands.set_mode.parameters.push({name: 'required_context', required: true});
  assert.deepEqual(tasks.modeChoices(task), []);
});
