import test from 'node:test';
import assert from 'node:assert/strict';
import {XRControls, controllerSample, handSample, headSample, xrBinding} from '../frontend/src/data/xr-controls.js';
import {Controls} from '../frontend/src/data/controls.js';
import {gateway} from '../frontend/src/data/gateway.js';
import {NativeInputProvider} from '../frontend/src/xr/native-provider.js';

const receiver = {id: 'operator-host:input', streams: [
  {name: 'webxr_pose', key: 'run/custom/poses', direction: 'in', type: 'geometry_msgs.PoseStamped'},
  {name: 'webxr_joy', key: 'run/custom/buttons', direction: 'in', type: 'sensor_msgs.Joy'},
], rpcs: []};
const selector = {id: 'robot-host:control', streams: [], rpcs: [{name: 'select_teleop_source', params: [{name: 'source', choices: ['leader', 'webxr']}]}]};
const pose = {transform: {position: {x: 0.2, y: 1.2, z: -0.5}, orientation: {x: 0, y: 0, z: 0, w: 1}}};
const input = side => ({handedness: side, targetRayMode: 'tracked-pointer', gripSpace: {side}, gamepad: {mapping: 'xr-standard', axes: [0, 0, 0, 0], buttons: Array.from({length: 7}, () => ({value: 0, pressed: false}))}});
const grip = (input, value) => { input.gamepad.buttons[1] = {value, pressed: value > 0.5}; };

function setup(t) {
  const calls = [], sent = [], deadmen = [], entries = new Map();
  t.mock.method(gateway, 'callRpc', async (id, name, kwargs) => { calls.push({id, name, kwargs}); return {ok: true, result: {source: kwargs.source}}; });
  const c = {
    armed: false, bus: {live: true}, lease: {status: 'off'}, emit() {}, setInput() {},
    app: {xr: {presenting: true, session: null}, pointers: {sources: new Map(), cancelGrabs() {}}, toast() {}},
    claim: async () => { c.lease.status = 'held'; },
    entry(target) {
      if (!entries.has(target.publisherKey)) entries.set(target.publisherKey, {publisher: {
        ready: async () => {}, setDeadman: async message => deadmen.push(message),
      }});
      return entries.get(target.publisherKey);
    },
    encode: (type, value) => ({type, value}),
    publish(target, message) { if (!c.armed || !c.bus.live) return false; sent.push({target, ...message}); return true; },
  };
  const xr = new XRControls(c); c.xr = xr; xr.discover([receiver, selector]);
  const left = input('left'), right = input('right');
  const frame = {session: {inputSources: [left, right], visibilityState: 'visible'}, getPose: () => pose};
  c.app.xr.session = frame.session;
  let time = 0;
  return {c, xr, calls, sent, deadmen, entries, frame, left, right,
    tick() { xr.frame(frame, {}, time += 20); },
    joy(side) { return sent.filter(m => m.type === 'sensor_msgs.Joy' && m.value.header.frame_id === side).at(-1)?.value; },
    async start() { c.armed = true; await xr.start(); },
  };
}

test('discovers remapped WebXR inputs without choosing between independent robots', () => {
  assert.equal(xrBinding([receiver, selector]).pose.key, 'run/custom/poses');
  assert.equal(xrBinding([receiver, {...receiver, id: 'another'}, selector]), null);
  assert.equal(xrBinding([receiver, selector, {...selector, id: 'another-controller'}]), null);
});

test('controller instructions come from the discovered backend without selecting or arming it', async t => {
  const s = setup(t);
  t.mock.method(gateway, 'callRpc', async (id, name, args) => {
    assert.equal(id, receiver.id); assert.equal(name, 'get_teleop_help'); assert.deepEqual(args, {});
    return {ok: true, result: 'Click the stick to follow head and wrists.'};
  });
  s.xr.discover([]);
  s.xr.discover([{...receiver, rpcs: [{name: 'get_teleop_help', params: []}]}]);
  await Promise.resolve();
  assert.equal(s.xr.help, 'Click the stick to follow head and wrists.');
  assert.equal(s.c.armed, false); assert.equal(s.xr.enabled, false);
  assert.deepEqual(s.sent, []);
  s.xr.discover([]);
  assert.equal(s.xr.help, null);
});

test('opening and entering VR publish nothing; enabling requires an armed control panel', async t => {
  const s = setup(t); s.tick(); await s.xr.start();
  assert.deepEqual(s.calls, []); assert.deepEqual(s.sent, []);
  await s.start();
  assert.deepEqual(s.calls, [{id: selector.id, name: 'select_teleop_source', kwargs: {source: 'webxr'}}]);
  assert.equal(s.xr.enabled, true);
  assert.equal(s.entries.size, 4); // independent latest channels: neither hand overwrites the other
  assert.deepEqual(s.deadmen.map(m => m.value.header.frame_id), ['left', 'right']);
  assert(s.deadmen.every(m => m.value.axes.every(value => value === 0)));
});

