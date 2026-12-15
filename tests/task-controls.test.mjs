import test from 'node:test';
import assert from 'node:assert/strict';
import {TaskControls, taskOutput, hasPreview} from '../frontend/src/data/task-controls.js';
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

test('a live posture hold requires a separate, fresh operator action to start a policy', async t => {
  const {tasks, controls, calls, setStatus} = setup(t);
  controls.armed = true;
  await tasks.refresh();
  const task = tasks.tasks[0];
  task.commands.engage_policy = {};
  const eligible = {armed: true, dry_run: false, motor_output_enabled: true,
    preview: {activation_blocked: null, stage: 'holding', policy_output_enabled: false, engagement_blocked: null}};
  const enabled = () => tasks.lifecycle(task).filter(a => a.enabled).map(a => a.label);
  assert.equal(await tasks.invoke(task, 'engage_policy'), false);
  setStatus({...eligible, dry_run: true, motor_output_enabled: false});
  await tasks.refresh();
  assert.deepEqual(enabled(), ['ACTIVATE HOLD', 'DEACTIVATE']);
  for (const delta of [{stage: 'aligning'}, {policy_output_enabled: true},
    {engagement_blocked: 'Waiting for stationary feedback'}, {engagement_blocked: undefined}]) {
    setStatus({...eligible, preview: {...eligible.preview, ...delta}});
    await tasks.refresh();
    assert.deepEqual(enabled(), ['DEACTIVATE']);
    assert.equal(await tasks.invoke(task, 'engage_policy'), false);
  }
  setStatus(eligible);
  await tasks.refresh();
  assert.deepEqual(enabled(), ['START POLICY', 'DEACTIVATE']);
  task.updatedAt = -Infinity;
  assert.equal(await tasks.invoke(task, 'engage_policy'), false);
  await tasks.refresh();
  controls.estopLatched = true;
  assert.equal(await tasks.invoke(task, 'engage_policy'), false);
  controls.estopLatched = false;
  assert.equal(await tasks.invoke(task, 'engage_policy'), true);
  assert.deepEqual(calls.map(c => c.args.method).filter(m => m && m !== 'status'), ['engage_policy']);
});

test('a preview is a separate operator action, followed by explicit activation only when ready', async t => {
  const {tasks, controls, calls, setStatus} = setup(t);
  const status = {armed: false, dry_run: true, motor_output_enabled: false,
    preview: {samples: 0, activation_blocked: 'Waiting for measurements'}};
  setStatus(status);
  await tasks.refresh();
  const task = tasks.tasks[0];
  Object.assign(task.commands, {arm: {}, set_dry_run: {}});
  const enabled = () => tasks.lifecycle(task).filter(a => a.enabled).map(a => a.label);
  assert.deepEqual(enabled(), []);
  controls.armed = true;
  assert.deepEqual(enabled(), ['START PREVIEW']);
  assert.equal(await tasks.invoke(task, 'activate'), false);
  assert.equal(await tasks.invoke(task, 'set_dry_run', {enabled: false}), false);
  assert.equal(await tasks.invoke(task, 'arm'), true);
  setStatus({...status, armed: true});
  await tasks.refresh();
  assert.deepEqual(enabled(), ['DEACTIVATE']);
  assert.equal(await tasks.invoke(task, 'activate'), false);
  const ready = {...status, armed: true, preview: {samples: 150, activation_blocked: null}};
  setStatus(ready);
  await tasks.refresh();
  assert.deepEqual(enabled(), ['ACTIVATE', 'DEACTIVATE']);
  assert.deepEqual(calls.map(c => c.args.method).filter(m => m && m !== 'status'), ['arm']);
  task.updatedAt = -Infinity;
  assert.equal(await tasks.invoke(task, 'activate'), false);
  await tasks.refresh();
  controls.estopLatched = true;
  assert.equal(await tasks.invoke(task, 'activate'), false);
  controls.estopLatched = false;
  setStatus({...ready, preview: {...ready.preview, checking_ownership: true}});
  await tasks.refresh();
  assert.equal(await tasks.invoke(task, 'activate'), false);
  setStatus(ready);
  await tasks.refresh();
  assert.equal(await tasks.invoke(task, 'activate'), true);
  setStatus({...ready, dry_run: false, motor_output_enabled: true});
  await tasks.refresh();
  assert.deepEqual(enabled(), ['DEACTIVATE']);
  assert.deepEqual(calls.map(c => c.args.method).filter(m => m && m !== 'status'), ['arm', 'activate']);
});

