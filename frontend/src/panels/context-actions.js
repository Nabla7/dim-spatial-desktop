// The deck gives the next available move. The panel is an editor and a
// monitor for the very same choices, including the ones that are blocked.
import {bindingPreview, groupOffers, nearbyRoutines, preview, regionSamples, sampleGrid, sameStep} from '../data/context-actions.js';
import {SIZE} from '../ui/holo.js';
import {words} from '../util.js';

const DECK = 'context:deck', PANEL = 'routines';
const step = ({verb, target}) => ({verb, target});
const key = o => o.verb + ':' + o.target;
const source = c => c?.source === 'simulator_truth' ? 'SIM TRUTH' : words(c?.source || 'observing').toUpperCase();
const distance = offer => Number.isFinite(offer?.distance_m) ? offer.distance_m.toFixed(2) + ' m' : '';
const detail = (ui, box, message, tone = 'muted', size = SIZE.xs) =>
  ui.text(message || '', box.x, box.cy, {size, family: 'mono', color: ui.tone(tone), max: box.w});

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

function openDeck(app, control, dismiss) {
  const model = app.controls.contextual;
  const panel = app.panel({
    id: DECK, bare: true, width: 1.14, height: 0.068,
    draw(ui, content) {
      const {choice, context, choices, run, running, stale} = model;
      const revision = context?.revision, reason = model.reason(), ready = !reason;
      const active = running && run.steps[run.step - 1];
      const focus = active ? context.offers.find(o => sameStep(o, active)) : choice;
      const tag = [source(context), distance(focus)].filter(Boolean).join(' · ');
      if (!running) ui.button(content.cutRight(42, 10), '', dismiss, {id: 'dismiss', icon: 'close', tone: 'muted'});
      ui.button(content.cutRight(157, 12), 'ROUTINES', () => openActions(app),
        {id: 'routines', icon: 'grid', size: SIZE.sm, on: app.dock.has(PANEL),
          sub: !running && model.recent.length > 1 ? 'Reuse ' + model.recent.length + ' steps' : ''});
      const view = app.actionView;
      if (view.available) ui.button(content.cutRight(126, 10), view.active ? 'MAP' : 'TASK VIEW',
        () => view.toggle(), {id: 'task-view', icon: view.active ? 'grid' : 'eye', size: SIZE.xs});
      if (view.canWiden) ui.button(content.cutRight(114, 10), view.room ? 'TABLE' : 'ROOM',
        () => view.widen(!view.room), {id: 'room-view', size: SIZE.xs, on: !!view.room});
      if (view.room) ui.button(content.cutRight(130, 10), view.closeup ? 'C   WIDE' : 'C   DETAIL',
        () => view.inspect(!view.closeup), {id: 'room-detail', size: SIZE.xs,
          enabled: !!view.closeup || view.canInspect, on: !!view.closeup});
      const points = running || stale ? [] : model.samples;
      const adjusting = points.length > 1 && points.includes(choice);
      const alternative = model.alternative;
      const button = content.cutRight(adjusting ? 184 : alternative ? 199 : 247, 14);
      if (running) {
        ui.button(button, 'CANCEL', () => model.cancel(run.id), {id: 'cancel:' + run.id, tone: 'warn', sub: 'Hold current pose'});
      } else if (!app.controls.armed && !app.dock.has('control')) {
        ui.button(button, 'CONTROL', control, {id: 'control', icon: 'robot', sub: 'Arm to interact'});
      } else {
        const label = model.pending ? 'Starting…' : adjusting ? 'Confirm' : choice ? choice.label : 'No action';
        ui.button(button, (ready ? 'X    ' : '') + label, () => model.start(choice, revision),
          {id: choice ? 'act:' + key(choice) + ':' + revision : 'none', enabled: ready, on: ready, size: SIZE.md});
      }
      if (alternative) {
        ui.button(content.cutRight(187, 10), 'Z    ' + alternative.label,
          () => model.choose(alternative, revision), {id: 'preview:' + key(alternative) + ':' + revision,
            size: SIZE.sm, sub: 'Switch action'});
      }
      if (!running && (choices.length > 1 || !choices.includes(choice) && choices.length)) {
        const index = choices.indexOf(choice);
        ui.button(content.cutRight(108, 12), (index + 1) + ' / ' + choices.length,
          () => model.cycle(1), {id: 'cycle', size: SIZE.sm, sub: '[   ]  Cycle'});
      }
      if (adjusting) {
        const patch = sampleGrid(points).length > 1;
        const description = content.cutLeft(Math.min(404, content.w * 0.53), 16).inset(12, 0, 0, 0);
        const help = patch ? 'Drag or , .   /   Shift for depth' : 'Drag or , . to preview';
        detail(ui, description.cutTop(39), choice.label, 'primary', SIZE.md);
        detail(ui, description, model.error || reason || help, model.error || reason ? 'warn' : 'fg', SIZE.xs);
        drawSamples(ui, content, points, choice, 'spot:' + revision, o => model.choose(o, revision));
        return;
      }
      const top = content.cutTop(39);
      // A completed decision can leave a monitored hold. If that later
      // fails, the current observation takes precedence over the old run.
      const failure = !running && !stale && ['failed', 'cancelled'].includes(context?.current?.state) && context.current;
      const outcome = failure || run;
      const interrupted = !running && outcome && outcome.state !== 'succeeded' && !model.selected;
      const title = !choice && outcome ? words(outcome.state).toUpperCase() : running ? (run.step || 1) + '/' + run.total + '   ' + (focus?.label || run.name)
        : (interrupted ? words(outcome.state).toUpperCase() + '   /   ' : '') + (focus?.object_name || words(context?.state || 'Nearby actions'));
      ui.text(title, top.x + 12, top.cy + 2, {size: SIZE.lg, family: 'display', weight: 600, max: top.w - 212, color: ui.tone(interrupted ? 'warn' : ready ? 'primary' : 'fg')});
      ui.text(tag, top.r, top.cy, {align: 'right', size: SIZE.xs, family: 'mono', color: ui.tone('muted'), max: 192});
      // Keep the rejection in the progress panel. A stale failure must not
      // conceal a new recovery option or changing grip/support evidence.
      const problem = model.error || (stale || !running ? reason : null) || (interrupted && failure?.detail);
      const pointed = view.hovered?.mesh.visible && view.hovered.offer;
      const message = running ? [...new Set([run.detail, context.detail].filter(Boolean).map(words))].join('   /   ')
        : pointed ? 'Select   /   ' + pointed.label + '   ·   ' + pointed.object_name
        : (!choice && run ? words(run.state) + '   /   ' + run.detail : context?.detail);
      detail(ui, content.inset(12, 0), problem || message, problem ? 'warn' : 'fg', SIZE.sm);
    },
  });
  observe(app, panel);
  app.dock.open(panel, 'deck');
}

