// Pure diagnostics calculations. Unknown, stale and zero are different states.
export const finite = value => typeof value === 'number' && Number.isFinite(value);
export const number = (value, digits = 1) => finite(value) ? value.toFixed(digits) : '—';
export const instanceId = name => name.includes('/') ? name.replaceAll('/', ':') : name.toLowerCase();
export function processFor(module, modules, stats) {
  const workers = stats?.workers || [];
  const exact = workers.filter(w => w.module_instances?.some(name => instanceId(name) === module.id));
  if (exact.length === 1) return exact[0];
  // Old runtimes expose classes only: refuse an ambiguous match (e.g. left/right cameras).
  if (workers.some(w => w.module_instances?.length)) return null;
  if (modules.filter(m => m.name === module.name).length !== 1) return null;
  const matches = workers.filter(w => w.modules?.includes(module.name));
  return matches.length === 1 ? matches[0] : null;
}
export function applyRates(topics, answer, at = Date.now()) {
  for (const topic of topics.values()) {
    // Desktop aggregates topic/type across domains; do not claim a per-domain measurement.
    const matches = (answer.topics || []).filter(r => r.topic === topic.topic && (r.type || null) === (topic.type || null));
    const row = matches.length === 1 ? matches[0] : null;
    topic.hz = answer.up && row ? row.hz : null;
    topic.bps = answer.up && row ? row.bps : null;
    topic.history = row?.history || [];
    topic.rateState = !answer.up ? 'unavailable' : matches.length > 1 ? 'ambiguous' : row ? 'observed' : 'unobserved';
    topic.rateAt = at;
  }
}
export function cameraFinding(camera, client) {
  if (client.stale) return {tone: 'muted', stage: 'STALE', detail: 'Viewer report expired; no current frame-rate claim.'};
  if (client.visibility !== 'visible' && !client.immersive) return {tone: 'muted', stage: 'BACKGROUND', detail: 'Browser can throttle a hidden view.'};
  if (finite(camera.lastDisplayedAgoMs) && camera.lastDisplayedAgoMs > 1000) return {tone: 'danger', stage: 'NO RECENT FRAME', detail: `Last displayed ${number(camera.lastDisplayedAgoMs)} ms ago.`};
  const stages = [['INPUT', camera.sourceFps], ['SEND', camera.sentFps], ['RECEIVE', camera.receivedFps], ['DECODE', camera.decodedFps], ['DISPLAY', camera.displayedFps]];
  for (let i = 1; i < stages.length; i++) {
    const [before, a] = stages[i - 1], [after, b] = stages[i];
    if (finite(a) && finite(b) && a >= 2 && b < a * 0.75) return {tone: 'warn', stage: `${before} → ${after}`, detail: `${number(a)} → ${number(b)} fps in this sample; inspect this boundary.`};
  }
  if (finite(camera.sourceFps) && camera.sourceFps < 9.5) return {tone: 'warn', stage: 'LOW INPUT', detail: `Gateway sees ${number(camera.sourceFps)} fps; loss is already upstream of encoding.`};
  return {tone: 'muted', stage: 'NO LARGE STAGE DROP', detail: 'Short-window comparison, not a latency or control-health guarantee.'};
}
export function findings(snapshot) {
  const out = [], stats = snapshot.stats, system = stats?.coordinator?.system;
  if (!snapshot.running) out.push({tone: 'warn', title: 'No blueprint running', detail: 'System and stream observations require a running stack.'});
  if (snapshot.statsError || !stats?.up) out.push({tone: 'warn', title: 'Process telemetry unavailable', detail: snapshot.statsError || 'Start this run with --dtop to publish resource measurements.'});
  if (stats?.stale) out.push({tone: 'danger', title: 'Resource monitor stale', detail: `Last report ${number(stats.age)} s ago; displayed values are historical.`});
  for (const device of system?.gpu?.devices || []) if (device.utilization_percent >= 90) out.push({tone: system.gpu.source === 'IOAccelerator' ? 'muted' : 'warn', title: `${device.name}: GPU sample ${number(device.utilization_percent, 0)}%`, detail: `Driver reading ${number(system.gpu.age_s)} s old; refreshed every 5 s. A high sample does not establish sustained saturation or the cause of slow frames.`});
  if (system?.memory_percent > 90) out.push({tone: 'warn', title: 'Host memory pressure', detail: `${number(system.memory_percent)}% used; inspect swap and other applications.`});
  if (snapshot.ratesError || !snapshot.ratesUp) out.push({tone: 'warn', title: 'Topic rate observer unavailable', detail: snapshot.ratesError || 'No current publication-rate measurement.'});
  for (const w of stats?.workers || []) if (!w.alive) out.push({tone: 'danger', title: `Worker ${w.worker_id} stopped`, detail: (w.module_instances || w.modules || []).join(', ')});
  for (const client of snapshot.clients || []) for (const camera of client.cameras || []) {
    const result = cameraFinding(camera, client);
    if (result.tone === 'warn' || result.tone === 'danger') out.push({...result, title: `${camera.key}: ${result.stage}`});
  }
  return out;
}
export function foldLogs(records) {
  const result = [];
  for (const row of records) {
    const previous = result.at(-1);
    if (previous && previous.event === row.event && previous.logger === row.logger && previous.level === row.level) {
      previous.count++; previous.timestamp = row.timestamp;
    } else result.push({...row, count: 1});
  }
  return result;
}
