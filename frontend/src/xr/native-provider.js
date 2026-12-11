// Native acquisition feeds the existing XRControls input contract. This is not a WebXR
// runtime: it never changes navigator.xr, Three's XR manager, or immersive rendering.
const MAX_AGE_MS = 150;
const vector = (value, length) => Array.isArray(value) && value.length === length && value.every(Number.isFinite);
const poseValid = value => value && vector(value.position, 3) && vector(value.quaternion, 4) &&
  Math.abs(Math.hypot(...value.quaternion) - 1) < 0.01 && Number.isFinite(value.ageMs) && value.ageMs >= 0;
const matrix = value => {
  const [x, y, z, w] = value.quaternion, [px, py, pz] = value.position;
  return [1-2*(y*y+z*z), 2*(x*y+z*w), 2*(x*z-y*w), 0,
    2*(x*y-z*w), 1-2*(x*x+z*z), 2*(y*z+x*w), 0,
    2*(x*z+y*w), 2*(y*z-x*w), 1-2*(x*x+y*y), 0, px, py, pz, 1];
};
const pose = value => ({emulatedPosition: false, transform: {
  matrix: matrix(value),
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
      buttons: vector(input.buttons, 7) ? [...input.buttons] : null,
      axes: vector(input.axes, 4) ? [...input.axes] : null,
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
    if (!Array.isArray(sample.controllers) || sample.controllers.length > 2 || new Set(sample.controllers.map(input => input.side)).size !== sample.controllers.length || sample.controllers.some(input => !['left', 'right'].includes(input.side) || typeof input.id !== 'string')) return reject('Invalid native controller identities.');
    const controllers = ['left', 'right'].flatMap(side => sample.controllers.filter(input => input.side === side));
    if (controllers.some(input => !input.controlsReady || !vector(input.axes, 4) || input.axes.some(v => Math.abs(v) > 1) ||
        !vector(input.buttons, 7) || input.buttons.some(v => v < 0 || v > 1))) return reject('Controller button layout is incomplete. Check native controller diagnostics.');
    const identity = controllers.map(input => `${input.side}:${input.id}`).join('|');
    if (this.session && this.identity !== identity) {
      this.reference.dispatchEvent(new Event('reset')); this.reference = new EventTarget(); this.session = null;
    }
    this.identity = identity;
    if (!this.session) this.session = Object.assign(new EventTarget(), {visibilityState: 'visible', enabledFeatures: new Set(), inputSources: controllers.map(input => ({
      handedness: input.side, targetRayMode: 'tracked-pointer', gripSpace: {side: input.side}, targetRaySpace: {side: input.side, aim: true},
      profiles: ['native-arkit-grip-v1'], gamepad: {mapping: 'xr-standard', axes: [], buttons: []},
    }))});
    for (const [i, source] of this.session.inputSources.entries()) {
      source.gamepad.axes = [...controllers[i].axes];
      source.gamepad.buttons = controllers[i].buttons.map(value => ({value, pressed: value > 0.5}));
    }
    this.snapshot = {...sample, controllers};
    this.problem = !this.poseFresh(sample.head) ? 'Waiting for current head tracking.'
      : controllers.length !== 2 ? `Headset tracked; ${controllers.length} of 2 native controllers connected. ${this.hostStatus || ''}`.trim()
      : controllers.some(input => !this.poseFresh(input)) ? 'Waiting for current controller grip tracking. Lost poses are held; release grips before resuming.' : null;
    // Panel updates happen only for readiness/session changes, not for every 60 Hz sample.
    const state = `${this.sessionID}|${identity}|${this.active}|${this.problem}`;
    if (state !== this.lastState) { this.lastState = state; this.dispatchEvent(new Event('change')); }
    this.dispatchEvent(new Event('frame'));
    return true;
  }

  get deliveryAgeMs() {
    const sample = this.snapshot;
    return sample ? Math.max(0, sample.bridgeAgeMs) + Math.max(0, this.clock() - sample.receivedAtMs) : Infinity;
  }
  poseFresh(value) { return poseValid(value) && this.deliveryAgeMs + value.ageMs <= MAX_AGE_MS; }
  get ageMs() {
    const sample = this.snapshot;
    return sample ? this.deliveryAgeMs + Math.max(poseValid(sample.head) ? sample.head.ageMs : Infinity,
      ...sample.controllers.map(input => poseValid(input) ? input.ageMs : Infinity)) : Infinity;
  }
  // Delivery/session loss ends input. Individual pose loss has WebXR's normal
  // null-pose semantics: XRControls neutralizes that hand and retains its session.
  get connected() { return !!this.snapshot && this.visible() && this.deliveryAgeMs <= MAX_AGE_MS; }
  get active() { return this.connected && this.snapshot.controllers.length === 2 && this.ageMs <= MAX_AGE_MS; }
  get reason() { return this.problem || (!this.visible() ? 'Native app is not visible.' : !this.active ? 'Native tracking expired. Enable again after tracking returns.' : 'Native head and both controller grips tracked.'); }
  get diagnostics() { return {available: this.available, active: this.active, reason: this.reason, headTracked: !!this.headTracked, controllersConnected: this.controllersConnected ?? 0, controllers: this.controllerStates ?? [], hostStatus: this.hostStatus ?? null, ageMs: Number.isFinite(this.ageMs) ? this.ageMs : null, sequence: this.sequence}; }

  frame() {
    if (!this.connected || !this.session) return null;
    const sample = this.snapshot, session = this.session;
    return {session, nativeSequence: sample.sequence, captureTimeMs: sample.capturedAtMs,
      getViewerPose: () => this.poseFresh(sample.head) ? pose(sample.head) : null,
      getPose: space => { const input = sample.controllers.find(input => input.side === space?.side); const value = space?.aim ? input?.aim : input; return this.poseFresh(value) ? pose(value) : null; },
    };
  }
}