test('publishes raw grip poses and the backend button layout only after a fresh release', async t => {
  const s = setup(t); grip(s.left, 1); await s.start(); s.tick();
  assert.equal(s.joy('left').axes[3], 0);
  grip(s.left, 0); s.tick(); grip(s.left, 1);
  s.left.gamepad.buttons[0] = {value: 0.7, pressed: true};
  s.left.gamepad.axes = [0, 0, 0.25, -0.5]; s.tick();
  assert.deepEqual(s.joy('left').axes, [0.25, -0.5, 0.7, 1]);
  assert.deepEqual(s.joy('left').buttons.slice(0, 2), [1, 1]);
  const position = s.sent.filter(m => m.type === 'geometry_msgs.PoseStamped').at(-2).value.pose;
  assert.deepEqual(position, pose.transform);
  grip(s.left, 0); s.tick(); assert.equal(s.joy('left').axes[3], 0);
});

test('tracking loss releases one hand, keeps the other live, and requires release on reacquisition', async t => {
  const s = setup(t); await s.start(); s.tick(); grip(s.left, 1); grip(s.right, 1); s.tick();
  s.frame.getPose = space => space.side === 'left' ? null : pose; s.tick();
  assert.equal(s.joy('left').axes[3], 0); assert.equal(s.joy('right').axes[3], 1);
  s.frame.getPose = () => pose; s.tick(); assert.equal(s.joy('left').axes[3], 0);
  grip(s.left, 0); s.tick(); grip(s.left, 1); s.tick(); assert.equal(s.joy('left').axes[3], 1);
});

test('pressing grip over a panel cannot start an arm; crossing UI during a held motion does not break it', async t => {
  const s = setup(t); await s.start(); s.tick();
  const pointer = {hit: {type: 'panel'}}; s.c.app.pointers.sources.set(s.left, pointer);
  grip(s.left, 1); s.tick(); assert.equal(s.joy('left').axes[3], 0);
  pointer.hit = null; s.tick(); assert.equal(s.joy('left').axes[3], 0);
  grip(s.left, 0); s.tick(); grip(s.left, 1); s.tick(); assert.equal(s.joy('left').axes[3], 1);
  pointer.hit = {type: 'panel'}; s.tick(); assert.equal(s.joy('left').axes[3], 1);
});

test('stop releases both hands and does not hand control back to a leader implicitly', async t => {
  const s = setup(t); await s.start(); s.tick(); grip(s.left, 1); grip(s.right, 1); s.tick();
  s.xr.stop();
  assert.equal(s.joy('left').axes[3], 0); assert.equal(s.joy('right').axes[3], 0);
  const count = s.sent.length; s.tick(); assert.equal(s.sent.length, count);
  assert.equal(s.calls.length, 1);
  await s.xr.selectSource('leader'); assert.equal(s.calls.at(-1).kwargs.source, 'leader');
});

test('losing visibility, the session, or the lease stops input and never automatically re-enables', async t => {
  for (const reason of ['visibility', 'session', 'lease', 'network']) {
    const s = setup(t); await s.start(); s.tick();
    if (reason === 'visibility') s.frame.session.visibilityState = 'visible-blurred';
    if (reason === 'lease') s.c.lease.status = 'takenOver';
    if (reason === 'network') s.c.bus.live = false;
    if (reason === 'session') s.xr.frame(null, {}, 40); else s.tick();
    assert.equal(s.xr.enabled, false, reason);
    s.c.bus.live = true; s.c.lease.status = 'held'; s.frame.session.visibilityState = 'visible'; s.tick();
    assert.equal(s.xr.enabled, false, reason);
  }
});

test('canceling while the source RPC is pending cannot enable movement afterwards', async t => {
  const s = setup(t); let finish;
  gateway.callRpc.mock.mockImplementation(() => new Promise(resolve => { finish = resolve; }));
  const starting = s.start();
  while (!finish) await new Promise(resolve => setImmediate(resolve));
  s.xr.stop(); s.c.armed = false; finish({ok: true, result: {source: 'webxr'}}); await starting;
  assert.equal(s.xr.enabled, false); assert.equal(s.xr.busy, false);
  const count = s.sent.length; s.tick(); assert.equal(s.sent.length, count);
});

test('a refused source switch leaves headset input off', async t => {
  const s = setup(t);
  gateway.callRpc.mock.mockImplementation(async () => ({ok: false, error: 'Unavailable'}));
  await s.start(); s.tick(); assert.equal(s.xr.enabled, false); assert.equal(s.xr.error, 'Unavailable');
  assert(s.sent.every(m => m.value.axes?.every(value => value === 0)));
});

