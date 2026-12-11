// Native acquisition feeds the existing XRControls input contract. This is not a WebXR
// runtime: it never changes navigator.xr, Three's XR manager, or immersive rendering.
const MAX_AGE_MS = 150;
const vector = (value, length) => Array.isArray(value) && value.length === length && value.every(Number.isFinite);
const poseValid = value => value && vector(value.position, 3) && vector(value.quaternion, 4) &&
  Math.abs(Math.hypot(...value.quaternion) - 1) < 0.01 && Number.isFinite(value.ageMs) && value.ageMs >= 0;
const pose = value => ({emulatedPosition: false, transform: {
  position: Object.fromEntries(['x', 'y', 'z'].map((key, i) => [key, value.position[i]])),
  orientation: Object.fromEntries(['x', 'y', 'z', 'w'].map((key, i) => [key, value.quaternion[i]])),
}});

export class NativeInputProvider extends EventTarget {
  constructor({target = globalThis, clock = () => performance.now(), visible = () => globalThis.document?.visibilityState !== 'hidden'} = {}) {
    super(); this.clock = clock; this.visible = visible; this.available = target.dimosNativeHost === 2;
    this.host = target.webkit?.messageHandlers?.dimosNativeTracking;
    this.snapshot = null; this.session = null; this.reference = new EventTarget(); this.sequence = -1;
    this.problem = 'Start native controller tracking.';
    this.receive = event => this.accept(event.detail);
    target.addEventListener('dimos-native-input', this.receive);
    this.dispose = () => target.removeEventListener('dimos-native-input', this.receive);
    if (target.dimosNativeInput) this.accept(target.dimosNativeInput);
  }

  requestTracking(enabled = true) {
    if (!this.available) return false;
    if (!this.host?.postMessage) {
      this.problem = 'Update the native app, or use its Start controller tracking button.';
      this.dispatchEvent(new Event('change')); return false;
    }
    this.problem = enabled ? 'Opening native controller tracking…' : 'Stopping native tracking…';
    this.dispatchEvent(new Event('change'));
    try { this.host.postMessage({action: enabled ? 'start' : 'stop'}); return true; }
    catch (error) { this.problem = `Native tracking: ${error.message}`; this.dispatchEvent(new Event('change')); return false; }
  }

