// The WebXR input contract: raw grip-space poses and xr-standard buttons. The backend owns
// coordinate conversion, clutch references, IK, speed limits and recording. No scene transform
// belongs here: moving or scaling the hologram must never change the operator's arm targets.
// A headset that tracks hands and has no controllers sends each wrist's pose and no buttons, as the
// source 'hands': the backend takes the enable, the jaws and the drive from what the operator holds.
// A backend that takes 'webxr_head' also gets the head's pose then, to know where the hands are
// from the operator's eyes. One that takes 'webxr_gamepad' gets a gamepad the browser has (what the
// operator holds, paired to the headset) as it is, in the W3C standard layout.
import {gateway} from './gateway.js';
import {PadTeleop} from '../input/gamepads.js';
import {ArmCalibrationUI} from './arm-calibration.js';

const SIDES = ['left', 'right'], PERIOD = 1000 / 60;
const header = (side, now) => ({seq: 0, stamp: {sec: Math.floor(now / 1000), nsec: (now % 1000) * 1e6}, frame_id: side});
export const neutralJoy = (side, now = Date.now()) => ({header: header(side, now), axes_length: 4, axes: [0, 0, 0, 0], buttons_length: 7, buttons: Array(7).fill(0)});
// A gamepad as a Joy message: the frame id names its layout. With no sample: that layout at rest.
export const padMessage = (sample, now = Date.now()) => {
  const {layout, axes, buttons} = sample ?? {layout: 'standard', axes: [0, 0, 0, 0], buttons: Array(18).fill(0)};
  return {header: header(layout, now), axes_length: axes.length, axes, buttons_length: buttons.length, buttons};
};

// Match the input protocol, not a robot/class or a deployment's topic names. Remapped keys stay intact.
export function xrBinding(modules) {
  const inputs = modules.map(module => ({module,
    pose: module.streams.find(s => s.name === 'webxr_pose' && s.direction === 'in' && s.type === 'geometry_msgs.PoseStamped' && s.key),
    joy: module.streams.find(s => s.name === 'webxr_joy' && s.direction === 'in' && s.type === 'sensor_msgs.Joy' && s.key),
  })).filter(input => input.pose && input.joy);
  const selectors = modules.filter(module => module.rpcs.some(rpc => rpc.name === 'select_teleop_source' &&
    rpc.params.some(param => param.name === 'source' && param.choices?.includes('webxr'))));
  if (inputs.length !== 1 || selectors.length > 1) return null;
  // A stream beside the hands' own: taken when one module asks for it, never chosen between two.
  const one = (name, type, direction = 'in') => {
    let found = modules.flatMap(module => module.streams).filter(s => s.name === name && s.direction === direction && s.type === type && s.key);
    if (name === 'webxr_head') found = [...new Map(found.map(s => [s.key, s])).values()];
    return found.length === 1 ? found[0] : null;
  };
  const engagement = one('hand_buttons', 'std_msgs.UInt32', 'out');
  return {...inputs[0], engagement: engagement ?? null, selector: selectors[0] ?? null, head: one('webxr_head', 'geometry_msgs.PoseStamped'), pad: one('webxr_gamepad', 'sensor_msgs.Joy'), body: one('webxr_body', 'std_msgs.String')};
}

// Optional named body joints use the same snapshot contract as the WebXR backend.
// Capability comes from the frame, never a headset brand or user-agent string.
export function bodySample(frame, reference, now, frameId) {
  const joints = frame.body ? {} : null;
  if (frame.body) for (const [name, space] of frame.body) {
    const pose = poseMessage(name, frame.getPose(space, reference), now);
    if (!pose) continue;
    const {position: p, orientation: q} = pose.pose;
    joints[name] = {position: [p.x, p.y, p.z], orientation: [q.x, q.y, q.z, q.w]};
  }
  return {data: JSON.stringify({type: 'body_tracking_snapshot', capture_time_s: now / 1000, frame_id: frameId, joints})};
}