test('invalid or emulated tracking is rejected rather than inventing a robot pose', () => {
  const left = input('left');
  assert.equal(controllerSample(left, null), null);
  assert.equal(controllerSample(left, {...pose, emulatedPosition: true}), null);
  assert.equal(controllerSample(left, {transform: {...pose.transform, position: {x: NaN, y: 0, z: 0}}}), null);
  assert.equal(controllerSample({...left, hand: {}}, pose), null);
});

test('live poses are dropped while acquiring a lease, with no deferred send after disarming', async () => {
  let resolve;
  const pending = new Promise(done => { resolve = done; }), sent = [];
  const c = {armed: true, bus: {live: true}, lease: {status: 'taking'}, claim: () => pending,
    entry: () => ({publisher: {state: 'open', channel: {readyState: 'open', bufferedAmount: 0}, put: bytes => sent.push(bytes)}})};
  const target = {key: 'poses', live: true};
  assert.equal(Controls.prototype.publish.call(c, target, 'old pose'), false);
  c.armed = false; c.lease.status = 'held'; resolve(); await pending;
  assert.deepEqual(sent, []);
  c.armed = true; c.claim = () => null;
  assert.equal(Controls.prototype.publish.call(c, target, 'fresh pose'), true);
  assert.deepEqual(sent, ['fresh pose']);
});

test('a recovered lease sends fresh input despite the publisher last reporting another owner', () => {
  const sent = [], publisher = {state: 'open', blocked: '"poses" is leased by another client',
    channel: {readyState: 'open', bufferedAmount: 0}, put: bytes => sent.push(bytes)};
  const entry = {publisher};
  const c = {armed: true, bus: {live: true}, lease: {status: 'takenOver'},
    claim: () => null, entry: () => entry};
  const target = {key: 'poses', live: true};
  assert.equal(Controls.prototype.publish.call(c, target, 'lost-lease pose'), false);
  assert.deepEqual(sent, []);
  // The gateway updates publisher.blocked in response to a put, not a lease grant.
  // A new grant permits fresh samples; the gateway still enforces the current owner.
  c.lease.status = 'held';
  assert.equal(Controls.prototype.publish.call(c, target, 'fresh pose'), true);
  assert.deepEqual(sent, ['fresh pose']);
  c.armed = false;
  assert.equal(Controls.prototype.publish.call(c, target, 'disarmed pose'), false);
  assert.deepEqual(sent, ['fresh pose']);
});

// A headset with hands and no controllers. A pinch shows as a transient pointer with a gamepad, as on a Vision Pro.
const tracked = side => ({handedness: side, targetRayMode: 'tracked-pointer', hand: new Map([['wrist', {side}]])});
const pinch = side => ({handedness: side, targetRayMode: 'transient-pointer', gripSpace: {side}, gamepad: {mapping: '', axes: [], buttons: [{value: 1, pressed: true}]}});

test('a headset with hands alone selects the hands source and sends wrist poses with no buttons', async t => {
  const s = setup(t), left = tracked('left'), right = tracked('right');
  // The pinch that presses the button is not a controller, and the backend's listed choices are not asked.
  s.frame.session.inputSources = [left, right, pinch('right')];
  s.frame.getJointPose = (space, reference) => ({transform: {position: {x: space.side === 'left' ? -0.2 : 0.2, y: 1.1, z: -0.4}, orientation: {x: 0, y: 0, z: 0, w: 1}}});
  s.tick();
  assert.equal(s.sent.length, 0);
  await s.start();
  assert.deepEqual(s.calls.map(call => call.kwargs.source), ['hands']);
  assert.equal(s.xr.mode, 'hands');
  s.tick();
  const poses = s.sent.filter(m => m.type === 'geometry_msgs.PoseStamped').map(m => [m.value.header.frame_id, m.value.pose.position.x]);
  // No backend here takes the head: only the wrists go out.
  assert.deepEqual(poses, [['left', -0.2], ['right', 0.2]]);
  for (const side of ['left', 'right']) {
    assert.deepEqual(s.joy(side).axes, [0, 0, 0, 0]);
    assert.ok(s.joy(side).buttons.every(button => button === 0));
    assert.deepEqual([s.xr.hands[side].tracked, s.xr.hands[side].engaged], [true, false]);
  }
  // A hand out of view sends no pose: the backend sees it go stale and stops.
  s.frame.session.inputSources = [right];
  const before = s.sent.filter(m => m.type === 'geometry_msgs.PoseStamped' && m.value.header.frame_id === 'left').length;
  s.tick();
  assert.equal(s.sent.filter(m => m.type === 'geometry_msgs.PoseStamped' && m.value.header.frame_id === 'left').length, before);
  assert.equal(s.xr.hands.left.tracked, false);
});

