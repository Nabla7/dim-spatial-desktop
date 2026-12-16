// Spatial selection, visual authoring and explicit review share one owner.
import {bindingPreview, groupOffers, nearbyRoutines, preview, regionSamples, sampleGrid, sameStep} from '../data/context-actions.js';
import {draftPlan, objectOptions, step, title} from '../data/routine-editor.js';
import {addOption, draftHeader, drawBuilder} from './routine-builder.js';
import {SIZE} from '../ui/holo.js';
import {words} from '../util.js';

const DECK = 'context:deck', PANEL = 'routines';
const key = o => o.verb + ':' + o.target;
const source = c => c?.source === 'simulator_truth' ? 'SIM TRUTH' : words(c?.source || 'observing').toUpperCase();
const distance = offer => Number.isFinite(offer?.distance_m) ? offer.distance_m.toFixed(2) + ' m' : '';
const detail = (ui, box, message, tone = 'muted', size = SIZE.xs) =>
  ui.text(message || '', box.x, box.cy, {size, family: 'mono', color: ui.tone(tone), max: box.w});

// The action can disappear from the live menu during execution. Preserve
// human names for the object and its destination when showing that step.
function describe(model, index) {
  const {context, run, stepNames} = model;
  const step = run.steps[index];
  if (!step) return '';
  const offer = context.offers.find(o => sameStep(o, step));
  const objects = context.objects || [];
  const name = stepNames?.[index] || offer?.object_name
    || objects.find(o => o.target === step.target)?.name;
  if (name) return title(step.verb) + ' · ' + name;
  for (const object of objects) {
    for (const [role, target] of Object.entries(object.destinations || {})) {
      if (target === step.target) return title(step.verb) + ' · ' + object.name + ' → ' + title(role);
    }
  }
  return title(step.verb) + ' · ' + step.target.split('/').map(title).join(' → ');
}

// A lift receipt and a later transport can both have current grip readings.
// Prefer the active controller's step while it is making progress.
function progress(model) {
  if (model.stale) return 'Waiting for an update';
  // A receipt snapshots the start of a phase. The live context keeps
  // measuring the distance and grip throughout a long descent.
  const receipt = model.receipt;
  if (receipt?.state === 'running' && model.context.detail) return model.context.detail;
  return receipt?.detail || words(model.run.detail);
}

function observe(app, panel) {
  const update = () => panel.invalidate(), opts = {signal: panel.signal};
  for (const owner of [app.controls, app.controls.contextual, app.dock]) owner.addEventListener('change', update, opts);
  // A silent stream must visibly expire, even when no new events arrive.
  const timer = setInterval(() => { if (app.controls.contextual.stale) update(); }, 350);
  panel.signal.addEventListener('abort', () => clearInterval(timer), {once: true});
  panel.minInterval = 75;
}

// A target is a real choice from the provider. No interpolation between
// samples: gaps and blocked positions must stay apparent while scrubbing.
function drawSamples(ui, area, points, selected, id, choose, live = true) {
  if (points.length < 2 || !points.some(o => sameStep(o, selected))) return;
  const rows = sampleGrid(points), w = area.w / rows[0].length, h = area.h / rows.length;
  for (const [j, row] of rows.entries()) {
    for (const [i, p] of row.entries()) {
      if (!p) continue;
      const active = sameStep(p, selected), blocked = live && p.reason;
      const height = active ? h * 0.88 : h * (rows.length === 1 ? 0.4 : 0.56);
      ui.ctx.fillStyle = ui.tone(blocked ? 'warn' : 'primary', active ? 1 : blocked ? 0.24 : 0.44);
      ui.ctx.fillRect(area.x + i * w + 1, area.y + h * (j + 0.5) - height / 2, Math.max(w - 3, 1), height);
    }
  }
  const cell = (x, count) => Math.max(0, Math.min(count - 1, Math.floor(x)));
  const set = (x, y = area.cy) => {
    const row = rows[cell((y - area.y) / h, rows.length)];
    const p = row[cell((x - area.x) / w, row.length)];
    if (p) choose(p);
  };
  ui.region(area, {id, onDown: set, onDrag: set});
}