test('ordinary tasks preserve direct activation and output is independent of localization', async t => {
  const {tasks, controls} = setup(t);
  await tasks.refresh();
  controls.armed = true;
  const task = tasks.tasks[0];
  task.commands.arm = {};
  assert.equal(hasPreview(task.value), false);
  assert.deepEqual(tasks.lifecycle(task).map(a => [a.label, a.enabled]), [['ACTIVATE', true], ['DEACTIVATE', false]]);
  assert.equal(taskOutput({simulation: true, dry_run: false, source: 'rgbd_dex1'}), 'Simulation');
  assert.equal(taskOutput({simulation: true, dry_run: true}), 'Simulation · dry run');
  assert.equal(taskOutput({simulation: false, dry_run: true, motor_output_enabled: false}), 'Dry run · output off');
  assert.equal(taskOutput({simulation: false, dry_run: false, motor_output_enabled: true}), 'Hardware · output on');
  assert.equal(taskOutput({dry_run: false}), 'Dry run off');
  assert.equal(taskOutput(null), '');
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

function dynamicModes(t, modes = ['hold', 'walk', 'three_point']) {
  const context = setup(t), {tasks, calls} = context;
  const commands = {
    status: {parameters: []}, activate: {parameters: []},
    set_mode: {parameters: [{name: 'mode', type: 'str', required: true, choices: null, choices_from: 'list_modes'}]},
    list_modes: {parameters: []},
  };
  const response = {modes, reject: false};
  t.mock.method(gateway, 'callRpc', async (id, method, args) => {
    calls.push({id, method, args});
    if (method === 'list_tasks') return {ok: true, result: ['balance']};
    if (method === 'describe_task') return {ok: true, result: {commands}};
    if (args.method === 'list_modes') return response.reject
      ? {ok: false, error: 'choices unavailable'} : {ok: true, result: response.modes};
    return {ok: true, result: args.method === 'status' ? {armed: true, reference_mode: 'hold'} : true};
  });
  return {...context, commands, response};
}

test('dynamic modes resolve through their declared task provider without activating', async t => {
  const {tasks, controls, calls, response} = dynamicModes(t);
  await tasks.refresh();
  const task = tasks.tasks[0];
  assert.deepEqual(tasks.modeChoices(task), ['hold', 'walk', 'three_point']);
  assert.ok(calls.every(call => !['set_mode', 'activate'].includes(call.args.method)));
  assert.deepEqual(calls.find(call => call.args.method === 'list_modes').args,
    {task_name: 'balance', method: 'list_modes', kwargs: {}});
  assert.equal(await tasks.invoke(task, 'set_mode', {mode: 'walk'}), false);
  controls.armed = true;
  assert.equal(await tasks.invoke(task, 'set_mode', {mode: 'walk'}), true);
  assert.deepEqual(calls.find(call => call.args.method === 'set_mode').args.kwargs, {mode: 'walk'});
  response.modes = ['hold']; await tasks.refresh();
  assert.deepEqual(tasks.modeChoices(task), ['hold']);
  assert.equal(await tasks.invoke(task, 'set_mode', {mode: 'walk'}), false);
  assert.equal(calls.filter(call => call.args.method === 'set_mode').length, 1);
});

test('choice failures remove stale modes, remain visible, and recover on the next read', async t => {
  const {tasks, controls, response} = dynamicModes(t);
  await tasks.refresh(); controls.armed = true;
  const task = tasks.tasks[0];
  response.reject = true; await tasks.refresh();
  assert.deepEqual(tasks.modeChoices(task), []);
  assert.match(task.modeError, /choices unavailable/);
  assert.equal(await tasks.invoke(task, 'set_mode', {mode: 'hold'}), false);
  response.reject = false; response.modes = ['hold']; await tasks.refresh();
  assert.equal(task.modeError, null);
  assert.deepEqual(tasks.modeChoices(task), ['hold']);
});

test('only declared zero-argument choice providers are read', async t => {
  const {tasks, commands, calls} = dynamicModes(t);
  commands.list_modes.parameters = [{name: 'context', required: true}];
  await tasks.refresh();
  assert.deepEqual(tasks.modeChoices(tasks.tasks[0]), []);
  assert.match(tasks.tasks[0].modeError, /declared zero-argument/);
  assert.ok(calls.every(call => call.args.method !== 'list_modes'));
  delete commands.list_modes; await tasks.refresh();
  assert.deepEqual(tasks.modeChoices(tasks.tasks[0]), []);
  assert.ok(calls.every(call => call.args.method !== 'list_modes'));
});

test('labeled numeric modes keep backend values and reject malformed choices', async t => {
  const {tasks, controls, calls, response} = dynamicModes(t, {Idle: 0, Walk: 2});
  await tasks.refresh(); controls.armed = true;
  const task = tasks.tasks[0];
  assert.deepEqual(tasks.modeChoices(task), [0, 2]);
  assert.equal(tasks.modeLabel(task, 2), 'Walk');
  assert.equal(await tasks.invoke(task, 'set_mode', {mode: 2}), true);
  assert.deepEqual(calls.find(call => call.args.method === 'set_mode').args.kwargs, {mode: 2});
  response.modes = {bad: {}}; await tasks.refresh();
  assert.deepEqual(tasks.modeChoices(task), []);
  assert.match(task.modeError, /scalar values/);
});

test('a late choices reply cannot populate the next run', async t => {
  const {tasks, controls, provider} = dynamicModes(t);
  await tasks.refresh();
  let finish;
  t.mock.method(gateway, 'callRpc', async (id, method, args) => args.method === 'list_modes'
    ? new Promise(resolve => { finish = resolve; }) : {ok: true, result: {armed: true}});
  const pending = tasks.refresh();
  assert.equal(typeof finish, 'function');
  controls.app.blueprint.runId = 'two'; tasks.discover([provider]);
  finish({ok: true, result: ['old_mode']}); await pending;
  assert.deepEqual(tasks.tasks, []); assert.equal(tasks.loaded, false);
});


test('direct activation uses one press, never fires on refresh and respects interlocks', async t => {
  const {tasks, controls, calls, setStatus} = setup(t);
  const value = {armed: false, dry_run: true, motor_output_enabled: false,
    preview: {direct_activation: true, stage: 'preview', activation_blocked: null}};
  setStatus(value);
  await tasks.refresh();
  const task = tasks.tasks[0];
  Object.assign(task.commands, {arm: {}, engage_policy: {}, set_dry_run: {}, stop_motion: {}});
  const lifecycle = () => tasks.lifecycle(task);
  assert.deepEqual(lifecycle().map(a => a.label), ['ACTIVATE', 'STOP MOTION', 'DEACTIVATE']);
  assert.equal(await tasks.invoke(task, 'activate'), false);
  controls.armed = true;
  for (const delta of [{activation_blocked: 'Waiting'}, {checking_ownership: true}]) {
    setStatus({...value, preview: {...value.preview, ...delta}});
    await tasks.refresh();
    assert.equal(await tasks.invoke(task, 'activate'), false);
  }
  setStatus(value);
  await tasks.refresh();
  assert.equal(lifecycle()[0].enabled, true);
  assert.equal(await tasks.invoke(task, 'activate'), true);
  for (const stage of ['aligning', 'holding', 'blending', 'tracking']) {
    setStatus({...value, armed: true, dry_run: false, motor_output_enabled: true,
      preview: {...value.preview, stage, engagement_blocked: null, policy_output_enabled: false}});
    await tasks.refresh();
    assert.equal(lifecycle()[0].enabled, false);
    assert.equal(await tasks.invoke(task, 'engage_policy'), false);
  }
  assert.deepEqual(calls.map(c => c.args.method).filter(m => m && m !== 'status'), ['activate']);
});
