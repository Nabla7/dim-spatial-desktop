import {test} from 'node:test';
import assert from 'node:assert/strict';
import {modelRequest} from '../frontend/src/data/hardware-models.js';

test('each mounted hardware model requests files from its own module', () => {
  const topics = new Map(['left', 'right'].map(side => [side, {key: side, type: 'std_msgs.String'}]));
  const blueprint = {topics, module: owner => ({streams: [{name: 'hardware_file_request', direction: 'in', key: owner}]})};
  for (const owner of topics.keys()) assert.deepEqual(modelRequest(blueprint, {writers: [owner]}), {request: topics.get(owner), hardware: true});
});

test('legacy model providers retain their own request stream', () => {
  const request = {key: 'request', type: 'std_msgs.String'};
  const blueprint = {topics: new Map([['request', request]]), module: () => ({streams: [{name: 'render_file_request', direction: 'in', key: 'request'}]})};
  assert.deepEqual(modelRequest(blueprint, {writers: ['provider']}), {request, hardware: false});
});

test('unrelated file streams do not borrow another provider', () => {
  assert.equal(modelRequest({module: () => ({streams: []})}, {writers: ['recorder']}), null);
});

test('view follows an articulated parent instead of its camera, gripper or room', async () => {
  const {rootModel} = await import('../frontend/src/data/hardware-models.js');
  const model = name => ({kind: 'robot', visible: true, topic: {writers: [name]}, rootFrame: () => name, position: () => ({x: 0, y: 0, z: 0})});
  const [camera, hand, room, body] = ['camera', 'hand', 'room', 'body'].map(model);
  const blueprint = {module: name => ({streams: ['body', 'hand'].includes(name) ? [{direction: 'out', type: 'sensor_msgs.JointState'}] : []})};
  const tf = {frames: new Map([['camera', {parent: 'body'}], ['hand', {parent: 'wrist'}], ['wrist', {parent: 'body'}], ['body', {parent: 'room'}]])};
  assert.equal(rootModel([camera, hand, room, body], blueprint, tf), body);
  body.visible = false;
  assert.equal(rootModel([camera, hand, room, body], blueprint, tf), hand);
});