// The normal operating view has no banner. The floor and objects carry
// the cues. Reserve the floating strip for a placement or a run in progress.
function openDeck(app) {
  const model = app.controls.contextual;
  const panel = app.panel({
    id: DECK, bare: true, width: 0.51, height: 0.062,
    draw(ui, content) {
      const {choice, context, run, running, stale} = model;
      if (running) {
        ui.button(content.cutRight(122, 12), 'Cancel', () => model.cancel(run.id),
          {id: 'cancel:' + run.id, tone: 'warn', size: SIZE.sm});
        const current = describe(model, run.step - 1) || run.name;
        detail(ui, content.cutTop(36), (run.step || 1) + ' / ' + run.total + '    ' + current, 'primary', SIZE.md);
        detail(ui, content, progress(model), stale ? 'warn' : 'fg', SIZE.sm);
        return;
      }
      const failure = context?.current;
      const interrupted = !model.selected && ['failed', 'cancelled'].includes(failure?.state);
      const points = model.samples, adjusting = points.length > 1 && points.includes(choice);
      const revision = context?.revision, reason = model.reason(choice, revision);
      const confirm = content.cutRight(adjusting ? 183 : 209, 12);
      if (choice) ui.button(confirm, (reason || model.authoring ? '' : 'X    ') + (adjusting ? 'Confirm' : choice.label),
        () => model.start(choice, revision), {id: 'act:' + key(choice) + ':' + revision,
          enabled: !reason, on: !reason, size: SIZE.sm});
      if (adjusting) {
        const description = content.cutLeft(Math.min(335, content.w * 0.55), 12);
        detail(ui, description.cutTop(36), choice.label, 'primary', SIZE.sm);
        detail(ui, description, reason || (sampleGrid(points).length > 1 ? 'Drag to move · Shift for depth' : 'Drag to choose a spot'), reason ? 'warn' : 'fg');
        if (!stale) drawSamples(ui, content, points, choice, 'spot:' + revision, o => model.choose(o, revision));
      } else if (interrupted) {
        // A controller can report cancellation when cleaning up a failed
        // step. Use the matching routine outcome, never a previous run.
        const outcome = model.receipt === failure && !running && run?.state !== 'succeeded' ? run : failure;
        const progress = outcome.total > 1 ? '   ·   ' + (outcome.step - 1) + ' of ' + outcome.total + ' complete' : '';
        detail(ui, content.cutTop(34), words(outcome.state).toUpperCase() + progress, 'warn', SIZE.sm);
        detail(ui, content, (outcome === run && model.cancelReason) || outcome.detail || failure.detail, 'fg', SIZE.sm);
      }
    },
  });
  observe(app, panel);
  app.dock.open(panel, 'deck');
}

export function watchActions(app) {
  const model = app.controls.contextual;
  const update = () => {
    const visible = model.available && !model.inspecting && app.blueprint.running;
    if (!visible && app.dock.has(PANEL)) app.dock.close(PANEL);
    const transient = visible && (model.running ? !app.dock.has(PANEL) : (!model.authoring && model.samples.length > 1) ||
      (!model.selected && ['failed', 'cancelled'].includes(model.context?.current?.state)));
    if (transient && !app.dock.has(DECK)) openDeck(app);
    else if (!transient && app.dock.has(DECK)) app.dock.close(DECK);
  };
  model.addEventListener('change', update);
  app.dock.addEventListener('change', update);
  app.blueprint.addEventListener('change', update);
  for (const owner of [app.replay, app.scenes]) for (const event of ['open', 'close']) owner.addEventListener(event, update);
}

