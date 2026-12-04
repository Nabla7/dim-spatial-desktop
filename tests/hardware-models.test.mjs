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