export function watchActions(app, control) {
  const model = app.controls.contextual;
  let dismissed = null;
  const update = () => {
    const visible = model.available && !model.inspecting && app.blueprint.running;
    if (!visible) {
      for (const id of [PANEL, DECK]) if (app.dock.has(id)) app.dock.close(id);
    } else if (!app.dock.has(DECK) && (model.running || dismissed !== model.runId || app.dock.has(PANEL))) {
      openDeck(app, control, () => { dismissed = model.runId; app.dock.close(DECK); });
    }
  };
  model.addEventListener('change', update);
  app.blueprint.addEventListener('change', update);
  for (const owner of [app.replay, app.scenes]) for (const event of ['open', 'close']) owner.addEventListener(event, update);
}

function drawProgress(ui, box, model) {
  const {run, context, running} = model;
  if (!run) return;
  const tone = running ? 'primary' : run.state === 'succeeded' ? 'ok' : 'warn';
  const header = box.cutTop(42, 4);
  if (running) ui.button(header.cutRight(119, 8), 'CANCEL', () => model.cancel(run.id), {id: 'cancel:' + run.id, tone: 'warn', size: SIZE.sm});
  detail(ui, header, run.name + '   /   ' + words(run.state).toUpperCase(), tone, SIZE.sm);
  box.cutTop(10, 7).cols(run.steps.length, 4).forEach((part, i) => {
    const done = i < run.step - 1 || (run.state === 'succeeded' && i < run.step);
    ui.ctx.fillStyle = ui.tone(done ? 'ok' : i === run.step - 1 ? tone : 'muted', i < run.step ? 1 : 0.22);
    ui.ctx.fillRect(part.x, part.y, part.w, part.h);
  });
  const current = context.offers.find(o => sameStep(o, run.steps[run.step - 1]));
  const message = [current?.label, run.detail].filter(Boolean).join('   /   ');
  const style = {size: SIZE.xs, family: 'mono', maxLines: 4, lineHeight: 1.3, color: ui.tone(tone === 'warn' ? tone : 'fg')};
  const height = ui.wrap(message, box, {...style, measure: true});
  ui.wrap(message, box.cutTop(height, 12), style);
}