// One place to select the view and confirm an object action with a mouse
// or a ray. Moving focus can never dispatch a command by itself.
export function drawActionControls(app, ui, box) {
  const model = app.controls.contextual, view = app.actionView;
  const buttons = box.cutTop(47, 9);
  if (view?.available) {
    if (view.room) ui.button(buttons.cutRight(92, 7), view.closeup ? 'Wide' : 'Detail', () => view.inspect(!view.closeup),
      {id: 'room-detail', enabled: !!view.closeup || view.canInspect, size: SIZE.sm});
    if (view.canWiden) ui.button(buttons.cutRight(90, 7), view.room ? 'Table' : 'Room', () => view.chooseRoom(!view.room),
      {id: 'room-view', size: SIZE.sm});
    ui.button(buttons.cutRight(85, 7), view.active ? 'Map' : 'Task', () => view.toggle(),
      {id: 'task-view', size: SIZE.sm});
  }
  ui.button(buttons, 'Routines', () => openActions(app),
    {id: 'routines', icon: 'grid', size: SIZE.sm, on: app.dock.has(PANEL)});
  if (!model.context || !model.reason) return;
  if (model.running) {
    const {run} = model;
    ui.button(box.cutRight(122, 8), 'Cancel', () => model.cancel(run.id),
      {id: 'cancel:' + run.id, size: SIZE.sm, tone: 'warn'});
    ui.wrap(run.name + ' · ' + run.step + ' / ' + run.total, box, {size: SIZE.sm, maxLines: 2});
    return;
  }
  if (model.authoring) {
    ui.button(box, 'Show object actions', () => model.editor.objects(),
      {id: 'show-objects', icon: 'scene', align: 'left', size: SIZE.sm, sub: 'Keeps your draft'});
    return;
  }
  const {choice, alternative, context} = model;
  const revision = context.revision;
  if (!choice) {
    const focus = model.focus;
    const message = model.error || model.problem || (focus && [focus.name, focus.hint].filter(Boolean).join(' · '));
    if (model.focusId) ui.button(box.cutRight(50, 8), '', () => model.focusObject(null, revision), {id: 'clear-focus', icon: 'close'});
    // No implicit dispatch when the nearby surface goes out of reach.
    // Preview the trip here, with exactly the same separate X as a marker.
    const trips = model.choices?.filter(o => o.verb === 'navigate' && !o.reason);
    if (!message && !model.stale && !model.pending && trips?.length === 1) {
      const trip = trips[0];
      ui.button(box, 'Select destination', () => model.choose(trip, revision),
        {id: 'preview:' + key(trip) + ':' + revision, size: SIZE.sm, align: 'left', sub: trip.object_name});
      return;
    }
    // A dedicated control (e.g. Home) can own the one remaining operation.
    // Explain the next step instead of sending the user to an empty selection.
    const unavailable = !model.stale && context.offers.length && (model.choices ?? context.offers).every(o => o.reason);
    ui.wrap(message || (unavailable && context.detail) || 'Select a marked object to see its actions.', box, {size: SIZE.sm, maxLines: 2});
    return;
  }
  const reason = model.reason(choice, revision);
  if (model.choices.length > 1) ui.button(box.cutRight(58, 7), '', () => model.cycle(1),
    {id: 'cycle', icon: 'chevron', enabled: !model.pending && !model.stale});
  if (alternative) ui.button(box.cutRight(137, 7), 'Z  ' + alternative.label, () => model.choose(alternative, revision),
    {id: 'preview:' + key(alternative) + ':' + revision, size: SIZE.sm});
  if (!app.controls.armed && !model.pending) {
    detail(ui, box.cutTop(39, 2), choice.label + ' · ' + choice.object_name, 'fg', SIZE.sm);
    detail(ui, box, model.error || reason, 'muted');
    return;
  }
  const label = model.pending ? 'Starting…' : choice.label;
  const sub = model.error || (app.controls.armed && reason) || choice.object_name;
  ui.button(box, (reason ? '' : 'X   ') + label, () => model.start(choice, revision),
    {id: 'act:' + key(choice) + ':' + revision, enabled: !reason, size: SIZE.sm, sub, align: 'left'});
}

function drawProgress(ui, box, model, state) {
  const {run, running} = model;
  if (!run) return;
  const lost = run.state === 'succeeded' && ['failed', 'cancelled'].includes(model.receipt?.state);
  const tone = running ? 'primary' : run.state === 'succeeded' && !lost && !model.holdInterrupted ? 'ok' : 'warn';
  const header = box.cutTop(42, 4);
  if (running) ui.button(header.cutRight(119, 8), 'CANCEL', () => model.cancel(run.id), {id: 'cancel:' + run.id, tone: 'warn', size: SIZE.sm});
  else if (run.results?.length) ui.button(header.cutRight(131, 8), 'Results', () => {
    state.results = state.results === run.id ? null : run.id;
  }, {id: 'results:' + run.id, icon: state.results === run.id ? 'down' : 'chevron', size: SIZE.sm});
  // Results keeps the confirmed lift. The header reports a later loss of the load.
  const interrupted = !model.stale && model.holdInterrupted && run.state === 'succeeded';
  const status = interrupted ? (model.possession.state === 'lost' ? 'GRIP LOST' : 'GRIP UNCONFIRMED')
    : words(lost ? model.receipt.state : run.state).toUpperCase();
  detail(ui, header, run.name + '   /   ' + status, tone, SIZE.sm);
  box.cutTop(10, 7).cols(run.steps.length, 4).forEach((part, i) => {
    const done = i < run.step - 1 || (!lost && run.state === 'succeeded' && i < run.step);
    ui.ctx.fillStyle = ui.tone(done ? 'ok' : i === run.step - 1 ? tone : 'muted', i < run.step ? 1 : 0.22);
    ui.ctx.fillRect(part.x, part.y, part.w, part.h);
  });
  const action = run.steps[run.step - 1];
  if (action && run.state !== 'succeeded') {
    const label = describe(model, run.step - 1);
    detail(ui, box.cutTop(34, 5), 'Step ' + run.step + ' of ' + run.total + '   /   ' + label, tone, SIZE.sm);
  }
  const hold = !model.stale && model.possession;
  const complete = run.state === 'succeeded' && run.total > 1 && run.results?.length === run.total;
  let message = model.cancelReason || run.detail;
  if (lost) message = model.receipt.detail;
  else if (running) message = model.holdInterrupted && hold ? hold.detail : progress(model);
  else if (interrupted || (hold && run.total === 1 && run.state === 'succeeded')) message = hold.detail;
  else if (complete) message = 'All ' + run.total + ' actions confirmed';
  const style = {size: SIZE.xs, family: 'mono', maxLines: 4, lineHeight: 1.3, color: ui.tone(tone === 'warn' ? tone : 'fg')};
  const height = ui.wrap(message, box, {...style, measure: true});
  ui.wrap(message, box.cutTop(height, 12), style);
}

