import {layout, flowPath, LAYOUTS} from '../../vendor/dimos-react/graph.js';
import {Rect} from '../ui/rect.js';
import {SIZE} from '../ui/holo.js';
import {processFor, number} from '../data/stats-model.js';
import {openModule} from './module.js';

// Same layout and edge routing as Jeff's BlueprintGraph, rendered in the app's XR canvas.
export function drawStatsGraph(ui, content, snapshot, state, app) {
  const toolbar = content.cutTop(34, 8);
  ui.chips(toolbar.cutLeft(Math.min(410, toolbar.w * .58), 8), LAYOUTS.filter(l => ['hierarchy', 'vertical', 'force'].includes(l.id)).map(l => [l.id, l.label.toUpperCase()]), state.layout || 'hierarchy', value => { state.layout = value; state.geometry = null; }, {id: 'graph-layout', size: SIZE.xs});
  ui.button(toolbar.cutLeft(44, 5), '−', () => { state.zoom = Math.max(.3, (state.zoom || 1) / 1.4); }, {id: 'graph-minus'});
  ui.button(toolbar.cutLeft(44, 5), '+', () => { state.zoom = Math.min(10, (state.zoom || 1) * 1.4); }, {id: 'graph-plus'});
  ui.button(toolbar, 'FIT', () => { state.zoom = 1; state.pan = {x: 0, y: 0}; }, {id: 'graph-fit', size: SIZE.xs});
  ui.field(content.cutTop(36, 8), state.filter || '', {id: 'graph-filter', placeholder: 'Find module or topic · select a node to inspect', onInput: value => { state.filter = value; }});
  const detail = content.cutBottom(state.selected ? 155 : 28, 8), area = content;
  const nodes = snapshot.modules.map(m => ({...m, w: 230, h: 82}));
  const topics = snapshot.topics;
  const edges = [];
  for (const topic of topics) for (const from of topic.writers) for (const to of topic.readers) if (from !== to) edges.push({from, to, topic});
  const key = `${snapshot.runId}|${state.layout}|${nodes.map(n => n.id)}|${edges.map(e => `${e.from}>${e.to}:${e.topic.key}`)}`;
  if (state.geometry?.key !== key) state.geometry = {key, ...layout(state.layout || 'hierarchy', nodes, edges)};
  const g = state.geometry;
  if (!nodes.length) { ui.empty(area, 'No live module graph.'); return; }
  const bends = [...g.routes.values()].flat();
  const xs = [...nodes.map(n => g.positions.get(n.id).x), ...bends.map(p => p.x)], ys = [...nodes.map(n => g.positions.get(n.id).y), ...bends.map(p => p.y)];
  const minX = Math.min(...xs) - 125, maxX = Math.max(...xs) + 125, minY = Math.min(...ys) - 50, maxY = Math.max(...ys) + 50;
  const fit = Math.min(area.w / (maxX - minX), area.h / (maxY - minY));
  const k = fit * (state.zoom || 1), pan = state.pan ||= {x: 0, y: 0};
  const ox = area.cx - (minX + maxX) / 2 * k + pan.x, oy = area.cy - (minY + maxY) / 2 * k + pan.y;
  const placed = new Map(nodes.map(n => [n.id, {...n, ...g.positions.get(n.id)}]));
  const ctx = ui.ctx, previousClip = ui.clip;
  ctx.save(); ctx.beginPath(); ctx.rect(area.x, area.y, area.w, area.h); ctx.clip(); ui.clip = area;
  ui.region(area, {id: 'graph-pan', onDown: () => { state.dragStart = {...pan}; }, onDrag: (x, y, press) => { state.pan = {x: state.dragStart.x + x - press.x, y: state.dragStart.y + y - press.y}; }});
  const needle = (state.filter || '').toLowerCase();
  const highlighted = id => !needle || id.toLowerCase().includes(needle) || snapshot.modules.find(m => m.id === id)?.name.toLowerCase().includes(needle) || edges.some(e => (e.from === id || e.to === id) && e.topic.topic.toLowerCase().includes(needle));
  ctx.translate(ox, oy); ctx.scale(k, k);
  edges.forEach((edge, index) => {
    const relevant = !state.selected || edge.from === state.selected || edge.to === state.selected;
    ctx.strokeStyle = ui.tone(edge.topic.hz > 0 ? 'primary' : 'muted', relevant ? .65 : .12);
    ctx.lineWidth = (relevant && state.selected ? 2 : 1) / k;
    ctx.setLineDash(edge.topic.hz > 0 ? [] : [5 / k, 5 / k]);
    ctx.stroke(new Path2D(flowPath(placed.get(edge.from), placed.get(edge.to), g.routes.get(index) || [], !!g.vertical)));
  });
  ctx.setLineDash([]);
  for (const node of nodes) {
    const p = placed.get(node.id), worker = processFor(node, snapshot.modules, snapshot.stats), selected = node.id === state.selected;
    const r = new Rect(p.x - node.w / 2, p.y - node.h / 2, node.w, node.h);
    ctx.globalAlpha = highlighted(node.id) ? 1 : .25;
    ctx.fillStyle = ui.tone('surface'); ctx.fillRect(r.x, r.y, r.w, r.h);
    ctx.strokeStyle = ui.tone(selected ? 'primary' : worker?.alive === false ? 'danger' : 'muted', selected ? 1 : .6); ctx.lineWidth = (selected ? 3 : 1) / k; ctx.strokeRect(r.x, r.y, r.w, r.h);
    ui.text(node.name, r.x + 10, r.y + 20, {size: 16, weight: 600, max: r.w - 20});
    ui.text(node.id, r.x + 10, r.y + 41, {size: 11, family: 'mono', color: ui.tone('muted'), max: r.w - 20});
    ui.text(worker ? `W${worker.worker_id} · PID ${worker.pid} · ${number(worker.cpu_percent, 0)}% CPU` : 'Worker attribution unavailable', r.x + 10, r.y + 64, {size: 11, family: 'mono', color: ui.tone(worker ? 'primary' : 'muted'), max: r.w - 20});
    const screen = new Rect(ox + r.x * k, oy + r.y * k, r.w * k, r.h * k);
    ui.region(screen, {id: `graph:${node.id}`, onClick: () => { state.selected = state.selected === node.id ? null : node.id; }});
  }
  ctx.restore(); ui.clip = previousClip;
  const selected = snapshot.modules.find(m => m.id === state.selected);
  if (selected) {
    const header = detail.cutTop(32, 4), w = processFor(selected, snapshot.modules, snapshot.stats);
    ui.button(header.cutRight(130, 8), 'INSPECT', () => openModule(app, selected.id), {id: 'graph-inspect', size: SIZE.xs});
    ui.text(selected.id, header.x, header.cy, {size: SIZE.sm, family: 'mono', max: header.w});
    ui.text(w ? `Worker ${w.worker_id} · PID ${w.pid} · ${w.dedicated ? 'dedicated' : 'shared'} · CPU ${number(w.cpu_percent)}%` : 'No unambiguous worker identity supplied by this runtime.', detail.x, detail.y + 13, {size: SIZE.xs, color: ui.tone('muted'), max: detail.w}); detail.cutTop(28);
    const linked = topics.filter(t => t.writers.includes(selected.id) || t.readers.includes(selected.id));
    ui.scroll(detail, 'graph-detail', inner => {
      let y = inner.y;
      for (const t of linked) { ui.text(`${t.writers.includes(selected.id) ? 'OUT' : 'IN '} ${t.topic} · ${number(t.hz)} Hz · ${t.rateState || 'unobserved'}`, inner.x, y + 13, {size: SIZE.xs, family: 'mono', max: inner.w}); y += 26; }
      return y - inner.y;
    });
  } else ui.text(`${nodes.length} modules · ${edges.length} connections · drag to pan · +/− to zoom · solid = observed flow`, detail.x, detail.cy, {size: SIZE.xs, color: ui.tone('muted'), max: detail.w});
}