function drawNearby(ui, box, model) {
  const {context, choice} = model;
  const visible = model.choices;
  const progress = model.running ? 'STEP ' + model.run.step + ' / ' + model.run.total : words(context.state).toUpperCase();
  ui.heading(box.cutTop(34, 8), model.running ? 'Executing' : 'Nearby', progress);
  if (model.running) {
    for (const [i, action] of model.run.steps.entries()) {
      const offer = context.offers.find(item => sameStep(item, action)), active = i === model.run.step - 1;
      const row = box.cutTop(49, 5);
      detail(ui, row.cutLeft(46, 8), String(i + 1).padStart(2, '0'), active ? 'primary' : 'muted');
      detail(ui, row, (offer?.label || words(action.verb)) + '   /   ' + (offer?.object_name || action.target),
        active ? 'primary' : i < model.run.step - 1 ? 'ok' : 'muted', SIZE.sm);
    }
    return;
  }
  if (!visible.length) detail(ui, box.cutTop(45), 'No more actions at this position.');
  for (const offer of visible) {
    const selected = sameStep(choice, offer), row = box.cutTop(68, 7);
    const reason = model.reason(offer, context.revision);
    const button = row.cutRight(115, 10);
    if (selected) ui.button(button, 'X   RUN', () => model.start(offer, context.revision),
        {id: 'run:' + key(offer) + ':' + context.revision, enabled: !reason, on: !reason, size: SIZE.sm});
    else ui.button(button, 'SELECT', () => model.choose(offer, context.revision), {id: 'choose:' + key(offer), size: SIZE.sm});
    const label = offer.label + '   /   ' + offer.object_name;
    const sub = [distance(offer), offer.reason || reason || 'Ready'].filter(Boolean).join('    ');
    ui.button(row, label, () => model.choose(offer, context.revision), {id: 'focus:' + key(offer), sub, align: 'left', size: SIZE.sm,
      tone: selected ? 'primary' : 'muted'});
  }
  const points = model.samples;
  if (points.length > 1 && points.includes(choice)) {
    box.cutTop(10);
    const patch = sampleGrid(points).length > 1;
    ui.heading(box.cutTop(32, 5), 'Select a spot', patch ? ', .  MOVE    SHIFT  DEPTH' : 'PREVIEW  /  ,  .');
    drawSamples(ui, box.cutTop(patch ? 72 : 45, 6), points, choice, 'area:' + context.revision, o => model.choose(o, context.revision));
    detail(ui, box.cutTop(32, 8), patch ? choice.label : points[0].label + '    →    ' + points.at(-1).label, 'fg');
  }
  const next = choice && groupOffers(context.offers.filter(o => o.requires.includes(choice.produces) && !sameStep(o, choice)));
  if (next?.length) {
    box.cutTop(14);
    ui.heading(box.cutTop(34, 8), 'After ' + choice.label, 'RECHECK ON ARRIVAL');
    for (const offer of next) {
      const row = box.cutTop(37, 4);
      detail(ui, row.cutRight(175, 8), offer.object_name, 'muted');
      const count = regionSamples(context.offers, offer).length;
      detail(ui, row, count > 1 ? words(offer.verb) + '   /   ' + count + ' spots' : offer.label, 'fg', SIZE.sm);
    }
  }
}