function drawResults(ui, box, model) {
  const {run, context} = model;
  ui.heading(box.cutTop(37, 8), 'Step results', run.results.length + ' / ' + run.total);
  for (const i of run.steps.keys()) {
    const result = run.state === 'succeeded' && i === run.step - 1 && model.receipt
      ? model.receipt : run.results[i];
    const attempted = i < run.step, row = box.cutTop(38, 4);
    const status = result?.state === 'succeeded' ? 'Confirmed' : attempted ? 'Stopped' : 'Not run';
    const tone = result?.state === 'succeeded' ? 'ok' : attempted ? 'warn' : 'muted';
    detail(ui, row.cutRight(113, 6), status, tone);
    detail(ui, row, (i + 1) + '   ' + describe(model, i), 'fg', SIZE.sm);
    if (attempted) lineWrap(ui, box, result?.detail || run.detail);
    const hold = context.possession;
    if (hold && result && (hold.observed_action_id ?? hold.pickup.id) === result.id) {
      const elapsed = Math.max(0, hold.observed_at - hold.acquired_at).toFixed(1);
      const both = hold.gripper === 'both';
      const hands = both ? 'Both hands' : hold.gripper ? words(hold.gripper) + ' hand' : 'Hold';
      const readings = [['grip_n', both ? 'weaker grip' : 'grip', 1, 'N'], ['support_n', 'support', 1, 'N'],
        ['clearance_m', 'clearance', 1000, 'mm'], ['tilt_deg', 'tilt', 1, '°'],
        ['commanded_finger_m', 'finger target', 1000, 'mm'], ['measured_finger_m', 'actual', 1000, 'mm']]
        .filter(([key]) => Number.isFinite(hold[key]))
        .map(([key, name, scale, unit]) => name + ' ' + (hold[key] * scale).toFixed(1) + ' ' + unit);
      lineWrap(ui, box, hands + ' · ' + words(hold.state) + ' · +' + elapsed + ' s · ' + readings.join(' · '),
        ['lost', 'unconfirmed'].includes(hold.state) ? 'warn' : 'muted');
    }
  }
  box.cutTop(12);
}

