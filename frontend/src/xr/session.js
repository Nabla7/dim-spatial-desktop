// Entering and leaving a headset session. VR replaces the room with the backdrop; mixed reality
// (immersive-ar) keeps the room and draws only the holograms. WebXR needs a secure context:
// localhost counts, a headset on the network needs Desktop's HTTPS port (config.yaml desktop.tls).
import * as THREE from 'three';

export class XRManager extends EventTarget {
  constructor(app) {
    super();
    this.app = app; this.modes = []; this.presenting = false; this.mode = null; this.needsPlacement = false;
    this.requireBodyTracking = false; this.entering = false; this.lastSessionRequest = null;
    this.reason = !window.isSecureContext ? 'WebXR needs HTTPS (or localhost)' : !navigator.xr ? 'this browser has no WebXR' : '';
    this.detect();
  }

  async detect() {
    if (!navigator.xr) return;
    const modes = [];
    for (const mode of ['immersive-vr', 'immersive-ar']) {
      try { if (await navigator.xr.isSessionSupported(mode)) modes.push(mode); } catch { /* blocked by policy: not offered */ }
    }
    this.modes = modes;
    // Inside Desktop's window the page is a frame; a headset browser enters XR from the app's own tab.
    if (!modes.length) this.reason = parent !== window ? 'no headset here; in one, open this app in its own tab' : 'no headset found by this browser';
    this.dispatchEvent(new Event('change'));
  }

  async enter(mode) {
    const {renderer} = this.app;
    if (this.presenting || this.entering) return;
    this.entering = true;
    let session = null, stage = 'request-session';
    const requiredFeatures = ['local-floor'], optionalFeatures = ['hand-tracking'];
    if (this.requireBodyTracking) {
      requiredFeatures.push('body-tracking');
      optionalFeatures.push('bounded-floor');
    } else optionalFeatures.push('body-tracking');
    this.requestedFeatures = [...requiredFeatures, ...optionalFeatures];
    const request = this.lastSessionRequest = {
      at: Date.now(), mode, requiredFeatures, optionalFeatures, state: 'requesting', enabledFeatures: [], error: null,
    };
    this.dispatchEvent(new Event('change'));
    try {
      // Features cannot be added to an existing session. The running blueprint
      // can be discovered (or changed) after entering XR, so request both input
      // capabilities now. The operator can require body tracking for sessions
      // that depend on it; a failed requirement must not fall back silently.
      session = await navigator.xr.requestSession(mode, {requiredFeatures, optionalFeatures});
      request.enabledFeatures = [...(session.enabledFeatures ?? [])];
      stage = 'verify-features';
      if (requiredFeatures.includes('body-tracking') && session.enabledFeatures && !request.enabledFeatures.includes('body-tracking')) {
        throw new Error('The browser accepted the XR session without the required body-tracking feature.');
      }
      stage = 'renderer-setup';
      renderer.xr.setReferenceSpaceType('local-floor');
      await renderer.xr.setSession(session);
      this.session = session; this.mode = mode; this.presenting = true; this.needsPlacement = true;
      // 'alpha-blend' and 'additive' sessions show the room behind the frame.
      this.passthrough = session.environmentBlendMode && session.environmentBlendMode !== 'opaque';
      this.app.onSessionStart(session);
      session.addEventListener('end', () => {
        request.state = 'ended';
        this.presenting = false; this.session = null; this.mode = null; this.passthrough = false;
        this.app.onSessionEnd();
        this.dispatchEvent(new Event('change'));
      });
      request.state = 'active';
      this.dispatchEvent(new Event('change'));
    } catch (error) {
      request.state = 'failed';
      request.error = {stage, name: error.name || 'Error', message: error.message || String(error)};
      // Renderer/setup failures must not leave an unowned immersive session.
      if (session) {
        try { await session.end(); } catch { /* original failure remains the diagnostic */ }
        this.session = null; this.mode = null; this.presenting = false; this.passthrough = false;
      }
      this.app.toast(`Cannot enter XR: ${request.error.name}: ${request.error.message}`, 'danger');
    } finally {
      this.entering = false;
      this.dispatchEvent(new Event('change'));
    }
  }

  exit() { if (this.native) this.app.nativeInput.requestTracking(false); else this.session?.end().catch(() => {}); }

  // The viewer's head, flattened to a position and a heading, once per session start or recentre.
  place(frame) {
    if (!this.needsPlacement) return;
    const reference = this.app.renderer.xr.getReferenceSpace(), viewer = reference && frame.getViewerPose(reference);
    if (!viewer) return;
    const position = new THREE.Vector3().copy(viewer.transform.position);
    const forward = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion().copy(viewer.transform.orientation));
    forward.y = 0;
    if (forward.lengthSq() < 0.01) return;
    forward.normalize();
    this.needsPlacement = false;
    this.app.placeAround(position, Math.atan2(-forward.x, -forward.z));
  }

  recenter() { this.needsPlacement = true; }
}