// A controller the headset tracks in a hand. A pinch (a transient pointer) and a tracked hand are not one.
const isController = input => input.targetRayMode === 'tracked-pointer' && !input.hand && !!input.gamepad && SIDES.includes(input.handedness);

function poseMessage(side, pose, now) {
  if (!pose || pose.emulatedPosition) return null;
  const {position: p, orientation: q} = pose.transform, values = [p.x, p.y, p.z, q.x, q.y, q.z, q.w];
  if (!values.every(Number.isFinite) || Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1) > 0.01) return null;
  return {header: header(side, now), pose: {position: {x: p.x, y: p.y, z: p.z}, orientation: {x: q.x, y: q.y, z: q.z, w: q.w}}};
}

// A tracked hand: its wrist pose, and buttons that say nothing.
export function handSample(input, pose, now = Date.now()) {
  const message = input.hand && SIDES.includes(input.handedness) ? poseMessage(input.handedness, pose, now) : null;
  return message && {pose: message, joy: neutralJoy(input.handedness, now)};
}

// The operator's head, as the headset's viewer pose.
export const headSample = (pose, now = Date.now()) => poseMessage('head', pose, now);

export function controllerSample(input, pose, now = Date.now()) {
  const message = isController(input) ? poseMessage(input.handedness, pose, now) : null;
  if (!message) return null;
  const pad = input.gamepad, offset = pad.mapping === 'xr-standard' ? 2 : 0;
  const axes = [pad.axes[offset] ?? 0, pad.axes[offset + 1] ?? 0, pad.buttons[0]?.value ?? 0, pad.buttons[1]?.value ?? 0];
  if (!axes.every(Number.isFinite)) return null;
  const buttons = Array.from({length: 7}, (_, i) => pad.buttons[i]?.pressed ? 1 : 0);
  return {pose: message, joy: {header: header(input.handedness, now), axes_length: 4, axes, buttons_length: buttons.length, buttons}};
}

export class XRControls {
  constructor(controls) {
    this.controls = controls; this.binding = null; this.enabled = false; this.busy = false;
    this.generation = 0; this.targets = {}; this.hands = {}; this.error = null; this.lastSent = -Infinity;
    // 'webxr': tracked controllers. 'hands': the headset's hands. Chosen at start by what the headset has.
    this.mode = 'webxr'; this.padTeleop = new PadTeleop();
    this.calibration = new ArmCalibrationUI(this); this.calibrating = false; this.reference = null;
    this.handEngagement = false; this.engagementSubscription = null;
    this.startupStage = null; this.cancelStart = null;
    this.trace = {frames: 0, samples: 0, maxFrameGapMs: 0, lastSampleAt: null, sequence: 0}; this.lastStop = null;
    this.bodyTracking = {jointCount: 0, lastSampleAt: null};
    this.help = null;
    this.resetHands();
  }

  resetHands() { for (const side of SIDES) this.hands[side] = {released: false, tracked: false, engaged: false, input: null, reason: 'awaiting_frame', published: false}; }
  get ownsInputs() { return this.enabled || this.busy; }
  // The hands protocol reports its actual deadman; merely selecting hands must leave calibration/UI usable.
  get sceneInputLocked() {
    return this.enabled && !this.calibrating && (this.mode === 'hands'
      ? this.handEngagement : SIDES.some(side => this.hands[side].engaged));
  }
  get available() { return !!this.binding; }
  get inputActive() {
    const native = this.controls.app.nativeInput;
    // A native rendered scene does not create a browser WebXR frame source.
    // Missing native tracking must never fall back to that nonexistent source.
    return native?.available ? native.active : !!this.controls.app.xr.presenting;
  }
  get inputSession() { return this.controls.app.nativeInput?.available ? this.controls.app.nativeInput.session : this.controls.app.xr.session; }

