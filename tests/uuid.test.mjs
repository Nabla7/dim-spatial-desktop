import test from 'node:test';
import assert from 'node:assert/strict';
import {webcrypto} from 'node:crypto';
import {randomUUID} from '../frontend/src/util.js';

test('native UUID generation retains its Crypto receiver', t => {
  const source = {randomUUID() { assert.equal(this, source); return 'native-id'; }};
  t.mock.getter(globalThis, 'crypto', () => source);
  assert.equal(randomUUID(), 'native-id');
});

test('HTTP UUIDs use secure random bytes and have v4 and variant bits', t => {
  t.mock.getter(globalThis, 'crypto', () => ({getRandomValues: webcrypto.getRandomValues.bind(webcrypto)}));
  const ids = Array.from({length: 100}, randomUUID);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
});