test('both hands and controllers send the head on its own key; shared consumers do not duplicate it', async t => {
  const taker = {id: 'arm-source', streams: [{name: 'webxr_head', key: 'run/custom/head', direction: 'in', type: 'geometry_msgs.PoseStamped'}], rpcs: []};
  assert.equal(xrBinding([receiver, selector, taker]).head.key, 'run/custom/head');
  // Shared head topic is one stream; two distinct head topics remain ambiguous.
  assert.equal(xrBinding([receiver, selector, taker, {...taker, id: 'another'}]).head.key, 'run/custom/head');
  assert.equal(xrBinding([receiver, selector, taker, {...taker, id: 'another', streams: [{...taker.streams[0], key: 'other/head'}]}]).head, null);
  let captureClock = 1000;
  t.mock.method(Date, 'now', () => ++captureClock);
  const head = {transform: {position: {x: 0.05, y: 1.5, z: 0.1}, orientation: {x: 0, y: 0, z: 0, w: 1}}};
  for (const [inputs, expected] of [[[tracked('left'), tracked('right')], [['head', 1.5]]], [null, [['head', 1.5]]]]) {
    const s = setup(t);
    s.xr.discover([receiver, selector, taker]);
    if (inputs) s.frame.session.inputSources = inputs;
    s.frame.getJointPose = () => pose;
    s.frame.getViewerPose = () => head;
    await s.start();
    s.tick();
    const sent = s.sent.filter(m => m.target.key === 'run/custom/head').map(m => [m.value.header.frame_id, m.value.pose.position.y]);
    assert.deepEqual(sent, expected);
    // Even if the clock advances while serializing, one XR frame has one time.
    const poses = s.sent.filter(m => m.type === 'geometry_msgs.PoseStamped');
    assert.equal(poses.length, 3);
    assert.equal(new Set(poses.map(m => JSON.stringify(m.value.header.stamp))).size, 1);
  }
  // A head the headset only guesses at is not sent.
  assert.equal(headSample({...head, emulatedPosition: true}), null);
  assert.equal(headSample(null), null);
});

test('a backend that takes the gamepad gets it with the hands, as it is, less what a hand uses on a panel', async t => {
  const taker = {id: 'arm-source', streams: [{name: 'webxr_gamepad', key: 'run/custom/pad', direction: 'in', type: 'sensor_msgs.Joy'}], rpcs: []};
  assert.equal(xrBinding([receiver, selector, taker]).pad.key, 'run/custom/pad');
  assert.equal(xrBinding([receiver, selector, taker, {...taker, id: 'another'}]).pad, null);
  assert.equal(xrBinding([receiver, selector]).pad, null);
  const down = new Set();
  const pad = {id: 'Joy-Con (L/R)', mapping: 'standard', connected: true, axes: [0.5, -1, 0.25, 0],
    get buttons() { return Array.from({length: 18}, (_, i) => ({pressed: down.has(i), value: down.has(i) ? 1 : 0})); }};
  const s = setup(t);
  s.xr.discover([receiver, selector, taker]);
  s.xr.gamepads = () => [null, pad];
  s.frame.session.inputSources = [tracked('left'), tracked('right')];
  s.frame.getJointPose = () => pose;
  const sent = () => s.sent.filter(m => m.target.key === 'run/custom/pad').map(m => m.value);
  s.tick();
  assert.equal(sent().length, 0);
  await s.start();
  // If the page is gone the gateway puts the pad at rest.
  assert.deepEqual(s.deadmen.filter(m => m.value.header.frame_id === 'standard').map(m => [m.value.axes, m.value.buttons.some(Boolean)]), [[[0, 0, 0, 0], false]]);
  down.add(3); down.add(6); down.add(7);
  s.tick();
  let last = sent().at(-1);
  assert.equal(last.header.frame_id, 'standard');
  assert.deepEqual(last.axes, [0.5, -1, 0.25, 0]);
  assert.deepEqual(last.buttons.flatMap((value, i) => value ? [i] : []), [3, 6, 7]);
  // The right hand points at a panel: its trigger and stick are the page's. The rest still goes.
  s.c.app.pointers.sources.set('right-hand', {handedness: 'right', kind: 'hand', hit: {type: 'panel'}});
  s.tick();
  last = sent().at(-1);
  assert.deepEqual(last.axes, [0.5, -1, 0, 0]);
  assert.deepEqual(last.buttons.flatMap((value, i) => value ? [i] : []), [3, 6]);
  // No pad in the browser: nothing is sent, and the backend falls back to what it reads itself.
  const before = sent().length;
  s.xr.gamepads = () => [];
  s.tick();
  assert.equal(sent().length, before);
  // Stopping headset input puts the pad at rest at once.
  s.xr.stop();
  last = sent().at(-1);
  assert.ok(sent().length === before + 1 && last.axes.every(value => value === 0) && !last.buttons.some(Boolean));
});

