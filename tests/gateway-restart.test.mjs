import test from 'node:test';
import assert from 'node:assert/strict';
import {gateway} from '../frontend/src/data/gateway.js';

test('Restart repeats the active stack instead of the Launcher’s potentially unrelated saved launch', async t => {
  globalThis.location = {href: 'https://desktop.example/apps/spatial/'};
  t.after(() => { delete globalThis.location; });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push({url: String(url), ...options});
    return new Response(JSON.stringify({blueprint: 'active-stack', phase: 'starting'}));
  });
  const result = await gateway.relaunch();
  assert.equal(result.blueprint, 'active-stack');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://desktop.example/gateways/dimos/active/relaunch');
  assert.equal(calls[0].method, 'POST');
  // An empty object means a replacement launch and is rejected without a blueprint/module.
  assert.equal(calls[0].body, undefined);
});