function drawNearby(ui, box, model, state, addToFlow) {
  const {context, choice, focus, objects = [], run} = model;
  if (model.running) {
    ui.heading(box.cutTop(37, 10), 'In progress', run.step + ' / ' + run.total);
    for (const i of run.steps.keys()) {
      const active = i === run.step - 1;
      const row = box.cutTop(49, 5);
      detail(ui, row.cutLeft(46, 8), String(i + 1).padStart(2, '0'), active ? 'primary' : 'muted');
      detail(ui, row, describe(model, i),
        active ? 'primary' : i < run.step - 1 ? 'ok' : 'muted', SIZE.sm);
    }
    return;
  }
  if (context.drive_reason) lineWrap(ui, box, context.drive_reason, 'warn');
  const selecting = objects.some(obj => model.choices.some(o => o.target === obj.target));
  if (selecting) {
    ui.heading(box.cutTop(35, 10), 'In the room', objects.length + ' objects');
    let cells;
    for (const [i, obj] of objects.entries()) {
      if (!(i % 2)) cells = box.cutTop(73, 9).cols(2, 9);
      const here = model.choices.filter(o => obj.target === o.target && !o.reason);
      const selected = obj.target === (focus || choice)?.target;
      const note = here.length ? here.map(o => title(o.verb)).join(' · ') : 'Inspect';
      ui.button(cells[i % 2], obj.name, () => model.focusObject(selected ? null : obj.target, context.revision),
        {id: 'object:' + obj.target + ':' + context.revision, align: 'left', size: SIZE.md, icon: 'scene',
          on: selected, enabled: !model.stale && !model.pending, sub: distance(obj) + '  ' + note});
    }
    if (focus?.hint) lineWrap(ui, box, focus.hint);
  }
  const visible = model.choices.filter(o => {
    if (!selecting) return true;
    if (focus) return o.target === focus.target;
    return !objects.some(item => item.target === o.target) || o.target === (focus || choice)?.target;
  });
  const primary = visible.filter(o => !o.reason || sameStep(o, choice));
  const others = visible.filter(o => !primary.includes(o));
  ui.heading(box.cutTop(39, 9), 'Actions', primary.length + ' here');
  for (const offer of primary) {
    const selected = sameStep(choice, offer), row = box.cutTop(67, 8);
    const reason = model.reason(offer, context.revision);
    const button = row.cutRight(122, 10);
    if (selected) ui.button(button, 'Run', () => model.start(offer, context.revision),
      {id: 'run:' + key(offer) + ':' + context.revision, enabled: !reason, size: SIZE.sm, icon: 'play'});
    else ui.button(button, 'Select', () => model.choose(offer, context.revision),
      {id: 'choose:' + key(offer), size: SIZE.sm, enabled: !model.stale});
    if (selected && addToFlow) ui.button(row.cutRight(113, 9), 'Add', addToFlow,
      {id: 'add:' + key(offer) + ':' + context.revision, icon: 'plus', size: SIZE.sm});
    ui.button(row, offer.label, () => model.choose(offer, context.revision), {
      id: 'focus:' + key(offer), sub: [offer.object_name, (selected && reason) || distance(offer)].filter(Boolean).join(' · '),
      align: 'left', size: SIZE.md, tone: selected ? 'primary' : 'muted',
    });
  }
  if (choice?.reason) lineWrap(ui, box, choice.reason, 'warn');
  if (model.samples.length > 1 && model.samples.includes(choice))
    drawSamples(ui, box.cutTop(82, 10), model.samples, choice, 'area:' + context.revision, o => model.choose(o, context.revision));
  if (others.length) {
    ui.button(box.cutTop(49, 8), 'Unavailable · ' + others.length, () => { state.blocked = !state.blocked; },
      {id: 'unavailable', icon: state.blocked ? 'down' : 'chevron', align: 'left', tone: 'muted', size: SIZE.sm});
    if (state.blocked || !primary.length) for (const o of others) lineWrap(ui, box, o.label + ' · ' + o.reason);
  }
  ui.button(box.cutTop(49, 8), 'Observation details', () => { state.evidence = !state.evidence; },
    {id: 'evidence', icon: state.evidence ? 'down' : 'chevron', align: 'left', tone: 'muted', size: SIZE.sm});
  if (state.evidence) {
    lineWrap(ui, box, context.detail);
    if (context.candidate_name) lineWrap(ui, box, [context.candidate_name, context.candidate_sha256?.slice(0, 12)].filter(Boolean).join(' · '));
  }
}

function lineWrap(ui, box, message, tone = 'muted') {
  if (!message) return;
  const opts = {color: ui.tone(tone), size: SIZE.sm, maxLines: 4};
  const height = ui.wrap(message, box, {...opts, measure: true});
  ui.wrap(message, box.cutTop(height, 10), opts);
}