test('with tracked controllers the gamepad stream is not used', async t => {
  const taker = {id: 'arm-source', streams: [{name: 'webxr_gamepad', key: 'run/custom/pad', direction: 'in', type: 'sensor_msgs.Joy'}], rpcs: []};
  const s = setup(t);
  s.xr.discover([receiver, selector, taker]);
  s.xr.gamepads = () => [{id: 'pad', mapping: 'standard', connected: true, axes: [1, 1, 1, 1], buttons: Array.from({length: 18}, () => ({pressed: true, value: 1}))}];
  await s.start();
  s.tick();
  assert.equal(s.xr.mode, 'webxr');
  assert.equal(s.sent.filter(m => m.target.key === 'run/custom/pad').length, 0);
  assert.equal(s.deadmen.length, 2);
});

test('controllers in the hands select the controller source', async t => {
  const s = setup(t);
  await s.start();
  assert.deepEqual(s.calls.map(call => call.kwargs.source), ['webxr']);
  assert.equal(s.xr.mode, 'webxr');
});

test('a backend that refuses hands leaves headset input off and says why', async t => {
  const s = setup(t);
  s.frame.session.inputSources = [tracked('left'), tracked('right')];
  t.mock.method(gateway, 'callRpc', async () => ({ok: false, error: "teleop source must be 'leader' or 'webxr'"}));
  await s.start();
  assert.equal(s.xr.enabled, false);
  assert.match(s.xr.error, /does not take a headset's hands/);
});

test('a hand sample needs a hand and a real pose, and a pinch is not a controller', () => {
  assert.equal(handSample(input('left'), pose), null);
  assert.equal(handSample(tracked('left'), {...pose, emulatedPosition: true}), null);
  assert.equal(handSample(tracked('left'), null), null);
  assert.equal(handSample(tracked('left'), pose).pose.pose.position.y, 1.2);
  assert.equal(controllerSample(pinch('left'), pose), null);
});

test('backend hand engagement gives both JoyCons exclusive robot input until disabled', async t => {
  const s = setup(t), callbacks = [], closed = [];
  const hands = {id: 'hand-deadman-provider', rpcs: [], streams: [{name: 'hand_buttons', key: 'remapped/arm-deadmen', direction: 'out', type: 'std_msgs.UInt32'}]};
  const padInput = {id: 'pad-input', streams: [{name: 'webxr_gamepad', key: 'remapped/pad', direction: 'in', type: 'sensor_msgs.Joy'}], rpcs: []};
  s.c.bus.subscribeDecoded = (key, options, callback) => { callbacks.push({key, callback}); return {close() { closed.push(key); }}; };
  s.xr.discover([receiver, selector, hands, padInput]);
  assert.equal(xrBinding([receiver, selector, hands, {...hands, id: 'unrelated', streams: [{...hands.streams[0], key: 'other/deadmen'}]}]).engagement, null);
  s.frame.session.inputSources = [tracked('left'), tracked('right')]; s.frame.getJointPose = () => pose;
  const down = new Set(), pad = {id: 'Joy-Con (L/R)', mapping: 'standard', connected: true, axes: [.25, -.5, .75, -1],
    get buttons() { return Array.from({length: 18}, (_, i) => ({pressed: down.has(i), value: down.has(i) ? 1 : 0})); }};
  s.xr.gamepads = () => [pad];
  await s.start(); s.tick();
  assert.equal(s.xr.sceneInputLocked, false); // selecting hands is not engaging them
  assert.equal(callbacks[0].key, 'remapped/arm-deadmen');
  for (const side of ['left', 'right']) s.c.app.pointers.sources.set(side, {handedness: side, kind: 'hand', hit: {type: 'panel'}});
  callbacks[0].callback({data: (1 << 1) | (1 << 9)});
  assert.equal(s.xr.sceneInputLocked, true);
  down.add(6); down.add(7); s.tick();
  let message = s.sent.filter(m => m.target.key === 'remapped/pad').at(-1).value;
  assert.deepEqual(message.axes, pad.axes);
  assert.equal(message.buttons[6], 1); assert.equal(message.buttons[7], 1);
  // Calibration cannot accidentally take the scene away from its capture buttons.
  s.xr.calibrating = true; assert.equal(s.xr.sceneInputLocked, false); s.xr.calibrating = false;
  callbacks[0].callback({data: 0}); assert.equal(s.xr.sceneInputLocked, false);
  s.tick(); message = s.sent.filter(m => m.target.key === 'remapped/pad').at(-1).value;
  assert.deepEqual(message.axes, [0, 0, 0, 0]); assert.equal(message.buttons[7], 0);
  s.xr.stop(); callbacks[0].callback({data: 514});
  assert.equal(s.xr.sceneInputLocked, false); assert.equal(s.xr.handEngagement, false);
  assert.deepEqual(closed, ['remapped/arm-deadmen']);
});

test('engaging either tracked controller reserves both hands and their sticks from UI', async t => {
  const s = setup(t); await s.start(); s.tick();
  grip(s.left, 1); s.tick(); assert.equal(s.xr.sceneInputLocked, true);
  s.c.app.pointers.sources.set(s.left, {hit: {type: 'panel'}, down: true, press: {type: 'panel'}});
  s.c.app.pointers.sources.set(s.right, {hit: {type: 'panel'}});
  s.left.gamepad.axes = [0, 0, .5, -.5]; s.left.gamepad.buttons[0] = {value: 1, pressed: true};
  grip(s.right, 1); s.tick();
  assert.deepEqual(s.joy('left').axes, [.5, -.5, 1, 1]); assert.equal(s.joy('right').axes[3], 1);
  grip(s.left, 0); s.tick(); assert.equal(s.xr.sceneInputLocked, true);
  grip(s.right, 0); s.tick(); assert.equal(s.xr.sceneInputLocked, false);
});


for (const stage of ['lease', 'publisher', 'source']) {
  test(`a stalled ${stage} times out without enabling after its late reply`, async t => {
    const s = setup(t); let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const label = {lease: 'claiming robot controls', publisher: 'opening hand pose channels', source: 'selecting headset input'}[stage];
    if (stage === 'lease') t.mock.method(s.c, 'claim', () => pending);
    if (stage === 'publisher') t.mock.method(s.c, 'entry', () => ({publisher: {ready: () => pending}}));
    if (stage === 'source') gateway.callRpc.mock.mockImplementation(() => pending);
    t.mock.timers.enable({apis: ['setTimeout']});

    const starting = s.start();
    for (let i = 0; i < 20 && s.xr.startupStage !== label; i++) await Promise.resolve();
    assert.equal(s.xr.startupStage, label);
    t.mock.timers.tick(15000); await starting;

    assert.equal(s.xr.busy, false); assert.equal(s.xr.enabled, false);
    assert.match(s.xr.error, new RegExp(`Timed out while ${label}`));
    assert.equal(s.xr.startupStage, null);
    finish({ok: true, result: {source: 'webxr'}}); await Promise.resolve(); s.tick();
    assert.equal(s.xr.enabled, false);
    assert(s.sent.every(m => m.type !== 'geometry_msgs.PoseStamped'));
  });
}

test('cancel immediately settles startup even if its channel never answers', async t => {
  const s = setup(t);
  t.mock.method(s.c, 'claim', () => new Promise(() => {}));
  const starting = s.start(); s.xr.stop(); await starting;
  assert.equal(s.xr.enabled, false); assert.equal(s.xr.busy, false);
  assert.equal(s.xr.error, null);
});

test('tracked frames carry increasing identities and latency-sensitive channel options', async t => {
  const s = setup(t); await s.start(); s.tick();
  const first = s.sent.filter(m => m.type === 'geometry_msgs.PoseStamped').at(-1);
  assert.equal(first.target.options.latencyLimit, 100);
  assert.equal(first.target.options.priority, 2);
  assert.equal(first.value.header.seq, 1);
  s.tick();
  assert.equal(s.sent.filter(m => m.type === 'geometry_msgs.PoseStamped').at(-1).value.header.seq, 2);
  s.frame.session.visibilityState = 'hidden'; s.tick();
  assert.equal(s.xr.lastStop.reason, 'visibility');
});

test('optional body tracking shares the controller session and clears on tracking loss', async t => {
  const s = setup(t);
  const body = {name: 'webxr_body', key: 'run/body', type: 'std_msgs.String', direction: 'in'};
  s.xr.discover([{...receiver, streams: [...receiver.streams, body]}, selector]);
  await s.start(); s.tick();
  assert.equal(s.xr.enabled, true);
  assert.equal(s.sent.filter(m => m.type === 'std_msgs.String').length, 0);
  s.frame.body = new Map([['hips', {}]]);
  s.tick();
  const snapshot = () => JSON.parse(s.sent.filter(m => m.type === 'std_msgs.String').at(-1).value.data);
  assert.deepEqual(snapshot().joints.hips, {position: [0.2, 1.2, -0.5], orientation: [0, 0, 0, 1]});
  assert.equal(s.xr.bodyTracking.jointCount, 1);
  s.frame.body = null; s.tick();
  assert.equal(snapshot().joints, null);
  assert.equal(s.xr.bodyTracking.jointCount, 0);
  assert.equal(s.xr.enabled, true);
  assert(s.joy('left'));
  s.xr.stop();
  assert.equal(snapshot().joints, null);
  assert.equal(s.xr.enabled, false);
  assert.equal(s.xr.bodyTracking.lastSampleAt, null);
});

function nativeSetup(t) {
  const s = setup(t), target = new EventTarget(); let now = 1000;
  s.c.app.xr.presenting = false; s.c.app.xr.session = null;
  const provider = new NativeInputProvider({target, clock: () => now});
  t.after(() => provider.dispose()); s.c.app.nativeInput = provider;
  let sequence = 0;
  const snapshot = () => ({version: 2, active: true, sessionID: 'native-session', sequence: ++sequence,
    coordinateSpace: 'arkit-immersive', poseLocation: 'grip', capturedAtMs: 1700000000000 + now,
    receivedAtMs: now, bridgeAgeMs: 1, head: {position: [0, 1.7, 0], quaternion: [0, 0, 0, 1], ageMs: 0},
    controllers: ['left', 'right'].map((side, i) => ({id: side, side, controlsReady: true,
      position: [i ? 0.3 : -0.3, 1.3, -0.4], quaternion: [0, 0, 0, 1], ageMs: 4,
      axes: [0, 0, 0, 0], buttons: [0, 0, 0, 0, 0, 0, 0]}))});
  const receive = sample => { const event = new Event('dimos-native-input'); event.detail = sample; target.dispatchEvent(event); };
  s.xr.discover([{...receiver, streams: [...receiver.streams,
    {name: 'webxr_head', key: 'run/head', direction: 'in', type: 'geometry_msgs.PoseStamped'}]}, selector]);
  return {...s, provider, snapshot, receive,
    advance(ms = 20) { now += ms; }, tick() { s.xr.frame(provider.frame(), provider.reference, now); }};
}

test('native bridge enables the same leased controller protocol without an immersive WebXR session', async t => {
  const s = nativeSetup(t), sample = s.snapshot(); s.receive(sample);
  s.tick(); await s.xr.start(); assert.deepEqual(s.sent, []); assert.deepEqual(s.calls, []);
  await s.start(); s.tick();
  assert.equal(s.c.app.xr.presenting, false); assert.equal(s.xr.enabled, true); assert.equal(s.xr.mode, 'webxr');
  assert.deepEqual(s.calls, [{id: selector.id, name: 'select_teleop_source', kwargs: {source: 'webxr'}}]);
  assert.equal(s.deadmen.length, 2);
  const poses = s.sent.filter(m => m.type === 'geometry_msgs.PoseStamped');
  assert.deepEqual(poses.map(m => m.value.header.frame_id), ['head', 'left', 'right']);
  assert.equal(new Set(poses.map(m => JSON.stringify(m.value.header.stamp))).size, 1);
  assert.deepEqual(poses[1].value.pose.position, {x: -0.3, y: 1.3, z: -0.4});
  const count = s.sent.length; s.advance(); s.tick(); assert.equal(s.sent.length, count, 'a cached native frame must not refresh tracking');
});

test('native L3, R3, face buttons, grippers and sticks reach existing backend bindings after release', async t => {
  const s = nativeSetup(t); s.receive(s.snapshot()); await s.start(); s.tick();
  const source = s.provider.session.inputSources[0];
  s.advance(); const sample = s.snapshot();
  sample.controllers[0].buttons = [0.8, 1, 0, 1, 1, 1, 0];
  sample.controllers[1].buttons = [0.6, 1, 0, 1, 1, 1, 0];
  sample.controllers[0].axes = [0, 0, 0.25, -0.5];
  s.receive(sample); s.tick();
  assert.equal(s.provider.session.inputSources[0], source, 'input identity survives successive snapshots');
  assert.deepEqual(s.joy('left').axes, [0.25, -0.5, 0.8, 1]);
  assert.deepEqual(s.joy('left').buttons, [1, 1, 0, 1, 1, 1, 0]);
  assert.deepEqual(s.joy('right').buttons, [1, 1, 0, 1, 1, 1, 0]);
});

for (const native of [false, true]) test(`${native ? 'native' : 'WebXR'} stick-click mode selection survives hovering over panels`, async t => {
  const s = native ? nativeSetup(t) : setup(t);
  if (native) s.receive(s.snapshot());
  await s.start(); s.tick();
  const sources = native ? s.provider.session.inputSources : [s.left, s.right];
  for (const source of sources) s.c.app.pointers.sources.set(source, {hit: {type: 'panel'}});
  if (native) {
    s.advance(); const sample = s.snapshot();
    for (const controller of sample.controllers) { controller.buttons[3] = 1; controller.axes = [0, 0, 0.3, -0.5]; }
    s.receive(sample);
  } else {
    for (const source of sources) { source.gamepad.buttons[3] = {value: 1, pressed: true}; source.gamepad.axes = [0, 0, 0.3, -0.5]; }
  }
  s.tick();
  for (const side of ['left', 'right']) {
    assert.deepEqual(s.joy(side).axes.slice(0, 2), [0, 0], 'hovered panels retain scroll axes');
    assert.equal(s.joy(side).buttons[3], 1, 'panels do not consume L3/R3 mode switches');
  }
});

test('native immersive rendering cannot select WebXR input when a grip is stale', async t => {
  const s = nativeSetup(t), sample = s.snapshot(); sample.controllers[0].ageMs = 200;
  s.receive(sample);
  // RealityKit is presenting a native scene; Three has no WebXR frame source.
  s.c.app.xr.presenting = true; s.c.app.xr.native = true; s.c.app.xr.session = s.provider.session;
  await s.start();
  assert.equal(s.xr.enabled, false); assert.deepEqual(s.calls, []); assert.deepEqual(s.sent, []);
  s.advance(); s.receive(s.snapshot()); await s.start(); s.tick();
  assert.equal(s.xr.inputKind, 'native'); assert.equal(s.xr.enabled, true);
});

for (const loss of ['layout', 'delivery', 'stop', 'session']) test(`native ${loss} loss stops both controllers and never automatically resumes`, async t => {
  const s = nativeSetup(t); s.receive(s.snapshot()); await s.start(); s.tick();
  s.advance(); const sample = s.snapshot();
  if (loss === 'head') sample.head = null;
  if (loss === 'left') sample.controllers[0].position = [];
  if (loss === 'layout') sample.controllers[0].controlsReady = false;
  if (loss === 'stale') sample.controllers[1].ageMs = 200;
  if (loss === 'delivery') sample.bridgeAgeMs = 200;
  if (loss === 'stop') sample.active = false;
  if (loss === 'session') sample.sessionID = 'new-session';
  s.receive(sample); s.tick(); assert.equal(s.xr.enabled, false);
  for (const side of ['left', 'right']) assert.deepEqual(s.joy(side).axes, [0, 0, 0, 0]);
  s.advance(); s.receive(s.snapshot()); s.tick(); assert.equal(s.xr.enabled, false);
});

for (const loss of ['head', 'left', 'stale']) test(`native ${loss} pose loss holds affected input without silently disabling teleop`, async t => {
  const s = nativeSetup(t); s.receive(s.snapshot()); await s.start(); s.tick();
  s.advance(); const sample = s.snapshot();
  if (loss === 'head') sample.head = null;
  if (loss === 'left') sample.controllers[0].position = [];
  if (loss === 'stale') sample.controllers[0].ageMs = 200;
  const sent = s.sent.length;
  s.receive(sample); s.tick(); assert.equal(s.xr.enabled, true);
  assert.equal(s.provider.active, false, 'new enable requires complete fresh tracking');
  const added = s.sent.slice(sent);
  assert.equal(added.filter(m => m.type === 'geometry_msgs.PoseStamped' && m.value.header.frame_id === (loss === 'head' ? 'head' : 'left')).length, 0);
  if (loss !== 'head') assert.deepEqual(s.joy('left').axes, [0, 0, 0, 0]);
  s.advance(); const recovered = s.snapshot(); recovered.controllers[0].buttons[1] = 1;
  s.receive(recovered); s.tick(); assert.equal(s.xr.enabled, true);
  if (loss !== 'head') assert.equal(s.joy('left').axes[3], 0, 'grip must be released after loss before resuming intent');
  s.advance(); s.receive(s.snapshot()); s.tick();
  s.advance(); const pressed = s.snapshot(); pressed.controllers[0].buttons[3] = 1;
  s.receive(pressed); s.tick(); assert.equal(s.joy('left').buttons[3], 1, 'L3 works after recovery without another Enable press');
});

test('native bridge freeze, replay and delayed frames cannot keep tracking alive', async t => {
  const s = nativeSetup(t), sample = s.snapshot(); s.receive(sample); await s.start(); s.tick();
  s.advance(100); s.receive({...sample, receivedAtMs: 1100}); s.tick();
  s.advance(60); s.tick(); assert.equal(s.xr.enabled, false);
  s.receive({...s.snapshot(), receivedAtMs: 1000}); await s.xr.start(); assert.equal(s.xr.enabled, false);
});

test('native tracking recovery redraws the disabled Enable control', t => {
  const s = nativeSetup(t); let changes = 0;
  s.provider.addEventListener('change', () => changes++);
  s.receive(s.snapshot()); assert.equal(changes, 1);
  s.advance(); const lost = s.snapshot(); lost.controllers[0].position = [];
  s.receive(lost); assert.equal(changes, 2); assert.equal(s.provider.active, false);
  s.advance(); s.receive(s.snapshot());
  assert.equal(s.provider.active, true);
  assert.equal(changes, 3, 'readiness recovery must redraw canvas controls, not just change the getter');
});

test('native input starts with a release gate and rejects the old accessory-origin diagnostic format', async t => {
  const s = nativeSetup(t); const old = s.snapshot(); old.version = 1;
  s.receive(old); await s.start(); assert.equal(s.xr.enabled, false);
  const sample = s.snapshot(); sample.controllers[0].buttons[1] = 1;
  s.receive(sample); await s.start(); s.tick(); assert.equal(s.joy('left').axes[3], 0);
  s.advance(); s.receive(s.snapshot()); s.tick();
  s.advance(); const held = s.snapshot(); held.controllers[0].buttons[1] = 1;
  s.receive(held); s.tick(); assert.equal(s.joy('left').axes[3], 1);
});
