// An ordered flow of skills. The grip drags with a ray or a mouse. Tapping
// a node opens its arguments and implementation without touching the robot.
import {groupOffers, regionSamples, sameStep} from '../data/context-actions.js';
import {changeTarget, collections, draftPlan, reorder, repeatExample, step, title} from '../data/routine-editor.js';
import {SIZE} from '../ui/holo.js';

function line(ui, rect, text, tone = 'muted', size = SIZE.sm) {
  ui.text(text, rect.x, rect.cy, {color: ui.tone(tone), size, max: rect.w});
}

function replace(draft, steps, open = null, group = draft.for_each) {
  if (draft.saving) return;
  const {steps: previous, for_each, saved} = draft;
  draft.undo = {steps: previous, for_each, saved, name: draft.name};
  Object.assign(draft, {steps, for_each: group, open, picking: null, saved: null, drag: null});
}

export function addOption(draft, option) {
  const steps = [...draft.steps, ...option.steps];
  replace(draft, steps, option.offer.region ? steps.length - 1 : null);
}

export function draftHeader(ui, box, model, draft, save, review) {
  const {reason} = draftPlan(model.context, draft);
  const row = box.cutTop(56, 12);
  const valid = /^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,62}$/u.test(draft.name.trim());
  const enabled = !reason && !model.stale && draft.steps.length && valid && !draft.saving && !draft.saved;
  ui.button(row.cutRight(113, 8), draft.saving ? 'Saving…' : draft.saved ? 'Saved' : 'Save', save,
    {id: 'save', enabled: !!enabled, on: !!enabled, size: SIZE.sm});
  ui.button(row.cutRight(94, 8), 'Clear', () => {
    replace(draft, [], null, null); draft.name = '';
  }, {id: 'clear', tone: 'muted', enabled: !draft.saving && !!(draft.steps.length || draft.for_each || draft.name), size: SIZE.sm});
  ui.field(row, draft.name, {id: 'name', placeholder: 'Name this routine', onInput: text => {
    draft.name = text; draft.saved = null;
  }});
  if (draft.name && !valid) line(ui, box.cutTop(37, 6), 'Use up to 63 letters, digits, spaces, dots, dashes or underscores.', 'warn', SIZE.xs);
  if (draft.saved) {
    const saved = model.menu.routines.find(r => r.id === draft.saved);
    ui.button(box.cutTop(52, 10), 'Review saved routine', () => review(saved), {
      id: 'review', size: SIZE.sm, enabled: !!saved, icon: 'chevron',
    });
  }
}

function drawSource(ui, box, context, draft, items) {
  const groups = collections(context);
  if (draft.for_each) {
    const find = box.cutTop(62, 7);
    ui.button(find.cutRight(113, 8), draft.steps.length ? 'Expand' : 'Remove', () => {
      // Keep every resolved step when changing the loop into separate actions.
      const plan = draftPlan(context, draft);
      if (!draft.steps.length || !plan.reason) replace(draft, plan.resolved.map(step), null, null);
    }, {id: 'unroll', size: SIZE.sm, enabled: !draft.saving && (!draft.steps.length || !draftPlan(context, draft).reason)});
    ui.button(find, 'Find  ·  ' + title(draft.for_each), () => { draft.inspect = !draft.inspect; },
      {id: 'find', align: 'left', icon: 'eye', size: SIZE.md, tone: 'alt',
        sub: items.map(o => o.name).join('   ·   ') || 'No current matches'});
    if (draft.inspect) for (const obj of items)
      line(ui, box.cutTop(33, 3).inset(34, 0), obj.name + '   ·   ' + obj.distance_m.toFixed(2) + ' m', 'fg');
    ui.heading(box.cutTop(37, 8), 'For each item', items.length + (items.length === 1 ? ' object' : ' objects'));
  } else if (!draft.steps.length && groups.size) {
    ui.heading(box.cutTop(35, 10), 'Repeat over objects', 'Optional');
    for (const [name, matches] of groups) {
      ui.button(box.cutTop(70, 13), 'For each  ·  ' + title(name), () => {
        if (draft.steps.length || draft.saving) return;
        replace(draft, [], null, name);
      }, {id: 'for-each:' + name, size: SIZE.md, align: 'left', tone: 'alt', icon: 'refresh',
        sub: matches.map(obj => obj.name).join('   ·   '), enabled: !draft.saving});
    }
  }
}

