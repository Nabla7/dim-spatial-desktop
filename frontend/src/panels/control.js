// Driving the robot from the panel. What is here depends on the blueprint (data/controls.js): a pad for
// each stream of velocity commands, a slider for each number a module reads, a "point at it" for each
// pose, a jog for joint commands, and a button for each RPC that needs nothing typed.
// Everything but STOP is dead until ARMED is on.
import {SIZE} from '../ui/holo.js';
import {Rect} from '../ui/rect.js';
import {gateway} from '../data/gateway.js';
import {hasPreview, taskOutput} from '../data/task-controls.js';
import {brief, words} from '../util.js';
import {FORM_ASK} from '../data/agents.js';
import {codingAgent} from './agent.js';
import {drawActionControls, openActions} from './context-actions.js';
import {openArmCalibration} from './arm-calibration.js';
import {openModule} from './module.js';
import {cameraScreens} from './screen.js';

export function openControl(app, {compact = false} = {}) {
  const id = 'control';
  if (app.dock.has(id)) { app.dock.close(id); return; }
  const controls = app.controls, state = {tab: null, jointTarget: null, pad: [0, 0], results: {}, targets: {}, asking: null, restartAt: null, restarting: false};
  const short = target => target.topic.replace(/^\//, '');

  async function restart() {
    if (state.restarting) return;
    if (state.restartAt === null || performance.now() - state.restartAt > 3000) {
      state.restartAt = performance.now(); panel.invalidate(); return;
    }
    state.restartAt = null; state.restarting = true; controls.disarm(); panel.invalidate();
    try {
      await gateway.relaunch();
      app.toast('Restarting the stack. Wait for fresh task status before activating.', 'info');
      await app.blueprint.pollActive();
    } catch (error) { app.toast(`Restart failed: ${error.message}`, 'danger'); }
    finally { state.restarting = false; panel.invalidate(); }
  }

  function drawTasks(ui, inner) {
    const tasks = controls.tasks;
    let y = inner.y;
    const note = (text, tone = 'muted') => { y += ui.wrap(text, new Rect(inner.x, y, inner.w, 0),
      {size: SIZE.sm, color: ui.tone(tone), maxLines: 4, lineHeight: 1.35}) + 10; };
    if (tasks.error) note(tasks.error, 'danger');
    if (!tasks.loaded) { note('Reading the coordinator’s task controls…'); return y - inner.y; }
    for (const task of tasks.tasks) {
      ui.heading(new Rect(inner.x, y, inner.w, 30), words(task.name), words(task.module.name)); y += 38;
      const value = task.value, fault = value?.fault_reason;
      if (task.error) note(task.error, 'danger');
      else if (value) {
        const status = value.control_state || value.state || (value.armed === true ? 'armed' : value.armed === false ? 'unarmed' : 'ready');
        const output = taskOutput(value);
        note([status, output, task.busy ? 'command pending' : ''].filter(Boolean).join(' · '), fault ? 'danger' : 'info');
        if (hasPreview(value)) {
          const p = value.preview;
          const phase = words(p.stage || value.commissioning || 'preview');
          if (p.stage === 'aligning' && p.posture_steps > 0) {
            note(`${phase} · ${Math.floor(100 * p.posture_step / p.posture_steps)}%`);
          } else if (p.direct_activation) {
            if (p.activation_pending) note('Checking standing balance');
            else if (p.stage === 'blending') note('Starting policy');
          } else {
            note(Number.isInteger(p.samples) ? `${phase} · ${p.samples} samples` : phase);
          }
          const blocked = value.dry_run === false && !p.policy_output_enabled ? p.engagement_blocked : p.activation_blocked;
          if (!p.activation_pending && blocked && blocked !== value.reason && blocked !== fault) note(blocked, 'warn');
        }
        if (value.reference_mode) note(`Mode: ${words(value.reference_mode)}${value.tracking_paused ? ' · tracking paused' : ''}`, 'info');
        if (value.reason && value.reason !== fault) note(value.reason, 'warn');
        if (fault) note(`${fault}. Restart the stack before activating.`, 'danger');
        const ages = ['feedback_age_ms', 'imu_age_ms'].filter(key => Number.isFinite(value[key]));
        if (ages.length) note(ages.map(key => `${words(key.replace('_age_ms', ''))} ${value[key].toFixed(0)} ms`).join(' · '));
      } else if (task.commands.status) note('Waiting for task status…');
      if (task.actionError) note(task.actionError, 'danger');
      const actions = tasks.lifecycle(task);
      for (const {method, label, enabled} of actions) {
        ui.button(new Rect(inner.x, y, inner.w, 48), label, () => tasks.invoke(task, method),
          {id: `task:${task.key}:${method}`, enabled,
            tone: ['arm', 'activate', 'engage_policy'].includes(method) ? 'primary' : 'warn', size: SIZE.sm}); y += 56;
      }
      if (!hasPreview(value) && task.commands.set_dry_run && typeof value?.dry_run === 'boolean') {
        ui.toggle(new Rect(inner.x, y, inner.w, 38), 'Dry run', value.dry_run,
          enabled => tasks.invoke(task, 'set_dry_run', {enabled}),
          {id: `task:${task.key}:dry-run`, enabled: tasks.canInvoke(task, 'set_dry_run')}); y += 46;
      }
      const modes = tasks.modeChoices(task);
      if (task.modeError) note(task.modeError, 'warn');
      for (let index = 0; index < modes.length; index += 2) {
        for (const [column, mode] of modes.slice(index, index + 2).entries()) {
          const width = (inner.w - 8) / 2;
          ui.button(new Rect(inner.x + column * (width + 8), y, width, 40), words(tasks.modeLabel(task, mode)),
            () => tasks.invoke(task, 'set_mode', {mode}),
            {id: `task:${task.key}:mode:${mode}`, on: value?.reference_mode === mode,
              enabled: tasks.canInvoke(task, 'set_mode'), size: SIZE.sm});
        }
        y += 48;
      }
      if (!actions.length) note('This task declares no activation controls. Its commands remain in the module RPC panel.');
      if (!controls.armed && !controls.estopLatched) note('Arm the controls above to enable task buttons.');
      ui.button(new Rect(inner.x, y, inner.w, 42), `ALL COMMANDS (${Object.keys(task.commands).length})`,
        () => openModule(app, task.module.id, {taskName: task.name}), {id: `task:${task.key}:commands`, size: SIZE.sm, tone: 'info'}); y += 50;
      y += 12;
    }
    return y - inner.y;
  }

  async function run(action) {
    const key = `${action.module.id}.${action.rpc.name}`;
    state.results[key] = {pending: true}; panel.invalidate();
    try {
      const answer = await gateway.callRpc(action.module.id, action.rpc.name, action.kwargs);
      state.results[key] = {ok: !!answer.ok, at: performance.now()};
      app.toast(answer.ok ? `${action.rpc.name}: ${answer.result == null ? 'done' : brief(answer.result, 90).replace(/\s+/g, ' ')}` : `${action.rpc.name} failed: ${String(answer.error).split('\n').pop()}`, answer.ok ? 'ok' : 'danger');
    } catch (error) { state.results[key] = {ok: false, at: performance.now()}; app.toast(`${action.rpc.name} failed: ${error.message}`, 'danger'); }
    panel.invalidate();
  }

  // What a number on a command stream means is in the code that reads it. A coding agent reads that code and
  // sets the slider up: its range, and whether the value stays where set or acts only while it keeps arriving.
  async function askStream(target) {
    const agent = codingAgent(app);
    if (!agent) { app.toast('No coding agent can be reached (Claude Code or Codex on this machine).', 'warn'); return; }
    if (agent.busy) { app.toast(`${agent.name} is busy with another turn.`, 'warn'); return; }
    state.asking = target.key; panel.invalidate();
    try {
      const readers = app.blueprint.modules.filter(module => module.streams.some(stream => stream.key === target.key && stream.direction !== 'out'));
      const text = await agent.ask([
        FORM_ASK,
        'Say what one command stream of the running DimOS blueprint expects, for the slider that will publish on it. Do not publish anything and do not call an RPC. Read the handler of this stream in the dimos checkout.',
        `Stream: ${target.topic} (${target.type})`,
        `Read by: ${readers.map(module => `${module.cls} as its stream "${module.streams.find(stream => stream.key === target.key).name}"`).join('; ')}`,
        'Answer with one JSON object and nothing else: {"meaning": "<what the number does, with its unit, in one sentence>", "kind": "<setpoint when the value stays in effect, rate when it acts only while it keeps arriving>", "min": <smallest valid value>, "max": <largest valid value>}',
      ].join('\n'));
      const answer = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
      if (Number.isFinite(answer.min) && Number.isFinite(answer.max) && answer.max > answer.min) controls.setRange(target, answer.min, answer.max);
      controls.setMode(target, {hold: answer.kind === 'rate', note: `${String(answer.meaning || '').trim()} (${agent.name} read the code)`});
      controls.values.delete(target.key); target.lowText = target.highText = undefined;
    } catch (error) { app.toast(`${agent.name} could not say: ${error.message}`, 'warn'); }
    state.asking = null; panel.invalidate();
  }

  function drawDrive(ui, area) {
    const target = controls.drive, armed = controls.armed && !controls.xr.ownsInputs;
    if (controls.drives.length > 1) {
      const index = controls.drives.indexOf(target), row = area.cutTop(48, 8);
      ui.text('Sends to', row.x, row.cy, {size: SIZE.sm, color: ui.tone('muted')});
      ui.button(new Rect(row.x + 90, row.y, row.w - 90, row.h), short(target), () => { controls.selectDrive(controls.drives[(index + 1) % controls.drives.length].key); }, {id: 'drive:target', size: SIZE.sm, tone: 'muted', sub: `${index + 1} of ${controls.drives.length} · ${target.type.split('.')[1]} → ${target.readers.map(words).join(', ')}`});
    } else {
      ui.text(`${target.topic}  →  ${target.readers.map(words).join(', ')}`, area.x, area.cutTop(26, 6).cy, {size: SIZE.xs, family: 'mono', color: ui.tone('muted'), max: area.w});
    }
    const blocked = armed && controls.blocked;
    if (blocked) { const used = ui.wrap(blocked, new Rect(area.x, area.y, area.w, 0), {size: SIZE.xs, color: ui.tone('warn'), maxLines: 3, lineHeight: 1.4}); area.cutTop(used + 8, 0); }
    if (target.writers.length) ui.text(`${target.writers.map(words).join(', ')} also writes this stream: the two will compete`, area.x, area.cutTop(22, 6).cy, {size: SIZE.xs - 1, family: 'mono', color: ui.tone('warn'), max: area.w});
    const size = Math.min(area.w, Math.max(180, area.h - 250)), pad = new Rect(area.cx - size / 2, area.y, size, size);
    area.cutTop(size, 10);
    ui.pad(pad, state.pad, (x, y) => {
      state.pad = [x, y];
      // Up is forward. Sideways turns the robot, or slides it when strafing is on.
      controls.setInput('pad', y, controls.strafe ? -x : 0, controls.strafe ? 0 : -x);
    }, {id: 'pad', enabled: armed, tone: armed ? 'primary' : 'muted', labels: ['FWD', controls.strafe ? 'RIGHT' : 'TURN R', 'BACK', controls.strafe ? 'LEFT' : 'TURN L']});
    const [vx, vy, wz] = controls.command, moving = controls.moving;
    ui.text(`v ${(vx * controls.speed.linear).toFixed(2)}  ${(vy * controls.speed.linear).toFixed(2)} m/s    ω ${(wz * controls.speed.angular).toFixed(2)} rad/s`, area.cx, area.cutTop(24, 6).cy, {size: SIZE.sm, family: 'mono', color: ui.tone(moving ? 'fg' : 'muted'), align: 'center'});
    ui.toggle(area.cutTop(36, 6), 'Sideways slides (holonomic base)', controls.strafe, on => { controls.strafe = on; }, {id: 'strafe'});
    const speeds = controls.motionSpeeds, linear = speeds.settings[speeds.drive.linear], angular = speeds.settings[speeds.drive.angular];
    ui.text(speeds.provider ? 'Shared speed' : 'Top speed', area.x, area.y + 18, {size: SIZE.sm, color: ui.tone('muted')});
    ui.slider(new Rect(area.x + 130, area.y, area.w - 130, 36), controls.speed.linear, linear?.min ?? 0.05, linear?.max ?? 1.5, value => controls.setDriveSpeed('linear', value), {id: 'speed:linear', enabled: !speeds.provider || (armed && speeds.ready), step: 0.05, format: value => `${value.toFixed(2)} m/s`});
    area.cutTop(40, 0);
    ui.text(speeds.provider ? 'Shared turn' : 'Top turn', area.x, area.y + 18, {size: SIZE.sm, color: ui.tone('muted')});
    ui.slider(new Rect(area.x + 130, area.y, area.w - 130, 36), controls.speed.angular, angular?.min ?? 0.1, angular?.max ?? 2.5, value => controls.setDriveSpeed('angular', value), {id: 'speed:angular', enabled: !speeds.provider || (armed && speeds.ready), step: 0.05, format: value => `${value.toFixed(2)} rad/s`});
    area.cutTop(44, 0);
    ui.wrap(armed ? 'Hold the pad, or keys W S (forward, back), A D (turn), Q E (slide). Space stops. In a headset: left stick moves, right stick turns.' : controls.xr.ownsInputs ? 'Headset mode owns the sticks. Stop headset arms to use this pad.' : 'Arm the controls to drive.', area, {size: SIZE.xs, color: ui.tone('muted', 0.85), maxLines: 3, lineHeight: 1.45});
    if (moving) panel.invalidate();
  }

  function drawHeadset(ui, area) {
    const startY = area.y;
    const xr = controls.xr, owns = xr.ownsInputs;
    if (app.nativeInput?.available && !app.nativeInput.active) {
      ui.button(area.cutTop(48, 12), 'START NATIVE TRACKING', () => app.nativeInput.requestTracking(),
        {id: 'native:start', icon: 'vr', tone: 'primary', size: SIZE.sm});
      const height = ui.wrap(app.nativeInput.reason, new Rect(area.x, area.y, area.w, 0),
        {size: SIZE.sm, color: ui.tone('muted'), maxLines: 5});
      area.cutTop(height + 12, 0);
    }
    if (xr.binding?.body && !app.nativeInput?.available) {
      ui.toggle(area.cutTop(40, 8), 'Require body tracking on XR entry', app.xr.requireBodyTracking, on => {
        app.xr.requireBodyTracking = on; app.xr.dispatchEvent(new Event('change'));
      }, {id: 'xr:require-body', enabled: !app.xr.presenting && !app.xr.entering});
      const request = app.xr.lastSessionRequest;
      const note = request?.error ? `${request.error.name}: ${request.error.message}` : app.xr.presenting
        ? 'Exit XR to change the requirement for your next session.'
        : 'Enable this, then press MIXED or VR. The browser must provide body tracking or report why it cannot.';
      const used = ui.wrap(note, new Rect(area.x, area.y, area.w, 0), {size: SIZE.xs, color: ui.tone(request?.error ? 'danger' : 'muted'), maxLines: 6});
      area.cutTop(used + 12, 0);
    }
    if (xr.calibration.available) ui.button(area.cutTop(44, 10), 'ARM CALIBRATION', () => openArmCalibration(app, panel),
      {id: 'xr:calibration', tone: 'primary', size: SIZE.sm, sub: 'Shoulders · neutral · reach · saved profiles'});
    const headsetLabel = xr.binding?.body ? 'HEADSET' : 'HEADSET ARMS';
    ui.button(area.cutTop(48, 12), xr.busy ? 'CONNECTING…' : xr.enabled ? `STOP ${headsetLabel}` : `ENABLE ${headsetLabel}`,
      () => owns ? xr.stop() : xr.start(), {id: 'xr:enable', enabled: owns || (controls.armed && xr.inputActive), tone: owns ? 'warn' : 'primary', on: owns, size: SIZE.sm});
    const note = !controls.armed ? 'Arm the controls first.' : !xr.inputActive ? (app.nativeInput?.available ? app.nativeInput.reason : 'Enter VR or MIXED to use tracked controllers.') :
      xr.error || (xr.busy ? `Connecting: ${xr.startupStage || 'starting'}…` : null) || (!xr.enabled ? 'Enable to select headset input for the robot.' : 'Headset input selected. Use the backend controls described below.');
    const used = ui.wrap(note, new Rect(area.x, area.y, area.w, 0), {size: SIZE.sm, color: ui.tone(xr.error ? 'danger' : 'muted'), maxLines: 3});
    area.cutTop(used + 16, 0);
    if (xr.binding?.body) {
      const count = xr.bodyTracking.jointCount;
      const unavailable = xr.inputSession?.enabledFeatures && ![...xr.inputSession.enabledFeatures].includes('body-tracking');
      const status = unavailable ? 'NOT ENABLED IN THIS XR SESSION' : !xr.enabled ? 'OFF' : count ? `${count} JOINTS RECEIVED` : 'NO JOINTS RECEIVED';
      ui.text(`BODY · ${status}`, area.x, area.cutTop(30, 6).cy, {size: SIZE.sm, color: ui.tone(count ? 'ok' : 'muted'), max: area.w});
    }
    for (const side of ['left', 'right']) {
      const hand = xr.hands[side], hands = xr.enabled && xr.mode === 'hands';
      const nativeHand = app.nativeInput?.controllerStates?.find(input => input.side === side);
      const status = !xr.enabled ? (app.nativeInput?.available ? nativeHand?.gripTracked ? 'GRIP TRACKED' : nativeHand ? 'GRIP NOT TRACKED' : 'NOT CONNECTED' : 'OFF')
        : !hand.tracked ? 'NO TRACKING' : hands ? 'HAND TRACKED' : !hand.released ? 'RELEASE GRIP / TRIGGER' : hand.engaged ? 'GRIP HELD' : 'CONTROLLER TRACKED';
      ui.text(`${side.toUpperCase()} · ${status}`, area.x, area.cutTop(30, 6).cy, {size: SIZE.sm, color: ui.tone(hand.engaged || (hands && hand.tracked) ? 'ok' : 'muted'), max: area.w});
    }
    // A gamepad the browser has, and the buttons it says are down: what the page reads of it can be seen.
    for (const pad of app.pointers.padInfo) {
      const pressed = pad.pressed.length ? ` · BUTTON ${pad.pressed.join(', ')}` : '';
      ui.text(`GAMEPAD · ${pad.id}${pressed}`, area.x, area.cutTop(30, 6).cy, {size: SIZE.sm, color: ui.tone(pad.hands ? 'ok' : 'warn'), max: area.w});
    }
    const usesHands = xr.enabled ? xr.mode === 'hands' : [...(xr.inputSession?.inputSources ?? [])].some(input => input.hand);
    const help = xr.help || (usesHands ? 'Point with your hands. Gamepad triggers (ZL / ZR) or the primary face button select panels without pinching. Shoulder buttons grab panels in desktop mode.\n\nAfter enabling teleop, release all buttons, then use the robot’s enable control. Panel clicks stay with the desktop until released. STOP or making controls SAFE returns to desktop interaction.' :
      'Controller poses and buttons go to the selected backend, which defines arm engagement, mode switches and gripper controls. Follow its controller instructions. STOP or making controls SAFE ends headset input.');
    const height = ui.wrap(help, new Rect(area.x, area.y + 8, area.w, 0), {size: SIZE.sm, maxLines: 24, lineHeight: 1.45});
    area.cutTop(height + 24, 0);
    const choices = xr.binding?.selector?.rpcs.find(rpc => rpc.name === 'select_teleop_source')?.params.find(param => param.name === 'source')?.choices || [];
    for (const source of choices.filter(source => source !== 'webxr' && source !== 'hands')) ui.button(area.cutTop(40, 8), `USE ${String(source).toUpperCase()} INPUT`, () => xr.selectSource(source), {id: `xr:source:${source}`, enabled: controls.armed && !xr.busy, tone: 'muted', size: SIZE.sm});
    return area.y - startY;
  }

  function drawSet(ui, inner) {
    let y = inner.y;
    const armed = controls.armed;
    const speeds = controls.motionSpeeds;
    for (const [name, setting] of Object.entries(speeds.settings)) {
      ui.text(`${setting.label || name} · shared`, inner.x, y + 14, {size: SIZE.md, weight: 500, max: inner.w});
      ui.slider(new Rect(inner.x, y + 26, inner.w, 36), setting.value, setting.min, setting.max, value => speeds.set(name, value), {id: `speed:${name}`, enabled: armed && speeds.ready, step: 0.01, format: value => `${value.toFixed(2)} ${setting.unit || ''}`});
      y += 72; ui.hair(inner.x, y - 2, inner.r, y - 2);
    }
    for (const target of controls.settingNumbers) {
      const mode = controls.mode(target), hold = !!mode.hold, [low, high] = controls.ranges[target.key] || (hold ? [-1, 1] : controls.range(target));
      const value = controls.values.get(target.key) ?? (hold ? 0 : low), asking = state.asking === target.key;
      ui.text(short(target), inner.x, y + 14, {size: SIZE.md, weight: 500, max: inner.w - 190});
      ui.text(`→ ${target.readers.map(words).join(', ')}`, inner.x, y + 36, {size: SIZE.xs - 1, family: 'mono', color: ui.tone('muted'), max: inner.w - 190});
      // The stream says only "a number": the range it makes sense in is the user's to give, or an agent's to read from the code.
      ui.text('range', inner.r - 178, y + 22, {size: SIZE.xs - 1, family: 'mono', color: ui.tone('muted')});
      ui.field(new Rect(inner.r - 130, y + 4, 60, 34), target.lowText ?? String(low), {id: `low:${target.key}`, family: 'mono', numeric: true, onInput: text => { target.lowText = text; controls.setRange(target, Number(text), high); }, onSubmit: () => { target.lowText = undefined; }});
      ui.field(new Rect(inner.r - 64, y + 4, 60, 34), target.highText ?? String(high), {id: `high:${target.key}`, family: 'mono', numeric: true, onInput: text => { target.highText = text; controls.setRange(target, low, Number(text)); }, onSubmit: () => { target.highText = undefined; }});
      y += 50;
      if (mode.note) y += ui.wrap(mode.note, new Rect(inner.x, y, inner.w, 0), {size: SIZE.xs, color: ui.tone('muted', 0.95), lineHeight: 1.4, maxLines: 4}) + 6;
      const format = next => (target.type === 'std_msgs.Float32' ? next.toFixed(3) : String(Math.round(next)));
      if (hold) {
        // A rate: in effect while the slider is held, zero when it is let go.
        ui.slider(new Rect(inner.x, y, inner.w, 36), Math.min(high, Math.max(low, value)), low, high, next => controls.holdNumber(target, next), {id: `set:${target.key}`, enabled: armed, tone: armed ? 'alt' : 'muted', onRelease: () => controls.releaseNumber(target), format});
      } else {
        ui.slider(new Rect(inner.x, y, inner.w, 36), Math.min(high, Math.max(low, value)), low, high, next => controls.setNumber(target, next), {id: `set:${target.key}`, enabled: armed, tone: armed ? 'primary' : 'muted', onRelease: () => controls.release(target), format});
      }
      y += 42;
      const row = new Rect(inner.x, y, inner.w, 30);
      ui.chips(row.cutLeft(230, 10), [['set', 'STAYS SET'], ['hold', 'WHILE HELD']], hold ? 'hold' : 'set', next => { controls.setMode(target, {hold: next === 'hold'}); controls.values.delete(target.key); }, {id: `mode:${target.key}`, size: SIZE.xs - 2, tone: hold ? 'alt' : 'primary'});
      ui.button(row.cutLeft(Math.min(row.w, 200), 0), asking ? 'READING THE CODE…' : 'ASK WHAT IT EXPECTS', () => askStream(target), {id: `ask:${target.key}`, size: SIZE.xs - 2, tone: 'agent', icon: 'agent', enabled: !state.asking});
      y += 40; ui.hair(inner.x, y - 2, inner.r, y - 2);
      if (asking) panel.invalidate();
    }
    for (const target of controls.switches) {
      const row = new Rect(inner.x, y, inner.w, 46);
      ui.toggle(row, `${short(target)}  → ${target.readers.map(words).join(', ')}`, !!controls.values.get(target.key), on => controls.setSwitch(target, on), {id: `switch:${target.key}`, enabled: armed});
      y += 50; ui.hair(inner.x, y - 2, inner.r, y - 2);
    }
    return y - inner.y;
  }

  function drawNavigate(ui, inner) {
    let y = inner.y;
    const enabled = controls.canNavigate;
    const note = controls.aiming ? 'Click the floor to send one goal. Dragging never sends a goal.'
      : 'Choose a goal input, then click the floor. In a headset, point and press the primary button.';
    y += ui.wrap(enabled ? note : 'Arm the controls and show the live map to navigate. Stop headset arms first.',
      new Rect(inner.x, y, inner.w, 0), {size: SIZE.sm, color: ui.tone(controls.aiming ? 'warn' : 'muted'), maxLines: 4, lineHeight: 1.4}) + 16;
    for (const target of controls.goals) {
      const aiming = controls.aiming === target;
      ui.text(short(target), inner.x, y + 16, {size: SIZE.sm, family: 'mono', max: inner.w}); y += 30;
      ui.text(`${target.type.split('.')[1]} → ${target.readers.map(words).join(', ')}`, inner.x, y + 12,
        {size: SIZE.xs, color: ui.tone('muted'), max: inner.w}); y += 28;
      ui.button(new Rect(inner.x, y, inner.w, 44), aiming ? 'CANCEL FLOOR PICK' : 'CLICK FLOOR TO NAVIGATE',
        () => controls.aim(target), {id: `aim:${target.key}`, size: SIZE.sm, on: aiming, tone: aiming ? 'warn' : 'primary', enabled}); y += 56;
      if (target.writers.length) y += ui.wrap(`Also written by ${target.writers.map(words).join(', ')}. Prefer the operator click input.`,
        new Rect(inner.x, y, inner.w, 0), {size: SIZE.xs, color: ui.tone('warn'), maxLines: 3}) + 8;
    }
    y += ui.wrap('A sent goal is handled by the blueprint navigator. Cancel floor pick only cancels your next click.',
      new Rect(inner.x, y, inner.w, 0), {size: SIZE.xs, color: ui.tone('muted'), maxLines: 3, lineHeight: 1.4});
    return y - inner.y;
  }

  function drawJoints(ui, area) {
    const armed = controls.armed, target = controls.joints.find(entry => entry.key === state.jointTarget) || controls.joints[0], index = controls.joints.indexOf(target);
    controls.watchJoints(true);
    const via = `${target.kind === 'rpc' ? 'an RPC of' : 'a stream to'} ${target.readers.map(words).join(', ')}`;
    if (controls.joints.length > 1) {
      const row = area.cutTop(48, 8);
      ui.text('Sends to', row.x, row.cy, {size: SIZE.sm, color: ui.tone('muted')});
      ui.button(new Rect(row.x + 90, row.y, row.w - 90, row.h), target.label, () => { state.jointTarget = controls.joints[(index + 1) % controls.joints.length].key; state.targets = {}; }, {id: 'joint:target', size: SIZE.sm, tone: 'muted', sub: `${index + 1} of ${controls.joints.length} · ${via}`});
    } else ui.text(`${target.label}  ·  ${via}`, area.x, area.cutTop(26, 6).cy, {size: SIZE.xs, family: 'mono', color: ui.tone('muted'), max: area.w});
    const current = controls.jointState;
    if (!current) { ui.empty(area, controls.states?.length ? 'Waiting for the joint states…' : 'No module publishes joint states, so there is nothing to jog from.'); return; }
    const robot = app.layers.list().find(layer => layer.kind === 'robot'), limits = robot?.jointLimits || {}, refused = target.refused || {};
    ui.text(`measured on ${current.topic} (blue tick) · drag or step to command one joint`, area.x, area.cutTop(22, 4).cy, {size: SIZE.xs - 1, family: 'mono', color: ui.tone('muted'), max: area.w});
    // Joints the target accepted or was not asked about come first; the ones it refused sink to the end.
    const order = current.names.map((name, joint) => ({name, joint})).sort((a, b) => Number(!!refused[a.name]) - Number(!!refused[b.name]));
    ui.scroll(area, 'joints', inner => {
      let y = inner.y;
      for (const {name, joint} of order) {
        const measured = current.positions[joint] ?? 0, limit = limits[name] || {}, low = limit.lower ?? -Math.PI, high = limit.upper ?? Math.PI, line = new Rect(inner.x, y, inner.w, 66);
        const no = refused[name], wanted = state.targets[name], value = wanted ?? measured, enabled = armed && !no;
        const send = next => { const clamped = Math.min(high, Math.max(low, next)); state.targets[name] = clamped; controls.jog(target, name, clamped); };
        ui.text(name, line.x, line.y + 14, {size: SIZE.sm, family: 'mono', color: ui.tone(no ? 'muted' : 'fg'), max: line.w - 200});
        ui.text(no ? no : `${measured.toFixed(3)}${wanted === undefined ? '' : `  →  ${wanted.toFixed(3)}`} rad`, line.r, line.y + 14, {size: SIZE.xs, family: 'mono', align: 'right', color: ui.tone(no ? 'warn' : 'info'), max: no ? line.w * 0.6 : 200});
        const step = (high - low) / 60;
        ui.button(new Rect(line.x, line.y + 28, 38, 32), '', () => send(value - step), {id: `j-:${name}`, icon: 'minus', enabled});
        ui.button(new Rect(line.r - 38, line.y + 28, 38, 32), '', () => send(value + step), {id: `j+:${name}`, icon: 'plus', enabled});
        ui.slider(new Rect(line.x + 46, line.y + 26, line.w - 92, 36), Math.min(high, Math.max(low, value)), low, high, send, {id: `j:${name}`, enabled, tone: enabled ? 'primary' : 'muted', mark: measured, format: () => ''});
        y += 70; ui.hair(inner.x, y - 2, inner.r, y - 2);
      }
      return y - inner.y;
    });
  }

  // What the modules report about themselves: one line each, the fields that fit.
  function drawStatus(ui, area) {
    for (const entry of controls.statuses.slice(0, 4)) {
      const line = area.cutTop(22, 2), value = entry.value;
      const label = ui.text(words(entry.module.name), line.x, line.cy, {size: SIZE.xs - 1, family: 'mono', color: ui.tone('muted')});
      const fields = value && typeof value === 'object' ? Object.entries(value).filter(([, field]) => field !== '' && field !== null && typeof field !== 'object') : [];
      let x = line.x + label + 12;
      if (entry.error) ui.text(String(entry.error).split('\n').pop(), x, line.cy, {size: SIZE.xs - 1, family: 'mono', color: ui.tone('danger'), max: line.r - x});
      for (const [key, field] of fields) {
        const text = typeof field === 'boolean' ? key : `${key} ${typeof field === 'number' && !Number.isInteger(field) ? field.toFixed(3) : field}`;
        const width = ui.measure(text, SIZE.xs - 1, 400, 'mono');
        if (x + width > line.r) break;
        ui.text(text, x, line.cy, {size: SIZE.xs - 1, family: 'mono', color: ui.tone(typeof field === 'boolean' ? (field ? 'ok' : 'muted') : 'fg', typeof field === 'boolean' && !field ? 0.55 : 1)});
        x += width + 14;
      }
    }
    area.cutTop(6, 0);
  }

  function drawActions(ui, inner) {
    let y = inner.y;
    const armed = controls.armed, width = (inner.w - 10) / 2;
    controls.actions.forEach((action, index) => {
      const cell = new Rect(inner.x + (index % 2) * (width + 10), y, width, 58), key = `${action.module.id}.${action.rpc.name}`, result = state.results[key];
      const recent = result && !result.pending && performance.now() - result.at < 2500;
      ui.button(cell, action.rpc.name, () => run(action), {id: `act:${key}`, size: SIZE.sm, enabled: armed && !result?.pending, tone: action.rpc.skill ? 'alt' : recent ? (result.ok ? 'ok' : 'danger') : 'primary', on: !!result?.pending,
        sub: `${action.pinned ? '★ ' : ''}${Object.keys(action.kwargs).length ? Object.values(action.kwargs).map(value => typeof value === 'string' ? value.split('/').pop() : brief(value, 24)).join(', ') : words(action.module.name)}`});
      if (recent) panel.invalidate();
      if (index % 2 === 1 || index === controls.actions.length - 1) y += 66;
    });
    return y - inner.y;
  }

  // Keep the shared input owner and stop button in view during a routine.
  // Dock.swap disposes the old canvas, including any held pad or slider.
  function resize() {
    if (panel.closing || app.dock.get(id) !== panel) return;
    compact = !compact;
    panel = build();
    app.dock.swap(panel);
  }

  function header(panel) {
    panel.tools = [
      ...(!compact && controls.contextual.available ? [{id: 'routines', label: 'ROUTINES', onClick: () => openActions(app)}] : []),
      {id: 'size', label: compact ? 'EXPAND' : 'COMPACT', onClick: resize},
    ];
    panel.tag = controls.estopLatched ? 'E-STOP' : controls.armed ? 'ARMED' : compact ? 'OFF' : 'INPUTS OFF';
  }

  function draw(ui, content) {
    const armed = controls.armed;
    if (!armed) state.targets = {};
    if (!app.blueprint.running) { ui.empty(content, 'No blueprint is running.', 'Its controls appear here when one is.'); return; }
    const top = content.cutTop(52, 12);
    ui.button(top.cutRight(150, 10), 'E-STOP', () => controls.stop(), {id: 'stop', icon: 'stop', tone: 'danger', on: true});
    const home = controls.armHome;
    if (home?.provider) {
      const returning = home.active;
      ui.button(top.cutRight(returning ? 137 : 114, 10), returning ? 'CANCEL HOME' : 'HOME',
        () => returning ? home.cancel() : home.start(), {id: 'arms:home', enabled: returning || home.enabled,
          icon: returning ? null : 'home', tone: returning ? 'warn' : 'primary', size: SIZE.xs});
    }
    const label = compact && home?.provider ? 'DISARM'
      : compact || home?.provider ? 'DISARM INPUT' : 'ARMED · press to disable input';
    ui.button(top, armed ? label : home?.provider ? 'ARM INPUT' : 'ARM THE CONTROLS', () => controls.arm(!armed), {id: 'arm', tone: armed ? 'warn' : 'primary', on: armed, icon: armed ? 'warn' : null, enabled: controls.any && !controls.estopLatched});
    if (compact) {
      const task = controls.tasks.tasks.find(t => t.error || t.value?.fault_reason) || controls.tasks.tasks[0];
      const fault = controls.estopStatus || controls.tasks.error || task?.error || task?.value?.fault_reason || home?.error || controls.blocked;
      const mode = task?.value?.control_state || task?.value?.state;
      const tracker = typeof task?.value?.tracker === 'string' ? words(task.value.tracker) : '';
      const output = taskOutput(task?.value);
      const hints = [tracker || (mode && words(mode).toUpperCase()), output, controls.xr.ownsInputs ? 'Headset' : ''].filter(Boolean);
      const info = home?.message || hints.join('  ·  ') || (armed ? 'Use the highlighted action or expand controls' : 'Expand for tasks and drive controls');
      const actions = controls.contextual.available;
      const status = actions ? content.cutTop(40, 5) : content;
      const screens = actions && !fault && cameraScreens(app);
      if (screens) ui.button(status.cutRight(117, 6), screens.label, screens.toggle, {id: 'screens', size: SIZE.xs});
      ui.wrap(fault || info, status, {size: SIZE.xs, color: ui.tone(fault ? 'danger' : 'fg'), maxLines: 2});
      if (actions) drawActionControls(app, ui, content);
      return;
    }
    if (controls.estopStatus) {
      const used = ui.wrap(controls.estopStatus, new Rect(content.x, content.y, content.w, 0), {size: SIZE.xs, color: ui.tone('danger'), maxLines: 4});
      content.cutTop(used + 8, 0);
    }
    if (home?.message) {
      const used = ui.wrap(home.message, new Rect(content.x, content.y, content.w, 0), {size: SIZE.xs, color: ui.tone(home.error ? 'warn' : 'primary'), maxLines: 3});
      content.cutTop(used + 8, 0);
    }
    const confirmingRestart = state.restartAt !== null && performance.now() - state.restartAt < 3000;
    if (confirmingRestart) panel.invalidate();
    ui.button(content.cutTop(38, 10), state.restarting ? 'RESTARTING…' : confirmingRestart ? 'CONFIRM RESTART' : 'RESTART STACK', restart,
      {id: 'restart-stack', tone: 'warn', size: SIZE.xs, enabled: !state.restarting && app.blueprint.phase === 'running'});
    if (!controls.any) { ui.empty(content, 'This blueprint reads no command streams and has no simple RPCs.'); return; }
    if (controls.statuses.length) drawStatus(ui, content);
    const tabs = [
      ['tasks', 'TASKS', controls.tasks.providers.length],
      ['headset', 'HEADSET', controls.xr.available ? 1 : 0],
      ['navigate', 'NAVIGATE', controls.goals.length], ['drive', 'DRIVE', controls.drives.length],
      ['set', 'SET', controls.numbers.length + controls.switches.length],
      ['joints', 'JOINTS', controls.joints.length], ['actions', 'ACTIONS', controls.actions.length],
    ].filter(([, , count]) => count > 0);
    if (!tabs.length) {
      ui.button(content.cutTop(58), 'Nearby actions and routines', () => openActions(app), {id: 'context', icon: 'play'}); return;
    }
    if (!tabs.some(([key]) => key === state.tab)) state.tab = tabs[0][0];
    ui.chips(content.cutTop(36, 12), tabs.map(([key, label, count]) => [key, `${label} ${count}`]), state.tab, tab => { state.tab = tab; }, {id: 'tab', size: SIZE.xs});
    if (state.tab !== 'joints') controls.watchJoints(false);
    if (state.tab === 'tasks') ui.scroll(content, 'tasks', inner => drawTasks(ui, inner));
    else if (state.tab === 'headset') ui.scroll(content, 'headset', inner => drawHeadset(ui, inner));
    else if (state.tab === 'drive') drawDrive(ui, content);
    else if (state.tab === 'joints') drawJoints(ui, content);
    else ui.scroll(content, state.tab, inner => state.tab === 'navigate' ? drawNavigate(ui, inner) : state.tab === 'set' ? drawSet(ui, inner) : drawActions(ui, inner));
  }

  function build() {
    const next = app.panel({
      id, title: 'Control', glyph: 'robot', width: compact ? 0.33 : 0.46,
      height: compact ? (controls.contextual.available ? 0.23 : 0.13) : app.dock.sideHeight(0.66), onClose: () => app.dock.close(id), draw,
    });
    header(next);
    const update = () => { header(next); next.invalidate(); }, opts = {signal: next.signal};
    for (const type of ['change', 'drive', 'joints', 'status']) controls.addEventListener(type, update, opts);
    app.xr.addEventListener('change', update, opts);
    controls.contextual.addEventListener?.('change', update, opts);
    app.dock.addEventListener?.('change', update, opts);
    next.onDispose = () => {
      if (next !== panel) return; // replaced in this same open panel
      controls.disarm('Control panel closed'); controls.watchStatus(false);
    };
    return next;
  }

  let panel = build();
  controls.watchStatus(true, () => !compact);
  return app.dock.open(panel, 'right');
}
