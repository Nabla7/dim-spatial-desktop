import test from 'node:test';
import assert from 'node:assert/strict';
import {NativeInputProvider} from '../frontend/src/xr/native-provider.js';

test('native detection does not depend on WebXR and startup requires an explicit press', t => {
  const target = new EventTarget(), requests = [];
  target.dimosNativeHost = 2;
  target.webkit = {messageHandlers: {dimosNativeTracking: {postMessage: request => requests.push(request)}}};
  const input = new NativeInputProvider({target}); t.after(() => input.dispose());
  assert.equal(input.available, true); assert.equal(input.active, false);
  assert.deepEqual(requests, [], 'loading must not open tracking or actuate');
  assert.equal(input.requestTracking(), true);
  assert.deepEqual(requests, [{action: 'start'}]);
  assert.equal(input.active, false, 'a successful request is not tracking evidence');
  assert.equal(input.requestTracking(false), true);
  assert.deepEqual(requests[1], {action: 'stop'});
});

test('real native failure status reaches the control UI even without tracking poses', t => {
  const target = new EventTarget(); target.dimosNativeHost = 2;
  const input = new NativeInputProvider({target}); t.after(() => input.dispose());
  const event = new Event('dimos-native-input');
  event.detail = {version: 2, sessionID: 'device', sequence: 1, active: false, status: 'Tracking space could not open.'};
  target.dispatchEvent(event);
  assert.equal(input.reason, 'Tracking space could not open.');
  assert.equal(input.diagnostics.sequence, 1);
  assert.equal(input.active, false);
});

test('older native hosts give an actionable error instead of pretending startup worked', t => {
  const target = new EventTarget(); target.dimosNativeHost = 2;
  const input = new NativeInputProvider({target}); t.after(() => input.dispose());
  assert.equal(input.requestTracking(), false);
  assert.match(input.reason, /Update the native app/);
});

test('head tracking is detected independently of controller connection', t => {
  const target = new EventTarget(); target.dimosNativeHost = 2;
  const input = new NativeInputProvider({target, clock: () => 100}); t.after(() => input.dispose());
  input.accept({version: 2, active: true, sessionID: 'device', sequence: 1,
    coordinateSpace: 'arkit-immersive', poseLocation: 'grip', capturedAtMs: 1000,
    receivedAtMs: 100, bridgeAgeMs: 1,
    head: {position: [0, 1.7, 0], quaternion: [0, 0, 0, 1], ageMs: 0}, controllers: []});
  assert.equal(input.diagnostics.headTracked, true);
  assert.equal(input.diagnostics.controllersConnected, 0);
  assert.match(input.reason, /Headset tracked; 0 of 2/);
  assert.equal(input.active, false, 'head alone cannot enable bimanual teleop');
});
