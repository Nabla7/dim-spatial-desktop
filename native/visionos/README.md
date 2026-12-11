# Spatial Desktop native controller adapter (prototype)

This is Pim's existing Xcode project, now providing native Vision Pro head tracking and
PSVR2 Sense controller inputs to Spatial Desktop's existing teleoperation path. It is
saved in `dim-spatial-desktop/native/visionos` with the original Xcode repository's
commit history preserved. There is no released native package or alternate robot
command publisher. This directory is the canonical source; the December 12 build
has not been installed because the paired headset is unavailable.

**Native immersive scene rendering is now implemented as a prototype, with physical
acceptance now observed on the physical headset.** `SpatialScene.swift` renders the existing Spatial Desktop scene as
RealityKit meshes and textured panels in the native mixed ImmersiveSpace. JavaScript
retains scene/layout state, hit testing, controls and gateway connections. The installed
WebView still cannot render immersive WebXR; this uses RealityKit's stereo compositor.
On December 11, the user confirmed immersion and panel interaction. Real Sense L3 input
selected three-point tracking and measured G1 shoulder/elbow feedback confirmed both arms
moving in simulation. Intermittent input delivery gaps still caused tracking holds;
sustained reliability, real-robot operation and all bindings are not established by this check.

## Next headset run

1. Open `dimos-vr` on the paired physical Vision Pro. Both PSVR2 controllers must be on
   and paired in headset Bluetooth settings.
2. Native tracking starts when the app opens. Allow tracking and check that both cards have
   changing positions. WorldTrackingProvider supplies the head; AccessoryTrackingProvider
   supplies the named controller grips and aim rays from `latestAnchors`.
3. Open `https://Pims-MacBook-Pro-3.local:5443/apps/dim-spatial-desktop/` on the current
   Mac network. Use Spatial Desktop's **Control → Arm**, activate the policy if inactive,
   then **Headset → Enable**. Release grips, triggers and stick clicks once.
4. Use the backend's controller instructions shown in that panel. For the current HGPT
   integration: L3 enters/calibrates three-point tracking, R3 selects walking, sticks drive,
   grip/trigger control grippers, right primary face button records, and all four face
   buttons request the shared emergency stop. Native PSVR2 does not provide foot tracking.
5. Losing an individual pose neutralizes that hand and preserves the enabled session;
   release buttons and reselect the backend tracking mode if paused. Bridge loss, session reset, stop or background still
   disables teleop and requires explicit Enable again. The desktop's red E-STOP remains available.

The browser path is unchanged. Safari is not a substitute for native PSVR2 acquisition.

## Architecture

- `AccessoryTracker.swift`: a single ARKit session runs accessory and world providers.
  An identity entity in the immersive scene supplies the common coordinate origin.
  Spatial explicitly converts each accessory's `.grip` coordinate space, with correction
  `.none`, to that entity; the head uses the scene's ARKit world origin. Invalid, removed,
  rotation-only or low-accuracy controller poses are not sent as usable grip poses.
- Canonical GameController elements map to xr-standard trigger, grip, stick click, face
  and menu buttons. Apple's positive-up stick Y becomes WebXR positive-down Y. Missing
  required buttons/stick make the layout unavailable rather than guessing arbitrary aliases.
- Acquisition targets 60 Hz; diagnostic cards update at 10 Hz. Every snapshot carries
  session identity, increasing sequence, capture time, tracking age and layout readiness.
- `WebViewHost.swift`: bounded one-call-in-flight bridge with typed JavaScript arguments.
  Only the same-origin `/apps/dim-spatial-desktop/` page receives input, including a same-origin
  iframe. Document receipt time and same-device bridge delay are explicit.
- Spatial Desktop's `xr/native-provider.js` validates version 2 frames and routes them into
  existing `XRControls`. No navigator.xr emulation, renderer session fabrication, native
  robot RPCs or additional backend. Arming, leases, enable, calibration, neutral messages,
  input expiry and recording/mode/estop bindings remain with existing controls/backend.
- Closing tracking, backgrounding, provider loss and reconnects invalidate input. Frontend
  expiry also catches a stopped bridge. A frozen snapshot never gets a fresh tracking timestamp.

Frontend changes are on `feat/native-visionos-teleop` in the installed Spatial Desktop
repository. Its `docs/NATIVE_INPUT.md` specifies the contract. The frontend is deployed
through the normal Nix app build, not a sibling-source override. This native source checkpoint
is built with Xcode separately; distribution/signing automation remains unfinished.

## Build and installation

Xcode 26.2 (17C52), visionOS 26.2 SDK, deployment target 26.0. Preserve signing team
`NGVP7S5KH8` and bundle `pim.dimos-vr`. The connected physical headset runs visionOS 26.1.
Developer Mode and wireless pairing are already enabled; no developer strap is required.

```sh
xcodebuild -project dimos-vr.xcodeproj -scheme dimos-vr -configuration Debug \
  -destination 'id=00008112-0006216626C1A01E' -derivedDataPath DerivedData \
  -allowProvisioningUpdates build
xcrun devicectl device install app --device E8D10BD5-446D-51AB-8147-FB7F690986E7 \
  DerivedData/Build/Products/Debug-xros/dimos-vr.app --timeout 40
xcrun devicectl device process launch --terminate-existing \
  --device E8D10BD5-446D-51AB-8147-FB7F690986E7 pim.dimos-vr --timeout 20
```

## HTTPS and known platform limit

The development trust path accepts only this Mac's bundled public leaf certificate,
then validates hostname, expiry and server key usage. No private key is bundled and no
system trust settings or accept-all TLS handler are used. The current LAN IP is absent
from the SAN; use the hostname above. This temporary pin expires February 12, 2027.
Normal publicly trusted certificates use normal system trust.

