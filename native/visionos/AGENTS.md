# Native Spatial Desktop adapter prototype

Pim’s Xcode starter project is a temporary hardware probe for a future `dim-spatial-desktop/native/visionos` target. Read README.md for current scope, exact build command, validated results and outstanding hardware checks. Keep this a platform input adapter: reuse Spatial Desktop’s existing rendering, controls, gateway and backend; do not make a parallel teleoperation stack.

Current build supplies native head and named controller grip input to existing Spatial Desktop XRControls; physical acceptance remains pending. It now implements a prototype RealityKit scene sink for the existing frontend; physical immersive acceptance is pending. Read the current limitations in README.md. Accessory origin is not WebXR grip origin; ARKit world-reference transforms must not be mixed with immersive-space or head origins without explicit conversion. Native UI provides setup/diagnostics; robot controls belong to existing Spatial Desktop. Tracking must end on stop, dismissal and background. A build or simulator launch does not validate physical tracking or robot control.

No remote is configured. Preserve the initial commit, user signing team and untracked package state. Do not publish or select another signing account as a side effect of troubleshooting. All PR descriptions/comments must be one line unless Pim asks otherwise.