function handle(ui, rect, draft, i, rows) {
  const id = 'grip:' + i;
  const active = draft.drag?.from === i, highlighted = draft.drag?.to === i || ui.isHot(id);
  const tone = highlighted || active ? 'primary' : 'muted';
  const ctx = ui.ctx;
  ctx.fillStyle = ui.tone(tone, 0.8);
  for (const x of [-4, 4]) for (const y of [-8, 0, 8])
    ctx.fillRect(rect.cx + x - 1.8, rect.cy + y - 1.8, 3.6, 3.6);
  if (draft.saving || draft.steps.length < 2) return;
  const shift = ui.shift || 0;
  ui.region(rect, {id,
    onDown: () => { draft.drag = {from: i, to: i}; },
    onDrag: (x, y) => {
      if (draft.drag?.from !== i) return;
      const j = rows.findIndex(row => Math.abs(row.cy - y - shift) <= row.h / 2 + 7);
      draft.drag.to = j;
    },
    onUp: () => {
      const drag = draft.drag;
      if (drag?.from === i && drag.to >= 0 && drag.to !== i)
        replace(draft, reorder(draft.steps, i, drag.to), drag.to);
      draft.drag = null;
    },
  });
}

function inspector(ui, box, model, draft, plan, index, samples) {
  const value = draft.steps[index], offer = plan.chain[index], before = plan.chain[index - 1];
  const options = plan.offers.filter(o => o.verb === value.verb && (!before || o.requires.includes(before.produces)));
  const targets = groupOffers(options, value);
  const change = selected => replace(draft, changeTarget(model.context, draft, index, selected), index);
  if (targets.length > 1 || !offer) {
    for (const option of targets) {
      const label = option.region ? option.object_name + ' · Choose spot' :
        [option.object_name, option.label].filter((v, i, a) => v && (!i || !draft.for_each && v !== title(option.verb))).join(' · ');
      ui.button(box.cutTop(52, 6), label, () => change(option), {id: 'bind:' + index + ':' + option.target,
        on: sameStep(value, option), align: 'left', size: SIZE.sm, enabled: !draft.saving});
    }
  }
  if (offer) {
    const points = regionSamples(options, offer);
    if (points.length > 1) {
      line(ui, box.cutTop(35), offer.label + '   ·   Drag for another spot', 'fg');
      if (!draft.saving) samples(ui, box.cutTop(76, 8), points, offer, 'spot:' + index, change, false);
    }
    if (draft.for_each) {
      for (const [j, obj] of plan.items.entries()) {
        const bound = plan.resolved[j * draft.steps.length + index];
        const actual = model.context.offers.find(o => sameStep(o, bound));
        if (!actual) continue;
        const destination = bound.target === obj.target ? '' : '  →  ' + actual.object_name;
        line(ui, box.cutTop(33, 3), obj.name + destination, 'fg');
        if (actual.method) line(ui, box.cutTop(32, 4), actual.method, 'muted', SIZE.xs);
      }
    } else {
      if (offer.method) line(ui, box.cutTop(37, 3), offer.method, 'fg');
      line(ui, box.cutTop(32, 5), offer.requires.map(title).join(' or ') + '  →  ' + title(offer.produces), 'muted', SIZE.xs);
    }
  }
  const [up, down, remove] = box.cutTop(46, 13).cols(3, 7);
  const move = j => replace(draft, reorder(draft.steps, index, j), j);
  ui.button(up, 'Move up', () => move(index - 1), {icon: 'up', id: 'up:' + index, size: SIZE.xs, enabled: !draft.saving && index > 0});
  ui.button(down, 'Move down', () => move(index + 1), {icon: 'down', id: 'down:' + index, size: SIZE.xs, enabled: !draft.saving && index < draft.steps.length - 1});
  ui.button(remove, 'Remove', () => replace(draft, draft.steps.filter((_, n) => n !== index)),
    {id: 'remove:' + index, tone: 'warn', size: SIZE.sm, enabled: !draft.saving});
}

function drawFlow(ui, box, model, draft, plan, samples) {
  const rows = [], loop = !!draft.for_each, first = box.y;
  for (const [i, value] of draft.steps.entries()) {
    const row = box.cutTop(65, 12);
    if (loop) row.cutLeft(24);
    rows.push(row.clone());
    const offer = plan.chain[i], open = draft.open === i;
    const grip = row.cutLeft(36, 4), ordinal = row.cutLeft(42, 8);
    handle(ui, grip, draft, i, rows);
    if (i) ui.hair(ordinal.cx, rows[i-1].cy + 19, ordinal.cx, ordinal.cy - 19, ui.tone('primary', 0.5), 2);
    const number = ordinal.inset(1, 13);
    ui.chamfer(number, 8);
    ui.ctx.fillStyle = ui.tone(open ? 'primary' : 'raised'); ui.ctx.fill();
    ui.ctx.strokeStyle = ui.tone('primary', 0.65); ui.ctx.lineWidth = 1.5; ui.ctx.stroke();
    ui.text(String(i + 1), number.cx, number.cy, {align: 'center', size: SIZE.sm, weight: 600, color: ui.tone(open ? 'primaryFg' : 'primary')});
    const label = offer ? offer.region ? offer.label : offer.object_name || title(offer.target) : title(value.target);
    ui.button(row, title(value.verb), () => {
      draft.open = open ? null : i; draft.picking = null;
    }, {id: 'node:' + i, size: SIZE.md, align: 'left', tone: offer ? 'primary' : 'warn', enabled: !draft.saving});
    const target = row.inset(12, 0);
    target.cutLeft(Math.min(target.w / 2, ui.measure(title(value.verb), SIZE.md, 600) + 32));
    ui.icon(open ? 'up' : 'down', target.r - 10, target.cy, 18, ui.tone('muted'));
    ui.text(label, target.r - 36, target.cy, {size: SIZE.sm, max: target.w - 39, align: 'right', color: ui.tone('fg')});
    if (draft.drag?.to === i && draft.drag.from !== i)
      ui.hair(row.x, row.b + 3, row.r, row.b + 3, ui.tone('primary'), 4);
    if (open) {
      const inside = box.clone();
      inside.cutLeft(loop ? 114 : 90);
      inspector(ui, inside, model, draft, plan, i, samples);
      box.cutTop(inside.y - box.y);
    }
  }
  if (loop && rows.length) {
    ui.hair(box.x + 7, first, box.x + 7, box.y - 14, ui.tone('alt', 0.7), 2);
    ui.hair(box.x + 7, box.y - 14, box.x + 24, box.y - 14, ui.tone('alt', 0.7), 2);
  }
}

