// Runtime observability in the existing desktop/XR panel. Read-only and bounded; no module RPC polling.
import {SIZE} from '../ui/holo.js';
import {Rect} from '../ui/rect.js';
import {bytes as formatBytes} from '../util.js';
import {gateway} from '../data/gateway.js';
import {number, finite, findings, cameraFinding, foldLogs} from '../data/stats-model.js';
import {drawStatsGraph} from './stats-graph.js';
import {openModule} from './module.js';
import {experimentView} from './stats-experiments.js';

const KEEP = 90;
const bytes = (value, suffix = '') => finite(value) ? value === 0 ? `0 B${suffix}` : formatBytes(value, suffix) : '—';
const text = (ui, value, x, y, max, tone = 'muted', size = SIZE.xs) => ui.text(value, x, y, {size, family: 'mono', color: ui.tone(tone), max});
const time = value => new Date(value).toLocaleTimeString();
const metric = (ui, r, label, value, note, tone = 'primary') => {
  ui.chamfer(r, 8); ui.ctx.fillStyle = ui.tone('primary', .05); ui.ctx.fill();
  text(ui, label, r.x + 12, r.y + 17, r.w - 24);
  text(ui, value, r.x + 12, r.y + 46, r.w - 24, tone, SIZE.lg || 24);
  text(ui, note, r.x + 12, r.y + 73, r.w - 24);
};