function drawSaved(ui, box, model, edit, retarget, state) {
  const {context, menu} = model;
  if (!menu.routines.length) {
    lineWrap(ui, box, 'Save a flow in Build to run it here.');
    return;
  }
  let other = false;
  const list = nearbyRoutines(context.offers, menu.routines);
  for (const {routine, chain, reason} of list) {
    if (reason && !other) {
      const count = list.filter(entry => entry.reason).length;
      ui.button(box.cutTop(51, 12), 'Other routines · ' + count, () => { state.other = !state.other; },
        {id: 'other-routines', icon: state.other ? 'down' : 'chevron', align: 'left', tone: 'muted', size: SIZE.sm});
      if (!state.other) break;
      other = true;
    }
    const row = box.cutTop(74, 7);
    const canReview = routine.for_each ? !!routine.resolved : !!bindingPreview(context.offers, routine.steps);
    ui.button(row.cutRight(125, 9), 'Review', () => retarget(routine, context.revision),
      {id: 'retarget:' + routine.id, enabled: canReview, size: SIZE.sm, icon: 'chevron'});
    const count = routine.steps.length;
    const summary = routine.for_each
      ? title(routine.for_each) + ' · ' + count + (count === 1 ? ' action each' : ' actions each')
      : routine.steps.map(s => title(s.verb)).join(' → ');
    ui.button(row, routine.name, () => edit(routine), {
      id: 'edit:' + routine.id, size: SIZE.md, align: 'left', icon: 'grid',
      sub: summary,
    });
    if (reason) lineWrap(ui, box, reason);
    else if (chain.length) lineWrap(ui, box, routine.for_each ? chain.filter((_, i) => i % routine.steps.length === 0)
      .map(o => o.object_name).join(' · ') + '   /   ' + chain.length + (chain.length === 1 ? ' action' : ' actions')
      : chain.map(o => o.object_name).filter((v, i, a) => !i || v !== a[i - 1]).join(' → '));
  }
}

// Review the exact expansion the backend offered. Never run a changing
// collection from a button whose membership differs from the one pressed.
function drawLoopReview(ui, box, model, review, close, edit) {
  const {routine, revision, owner} = review;
  const head = box.cutTop(54, 14);
  ui.button(head.cutRight(115, 10), 'Back', close, {id: 'back', icon: 'back', size: SIZE.sm});
  detail(ui, head, routine.name, 'fg', SIZE.md);
  const current = model.menu.routines.find(r => r.id === routine.id);
  if (model.provider !== owner || model.context.revision !== revision || !current?.resolved ||
      current.resolved.length !== routine.resolved.length || current.resolved.some((s, i) => !sameStep(s, routine.resolved[i]))) {
    lineWrap(ui, box, 'The selection changed. Review the objects again.', 'warn'); return;
  }
  const {chain, reason} = preview(model.context.offers, routine.resolved);
  const blocked = reason || model.reason(chain[0], revision);
  const perItem = routine.steps.length;
  const items = routine.resolved.length / perItem;
  ui.heading(box.cutTop(39, 8), title(routine.for_each),
    items + (items === 1 ? ' item' : ' items') + ' · ' + routine.resolved.length + (routine.resolved.length === 1 ? ' action' : ' actions'));
  for (const [i, offer] of chain.entries()) {
    if (i && i % perItem === 0) {
      const gap = box.cutTop(16);
      ui.hair(gap.x, gap.cy, gap.r, gap.cy);
    }
    const row = box.cutTop(48, 3);
    detail(ui, row.cutLeft(52), String(i + 1).padStart(2, '0'), 'primary', SIZE.md);
    detail(ui, row, title(offer.verb) + '   ·   ' + offer.object_name, 'fg', SIZE.sm);
    if (review.details && offer.method) lineWrap(ui, box, offer.method);
  }
  if (chain.some(o => o.method)) ui.button(box.cutTop(46, 12), 'How the robot will do it',
    () => { review.details = !review.details; }, {id: 'review-details', size: SIZE.sm,
      icon: review.details ? 'down' : 'chevron', align: 'left', tone: 'muted'});
  if (blocked) lineWrap(ui, box, blocked, 'warn');
  const [copy, run] = box.cutTop(61, 8).cols(2, 10);
  ui.button(copy, 'Edit a copy', () => edit(routine), {id: 'copy-binding', size: SIZE.sm});
  ui.button(run, 'Run once', () => { close(); void model.start(chain[0], revision, routine); },
    {id: 'run-bound:' + routine.id + ':' + revision, icon: 'play', enabled: !blocked, tone: 'ok', size: SIZE.md});
}