  discover(modules) {
    const binding = xrBinding(modules);
    const identity = b => b ? [b.module.id, b.pose.key, b.joy.key, b.selector?.id, b.head?.key, b.pad?.key, b.body?.key, b.engagement?.key].join('|') : '';
    const changed = identity(binding) !== identity(this.binding);
    if (changed) { this.stop(); this.help = null; }
    this.binding = binding;
    this.calibration.discover(binding?.module);
    if (changed && binding?.module.rpcs.some(rpc => rpc.name === 'get_teleop_help')) {
      gateway.callRpc(binding.module.id, 'get_teleop_help', {}).then(answer => {
        if (this.binding === binding && answer.ok && typeof answer.result === 'string') {
          this.help = answer.result; this.controls.emit();
        }
      }).catch(() => {});
    }
  }

  // Called only by the HEADSET ARMS button. Never select a source or acquire command rights on load.
  async start({calibrating = false} = {}) {
    const c = this.controls, binding = this.binding;
    if (!c.armed || !this.inputActive || !binding || this.ownsInputs) return;
    const inputSession = this.inputSession;
    this.inputKind = c.app.nativeInput?.available ? 'native' : 'webxr';
    this.activeInputSession = inputSession; this.lastNativeSequence = null;
    // What the backend offers is asked of the backend, by selecting: a list of its choices can be out of date.
    const generation = ++this.generation, mode = [...(inputSession?.inputSources ?? [])].some(isController) ? 'webxr' : 'hands';
    this.busy = true; this.error = null; this.resetHands(); for (const source of ['pad', 'keys', 'sticks']) c.setInput(source, 0, 0, 0); c.emit();
    const current = () => generation === this.generation && c.armed && this.inputActive && this.inputSession === inputSession && c.bus.live;
    let rejectStart;
    const canceled = new Promise((_, reject) => { rejectStart = reject; });
    canceled.catch(() => {}); // stop may run before the first asynchronous step.
    const cancelStart = () => rejectStart(new Error('Headset startup canceled.'));
    this.cancelStart = cancelStart;
    const timer = setTimeout(() => rejectStart(new Error(`Timed out while ${this.startupStage}. Press Enable to retry.`)), 15000);
    const step = (label, operation) => {
      this.startupStage = label; c.emit();
      return Promise.race([operation, canceled]);
    };
    try {
      if (!c.bus.live) throw new Error('The robot connection is offline.');
      if (this.calibration.available && !this.calibration.inputsReady) throw new Error('Waiting for both tracked hands or controllers.');
      if (c.motionSpeeds?.provider && !c.motionSpeeds.ready) {
        await step('reading robot settings', c.motionSpeeds.refresh());
        if (!current()) return;
      }
      // One channel per hand: "latest" must not replace the other hand's message on the shared topic.
      for (const side of SIDES) {
        this.targets[side] = {};
        for (const kind of ['pose', 'joy']) {
          const stream = binding[kind];
          this.targets[side][kind] = {...stream, publisherKey: `${stream.key}#${side}`, live: true,
            options: {delivery: 'latest', latencyLimit: 100, priority: 2}};
        }
      }
      // With the hands: the head they are measured from, and the gamepad they hold.
      for (const extra of ['head', 'pad', 'body']) {
        const stream = (mode === 'hands' || extra !== 'pad') && binding[extra];
        this.targets[extra] = stream ? {...stream, publisherKey: `${stream.key}#${extra}`, live: true, options: {delivery: 'latest', latencyLimit: 100, priority: 2}} : null;
      }
      const extras = [this.targets.head, this.targets.pad, this.targets.body].filter(Boolean);
      await step('claiming robot controls', c.claim([binding.pose.key, binding.joy.key, ...extras.map(target => target.key)]));
      if (!current()) return;
      if (c.lease.status !== 'held') throw new Error(c.lease.reason || 'Could not acquire the controls.');
      if (this.calibration.available && !calibrating) {
        await step('activating arm calibration', this.calibration.activate(current));
        if (!current()) return;
      }
      await step('opening hand pose channels', Promise.all([...SIDES.flatMap(side => ['pose', 'joy'].map(kind => this.targets[side][kind])), ...extras]
        .map(target => c.entry(target).publisher.ready())));
      if (!current()) return;
      // The deadmen put both hands and the gamepad at rest if the page/link disappears. The backend also expires input.
      const deadmen = [...SIDES.map(side => [this.targets[side].joy, neutralJoy(side)]), ...(this.targets.pad ? [[this.targets.pad, padMessage(null)]] : [])];
      if (this.targets.body) deadmen.push([this.targets.body, bodySample({}, null, 0, `webxr-${generation}`)]);
      await step('setting disconnect stops', Promise.all(deadmen.map(async ([target, message]) => {
        const entry = c.entry(target), bytes = c.encode(target.type, message);
        if (!bytes) throw new Error('Controller message encoding is unavailable.');
        await entry.publisher.setDeadman(bytes); entry.deadman = true;
      })));
      if (!current()) return;
      if (binding.selector) {
        const answer = await step('selecting headset input', gateway.callRpc(binding.selector.id, 'select_teleop_source', {source: mode}));
        if (!current()) return;
        if (!answer.ok || answer.result?.source !== mode) throw new Error(mode === 'hands' ? 'This robot does not take a headset\'s hands. Use tracked controllers.' : answer.error || 'Headset input was not selected.');
      }
      this.mode = mode; this.lastSent = -Infinity; this.lastFrame = null;
      this.bodyPresent = false;
      this.bodyTracking = {jointCount: 0, lastSampleAt: null};
      this.calibrating = calibrating;
      this.padTeleop.reset(this.gamepads());
      if (mode === 'hands' && binding.engagement) {
        this.engagementSubscription = c.bus.subscribeDecoded(binding.engagement.key, {delivery: 'latest'}, value => {
          if (!current()) return;
          // Buttons: grip bits 1 and 9 are the backend's arm deadmen. Never infer these from a device's enable button.
          const active = !!(value.data & ((1 << 1) | (1 << 9)));
          if (active !== this.handEngagement) {
            this.handEngagement = active;
            c.app.pointers?.syncSceneLock?.();
            c.emit();
          }
        });
        await step('subscribing to arm status', this.engagementSubscription.ready?.());
        if (!current()) return;
      }
      this.enabled = true;
      c.app.pointers?.cancelGrabs?.();
      c.app.toast(calibrating ? 'Calibration input on. The robot is held still.' : mode === 'hands' ? 'Headset hands on. The enable button you hold starts and stops the arms.'
        : 'Headset input on. Release grips and triggers, then use the backend controls shown below.', 'info', 7);
    } catch (error) {
      if (generation === this.generation) { this.stop(); this.error = error.message; c.app.toast(`Headset arms: ${error.message}`, 'danger'); }
    } finally {
      clearTimeout(timer);
      if (this.cancelStart === cancelStart) { this.cancelStart = null; this.startupStage = null; }
      if (generation === this.generation) this.busy = false;
      c.emit();
    }
  }

