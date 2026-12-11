import test from 'node:test';
import assert from 'node:assert/strict';
import {choiceOptions, invocation, taskRpcs} from '../frontend/src/data/rpc-choices.js';

test('labeled modes preserve their numeric wire values and nullable choice', () => {
  assert.deepEqual(choiceOptions({WALK: 2, IDLE: 0}, {type: 'int | str | None'}), {
    choices: [2, 0, null], choiceLabels: ['WALK', 'IDLE', 'None'],
  });
});
test('installed names stay strings and invalid provider data is rejected', () => {
  assert.deepEqual(choiceOptions(['clip_a', 'clip_b'], {type: 'str'}), {
    choices: ['clip_a', 'clip_b'], choiceLabels: ['clip_a', 'clip_b'],
  });
  assert.throws(() => choiceOptions({wrong: {}}, {}), /scalar values/);
  assert.throws(() => choiceOptions('clip_a', {}), /scalar values/);
});
test('task forms keep argument types and wrap selected values for task_invoke', () => {
  const parameters = [{name: 'mode', type: 'int', required: true, choices: [0, 2]}];
  const task = {name: 'balancer', commands: {set_mode: {parameters, doc: 'Select mode'}}};
  const [rpc] = taskRpcs(task);
  assert.equal(rpc.schemaMissing, false);
  assert.deepEqual(rpc.params, parameters);
  assert.deepEqual(invocation(rpc, {mode: 2}), {
    method: 'task_invoke', kwargs: {task_name: 'balancer', method: 'set_mode', kwargs: {mode: 2}},
  });
  assert.deepEqual(invocation({name: 'set_mode'}, {mode: 0}), {method: 'set_mode', kwargs: {mode: 0}});
});
test('legacy descriptions never invent an empty-argument command', () => {
  assert.equal(taskRpcs({name: 'task', commands: {set_mode: {params: ['mode']}}})[0].schemaMissing, true);
});