function drawTargets(ui, box, model, review, close, edit) {
  const {routine, revision, owner, selected} = review;
  const header = box.cutTop(52, 10);
  ui.button(header.cutRight(112, 8), 'Back', close, {id: 'back', icon: 'back', size: SIZE.sm});
  detail(ui, header, routine.name, 'fg', SIZE.md);
  const {context} = model;
  const plan = owner === model.provider && revision === context.revision
    && model.menu.routines.some(r => r.id === routine.id)
    && bindingPreview(context.offers, routine.steps, selected);
  if (!plan) { detail(ui, box.cutTop(40), 'Targets changed. Reopen this routine.', 'warn'); return; }
  const {chain, options, complete} = plan;
  lineWrap(ui, box, 'Changes here apply to this run only.');
  for (let i = 0; i < routine.steps.length; i++) {
    const item = chain[i], row = box.cutTop(49, 5);
    const choose = o => { review.selected = [...chain.slice(0, i).map(step), step(o)]; };
    const number = row.cutLeft(49, 5);
    detail(ui, number, String(i + 1).padStart(2, '0'), 'primary', SIZE.md);
    if (!item) {
      detail(ui, row, 'Choose a target for ' + words(routine.steps[i].verb), 'warn', SIZE.sm);
      for (const o of groupOffers(options[i])) {
        const points = regionSamples(options[i], o);
        const label = points.length > 1 ? points[0].label + ' … ' + points.at(-1).label : o.label;
        ui.button(box.cutTop(55, 6), label + '    /    ' + o.object_name, () => choose(o),
          {id: 'choose-target:' + i + ':' + key(o), size: SIZE.sm, align: 'left'});
      }
      return;
    }
    const alternatives = groupOffers(options[i], item);
    if (alternatives.length > 1)
      ui.button(row.cutRight(112, 7), 'Change', () => choose(alternatives[(alternatives.indexOf(item) + 1) % alternatives.length]),
        {id: 'change:' + i, size: SIZE.xs});
    detail(ui, row, item.label + '   ·   ' + item.object_name, sameStep(item, routine.steps[i]) ? 'fg' : 'primary', SIZE.sm);
    if (review.details && item.method) lineWrap(ui, box, item.method);
    const points = regionSamples(options[i], item);
    if (points.length > 1) {
      const area = box.cutTop(50, 8);
      detail(ui, area.cutLeft(130, 10), 'Drag spot');
      drawSamples(ui, area, points, item, 'bind-area:' + i, choose, false);
    }
  }
  if (!complete) return;
  if (chain.some(o => o.method)) ui.button(box.cutTop(46, 12), 'How the robot will do it',
    () => { review.details = !review.details; }, {id: 'review-details', size: SIZE.sm,
      icon: review.details ? 'down' : 'chevron', align: 'left', tone: 'muted'});
  const adapted = {...routine, steps: chain.map(step)};
  const blocked = model.reason(chain[0], revision);
  const buttons = box.cutTop(68, 8);
  ui.button(buttons.cutLeft(169, 10), 'Edit a copy', () => edit(adapted), {id: 'copy-binding', size: SIZE.sm});
  ui.button(buttons, 'Run once', () => { close(); void model.start(chain[0], revision, adapted); },
    {id: 'run-bound:' + routine.id + ':' + revision, icon: 'play', enabled: !blocked, tone: 'ok', size: SIZE.sm});
  detail(ui, box.cutTop(38), blocked || 'Checks conditions again before each step.', blocked ? 'warn' : 'muted');
}