  neutral(side) {
    const target = this.targets[side]?.joy;
    if (target) this.controls.publish(target, this.controls.encode(target.type, neutralJoy(side)));
  }

  // The gamepads the browser has. A frame that may not ask (a permissions policy) has none.
  gamepads() {
    try { return navigator.getGamepads?.() ?? []; } catch { return []; }
  }

  // Whether a hand points at a panel, presses one or holds one: what it holds is then the page's.
  onPanel(side) {
    const pointer = [...(this.controls.app.pointers?.sources.values() ?? [])].find(pointer => pointer.handedness === side && pointer.kind === 'hand');
    return !!pointer && (pointer.hit?.type === 'panel' || !!pointer.panelGrab || (pointer.down && pointer.press?.type === 'panel'));
  }

  stop(reason = 'operator_or_session') {
    this.cancelStart?.(); this.cancelStart = null; this.startupStage = null;
    const was = this.ownsInputs;
    if (was) this.lastStop = {reason, at: Date.now(), sequence: this.trace.sequence};
    this.generation++; this.enabled = false; this.busy = false;
    this.calibrating = false; this.calibration.countdown = null;
    this.engagementSubscription?.close(); this.engagementSubscription = null; this.handEngagement = false;
    if (was) for (const side of SIDES) this.neutral(side);
    if (was && this.targets.pad) this.controls.publish(this.targets.pad, this.controls.encode(this.targets.pad.type, padMessage(null)));
    if (was && this.targets.body) this.controls.publish(this.targets.body, this.controls.encode(this.targets.body.type, bodySample({}, null, performance.now(), `webxr-${this.generation}`)));
    this.resetHands();
    this.bodyTracking = {jointCount: 0, lastSampleAt: null};
    if (was) this.controls.emit();
  }