export function openStats(app) {
  const id = 'stats';
  if (app.dock.has(id)) { app.dock.close(id); return; }
  const blueprint = app.blueprint;
  const state = {tab: 'overview', history: [], frozen: null, logs: [], offset: null, run: blueprint.runId, logError: null, stopped: false, graph: {}};
  function capture() {
    const clients = app.diagnostics.clients.map(c => ({clientId: c.clientId, at: c.at, ageMs: c.ageMs, stale: c.stale, userAgent: c.userAgent,
      visibility: c.visibility, immersive: c.immersive, connection: c.connection, display: c.display, link: c.link, cameras: c.cameras, streams: c.streams, collector: c.collector, teleop: c.teleop}));
    const value = structuredClone({at: Date.now(), runId: blueprint.runId, name: blueprint.name, running: blueprint.running,
      modules: blueprint.modules.map(m => ({id: m.id, name: m.name})), topics: [...blueprint.topics.values()], stats: blueprint.stats,
      statsError: blueprint.statsError, ratesError: blueprint.ratesError, ratesUp: blueprint.ratesUp, clients, logs: foldLogs(state.logs), logError: state.logError});
    state.history.push(value); if (state.history.length > KEEP) state.history.shift();
    panel.invalidate();
  }
  async function poll() {
    while (!state.stopped) {
      if (state.run !== blueprint.runId) { state.run = blueprint.runId; state.logs = []; state.offset = null; state.history = []; state.frozen = null; state.graph = {}; }
      if (blueprint.running) try {
        const run = blueprint.runId, page = await gateway.log(state.offset, 'warning');
        if (run === blueprint.runId && !state.stopped) {
          state.logs.push(...(page.records || []).map(({timestamp, level, logger, event}) => ({timestamp, level, logger, event})));
          state.logs = state.logs.slice(-300); state.offset = page.offset ?? state.offset; state.logError = null;
        }
      } catch (error) { state.logError = error.message; }
      if (state.stopped) return;
      if (state.tab === 'experiments') experiments.refresh();
      capture();
      await new Promise(resolve => setTimeout(resolve, document.hidden ? 5000 : 2000));
    }
  }
  function exportEvidence() {
    const experiment = state.tab === 'experiments';
    const report = experiment ? {schema: 'spatial-experiment/1', exportedAt: new Date().toISOString(), session: experiments.snapshot()} : {schema: 'spatial-stats/1', exportedAt: new Date().toISOString(), selected: state.frozen || state.history.at(-1), history: state.history,
      limitations: ['Topic rates are observer measurements, not subscriber queue depth.', 'Process CPU uses one core = 100%; host CPU is normalized across cores.', 'GPU availability and CPU placement depend on OS support.', 'Logs contain run warnings/errors, not the OS unified log.']};
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], {type: 'application/json'}));
    const link = document.createElement('a'); link.href = url; link.download = `spatial-${experiment ? 'experiment' : 'stats'}-${new Date().toISOString().replaceAll(':', '-')}.json`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    app.toast?.(experiment ? 'Experiment exported: candidate measurements and evidence links.' : 'Diagnostics exported: selected sample and bounded history.', 'info');
  }
  function drawOverview(ui, inner, s) {
    let y = inner.y;
    const host = s.stats?.coordinator?.system, current = s.clients.find(c => c.clientId === app.diagnostics.id) || s.clients.find(c => !c.stale && c.visibility === 'visible');
    const devices = host?.gpu?.devices || [], gpu = devices.length ? Math.max(...devices.map(d => d.utilization_percent)) : null;
    const cards = new Rect(inner.x, y, inner.w, 92).cols(4, 8);
    metric(ui, cards[0], 'HOST CPU', `${number(host?.cpu_percent, 0)}%`, `${host?.cpu_count ?? '—'} logical cores`);
    metric(ui, cards[1], 'GPU SAMPLE', `${number(gpu, 0)}%`, host?.gpu?.available ? `${host.gpu.source} · ${number(host.gpu.age_s)} s old` : 'Not measured', gpu >= 90 && host?.gpu?.source !== 'IOAccelerator' ? 'warn' : 'primary');
    metric(ui, cards[2], 'MEMORY', host ? bytes(host.memory_used) : '—', host ? `of ${bytes(host.memory_total)}` : 'No host sample');
    metric(ui, cards[3], 'THIS VIEW', `${number(current?.display?.fps)} fps`, current?.visibility || 'No viewer sample'); y += 108;
    text(ui, `${s.name || 'No blueprint'} · ${s.modules.length} modules · ${s.stats?.workers?.length ?? '—'} workers`, inner.x, y + 10, inner.w, 'fg'); y += 27;
    text(ui, `${host?.hostname || 'Host unknown'} · sample ${time(s.at)} · stats ${s.stats?.stale ? 'STALE' : s.stats?.up ? `${number(s.stats.age)} s old` : 'UNAVAILABLE'}`, inner.x, y + 10, inner.w); y += 30;
    const issues = findings(s);
    ui.heading(new Rect(inner.x, y, inner.w, 30), 'OBSERVATIONS', `${issues.length} signals`); y += 35;
    if (!issues.length) { text(ui, 'No thresholds crossed in available measurements. Unmeasured paths remain unknown.', inner.x, y + 14, inner.w); y += 32; }
    for (const issue of issues) {
      ui.lamp(inner.x + 8, y + 14, issue.tone);
      y += ui.wrap(issue.title, new Rect(inner.x + 25, y, inner.w - 25, 0), {size: SIZE.sm, color: ui.tone(issue.tone), maxLines: 2}) + 4;
      y += ui.wrap(issue.detail, new Rect(inner.x + 25, y, inner.w - 25, 0), {size: SIZE.xs, color: ui.tone('muted'), maxLines: 3}) + 12;
    }
    ui.heading(new Rect(inner.x, y, inner.w, 30), 'RECENT WARNINGS / ERRORS'); y += 36;
    for (const record of s.logs.slice(-4).reverse()) {
      text(ui, `${String(record.timestamp).slice(11, 23)} UTC · ${record.level} · ×${record.count}`, inner.x, y + 12, inner.w, record.level === 'warning' ? 'warn' : 'danger'); y += 26;
      y += ui.wrap(record.event, new Rect(inner.x, y, inner.w, 0), {size: SIZE.xs, maxLines: 3}) + 10;
    }
    if (!s.logs.length) { text(ui, s.logError || 'No warnings received in this observation window.', inner.x, y + 14, inner.w); y += 30; }
    ui.heading(new Rect(inner.x, y, inner.w, 30), 'MEASUREMENT COVERAGE'); y += 36;
    for (const note of ['Graph: actual live instances and stream wiring; no actuation from this panel.', 'Streams: gateway input → encode/send → receive/decode → display.', 'CPU placement: current core and allowed cores only where the OS exposes them.', 'Internal subscriber backlog / per-module callback time: not exported by this runtime.', 'History is collected while Stats is open. Freeze preserves a sample; Export includes the recent window.']) {
      y += ui.wrap(note, new Rect(inner.x, y, inner.w, 0), {size: SIZE.xs, color: ui.tone('muted'), maxLines: 2}) + 10;
    }
    return y - inner.y;
  }
  function drawSystem(ui, inner, s) {
    const host = s.stats?.coordinator?.system;
    if (!host) { ui.empty(new Rect(inner.x, inner.y, inner.w, 180), 'Host counters unavailable.', 'Requires the resource monitor with host sampling and --dtop.'); return 180; }
    let y = inner.y;
    ui.heading(new Rect(inner.x, y, inner.w, 30), `${host.hostname} · ${host.platform}`, `${number(host.cpu_percent)}% total CPU`); y += 40;
    const cores = host.cpu_per_core || [];
    for (let i = 0; i < cores.length; i += 4) {
      const cells = new Rect(inner.x, y, inner.w, 50).cols(4, 12);
      cores.slice(i, i + 4).forEach((value, j) => { const r = cells[j]; text(ui, `CPU ${i + j} · ${number(value, 0)}%`, r.x, r.y + 12, r.w, value > 90 ? 'warn' : 'fg'); ui.meter(new Rect(r.x, r.y + 30, r.w, 7), value / 100); }); y += 50;
    }
    text(ui, `Memory ${bytes(host.memory_used)} / ${bytes(host.memory_total)} · swap ${bytes(host.swap_used)} · load ${host.load_average.map(v => number(v)).join(' / ')}`, inner.x, y + 16, inner.w); y += 42;
    ui.heading(new Rect(inner.x, y, inner.w, 30), 'GPU', `${host.gpu?.source || 'Unavailable'} · ${number(host.gpu?.age_s)} s old`); y += 38;
    for (const gpu of host.gpu?.devices || []) {
      text(ui, `${gpu.name} · sample ${number(gpu.utilization_percent)}% · memory ${bytes(gpu.memory_used)}`, inner.x, y + 14, inner.w, gpu.utilization_percent > 90 && host.gpu.source !== 'IOAccelerator' ? 'warn' : 'fg'); y += 28;
      text(ui, `Renderer ${number(gpu.renderer_percent)}% · tiler ${number(gpu.tiler_percent)}% · temperature ${number(gpu.temperature_c)}°C`, inner.x, y + 14, inner.w); y += 36;
    }
    if (!host.gpu?.available) { text(ui, host.gpu?.reason || 'GPU measurement unavailable.', inner.x, y + 14, inner.w); y += 34; }
    else { y += ui.wrap('Driver samples refresh every 5 s. A 100% sample does not prove sustained GPU saturation; IOAccelerator may alternate between 0% and 100%.', new Rect(inner.x, y, inner.w, 0), {size: SIZE.xs, color: ui.tone('muted'), maxLines: 3}) + 18; }
    ui.heading(new Rect(inner.x, y, inner.w, 30), 'NETWORK INTERFACES', 'Counters on runtime host'); y += 38;
    for (const net of [...host.network || []].sort((a, b) => (b.rx_bytes_sec || 0) + (b.tx_bytes_sec || 0) - (a.rx_bytes_sec || 0) - (a.tx_bytes_sec || 0))) {
      if (!net.up && !net.rx_bytes_sec && !net.tx_bytes_sec) continue;
      text(ui, `${net.name} · ${net.up ? 'UP' : 'DOWN'} · ${net.speed_mbps ? `${net.speed_mbps} Mb/s link` : 'Link speed unavailable'}`, inner.x, y + 13, inner.w, 'fg');
      text(ui, `↓ ${bytes(net.rx_bytes_sec, '/s')}  ↑ ${bytes(net.tx_bytes_sec, '/s')} · drops ${number(finite(net.rx_drops_sec) && finite(net.tx_drops_sec) ? net.rx_drops_sec + net.tx_drops_sec : null)} /s · errors ${number(finite(net.rx_errors_sec) && finite(net.tx_errors_sec) ? net.rx_errors_sec + net.tx_errors_sec : null)} /s`, inner.x, y + 36, inner.w); y += 58;
    }
    text(ui, 'Host interface traffic includes other applications. See Streams for this viewer’s WebRTC link.', inner.x, y + 15, inner.w); y += 35;
    return y - inner.y;
  }
  function drawProcesses(ui, inner, s) {
    if (!s.stats?.up) { ui.empty(new Rect(inner.x, inner.y, inner.w, 180), 'Process telemetry unavailable.', s.statsError || 'Run with --dtop.'); return 180; }
    const rows = [], stats = s.stats;
    if (stats.coordinator) rows.push({name: 'Coordinator', key: 'coordinator', sample: stats.coordinator});
    for (const w of stats.workers || []) rows.push({name: `W${w.worker_id} · ${(w.module_instances?.length ? w.module_instances : w.modules || []).join(', ')}`, key: `worker:${w.worker_id}`, sample: w});
    rows.sort((a, b) => b.sample.cpu_percent - a.sample.cpu_percent);
    let y = inner.y;
    text(ui, 'CPU: 100% = one logical core. Worker total includes children below; do not sum them twice.', inner.x, y + 12, inner.w); y += 34;
    for (const {name, key, sample: p} of rows) {
      const r = new Rect(inner.x, y, inner.w, 88);
      ui.lamp(r.x + 8, r.y + 17, stats.stale ? 'warn' : p.alive === false ? 'danger' : 'ok');
      text(ui, name, r.x + 25, r.y + 17, r.w - 225, 'fg', SIZE.sm);
      text(ui, `PID ${p.pid} · ${p.dedicated ? 'dedicated' : 'shared/pool'} · ${bytes(p.pss || p.rss)} · ${p.num_threads} threads · ${p.num_fds} FDs`, r.x + 25, r.y + 42, r.w - 225);
      text(ui, `Core ${p.cpu_core ?? 'unavailable'} · affinity ${p.cpu_affinity?.join(',') || 'OS managed / unavailable'}`, r.x + 25, r.y + 66, r.w - 225);
      text(ui, `${number(p.cpu_percent)}%`, r.r - 120, r.y + 17, 120, 'primary', SIZE.md);
      const history = stats.cpuHistory?.[key]; if (history?.length > 1) ui.spark(new Rect(r.r - 190, r.y + 40, 180, 28), history, {max: Math.max(100, ...history)});
      y += 88;
      for (const c of p.children || []) { text(ui, `   ↳ PID ${c.pid} ${c.name} · ${number(c.cpu_percent)}% CPU`, inner.x + 20, y + 13, inner.w - 20); y += 28; }
      ui.hair(inner.x, y, inner.r, y); y += 5;
    }
    return y - inner.y;
  }
  function drawStreams(ui, inner, s) {
    let y = inner.y;
    for (const client of [...s.clients].sort((a, b) => Number(a.stale) - Number(b.stale) || Number(b.clientId === app.diagnostics.id) - Number(a.clientId === app.diagnostics.id))) {
      const mine = client.clientId === app.diagnostics.id;
      ui.heading(new Rect(inner.x, y, inner.w, 30), `${client.immersive ? 'XR' : 'BROWSER'} ${client.clientId.slice(0, 6)}${mine ? ' · THIS VIEW' : ''}`, `${client.stale ? 'STALE' : client.visibility} · ${number(client.display?.fps)} fps`); y += 38;
      text(ui, `RTT ${number(client.link?.rttMs)} ms · UI frame p95 ${number(client.display?.frameMsP95)} ms · ${client.connection}`, inner.x, y + 12, inner.w); y += 30;
      const input = client.teleop?.nativeInput;
      if (input?.available) {
        const delivery = input.delivery, host = input.hostTiming, acquisition = input.acquisitionTiming;
        text(ui, `NATIVE INPUT · ${input.active ? 'TRACKED' : 'HELD'} · ${input.reason}`, inner.x, y + 12, inner.w, input.active ? 'ok' : 'warn'); y += 30;
        text(ui, `Receipt age ${number(delivery?.lastReceiptAgeMs)} ms · accepted age ${number(delivery?.lastAcceptedAgeMs)} ms · pose age ${number(input.ageMs)} ms`, inner.x, y + 12, inner.w); y += 26;
        text(ui, `Acquisition gap max ${number(acquisition?.maxGapMs)} ms · work max ${number(acquisition?.maxDurationMs)} ms · bridge age max ${number(delivery?.maxBridgeAgeMs)} ms`, inner.x, y + 12, inner.w); y += 26;
        text(ui, `Bridge round trip max ${number(host?.bridge?.maxDurationMs)} ms · busy drops ${number(host?.skippedInFlight, 0)} · sequence gaps ${number(delivery?.sequenceGaps, 0)}`, inner.x, y + 12, inner.w); y += 26;
        text(ui, `Scene export max ${number(host?.sceneExport?.maxDurationMs)} ms · native apply max ${number(host?.sceneApply?.maxDurationMs)} ms · maxima are historical`, inner.x, y + 12, inner.w); y += 26;
        text(ui, `Accepted ${number(delivery?.accepted, 0)} · rejected ${number(delivery?.rejected, 0)} · pose-loss frames ${number(delivery?.poseLossFrames, 0)} · last stop ${client.teleop.lastStop?.reason || 'none'}`, inner.x, y + 12, inner.w); y += 26;
        if (delivery?.lastRejection) { text(ui, `Last rejection #${delivery.lastRejection.sequence}: ${delivery.lastRejection.reason}`, inner.x, y + 12, inner.w, 'warn'); y += 26; }
      }
      const path = client.link?.gateway?.selectedPath, bw = client.link?.gateway?.bandwidth;
      text(ui, `Path ${path?.local?.type || '—'} → ${path?.remote?.type || '—'} · ${path?.local?.protocol || '—'} · observer ${client.collector?.rtc?.state || 'unknown'}`, inner.x, y + 12, inner.w); y += 26;
      text(ui, `Video queue ${number(bw?.videoQueueDelayMs)} ms · pacer ${number(bw?.pacerDelayMs)} ms · ${number(bw?.pacerDroppedPackets, 0)} pacer drops · brake ${bw?.videoBrakeReason || 'none reported'}`, inner.x, y + 12, inner.w); y += 30;
      for (const c of client.cameras || []) {
        const finding = cameraFinding(c, client), rows = new Rect(inner.x, y + 30, inner.w, 62).cols(5, 6);
        text(ui, c.key, inner.x, y + 13, inner.w, 'fg', SIZE.sm);
        [['INPUT', c.sourceFps], ['SEND', c.sentFps], ['RECEIVE', c.receivedFps], ['DECODE', c.decodedFps], ['DISPLAY', c.displayedFps]].forEach(([label, value], i) => {
          const r = rows[i]; text(ui, label, r.x, r.y + 10, r.w); text(ui, `${number(value)} fps`, r.x, r.y + 35, r.w, 'primary', SIZE.md);
        }); y += 96;
        text(ui, `${finding.stage}: ${finding.detail}`, inner.x, y + 12, inner.w, finding.tone); y += 28;
        const stages = c.latency?.stages;
        text(ui, `Encode p95 ${number(stages?.encoding?.p95)} ms · track→shown p95 ${number(stages?.trackToShown?.p95)} ms · buffer ${number(c.jitterBufferMs)} ms`, inner.x, y + 12, inner.w); y += 26;
        text(ui, `Last shown ${number(c.lastDisplayedAgoMs)} ms ago · decode ${number(c.decodeMs)} ms · lost packets ${number(c.receiver?.packetsLost, 0)} · freezes ${number(c.receiver?.freezeCount, 0)}`, inner.x, y + 12, inner.w); y += 32;
        ui.hair(inner.x, y, inner.r, y); y += 10;
      }
      if (!client.cameras?.length) { text(ui, 'No displayed camera subscriptions in this viewer.', inner.x, y + 14, inner.w); y += 30; }
      const bandwidth = client.link?.gateway?.bandwidth;
      text(ui, `Link grant ${bytes(bandwidth?.budgetBytesPerSec, '/s')} · demand ${bytes(bandwidth?.demandBytesPerSec, '/s')}`, inner.x, y + 14, inner.w); y += 32;
      for (const stream of (client.streams || []).filter(t => t.stats?.queuedBytes > 0 || t.stats?.blockedMs > 0 || t.allocation?.constrained)) {
        text(ui, stream.key, inner.x, y + 12, inner.w, 'warn'); y += 25;
        text(ui, `Queued ${bytes(stream.stats?.queuedBytes)} · blocked ${number(stream.stats?.blockedMs)} ms cumulative · constrained ${!!stream.allocation?.constrained}`, inner.x, y + 12, inner.w); y += 32;
      }
      y += 12;
    }
    ui.heading(new Rect(inner.x, y, inner.w, 30), 'ALL LIVE TOPICS', 'Select a writer to inspect its module'); y += 38;
    for (const t of [...s.topics].sort((a, b) => (b.bps || 0) - (a.bps || 0))) {
      const r = new Rect(inner.x, y, inner.w, 55);
      ui.row(r, {id: `stats-topic:${t.key}`, onClick: () => { const writer = t.writers[0]; if (writer) openModule(app, writer); }});
      text(ui, t.topic, r.x + 5, r.y + 14, r.w - 235, 'fg');
      text(ui, `${t.type || 'Python'} · ${t.rateState || 'unobserved'} · ${t.writers.length} writers → ${t.readers.length} readers`, r.x + 5, r.y + 38, r.w - 235);
      text(ui, `${number(t.hz)} Hz · ${bytes(t.bps, '/s')}`, r.r - 225, r.y + 14, 220, 'primary');
      if (t.history?.length > 2) ui.spark(new Rect(r.r - 220, r.y + 28, 215, 20), t.history);
      y += 55;
    }
    return y - inner.y;
  }
  function drawEvents(ui, inner, s) {
    let y = inner.y;
    text(ui, 'Run warnings/errors, folded by consecutive identical messages. Times below are UTC.', inner.x, y + 13, inner.w); y += 35;
    if (s.logError) { text(ui, s.logError, inner.x, y + 13, inner.w, 'danger'); y += 30; }
    for (const record of [...s.logs].reverse()) {
      const tone = record.level === 'warning' ? 'warn' : 'danger';
      text(ui, `${String(record.timestamp).slice(11, 23)} · ${record.level.toUpperCase()} · ×${record.count} · ${record.logger}`, inner.x, y + 13, inner.w, tone); y += 28;
      y += ui.wrap(record.event, new Rect(inner.x, y, inner.w, 0), {size: SIZE.xs, family: 'mono', maxLines: 6}) + 12;
    }
    return y - inner.y;
  }
  const panel = app.panel({
    id, title: 'Stats', glyph: 'pulse', width: .68, height: .58, onClose: () => app.dock.close(id),
    draw(ui, content) {
      const s = state.frozen || state.history.at(-1);
      const experiment = state.tab === 'experiments';
      const top = content.cutTop(32, 8);
      ui.button(top.cutRight(100, 8), 'EXPORT', exportEvidence, {id: 'stats-export', size: SIZE.xs, enabled: experiment ? experiments.hasData() : !!s});
      if (!experiment) ui.button(top.cutRight(100, 8), state.frozen ? 'LIVE' : 'FREEZE', () => { if (state.frozen) { state.frozen = null; state.frozenWindow = null; } else { state.frozenWindow = state.history.slice(); state.frozen = state.frozenWindow.at(-1); } }, {id: 'stats-freeze', size: SIZE.xs, enabled: !!s, tone: state.frozen ? 'warn' : 'primary'});
      text(ui, experiment ? 'EXPERIMENT EVIDENCE · read only' : s ? `${state.frozen ? 'FROZEN' : 'LIVE'} ${time(s.at)} · ${state.history.length} samples` : 'Collecting diagnostics…', top.x, top.cy, top.w, !experiment && state.frozen ? 'warn' : 'primary');
      if (!experiment && state.frozen && state.frozenWindow?.length > 1) ui.slider(content.cutTop(30, 8), Math.max(0, state.frozenWindow.indexOf(state.frozen)), 0, state.frozenWindow.length - 1, index => { state.frozen = state.frozenWindow[Math.round(index)]; }, {id: 'stats-history', step: 1, format: index => time(state.frozenWindow[Math.round(index)].at)});
      ui.chips(content.cutTop(36, 10), [['overview', 'OVERVIEW'], ['graph', 'GRAPH'], ['system', 'SYSTEM'], ['processes', 'WORKERS'], ['streams', 'STREAMS'], ['events', 'EVENTS'], ['experiments', 'EXPERIMENTS']], state.tab, tab => { state.tab = tab; if (tab === 'experiments') experiments.refresh(); }, {id: 'stats-tab', size: SIZE.xs});
      if (state.tab === 'experiments') { experiments.draw(ui, content); return; }
      if (!s) { ui.empty(content, 'Collecting measurements…'); return; }
      if (state.tab === 'graph') { drawStatsGraph(ui, content, s, state.graph, app); return; }
      const draws = {overview: drawOverview, system: drawSystem, processes: drawProcesses, streams: drawStreams, events: drawEvents};
      ui.scroll(content, state.tab, inner => draws[state.tab](ui, inner, s));
    },
  });
  const experiments = experimentView(panel);
  panel.onDispose = () => { state.stopped = true; experiments.close(); };
  capture(); poll();
  return app.dock.open(panel, 'right');
}
