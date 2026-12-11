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

function tracked(sequence, now, fields = {}) {
  return {version: 2, active: true, sessionID: 'device', sequence,
    coordinateSpace: 'arkit-immersive', poseLocation: 'grip', capturedAtMs: 1700000000000 + now,
    receivedAtMs: now, bridgeAgeMs: 2, head: {position: [0, 1.7, 0], quaternion: [0, 0, 0, 1], ageMs: 0},
    controllers: ['left', 'right'].map(side => ({id: side, side, controlsReady: true,
      position: [0, 1, 0], quaternion: [0, 0, 0, 1], ageMs: 4, trackingState: 'tracked',
      axes: [0, 0, 0, 0], buttons: [0, 0, 0, 0, 0, 0, 0]})), ...fields};
}

test('delivery diagnostics distinguish sequence gaps, replay and expired acquisition without refreshing input', t => {
  const target = new EventTarget(); let now = 1000;
  const input = new NativeInputProvider({target, clock: () => now}); t.after(() => input.dispose());
  assert(input.accept(tracked(1, now)));
  now += 50; assert(input.accept(tracked(4, now)));
  now += 50; assert.equal(input.accept(tracked(4, now, {head: null, controllers: []})), false);
  assert.equal(input.diagnostics.headTracked, true, 'replayed diagnostics do not overwrite the accepted frame');
  assert.equal(input.diagnostics.controllersConnected, 2);
  assert.equal(input.diagnostics.delivery.replayed, 1);
  assert.equal(input.diagnostics.delivery.sequenceGaps, 2);
  assert.equal(input.diagnostics.delivery.lastAcceptedAgeMs, 50);
  now += 300;
  // capturedAtMs is from acquisition start: 200 ms of native work must be
  // included by the bridge in its delivery age, even with no WebKit delay.
  assert.equal(input.accept(tracked(5, now, {bridgeAgeMs: 200})), false);
  assert.equal(input.frame(), null);
  assert.equal(input.diagnostics.delivery.rejected, 1);
  assert.equal(input.diagnostics.delivery.maxBridgeAgeMs, 200);
  assert.match(input.diagnostics.delivery.lastRejection.reason, /delivery expired/);
  assert.equal(input.diagnostics.delivery.lastAcceptedAgeMs, 350);
  now += 20; assert(input.accept(tracked(6, now)));
  assert.equal(input.diagnostics.delivery.maxAcceptedGapMs, 370);
  assert.equal(input.diagnostics.delivery.rejected, 1, 'recovery retains failure evidence');
  now += 20; assert(input.accept(tracked(0, now, {sessionID: 'new-session'})));
  assert.equal(input.diagnostics.delivery.sequenceGaps, 0);
  assert.equal(input.diagnostics.delivery.lastRejection, null);
});

test('historical stage timing is bounded metadata and does not change freshness', t => {
  const input = new NativeInputProvider({target: new EventTarget(), clock: () => 1000}); t.after(() => input.dispose());
  assert(input.accept(tracked(1, 1000, {
    acquisitionTiming: {count: 10, maxGapMs: 230, durationMs: 1, unrelated: 'discard'},
    hostTiming: {skippedInFlight: 4, bridge: {maxDurationMs: 300, gapMs: NaN}, sceneApply: {durationMs: 50}},
  })));
  assert.equal(input.active, true, 'a historical maximum is not a current expiry');
  assert.deepEqual(input.diagnostics.acquisitionTiming, {count: 10, maxGapMs: 230, durationMs: 1});
  assert.deepEqual(input.diagnostics.hostTiming.bridge, {maxDurationMs: 300});
  assert.equal(input.diagnostics.hostTiming.skippedInFlight, 4);
});