export function drawBuilder(ui, box, model, draft, samples) {
  const plan = draftPlan(model.context, draft);
  const {steps} = draft;
  drawSource(ui, box, model.context, draft, plan.items);
  if (steps.length) {
    if (!draft.for_each) ui.heading(box.cutTop(35, 9), 'Flow', steps.length === 1 ? '1 step' : steps.length + ' steps');
    drawFlow(ui, box, model, draft, plan, samples);
  }
  const picked = plan.next.find(g => g.verb === draft.picking);
  const add = option => addOption(draft, option);
  if (plan.reason) line(ui, box.cutTop(39, 6), plan.reason, 'warn');
  if (steps.length || draft.undo) {
    const foot = box.cutTop(43, 9);
    ui.button(foot.cutRight(draft.undo ? 104 : 128, 7), draft.undo ? 'Undo' : 'Drop last', () => {
      if (draft.saving) return;
      if (!draft.undo) { replace(draft, draft.steps.slice(0, -1)); return; }
      const {steps, for_each, saved, name} = draft.undo;
      if (!draft.name) draft.name = name;
      Object.assign(draft, {steps, for_each, saved: name === draft.name ? saved : null,
        undo: null, open: null, drag: null, picking: null});
    }, {id: 'undo', size: SIZE.xs, enabled: !draft.saving, icon: 'back'});
    if (steps.length) line(ui, foot, 'Tap a step to edit · Drag the grip to move it', 'muted', SIZE.xs);
  }
  const loop = !draft.for_each && !picked && repeatExample(model.context, steps);
  if (loop) {
    const sub = loop.visit ? 'Adds ' + title(loop.visit.verb) + ' before each item'
      : loop.items.map(o => o.name).join('  ·  ');
    ui.button(box.cutTop(64, 10), 'Repeat for each  ·  ' + title(loop.for_each),
      () => replace(draft, loop.steps, null, loop.for_each), {id: 'repeat:' + loop.for_each,
        sub, icon: 'refresh', align: 'left', tone: 'alt', size: SIZE.sm, enabled: !draft.saving});
  }
  if (picked) {
    const bar = box.cutTop(45, 10);
    ui.button(bar.cutRight(115, 8), 'Back', () => { draft.picking = null; }, {id: 'palette-back', icon: 'back', size: SIZE.sm});
    const spatial = !draft.for_each && picked.options.some(({offer}) => offer.position);
    line(ui, bar, title(picked.verb) + (spatial ? ' · Choose here or in the room' : ' · Choose target'), 'fg', SIZE.sm);
    for (const option of picked.options) {
      const {offer, via} = option;
      const sub = via ? 'Via ' + via.label : offer.region ? 'Choose a spot' : draft.for_each ? '' : offer.label;
      ui.button(box.cutTop(64, 7), offer.object_name || title(offer.target), () => add(option),
        {id: 'argument:' + offer.verb + ':' + offer.target, icon: 'scene', align: 'left', sub, size: SIZE.md, enabled: !draft.saving});
    }
    return;
  }
  if (!plan.next.length) return;
  ui.heading(box.cutTop(37, 10), steps.length ? 'Add next skill' : 'Add a skill', '');
  let cells;
  for (const [i, group] of plan.next.entries()) {
    if (i % 2 === 0) cells = box.cutTop(68, 9).cols(2, 10);
    const {verb, options} = group, one = options[0];
    const sub = options.length > 1 ? options.length + ' targets' :
      one.via ? 'Via ' + one.via.label : one.offer.object_name || title(one.offer.target);
    ui.button(cells[i % 2], title(verb), () => {
      if (options.length === 1) add(one);
      else { draft.picking = verb; draft.open = null; }
    }, {id: 'skill:' + verb, sub, align: 'left', size: SIZE.md, icon: 'plus', enabled: !draft.saving});
  }
}