Every explicit Open creates a fresh WebView, so failed HTTPS navigation cannot leave an
old HTTP document behind an HTTPS address. The Swift SDK's async navigation delegate is
`webView(_:respondTo:)`, not `didReceive async`. The native sandbox report
`Documents/browser-status.json` and the app's independent diagnostics both measured:

```json
{"origin":"https://pims-macbook-pro-3.local:5443","secure":true,"xrApi":true,"modes":{"immersive-vr":false,"immersive-ar":false}}
```

WebKit's upstream embedded-XR change is not proof it shipped on this installed OS.
The native RealityView is currently a tracking origin, not a robot renderer.

## Validation, 2026-12-11

- Signed device build, installation and launch passed for the native input adapter.
- Frontend suite: 168 tests passed, including native events through existing XRControls
  and the unchanged WebXR workflow; 47 focused controls/calibration checks passed after
  decoupling native delivery from rendering. Nix build and app contract check passed.
- A browser check clicked the real canvas Arm and Enable controls, delivered version-2
  native events through the live gateway, and observed all three points at the HGPT backend
  (last-receipt ages 6–7 ms). Freezing the input stopped XRControls. This used synthetic
  native samples and did not verify physical acquisition or actuator motion; the existing
  policy had already faulted. Evidence: `dimos/outputs/visionos-adapter-20261211/`.
- Physical PSVR2 grip conversion, button layout, head/controller alignment and complete
  headset-to-robot interaction have **not yet been verified**. A live controller sample
  from the wearer is needed. A compiled build is not hardware acceptance.
- The existing HGPT sim has shown feedback-expiry faults independently of this adapter.
  An instance had already faulted at 18:54; another faulted at 19:16 before native enable.
  Restarts restore the session but do not establish a fix. Two unused visionOS simulator
  instances (including Xcode's preview device set) were shut down; their causal contribution
  is unproven. No core, policy or safety-timeout changes were made for this adapter.

References: [Apple accessory sample](https://developer.apple.com/documentation/arkit/tracking-accessories-in-volumetric-windows),
[spatial controllers](https://developer.apple.com/documentation/gamecontroller/discovering-and-tracking-spatial-game-controllers-and-styli),
[coordinate conversion](https://developer.apple.com/documentation/realitykit/transforming-entities-between-realitykit-coordinate-spaces),
[WebKit upstream change](https://github.com/WebKit/WebKit/commit/6ddb5b994fb0e3f876780964a514517e5f056224).

## Detection repair, 19:35

The original bridge incorrectly compared URL host spelling. Device preferences contained
`Pims-MacBook-Pro-3.local`; the actual WKWebView URL contained lowercase
`pims-macbook-pro-3.local`. This blocked every snapshot before JavaScript. The new
DesktopOrigin helper normalizes host/scheme and effective default ports while retaining
same-origin protection. `tests/test_origin.swift` reproduces the old rejection and checks
that changed hosts, schemes and ports still fail. TLS certificate validation is unchanged.

The native app now opens its tracking space at launch; acquiring tracking never arms or
enables robot controls. Spatial Desktop's existing canvas offers Connect Headset / Start
Native Tracking via a WKScriptMessageHandler restricted to the loaded origin and app path.
Both UI paths use the same native tracking action. Head tracking starts independently of
controller discovery. Stop, background and dismissal retain their existing teardown.

A bounded native-input-status.json records actual/expected hosts, delivery, ARKit status,
controller inventory and head readiness, without storing pose trajectories. On-device and
frontend reports now both confirm headTracked=true, sequence increasing, state=delivered.
The raw GameController.controllers() inventory is empty, as is the spatial-controller list.
Physical controller acquisition/button mapping and actuator response remain pending; do
not call them verified. The user was asked whether both Sense controllers show Connected
in Vision Pro Bluetooth. The sim remained in live control/walk with no fault at this check.

Update 19:35: both real PSVR2 Sense controllers subsequently connected. The device report
lists both Spatial Controller devices, valid head plus two named grips, and frontend
active=true (63.6 ms maximum sample age). Physical acquisition and required button-layout
availability are now verified. Individual grip tracking can subsequently be lost; the
frontend now exposes per-hand tracking state/readiness. Robot motion/calibration remains
an operator acceptance check, not implied by valid acquisition.

## December 11 native scene adapter checkpoint

`SpatialScene.swift` is a presentation sink, with no robot topics, bindings or RPCs. The
separate bounded WKWebView scene request loop applies geometry/resources and snapshots;
RealityKit owns stereo projection. Native controller aim rays are supplied independently
of grips, and existing JavaScript Pointers handles panel interaction. Changes to sim,
DimOS core, robot control workers and policy freshness limits: none.

Limits and acceptance are documented in the frontend `docs/NATIVE_INPUT.md`. In particular,
custom shader effects, full clipping and RGB-D GPU reprojection are not equivalent yet.
Point clouds and texture resolution are bounded for this prototype. The 19:39 device
report verified old-version head/grip acquisition; it does not verify this new renderer
or the new sampling latency. The headset first reported a required passcode and then became unavailable to CoreDevice. The latest build (including incremental-load yielding and material caching) has not yet been installed.

Frontend acceptance at this checkpoint: controller aim/trigger events opened the real
Control canvas using the normal pointer handler; 177 Node tests passed. The exported
scene reached room layout without JavaScript errors. Physical immersion, textures,
button actuation and lower-latency accessory sampling are still unverified. Do not equate
these browser checks or a successful device build with on-headset acceptance.