function drawSaved(ui, box, model, edit, retarget) {
  const {context, menu} = model;
  ui.heading(box.cutTop(34, 9), 'Saved routines', String(menu.routines.length));
  if (!menu.routines.length) detail(ui, box.cutTop(37), 'Use Build to save a sequence on this robot.');
  let other = false;
  for (const {routine, chain, reason} of nearbyRoutines(context.offers, menu.routines)) {
    if (reason && !other) {
      ui.heading(box.cutTop(34, 9), 'Other targets', 'REVIEW TO REUSE');
      other = true;
    }
    const blocked = reason || model.reason(chain[0], context.revision), row = box.cutTop(62, 4);
    ui.button(row.cutRight(114, 9), 'RUN', () => model.start(chain[0], context.revision, routine),
      {id: 'routine:' + routine.id + ':' + context.revision, enabled: !blocked, tone: 'ok', size: SIZE.sm, icon: 'play'});
    if (bindingPreview(context.offers, routine.steps))
      ui.button(row.cutRight(127, 8), 'TARGETS', () => retarget(routine, context.revision),
        {id: 'retarget:' + routine.id, size: SIZE.xs});
    ui.button(row, routine.name, () => edit(routine), {id: 'edit:' + routine.id, size: SIZE.sm, align: 'left',
      sub: routine.id.slice(0, 7) + '    ' + routine.steps.length + ' steps    Edit a copy'});
    if (chain.length) detail(ui, box.cutTop(28), chain.map(o => o.label).join('  →  '), 'fg');
    if (blocked) detail(ui, box.cutTop(25), blocked, 'warn');
    box.cutTop(11);
  }
}

function drawTargets(ui, box, model, review, close, edit) {
  const {routine, revision, owner, selected} = review;
  const header = box.cutTop(52, 10);
  ui.button(header.cutRight(112, 8), 'BACK', close, {id: 'back', size: SIZE.sm});
  ui.heading(header, routine.name, routine.id.slice(0, 7));
  const {context} = model;
  const plan = owner === model.provider && revision === context.revision
    && model.menu.routines.some(r => r.id === routine.id)
    && bindingPreview(context.offers, routine.steps, selected);
  if (!plan) { detail(ui, box.cutTop(40), 'Targets changed. Reopen this routine.', 'warn'); return; }
  const {chain, options, complete} = plan;
  detail(ui, box.cutTop(34, 8), 'Review this run. The saved version stays unchanged.');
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
      ui.button(row.cutRight(112, 7), 'CHANGE', () => choose(alternatives[(alternatives.indexOf(item) + 1) % alternatives.length]),
        {id: 'change:' + i, size: SIZE.xs});
    detail(ui, row, item.label + '   /   ' + item.object_name, sameStep(item, routine.steps[i]) ? 'fg' : 'primary', SIZE.sm);
    const points = regionSamples(options[i], item);
    if (points.length > 1) {
      const area = box.cutTop(50, 8);
      detail(ui, area.cutLeft(130, 10), 'Drag spot');
      drawSamples(ui, area, points, item, 'bind-area:' + i, choose, false);
    }
  }
  if (!complete) return;
  const adapted = {...routine, steps: chain.map(step)};
  const blocked = model.reason(chain[0], revision);
  const buttons = box.cutTop(68, 8);
  ui.button(buttons.cutLeft(169, 10), 'EDIT COPY', () => edit(adapted), {id: 'copy-binding', size: SIZE.sm});
  ui.button(buttons, 'RUN ONCE', () => { close(); void model.start(chain[0], revision, adapted); },
    {id: 'run-bound:' + routine.id + ':' + revision, icon: 'play', enabled: !blocked, tone: 'ok', size: SIZE.sm});
  detail(ui, box.cutTop(38), blocked || 'Checks conditions again before each step.', blocked ? 'warn' : 'muted');
}