  // Explicit return to another device. Stopping headset input alone never silently enables a leader.
  async selectSource(source) {
    if (!this.controls.armed || this.busy || !this.binding?.selector) return;
    this.stop();
    try {
      const answer = await gateway.callRpc(this.binding.selector.id, 'select_teleop_source', {source});
      if (!answer.ok) throw new Error(answer.error || 'Input selection failed');
      this.controls.app.toast(`${source} input selected`, 'info');
    } catch (error) { this.error = error.message; }
    this.controls.emit();
  }

  frame(frame, reference, now) {
    if (!this.enabled) return;
    const c = this.controls;
    if (!c.armed || !c.bus.live || !frame || !reference || frame.session.visibilityState !== 'visible' || c.lease.status !== 'held') {
      this.stop(!c.armed ? 'not_armed' : !c.bus.live ? 'bus_not_live' : !frame ? 'no_frame'
        : !reference ? 'no_reference' : frame.session.visibilityState !== 'visible' ? 'visibility' : 'lease_not_held'); return;
    }
    if (this.inputKind === 'native') {
      if (frame.session !== this.activeInputSession) { this.stop('native_session_changed'); return; }
      // Re-rendering a cached bridge frame must never refresh the backend's tracking lease.
      if (frame.nativeSequence === this.lastNativeSequence) return;
    }
    this.trace.frames++;
    if (Number.isFinite(this.lastFrame)) this.trace.maxFrameGapMs = Math.max(this.trace.maxFrameGapMs, now - this.lastFrame);
    if (reference !== this.reference) {
      this.reference?.removeEventListener?.('reset', this.onReferenceReset);
      this.reference = reference;
      this.onReferenceReset = () => { this.stop(); this.error = 'Headset tracking space reset. Use your calibration profile again to recenter.'; c.emit(); };
      reference.addEventListener?.('reset', this.onReferenceReset);
    }
    const profile = this.calibrating ? this.calibration.status?.draft : this.calibration.status?.active && this.calibration.status.profile;
    if (this.calibration.available && this.calibration.inputsReady && profile &&
        (profile.input_kind !== this.calibration.identity.input_kind || profile.device !== this.calibration.identity.device)) {
      this.stop(); this.error = 'Tracked input method changed. Select its calibration before enabling again.'; c.emit(); return;
    }
    if (this.lastFrame !== null && now - this.lastFrame > 150) { this.resetHands(); this.padTeleop.reset(this.gamepads()); }
    this.lastFrame = now;
    if (now - this.lastSent < PERIOD) return;
    this.lastNativeSequence = frame.nativeSequence;
    this.lastSent = now;
    this.calibration.frame(now);
    let changed = false;
    const captureTime = frame.captureTimeMs ?? Date.now();
    if (this.targets.body && (frame.body || this.bodyPresent)) {
      const target = this.targets.body, sample = bodySample(frame, reference, now, `webxr-${this.generation}`);
      const jointCount = Object.keys(JSON.parse(sample.data).joints ?? {}).length;
      changed ||= jointCount !== this.bodyTracking.jointCount;
      this.bodyTracking = {jointCount, lastSampleAt: captureTime};
      c.publish(target, c.encode(target.type, sample));
      this.bodyPresent = !!frame.body;
    }
    this.trace.samples++; this.trace.lastSampleAt = captureTime;
    this.trace.sequence = (this.trace.sequence + 1) >>> 0;
    const publish = (target, message) => {
      message.header.seq = this.trace.sequence;
      const trace = c.bus.trace, context = trace?.sample(target.key);
      trace?.event('operator.input', context, {input: 'webxr', channel: target.key, frame_time_ms: now});
      const encoded = c.encode(target.type, message);
      return c.publish(target, encoded, {context});
    };
    if (this.targets.head) {
      const head = headSample(frame.getViewerPose?.(reference), captureTime);
      if (head) publish(this.targets.head, head);
    }
    if (this.mode === 'hands' && this.targets.pad) {
      const pad = this.padTeleop.sample(this.gamepads(), this.sceneInputLocked ? {} : {left: this.onPanel('left'), right: this.onPanel('right')});
      if (pad || this.calibrating) publish(this.targets.pad, padMessage(this.calibrating ? null : pad, captureTime));
    }
    for (const side of SIDES) {
      const hands = this.mode === 'hands';
      const hand = this.hands[side], input = [...frame.session.inputSources].find(input => input.handedness === side && (hands ? !!input.hand : isController(input)));
      const wrist = hands && frame.getJointPose ? input?.hand.get?.('wrist') : null;
      const pose = hands ? (wrist ? frame.getJointPose(wrist, reference) : null) : input?.gripSpace ? frame.getPose(input.gripSpace, reference) : null;
      const sample = input && (hands ? handSample(input, pose, captureTime) : controllerSample(input, pose, captureTime));
      const was = `${hand.tracked}:${hand.released}:${hand.engaged}`;
      if (input !== hand.input) { hand.released = false; hand.engaged = false; hand.input = input; }
      hand.tracked = !!sample;
      hand.reason = !input ? 'no_input_source' : hands && !wrist ? 'no_wrist_joint' : !pose ? 'no_pose'
        : pose.emulatedPosition ? 'emulated_position' : !sample ? 'invalid_pose' : null;
      hand.published = false;
      if (!sample) {
        this.neutral(side); hand.released = false; hand.engaged = false;
      } else if (hands) {
        // No clutch here: the pose is all this page knows of a hand.
        hand.published = publish(this.targets[side].pose, sample.pose);
        publish(this.targets[side].joy, sample.joy);
      } else {
        const pointer = c.app.pointers?.sources.get(input);
        const overPanel = !this.sceneInputLocked && pointer?.hit?.type === 'panel';
        const uiBusy = !this.sceneInputLocked && (!!pointer?.panelGrab || (pointer?.down && pointer?.press?.type === 'panel'));
        const held = sample.joy.axes[3] > 0.5;
        // A grip first pressed on UI stays blocked until released. Once engaged, crossing a panel
        // with the ray does not interrupt a deliberate arm movement.
        if (uiBusy || (overPanel && !hand.engaged && held)) hand.released = false;
        if (!uiBusy && !held && sample.joy.axes[2] <= 0.5 && !sample.joy.buttons[3]) hand.released = true;
        hand.engaged = !this.calibrating && hand.released && held;
        if (!hand.released || uiBusy || this.calibrating) sample.joy = neutralJoy(side, captureTime);
        // Panels use stick axes for scrolling, never stick clicks. Preserve the
        // backend's L3/R3 mode switches even while the ray hovers over Control.
        else if (overPanel) { sample.joy.axes[0] = sample.joy.axes[1] = 0; }
        hand.published = publish(this.targets[side].pose, sample.pose);
        publish(this.targets[side].joy, sample.joy);
      }
      changed ||= was !== `${hand.tracked}:${hand.released}:${hand.engaged}`;
    }
    c.app.pointers?.syncSceneLock?.();
    if (changed) c.emit();
  }
}