  accept(sample) {
    if (sample?.version !== 2) return;
    this.available = true;
    this.hostStatus = typeof sample.status === 'string' ? sample.status.slice(0, 500) : null;
    this.headTracked = poseValid(sample.head) && sample.head.ageMs <= MAX_AGE_MS;
    this.controllersConnected = Array.isArray(sample.controllers) ? sample.controllers.length : 0;
    this.controllerStates = Array.isArray(sample.controllers) ? sample.controllers.map(input => ({
      side: input.side, trackingState: input.trackingState ?? null, ageMs: input.ageMs,
      gripTracked: !!poseValid(input), controlsReady: !!input.controlsReady,
    })) : [];
    const reject = reason => {
      const changed = this.snapshot !== null || this.problem !== reason;
      this.snapshot = null; this.problem = reason; this.lastState = null;
      if (changed) this.dispatchEvent(new Event('change'));
      this.dispatchEvent(new Event('frame')); return false;
    };
    if (typeof sample.sessionID !== 'string' || !Number.isSafeInteger(sample.sequence) || sample.sequence < 0) return reject('Invalid native input session.');
    if (sample.sessionID === this.sessionID && sample.sequence <= this.sequence) return false;
    if (sample.sessionID !== this.sessionID) {
      this.reference.dispatchEvent(new Event('reset'));
      this.reference = new EventTarget(); this.session = null; this.sessionID = sample.sessionID;
    }
    this.sequence = sample.sequence;
    if (!sample.active) return reject(this.hostStatus || 'Native tracking stopped. Start controller tracking in the app.');
    if (sample.coordinateSpace !== 'arkit-immersive' || sample.poseLocation !== 'grip') return reject('Native poses are not in the supported grip coordinate space.');
    if (!Number.isFinite(sample.bridgeAgeMs) || sample.bridgeAgeMs < -5 || sample.bridgeAgeMs > MAX_AGE_MS || !Number.isFinite(sample.receivedAtMs) ||
        !Number.isFinite(sample.capturedAtMs) || this.clock() - sample.receivedAtMs > MAX_AGE_MS || sample.receivedAtMs > this.clock() + 5) return reject('Native input delivery expired.');
    if (!poseValid(sample.head)) return reject(this.hostStatus ? `Waiting for head tracking. ${this.hostStatus}` : 'Waiting for head tracking.');
    if (!Array.isArray(sample.controllers) || sample.controllers.length !== 2) return reject(`Headset tracked; ${this.controllersConnected} of 2 native controllers connected. ${this.hostStatus || ''}`.trim());
    const controllers = ['left', 'right'].map(side => sample.controllers.find(input => input.side === side));
    const missingGrip = controllers.findIndex(input => !input || typeof input.id !== 'string' || !poseValid(input));
    if (missingGrip >= 0) return reject(`${missingGrip === 0 ? 'Left' : 'Right'} controller grip is not tracked.`);
    if (controllers.some(input => !input.controlsReady || !vector(input.axes, 4) || input.axes.some(v => Math.abs(v) > 1) ||
        !vector(input.buttons, 7) || input.buttons.some(v => v < 0 || v > 1))) return reject('Controller button layout is incomplete. Check native controller diagnostics.');
    const identity = controllers.map(input => `${input.side}:${input.id}`).join('|');
    if (this.session && this.identity !== identity) {
      this.reference.dispatchEvent(new Event('reset')); this.reference = new EventTarget(); this.session = null;
    }
    this.identity = identity;
    if (!this.session) this.session = {visibilityState: 'visible', enabledFeatures: new Set(), inputSources: controllers.map(input => ({
      handedness: input.side, targetRayMode: 'tracked-pointer', gripSpace: {side: input.side},
      profiles: ['native-arkit-grip-v1'], gamepad: {mapping: 'xr-standard', axes: [], buttons: []},
    }))};
    for (const [i, source] of this.session.inputSources.entries()) {
      source.gamepad.axes = [...controllers[i].axes];
      source.gamepad.buttons = controllers[i].buttons.map(value => ({value, pressed: value > 0.5}));
    }
    this.snapshot = {...sample, controllers}; this.problem = null;
    // Panel updates happen only for readiness/session changes, not for every 60 Hz sample.
    const state = `${this.sessionID}|${identity}|${this.active}`;
    if (state !== this.lastState) { this.lastState = state; this.dispatchEvent(new Event('change')); }
    this.dispatchEvent(new Event('frame'));
    return true;
  }

  get ageMs() {
    const sample = this.snapshot;
    return sample ? Math.max(0, sample.bridgeAgeMs) + Math.max(0, this.clock() - sample.receivedAtMs) +
      Math.max(sample.head.ageMs, ...sample.controllers.map(input => input.ageMs)) : Infinity;
  }
  get active() { return !!this.snapshot && this.visible() && this.ageMs <= MAX_AGE_MS; }
  get reason() { return this.problem || (!this.visible() ? 'Native app is not visible.' : !this.active ? 'Native tracking expired. Enable again after tracking returns.' : 'Native head and both controller grips tracked.'); }
  get diagnostics() { return {available: this.available, active: this.active, reason: this.reason, headTracked: !!this.headTracked, controllersConnected: this.controllersConnected ?? 0, controllers: this.controllerStates ?? [], hostStatus: this.hostStatus ?? null, ageMs: Number.isFinite(this.ageMs) ? this.ageMs : null, sequence: this.sequence}; }

  frame() {
    if (!this.active) return null;
    const sample = this.snapshot, session = this.session;
    return {session, nativeSequence: sample.sequence, captureTimeMs: sample.capturedAtMs,
      getViewerPose: () => pose(sample.head),
      getPose: space => { const input = sample.controllers.find(input => input.side === space?.side); return input ? pose(input) : null; },
    };
  }
}