function drawDraftHeader(ui, box, model, draft, save) {
  const {steps} = draft, {reason} = preview(model.context.offers, steps);
  const title = box.cutTop(56, 9);
  const enabled = !reason && !model.stale && steps.length && draft.name.trim() && !draft.saving && !draft.saved;
  ui.button(title.cutRight(165, 8), draft.saving ? 'Saving…' : draft.saved ? 'SAVED' : 'SAVE', save,
    {id: 'save', enabled: !!enabled, on: !!enabled, sub: draft.saved?.slice(0, 7) || 'No motion', size: SIZE.sm});
  ui.button(title.cutRight(123, 8), 'CLEAR', () => { steps.length = 0; draft.name = ''; draft.saved = ''; },
    {id: 'clear', tone: 'muted', enabled: !draft.saving, size: SIZE.sm});
  ui.field(title, draft.name, {id: 'name', placeholder: 'Routine name', onInput: text => { draft.name = text; draft.saved = ''; }});
}

function drawBuilder(ui, box, model, draft) {
  const {steps} = draft, {chain, next, reason} = preview(model.context.offers, steps);
  ui.heading(box.cutTop(30, 8), 'Order', steps.length + ' / 16');
  if (!steps.length) detail(ui, box.cutTop(42, 8), 'Pick a starting action from the list below.');
  for (let i = 0; i < steps.length; i++) {
    const item = chain[i], row = box.cutTop(50, 6), options = model.context.offers.filter(o =>
      item && o.verb === item.verb && o.produces === item.produces && o.requires.some(state => item.requires.includes(state))
      && (i === 0 || o.requires.includes(chain[i - 1]?.produces)));
    if (i === steps.length - 1) ui.button(row.cutRight(68, 8), '', () => { steps.pop(); draft.saved = ''; },
      {id: 'undo', icon: 'minus', size: SIZE.sm, enabled: !draft.saving});
    const number = row.cutLeft(49, 5);
    detail(ui, number, String(i + 1).padStart(2, '0'), 'primary', SIZE.md);
    const alternatives = groupOffers(options, item);
    const change = o => { if (!draft.saving) { steps[i] = step(o); draft.saved = ''; } };
    if (alternatives.length > 1) ui.button(row.cutRight(112, 10), 'TARGET', () =>
      change(alternatives[(alternatives.indexOf(item) + 1) % alternatives.length]),
      {id: 'target:' + i, size: SIZE.xs, enabled: !draft.saving});
    const points = regionSamples(options, item);
    if (points.length > 1) {
      const area = box.cutTop(50, 8);
      detail(ui, area.cutLeft(130, 10), 'Drag spot');
      drawSamples(ui, area, points, item, 'spot:' + i, change, false);
    }
    detail(ui, row, item ? item.label + '  /  ' + item.object_name : key(steps[i]), item ? 'fg' : 'warn', SIZE.sm);
  }
  if (reason) detail(ui, box.cutTop(30), reason, 'warn');
  if (next.length) ui.heading(box.cutTop(37, 8), steps.length ? 'Then' : 'Start with');
  for (const offer of groupOffers(next)) {
    const label = regionSamples(next, offer).length > 1 ? words(offer.verb) + ' at a spot' : offer.label;
    ui.button(box.cutTop(55, 6), label + '    /    ' + offer.object_name,
      () => { steps.push(step(offer)); draft.saved = ''; }, {id: 'add:' + key(offer), size: SIZE.sm, align: 'left', icon: 'plus', enabled: !draft.saving});
  }
}

