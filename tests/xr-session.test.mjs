import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
const hook = registerHooks({resolve(specifier, context, next) {
  return next(specifier === 'three' ? new URL('../frontend/vendor/three/three.module.min.js', import.meta.url).href : specifier, context);
}});
const {XRManager} = await import('../frontend/src/xr/session.js');
hook.deregister();

function setup(t, features = ['local-floor', 'hand-tracking']) {
  const session = new EventTarget();
  session.enabledFeatures = features;
  session.end = t.mock.fn(async () => session.dispatchEvent(new Event('end')));
  const requestSession = t.mock.fn(async () => session);
  const values = {window: {isSecureContext: true}, navigator: {xr: {
    isSessionSupported: async () => true, requestSession,
  }}};
  for (const [key, value] of Object.entries(values)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {configurable: true, value});
    t.after(() => before ? Object.defineProperty(globalThis, key, before) : delete globalThis[key]);
  }
  const app = {controls: {xr: {binding: null}}, renderer: {xr: {
    setReferenceSpaceType() {}, async setSession() {},
  }}, onSessionStart: t.mock.fn(), onSessionEnd: t.mock.fn(), toast: t.mock.fn()};
  const xr = new XRManager(app);
  return {xr, session, requestSession, app};
}

test('body tracking is requested before blueprint discovery and remains optional', async t => {
  const {xr, requestSession, app} = setup(t);
  await xr.enter('immersive-vr');
  assert.deepEqual(requestSession.mock.calls[0].arguments, ['immersive-vr', {
    requiredFeatures: ['local-floor'], optionalFeatures: ['hand-tracking', 'body-tracking'],
  }]);
  assert.equal(xr.presenting, true); // No body grant does not break controller-only XR.
  assert(xr.requestedFeatures.includes('body-tracking'));
  assert.equal(app.toast.mock.callCount(), 0);
});

for (const name of ['NotSupportedError', 'NotAllowedError']) {
  test(`required body tracking preserves ${name} without falling back to a controller-only session`, async t => {
    const {xr, app} = setup(t);
    const request = t.mock.method(navigator.xr, 'requestSession', async () => {
      throw new DOMException('body-tracking was rejected by the runtime', name);
    });
    xr.requireBodyTracking = true;
    await xr.enter('immersive-ar');
    assert.equal(request.mock.callCount(), 1);
    assert.deepEqual(request.mock.calls[0].arguments, ['immersive-ar', {
      requiredFeatures: ['local-floor', 'body-tracking'], optionalFeatures: ['hand-tracking', 'bounded-floor'],
    }]);
    assert.equal(xr.presenting, false);
    assert.equal(app.onSessionStart.mock.callCount(), 0);
    assert.deepEqual(xr.lastSessionRequest.error, {
      stage: 'request-session', name, message: 'body-tracking was rejected by the runtime',
    });
    assert.equal(xr.lastSessionRequest.state, 'failed');
    assert.equal(xr.entering, false);
  });
}

test('a granted required body session retains its features after leaving XR', async t => {
  const {xr, session, app} = setup(t, ['local-floor', 'body-tracking', 'bounded-floor']);
  xr.requireBodyTracking = true;
  await xr.enter('immersive-ar');
  assert.equal(xr.presenting, true);
  assert.equal(xr.lastSessionRequest.state, 'active');
  assert.equal(app.onSessionStart.mock.callCount(), 1);
  await session.end();
  assert.equal(xr.presenting, false);
  assert.equal(xr.lastSessionRequest.state, 'ended');
  assert(xr.lastSessionRequest.enabledFeatures.includes('body-tracking'));
  assert.equal(app.onSessionEnd.mock.callCount(), 1);
});

test('a browser that ignores required features cannot start headset input', async t => {
  const {xr, session, app} = setup(t);
  xr.requireBodyTracking = true;
  await xr.enter('immersive-ar');
  assert.equal(app.onSessionStart.mock.callCount(), 0);
  assert.equal(session.end.mock.callCount(), 1);
  assert.equal(xr.lastSessionRequest.error.stage, 'verify-features');
  assert.equal(xr.lastSessionRequest.state, 'failed');
  assert.equal(xr.presenting, false);
});

test('renderer failure is recorded separately from a rejected XR feature and closes the session', async t => {
  const {xr, session, app} = setup(t);
  t.mock.method(app.renderer.xr, 'setSession', async () => { throw new Error('WebGL setup failed'); });
  await xr.enter('immersive-vr');
  assert.equal(session.end.mock.callCount(), 1);
  assert.equal(app.onSessionStart.mock.callCount(), 0);
  assert.equal(xr.lastSessionRequest.error.stage, 'renderer-setup');
  assert.equal(xr.lastSessionRequest.error.message, 'WebGL setup failed');
  assert.equal(xr.presenting, false);
});
