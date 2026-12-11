import {test} from 'node:test';
import assert from 'node:assert/strict';
import {applyRates, processFor, cameraFinding, findings, foldLogs} from '../frontend/src/data/stats-model.js';
import {layout, flowPath} from '../frontend/vendor/dimos-react/graph.js';

test('duplicate camera classes resolve only through exact instance identity', () => {
  const left = {id: 'main:left:simcamera', name: 'SimCamera'}, right = {id: 'main:right:simcamera', name: 'SimCamera'}, modules = [left, right];
  const workers = [{pid: 11, modules: ['SimCamera'], module_instances: ['main/left/simcamera']}, {pid: 12, modules: ['SimCamera'], module_instances: ['main/right/simcamera']}];
  assert.equal(processFor(left, modules, {workers}).pid, 11);
  assert.equal(processFor(right, modules, {workers}).pid, 12);
  assert.equal(processFor(left, modules, {workers: workers.map(({module_instances, ...w}) => w)}), null);
  assert.equal(processFor(left, modules, {workers: [workers[1]]}), null);
});
test('domain keys use declared topic/type and never manufacture a zero or sum duplicate rows', () => {
  const t = {topic: '/left/image', type: 'sensor_msgs.Image'}, topics = new Map([['dimos-domains/run/left/image/sensor_msgs.Image', t]]);
  const row = {topic: t.topic, type: t.type, hz: 17, bps: 100};
  applyRates(topics, {up: true, topics: [row]}); assert.equal(t.hz, 17);
  applyRates(topics, {up: true, topics: []}); assert.equal(t.hz, null); assert.equal(t.rateState, 'unobserved');
  applyRates(topics, {up: true, topics: [row, row]}); assert.equal(t.hz, null); assert.equal(t.rateState, 'ambiguous');
  applyRates(topics, {up: false}); assert.equal(t.rateState, 'unavailable');
  applyRates(topics, {up: true, topics: [{...row, hz: 0}]}); assert.equal(t.hz, 0);
});
test('camera diagnostics distinguish upstream, downstream and hidden/stale views', () => {
  const c = {sourceFps: 10, sentFps: 10, receivedFps: 4, decodedFps: 4, displayedFps: 4}, viewer = {visibility: 'visible'};
  assert.equal(cameraFinding(c, viewer).stage, 'SEND → RECEIVE');
  assert.equal(cameraFinding({...c, sourceFps: 4, sentFps: 4}, viewer).stage, 'LOW INPUT');
  assert.equal(cameraFinding(c, {visibility: 'hidden'}).stage, 'BACKGROUND');
  assert.equal(cameraFinding(c, {...viewer, stale: true}).stage, 'STALE');
  assert.equal(cameraFinding({...c, lastDisplayedAgoMs: 2000}, viewer).tone, 'danger');
  assert.equal(cameraFinding({}, viewer).tone, 'muted');
});
test('missing stats and monitor staleness remain visible instead of a healthy empty list', () => {
  assert.ok(findings({running: true, ratesUp: true, stats: null}).some(x => /unavailable/.test(x.title)));
  assert.ok(findings({running: true, ratesUp: true, stats: {up: true, stale: true, age: 12}}).some(x => x.tone === 'danger'));
});
test('log folding preserves source, severity and last timestamp', () => {
  const row = {event: 'IMU dropped', logger: 'sim', level: 'warning', timestamp: '1'};
  const folded = foldLogs([row, {...row, timestamp: '2'}, {...row, level: 'error'}]);
  assert.equal(folded.length, 2); assert.equal(folded[0].count, 2); assert.equal(folded[0].timestamp, '2'); assert.equal(row.timestamp, '1');
});
test('a cached IOAccelerator burst is informational, not a sustained saturation alarm', () => {
  const gpu = {source: 'IOAccelerator', age_s: 4, devices: [{name: 'GPU', utilization_percent: 100}]};
  const snapshot = {running: true, ratesUp: true, stats: {up: true, coordinator: {system: {gpu}}}};
  const [reading] = findings(snapshot);
  assert.equal(reading.tone, 'muted');
  assert.match(reading.title, /GPU sample 100%/);
  assert.match(reading.detail, /4.0 s old/);
  assert.match(reading.detail, /does not establish sustained saturation/);
  gpu.source = 'nvidia-smi';
  assert.equal(findings(snapshot)[0].tone, 'warn');
});
test('pinned shared graph handles a live feedback cycle in all exposed layouts', () => {
  const nodes = ['body', 'control', 'camera'].map(id => ({id, w: 230, h: 82})), edges = [{from: 'body', to: 'control'}, {from: 'control', to: 'body'}, {from: 'body', to: 'camera'}];
  for (const id of ['hierarchy', 'vertical', 'force']) {
    const result = layout(id, nodes, edges);
    assert.equal(result.positions.size, 3);
    for (const pos of result.positions.values()) assert.ok(Number.isFinite(pos.x) && Number.isFinite(pos.y));
    const path = flowPath({...nodes[0], ...result.positions.get('body')}, {...nodes[1], ...result.positions.get('control')}, result.routes.get(0) || [], !!result.vertical);
    assert.ok(!path.includes('NaN'));
  }
});