export function openActions(app, choices = null) {
  if (app.dock.has(PANEL)) {
    if (!choices) app.dock.close(PANEL);
    else app.toast('Close the current routine editor before importing choices.', 'warn');
    return;
  }
  const model = app.controls.contextual;
  let tab = 'now', draft = {name: '', steps: []}, review = null, owner = model.provider;
  const edit = routine => { review = null; draft = {name: routine.name, steps: routine.steps.map(step)}; tab = 'build'; };
  if (choices) edit({name: '', steps: choices});
  const retarget = (routine, revision) => {
    const plan = bindingPreview(model.context.offers, routine.steps);
    if (plan) review = {routine, revision, owner: model.provider, selected: plan.chain.map(step)};
  };
  const save = async () => {
    const original = draft, name = original.name.trim();
    if (owner !== model.provider || draft.saving || !name || !draft.steps.length || preview(model.context.offers, draft.steps).reason) return;
    original.saving = true;
    const result = await model.save(name, original.steps);
    original.saving = false;
    if (result && draft === original && name === draft.name.trim()) { original.saved = result.id; app.toast('Saved ' + result.name + ' · ' + result.id.slice(0, 7), 'ok'); }
    panel.invalidate();
  };
  const panel = app.panel({
    id: PANEL, title: 'Routines', glyph: 'grid', width: 0.45, height: app.dock.sideHeight(0.61), onClose: () => app.dock.close(PANEL),
    draw(ui, content) {
      const context = model.context;
      if (model.provider !== owner) {
        owner = model.provider; review = null; draft = {name: '', steps: []}; tab = 'now';
      }
      panel.tag = source(context);
      if (model.providers.length > 1) ui.chips(content.cutTop(45, 10), model.providers.map(p => [p.module.id, p.module.id]),
        model.provider.module.id, id => model.selectProvider(model.providers.find(p => p.module.id === id)), {id: 'provider', size: SIZE.xs});
      if (!context) { ui.empty(content, model.problem || 'Waiting for observations…'); return; }
      ui.chips(content.cutTop(46, 12), [['now', 'ACTIONS'], ['saved', 'SAVED ' + model.menu.routines.length], ['build', 'BUILD']],
        tab, value => { tab = value; }, {id: 'view', size: SIZE.sm});
      const problem = model.error || model.problem || (model.stale ? 'Observation expired' : '');
      detail(ui, content.cutTop(30, 5), problem || context.detail, problem ? 'warn' : 'fg');
      if (context.candidate_sha256) {
        const version = context.candidate_sha256.slice(0, 12);
        detail(ui, content.cutTop(28, 4), 'Candidate   ' + (context.candidate_name || 'current') + '   /   ' + version);
      }
      if (model.run && (model.running || tab === 'now')) drawProgress(ui, content, model);
      if (tab === 'build') drawDraftHeader(ui, content, model, draft, save);
      const recent = model.recent;
      if (tab !== 'saved' && !draft.steps.length && !model.stale && !model.running && !model.pending && recent.length) {
        const {chain, reason} = preview(context.offers, recent);
        if (!reason) ui.button(content.cutTop(66, 10), 'Use last ' + recent.length + (recent.length === 1 ? ' action' : ' actions'), () => {
          if (recent === model.recent && !draft.steps.length && !model.stale && !model.running && !model.pending)
            edit({name: draft.name, steps: recent});
        }, {id: 'reuse', size: SIZE.sm, align: 'left', icon: 'plus', sub: 'Review   /   ' + chain.map(o => o.label).join(' → ')});
      }
      ui.scroll(content, tab === 'saved' && review ? 'targets' : tab, box => {
        const start = box.y;
        if (tab === 'now') drawNearby(ui, box, model);
        if (tab === 'saved' && review) drawTargets(ui, box, model, review, () => { review = null; }, edit);
        else if (tab === 'saved') drawSaved(ui, box, model, edit, retarget);
        if (tab === 'build') drawBuilder(ui, box, model, draft);
        return box.y - start;
      });
    },
  });
  observe(app, panel);
  return app.dock.open(panel, 'left');
}
