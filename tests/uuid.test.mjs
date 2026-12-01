import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {randomUUID} from '../frontend/src/util.js';

const uuidV4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

test('session IDs use the native UUID implementation when available', t => {
  const native = t.mock.fn(() => 'native-session-id');
  t.mock.getter(globalThis, 'crypto', () => ({randomUUID: native}));
  assert.equal(randomUUID(), 'native-session-id');
  assert.equal(native.mock.callCount(), 1);
});

test('LAN HTTP session IDs work with getRandomValues and no randomUUID', t => {
  t.mock.getter(globalThis, 'crypto', () => ({getRandomValues: webcrypto.getRandomValues.bind(webcrypto)}));
  assert.equal(globalThis.crypto.randomUUID, undefined);
  const first = randomUUID(), second = randomUUID();
  assert.match(first, uuidV4);
  assert.match(second, uuidV4);
  assert.notEqual(first, second);
});
