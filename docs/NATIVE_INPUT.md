# Native controller input

The visionOS prototype supplies head and both controller **grip** poses to the existing
`XRControls` protocol. It does not install a synthetic WebXR runtime or change Three.js's
renderer. Native input can enable the Headset controls while the page remains windowed.
The current native prototype also displays the existing scene in RealityKit through
`xr/native-scene.js`. This is a presentation adapter, not WebXR compositor emulation.
Physical immersion and panel interaction were confirmed on December 11. Real controller
L3 input selected three-point tracking and robot joint feedback confirmed both arms moving
in simulation. Intermittent delivery gaps still caused tracking holds; sustained operation
and real-robot acceptance remain open.

The Xcode project is now saved in `native/visionos` with its original commit history.
The original `/Users/pimvandenbosch/Desktop/dimos-vr` checkout produced the installed build;
future native changes belong in this repository. It is not part of the published Desktop package.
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
preserve release gates. Duplicate native frames never refresh backend tracking. Missing/stale individual poses produce null poses and neutral affected hands while
retaining the enabled session. Layout loss, stale delivery (>150 ms), source resets,
hidden windows and disconnects stop input and require explicit re-enable; backend expiry
remains in effect as well.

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

## Native scene presentation (prototype, December 11)

`NativeScene` switches the existing dock to its room layout and exports the same Three
scene as versioned geometry, transforms, materials and changed textures. RealityKit
renders those objects stereoscopically in the native mixed ImmersiveSpace. Canvas panels
and camera surfaces remain their existing textures; no screenshot of the whole window
is used. Native `.aim` poses feed the existing Pointers hit tests and select/squeeze
handlers. Grip poses remain the teleop inputs. Startup/tracking recovery requires a
button release before UI presses; lost rays cancel presses without clicking.

The host polls with one scene request in flight, separately from the native input loop.
Static resources are cached and initial geometry is budgeted over successive packets;
points are sent as positions (maximum 12,000 per cloud, evenly sampled) at most 10 Hz.
Textures update at most 12.5 Hz, capped at 1536 pixels on the longest side. Diagnostics
include exported objects, loading resources, unsupported materials and limits. These
are prototype budgets, not measured headset throughput guarantees.

Supported: triangle geometry/groups, instanced transforms, solid/hologram base surfaces,
canvas panels, image/video/DataTextures, triangle equivalents of lines and points.
Not yet equivalent: shader scanlines/rims, arbitrary vertex displacement (including
RGB-D reprojection), mesh/table clipping, per-vertex/instance colours and advanced PBR
materials. Unsupported shaders are counted rather than drawn as incorrect undeformed
surfaces. This is not a finished replacement for the WebXR renderer.

The previous adapter incorrectly ended the whole input session on any missing/stale
hand pose (`no_frame`); the physical trace showed 479 samples followed by this stop even
though tracking recovered. Individual pose loss now matches XRControls' WebXR behavior:
null pose, neutral affected hand, release gate on recovery, existing session preserved.
Real bridge expiry, stop, origin/session change, visibility or lease loss still stops
teleop. The native producer now samples `latestAnchors` (recent inertial data) instead of
using the slower `anchorUpdates` stream as its production pose source. No watchdog was
extended. The resulting latency still requires measurement on the unlocked headset.

Checkpoint validation: 177 Node tests pass, Deno and Desktop app contract checks pass,
and the visionOS device build succeeds. A real Chromium page with native input events
opened the existing Control canvas via a controller aim ray and trigger. Five scene
exports completed without page errors or session interruption (0.4–14 ms JS export in
that sample); these are desktop measurements, not headset frame-rate or actuator tests.
Physical controller actions, image orientation, immersive placement and sustained native
latency remain unverified. The Vision Pro became unavailable to CoreDevice after reporting
that a passcode was required. The newest native build still needs installation/launch.

Recovery follow-up: session listeners are aborted before rebinding and on end, preventing a recovered native session from executing each controller press twice; the regression suite now passes 178 tests.

## Input-delivery diagnostics (December 12)

Native capture time now identifies the start of pose acquisition. Previously it was
stamped after acquisition although pose ages referred to its start, understating age
by acquisition duration. This fixes age accounting; it does not establish the cause
of physical tracking holds. The existing 150 ms freshness limit is unchanged.

Stats → Streams and exported client diagnostics retain native acquisition gaps/work,
bridge round trips, busy skips, sequence gaps, receipt/acceptance ages, scene export/apply
durations, and the last rejected frame. Replay frames cannot overwrite accepted pose
diagnostics or refresh expiry. Timing fields are optional for older native hosts.
Maxima are historical, with acquisition reset on tracking reconfiguration and host
timings scoped to that WebView host; correlation with a hold is still required.
The native sandbox's existing `native-input-status.json` also retains host timings.

The backend's existing three-point reference status reports per-source receipt/capture
times, complete-frame gaps, assembly skew, invalid/old message counts, and missing
members of the newest pending frame. Traffic arriving is distinct from completing a
fresh head/left/right frame. No lease, thread, worker, transport, or control timeout changed.

Validation: 186 Node tests, the standalone Swift timing regression, Desktop app contract
check and a generic visionOS device build pass. Backend diagnostics pass 166 focused
reference/coordinator tests. Physical AVP timing and recovery remain pending: CoreDevice
reported the headset unavailable, so this native build has not been installed or tested
on the headset. After pose loss, release buttons and reselect the backend tracking mode
if it is paused; a stopped frontend session additionally requires Enable.