export function openActions(app, choices = null) {
  if (app.dock.has(PANEL)) {
    if (!choices) app.dock.close(PANEL);
    else app.toast('Close the current routine editor before importing choices.', 'warn');
    return;
  }
  const model = app.controls.contextual;
  let tab = 'build', draft = {name: '', steps: []}, review = null, owner = model.provider;
  const info = {};
  const edit = routine => {
    review = null; draft = {name: routine.name, steps: routine.steps.map(step), for_each: routine.for_each}; tab = 'build';
    model.emit?.();
  };
  if (choices) edit({name: '', steps: choices});
  const retarget = (routine, revision) => {
    tab = 'saved';
    if (routine.for_each) {
      review = {routine, revision, owner: model.provider};
      return;
    }
    const plan = bindingPreview(model.context.offers, routine.steps);
    if (plan) review = {routine, revision, owner: model.provider, selected: plan.chain.map(step)};
  };
  const appendChoice = () => {
    const {context, choice} = model;
    if (!choice || draft.for_each || draft.saving || model.stale || model.running || model.pending) return null;
    if (draftPlan(context, {steps: [...draft.steps, step(choice)]}).reason) return null;
    return () => {
      if (model.stale || model.pending || model.running || model.context?.revision !== context.revision ||
          !sameStep(model.choice, choice)) return;
      addOption(draft, {offer: choice, steps: [step(choice)]});
      tab = 'build'; model.emit();
    };
  };
  const save = async () => {
    const original = draft, name = original.name.trim();
    if (owner !== model.provider || draft.saving || !name || !draft.steps.length || model.stale || draftPlan(model.context, draft).reason) return;
    original.saving = true;
    const result = await model.save(name, original.steps, original.for_each);
    original.saving = false;
    if (result && draft === original && name === draft.name.trim()) { original.saved = result.id; app.toast('Saved ' + result.name, 'ok'); }
    panel.invalidate();
  };
  const panel = app.panel({
    id: PANEL, title: 'Routines', glyph: 'grid', width: 0.43, height: Math.min(0.59, app.dock.sideHeight()), onClose: () => app.dock.close(PANEL),
    draw(ui, content) {
      const context = model.context;
      if (model.provider !== owner) {
        owner = model.provider; review = null; draft = {name: '', steps: []}; tab = 'now';
      }
      panel.tag = source(context);
      if (model.providers.length > 1) ui.chips(content.cutTop(45, 10), model.providers.map(p => [p.module.id, p.module.id]),
        model.provider.module.id, id => model.selectProvider(model.providers.find(p => p.module.id === id)), {id: 'provider', size: SIZE.xs});
      if (!context) { ui.empty(content, model.problem || 'Waiting for observations…'); return; }
      ui.chips(content.cutTop(52, 16), [['build', 'Build'], ['now', 'Objects'], ['saved', 'Saved  ' + model.menu.routines.length]],
        tab, value => { tab = value; review = null; model.emit?.(); }, {id: 'view', size: SIZE.md});
      const problem = model.error || model.problem || (model.stale ? 'Observation expired' : '');
      if (problem) lineWrap(ui, content, problem, 'warn');
      if (model.run && (model.running || tab === 'now' || (tab === 'saved' && !review))) drawProgress(ui, content, model, info);
      if (tab === 'build') draftHeader(ui, content, model, draft, save, r => retarget(r, context.revision));
      const recent = model.recent;
      if (tab === 'build' && !draft.steps.length && !draft.for_each && !model.stale && !model.running && !model.pending && recent.length) {
        const {chain, reason} = preview(context.offers, recent);
        if (!reason) ui.button(content.cutTop(66, 10), 'Use last ' + recent.length + (recent.length === 1 ? ' action' : ' actions'), () => {
          if (recent === model.recent && !draft.steps.length && !model.stale && !model.running && !model.pending)
            edit({name: draft.name, steps: recent});
        }, {id: 'reuse', size: SIZE.sm, align: 'left', icon: 'plus', sub: 'Review   /   ' + chain.map(o => o.label).join(' → ')});
      }
      ui.scroll(content, tab === 'saved' && review ? 'targets' : tab, box => {
        const start = box.y;
        if (tab !== 'build' && !review && !model.running && model.run && info.results === model.run.id)
          drawResults(ui, box, model);
        if (tab === 'now' || model.running && tab === 'saved') drawNearby(ui, box, model, info, appendChoice());
        else if (tab === 'saved' && review?.routine.for_each) drawLoopReview(ui, box, model, review, () => { review = null; }, edit);
        else if (tab === 'saved' && review) drawTargets(ui, box, model, review, () => { review = null; }, edit);
        else if (tab === 'saved') drawSaved(ui, box, model, edit, retarget, info);
        if (tab === 'build') drawBuilder(ui, box, model, draft, drawSamples);
        return box.y - start;
      });
    },
  });
  observe(app, panel);
  const editor = model.editor = {
    get active() { return tab !== 'now' && !panel.closing; },
    objects() { tab = 'now'; review = null; model.emit(); },
    // Future destinations are arguments to the draft, even if a different
    // action happens to be live at the same coordinates.
    get targets() {
      if (tab !== 'build' || !draft.picking || draft.saving || draft.for_each || panel.closing ||
          owner !== model.provider || !model.context || model.stale) return null;
      const {context} = model;
      if (this.cache?.context !== context || this.cache.steps !== draft.steps || this.cache.verb !== draft.picking) {
        const options = objectOptions(draftPlan(context, draft), draft.picking);
        const targets = options.filter(o => o.offer.position).map(({offer}) => ({
          ...offer, draft: draft.steps, object: context.objects?.some(o => o.target === offer.target),
        }));
        this.cache = {context, steps: draft.steps, verb: draft.picking, targets, options};
      }
      return this.cache.targets;
    },
    select(marker, revision) {
      if (model.pending || model.running || revision !== model.context?.revision ||
          marker.draft !== draft.steps || !this.targets?.some(o => sameStep(o, marker))) return;
      const option = this.cache.options.find(o => sameStep(o.offer, marker));
      addOption(draft, option);
      model.emit();
    },
  };
  panel.signal.addEventListener('abort', () => {
    if (model.editor === editor) { model.editor = null; model.emit?.(); }
  }, {once: true});
  const opened = app.dock.open(panel, 'left');
  model.emit?.();
  return opened;
}
