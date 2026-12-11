# Native controller input

The visionOS prototype supplies head and both controller **grip** poses to the existing
`XRControls` protocol. It does not install a synthetic WebXR runtime or change Three.js's
renderer. Native input can enable the Headset controls while the page remains windowed.
Native immersive rendering is not implemented.

The temporary Xcode project is `/Users/pimvandenbosch/Desktop/dimos-vr`, branch
`feat/visionos-input-probe`; it has no remote. Its intended integration location is
`native/visionos` in this repository. It is not part of the published Desktop package.
The prototype preserves the user's signing team and uses Xcode 26.2 / visionOS 26.2 SDK,
with a visionOS 26.0 deployment target. Physical tracking requires a real headset.

## Existing operator workflow

1. The native app starts tracking when opened. Connect Headset / Start Native Tracking
   in the canvas requests the same native action and reports actual provider status.
2. In Control, arm input and activate the discovered policy if it is inactive.
3. In Headset, press Enable. Release the grips, triggers and stick clicks once.
4. Follow the selected backend's controller instructions displayed in the same panel.

The adapter assigns no robot-specific meanings to buttons. Native canonical controls
are mapped to the existing `xr-standard` layout: trigger, grip, empty touchpad, stick
click, primary face, secondary face, menu. Apple thumbstick Y is negated because WebXR
uses positive-down stick axes. Head and both grips retain meters, Y-up, and -Z-forward;
the backend still owns robot coordinates, calibration, mode selection and recording.

## Bridge contract

The native host delivers `dimos-native-input` CustomEvents only to the same-origin
Spatial Desktop page, including its frame when opened within Desktop. Version 2 has:

- `sessionID`, strictly increasing `sequence`, `active`, and `capturedAtMs`.
- `coordinateSpace: 'arkit-immersive'` and `poseLocation: 'grip'`.
- `head` and two `controllers`, each with `position` xyz, `quaternion` xyzw and `ageMs`.
- Controllers carry stable `id`, `side`, `controlsReady`, four `axes` and seven numeric `buttons`.
- The bridge adds that document's `receivedAtMs` and delivery `bridgeAgeMs`.

The Swift host converts named accessory grips from Apple's world-reference space into
an identity entity in the immersive scene using Spatial coordinate conversion. Head
pose comes from WorldTrackingProvider in that scene's ARKit origin. Render corrections
are disabled for physical input. Accessory origins are never substituted for grips.
Native timestamps and browser performance timestamps are not treated as the same clock;
wall clocks on the **same headset** measure bridge delay, and per-document monotonic time
measures subsequent sample age. Negative or expired delivery times are rejected.

Native acquisition targets 60 Hz with one JavaScript call in flight; the diagnostic
cards update at 10 Hz. Events drive the existing XRControls entry independently of the
window's render cadence. The render loop also checks expiry. No RPC, lease, or command
publication occurs until the operator explicitly arms and enables. Stable input identities
preserve release gates. Duplicate native frames never refresh backend tracking. Missing
head/grip/layout, stale samples (>150 ms), source resets, hidden windows and disconnects
stop input and require explicit re-enable; backend expiry remains in effect as well.

Diagnostics expose readiness, reason, age, sequence and input source under teleop.
There is no native full-body/foot tracking capability in this adapter.

## Validation and limits

`tests/xr-controls.test.mjs` exercises native events through the existing controls:
arming/lease, selection, common head/wrist timestamps, button layout, release gating,
replayed/delayed frames, head/hand loss and explicit recovery. The existing browser
WebXR and arm-calibration tests remain applicable.

Passing JavaScript tests and compiling Swift do not establish physical controller
tracking, coordinate alignment or latency. Acceptance on the actual headset remains a
separate check; do not describe the native window as immersive Spatial Desktop.

The native host now sends status before any poses exist, so permission/startup errors
reach the same controls. Head detection is separate from controller connection; a valid
head with no controllers is explicitly reported and cannot enable bimanual teleop. Native
host presence replaces the browser-only headset-not-found notice in the command bar.
