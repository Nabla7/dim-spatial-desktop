// A provider advertises observations over a read-only stream. Only an operator
// gesture can start a step. Keep the chosen target and observation revision
// together through dispatch, even if the menu changes while a finger is down.
import {gateway} from './gateway.js';
import {randomUUID, words} from '../util.js';

const RPCS = {
  run_action: ['verb', 'target', 'revision'],
  run_routine: ['routine_id', 'revision'],
  save_routine: ['name', 'steps'],
  cancel_run: ['run_id'],
};

export function actionProviders(modules) {
  const found = [];
  for (const module of modules) {
    const port = module.streams?.find(s => s.name === 'action_menu' && s.direction === 'out' && s.key && /(^|\.)String$/.test(s.type));
    if (!port) continue;
    if (Object.entries(RPCS).every(([name, params]) => module.rpcs.some(rpc =>
      rpc.name === name && params.every(p => rpc.params?.some(arg => arg.name === p))
      && !rpc.params?.some(arg => arg.required && !params.includes(arg.name))))) found.push({module, port});
  }
  return found;
}

export const sameStep = (a, b) => !!a && !!b && a.verb === b.verb && a.target === b.target;
const validStep = s => typeof s?.verb === 'string' && typeof s.target === 'string';
const validSteps = steps => Array.isArray(steps) && steps.length > 0 && steps.length <= 16 && steps.every(validStep);
const validRoutine = r => r?.id && r.name && validSteps(r.steps) && ((r.version === 1 && r.for_each == null && r.resolved == null) ||
  (r.version === 2 && typeof r.for_each === 'string' && r.for_each &&
    ((validSteps(r.resolved) && r.resolved.length % r.steps.length === 0 &&
      r.resolved.every((s, i) => s.verb === r.steps[i % r.steps.length].verb)) ||
     (typeof r.reason === 'string' && r.reason && r.resolved == null))));

const coords = (value, n) => Array.isArray(value) && value.length === n && value.every(Number.isFinite);
function validGeometry(offer) {
  if (offer.region != null && (!offer.region || typeof offer.region !== 'string')) return false;
  if (offer.position != null || offer.region || offer.footprint != null) {
    if (!coords(offer.position, 3)) return false;
  }
  const points = offer.footprint;
  return points == null || (Array.isArray(points) && points.length >= 3 && points.length <= 32 && points.every(p => coords(p, 2)));
}

// One row per authored region. The actual command always names a specific
// sample. Keep an explicit selection even when new evidence blocks it.
export const regionSamples = (offers, focus) => focus?.region
  ? offers.filter(o => o.region === focus.region && o.verb === focus.verb) : [];

// The first two distinct positions give the column direction. The
// perpendicular separates rows on a horizontal support in any TF frame.
// Missing cells stay blank. Only provider-issued targets are selectable.
export function sampleGrid(points) {
  const line = [points];
  if (points.length < 3 || points.some(o => !coords(o.position, 3))) return line;
  const [x0, y0, z0] = points[0].position;
  const dx = points[1].position[0] - x0, dy = points[1].position[1] - y0;
  const step = Math.hypot(dx, dy);
  if (step < 0.0001) return line;
  const cells = points.map(o => {
    const [x, y] = o.position;
    return {
      point: o,
      column: Math.round(1000 * ((x - x0) * dx + (y - y0) * dy) / step),
      row: Math.round(1000 * ((x - x0) * dy - (y - y0) * dx) / step),
    };
  });
  const sorted = items => [...new Set(items)].sort((a, b) => a - b);
  const rows = sorted(cells.map(c => c.row)), cols = sorted(cells.map(c => c.column));
  // A single row can start with the preferred point in the middle.
  // Sort the drawing and keyboard steps spatially, keeping that default.
  if (points.some(o => Math.abs(o.position[2] - z0) > 0.001)
      || rows.length * cols.length > 2 * points.length) return line;
  const grid = rows.map(() => Array(cols.length).fill(null));
  for (const cell of cells) {
    const row = grid[rows.indexOf(cell.row)], i = cols.indexOf(cell.column);
    if (row[i]) return line;
    row[i] = cell.point;
  }
  return grid;
}

export function groupOffers(offers, selected = null) {
  const groups = new Set(), result = [];
  for (const offer of offers) {
    if (!offer.region) { result.push(offer); continue; }
    const key = offer.verb + ':' + offer.region;
    if (groups.has(key)) continue;
    const points = regionSamples(offers, offer);
    groups.add(key);
    // Preserve the familiar endpoints of the provider's first row.
    const primary = sampleGrid(points).find(row => row.includes(points[0]));
    result.push(points.find(o => sameStep(o, selected))
      || [points[0], primary.at(-1), ...points].find(o => o && !o.reason) || offer);
  }
  return result;
}

// Match the available choices on the deck. A press on a world marker
// previews that choice. Regions keep their finer placement controls.
export function sceneChoices(choices, focus) {
  if (focus?.region || !coords(focus?.position, 3)) return [];
  const visible = [];
  for (const offer of choices) {
    if (offer.reason || sameStep(offer, focus) || !coords(offer.position, 3)) continue;
    // Keep stacked choices (e.g. pick and inspect) together. Distinct
    // destinations for one verb can be closer than two work areas.
    if ([focus, ...visible].some(other =>
      Math.hypot(...offer.position.map((v, i) => v - other.position[i])) < (offer.verb === other.verb ? 0.065 : 0.1))) continue;
    visible.push(offer);
    if (visible.length === 8) break;
  }
  return visible;
}

export function readMenu(data) {
  const menu = JSON.parse(data), c = menu?.context;
  if (menu?.version !== 2) throw Error('Unsupported action menu');
  if (menu.error) throw Error(String(menu.error));
  if (menu.menu_time_ms !== undefined && (!Number.isSafeInteger(menu.menu_time_ms) || menu.menu_time_ms < 0))
    throw Error('Invalid menu time');
  const objects = c?.objects ?? [];
  if (!Array.isArray(objects) || !objects.every(o => o?.target && typeof o.target === 'string'
      && typeof o.name === 'string' && coords(o.position, 3) && Number.isFinite(o.distance_m) && o.distance_m >= 0
      && (o.collection == null || (typeof o.collection === 'string' && !o.collections))
      && (o.collections == null || (Array.isArray(o.collections)
        && o.collections.every(group => typeof group === 'string' && group.length)
        && new Set(o.collections).size === o.collections.length))
      && (o.hint == null || typeof o.hint === 'string')
      && (o.destinations == null || (typeof o.destinations === 'object' && !Array.isArray(o.destinations)
        && Object.values(o.destinations).every(v => typeof v === 'string'))))
      || new Set(objects.map(o => o.target)).size !== objects.length) throw Error('Invalid observed objects');
  // Earlier version 2 recordings could name only one measured group per object.
  for (const object of objects) {
    if (object.collection) object.collections = [object.collection];
    delete object.collection;
  }
  if (!c?.revision || typeof c.state !== 'string' || !Array.isArray(c.offers)
      || (c.drive_reason != null && typeof c.drive_reason !== 'string')
      || !c.offers.every(o => validStep(o) && validGeometry(o) && Array.isArray(o.requires) && o.requires.length
        && (o.via == null || validStep(o.via)) && (o.method == null || typeof o.method === 'string')
        && o.requires.every(v => typeof v === 'string')
        && [o.label, o.object_name, o.produces].every(v => typeof v === 'string'))
      || !Array.isArray(menu.routines) || !menu.routines.every(validRoutine)
      || (menu.run && (!menu.run.id || !validSteps(menu.run.steps)))) throw Error('Invalid action menu');
  if (new Set(c.offers.map(o => o.verb + ':' + o.target)).size !== c.offers.length) throw Error('Ambiguous action targets');
  const possession = c.possession;
  if (possession != null && (!possession.pickup?.id || !validStep(possession.pickup.action)
      || possession.pickup.state !== 'succeeded' || typeof possession.detail !== 'string'
      || !['held', 'released', 'lost', 'unconfirmed'].includes(possession.state)
      || !Number.isFinite(possession.observed_at) || !Number.isFinite(possession.acquired_at)))
    throw Error('Invalid hold evidence');
  const results = menu.run?.results;
  if (results != null && (!Array.isArray(results) || results.length > menu.run.step ||
      results.some((r, i) => !r?.id || !sameStep(r.action, menu.run.steps[i]) ||
        typeof r.detail !== 'string' || !['succeeded','cancelled','failed'].includes(r.state))))
    throw Error('Invalid step results');
  return menu;
}

// Authoring checks order. The robot alone can check evidence for a future step.
export function preview(offers, steps) {
  const chain = [];
  for (const step of steps) {
    const offer = offers.find(o => sameStep(o, step)), previous = chain.at(-1);
    if (!offer) return {chain, reason: 'Step ' + (chain.length + 1) + ' unavailable · ' + words(step.verb) + ' / ' + words(step.target), next: []};
    if (previous && !offer.requires.includes(previous.produces))
      return {chain, reason: offer.label + ' requires ' + offer.requires.map(words).join(' or '), next: []};
    chain.push(offer);
  }
  const next = chain.length >= 16 ? [] : offers.filter(o => !chain.length || o.requires.includes(chain.at(-1).produces));
  return {chain, next, reason: null};
}

// Keep compatible routines together without moving a button under a pointer
// as reach or contact changes. Starting still checks the exact target and revision.
export function nearbyRoutines(offers, routines) {
  return routines.map(routine => ({routine, ...(routine.for_each && !routine.resolved
    ? {chain: [], reason: routine.reason || 'No matching objects'}
    : preview(offers, routine.resolved || routine.steps))}))
    .sort((a, b) => Number(!!a.reason) - Number(!!b.reason));
}

// Keep the verbs and order of a saved routine. Work back from the last
// step so a choice cannot strand the next step. A missing target with more
// than one possible replacement must be selected by the operator.
export function bindingPreview(offers, steps, selected = []) {
  const options = [];
  let required = null;
  for (let i = steps.length - 1; i >= 0; i--) {
    options[i] = offers.filter(o => o.verb === steps[i].verb && (!required || required.has(o.produces)));
    if (!options[i].length) return null;
    required = new Set(options[i].flatMap(o => o.requires));
  }
  const chain = [];
  for (let i = 0; i < options.length; i++) {
    if (i) options[i] = options[i].filter(o => o.requires.includes(chain[i - 1].produces));
    const exact = options[i].find(o => sameStep(o, selected[i] || steps[i]));
    if (!exact && selected[i]) return null;  // never replace an explicit choice
    if (!exact && options[i].length > 1) break;
    chain.push(exact || options[i][0]);
  }
  return {chain, options, complete: chain.length === steps.length};
}

export class ContextActions extends EventTarget {
  constructor(controls) {
    super();
    this.controls = controls; this.app = controls.app;
    this.providers = []; this.provider = null; this.subscription = null;
    this.menu = null; this.received = -Infinity; this.selected = null;
    this.focusId = null; this.editor = null; this.interruption = null;
    this.problem = null; this.error = null; this.pending = null; this.owned = null;
    this.recent = []; this.receipts = [];
    let driveNotice = null;
    controls.addEventListener('drive', () => {
      if (!controls.moving) { driveNotice = null; return; }
      const blocked = !this.stale && this.context?.drive_reason;
      if (blocked) {
        // Only the controller can reject motion. Keep the chosen placement
        // visible and explain this press once, never once per drive packet.
        if (driveNotice !== blocked) this.app.toast(blocked, 'warn');
        driveNotice = blocked;
        return;
      }
      this.breakSequence();
      // Driving leaves the previous stance. Let the provider show where
      // to line up next, even if the same work area stays in view.
      if ((this.selected || this.focusId) && !this.running && !this.pending) {
        this.selected = this.focusId = null;
        this.emit();
      }
    });
    this.app.bus.addEventListener?.('state', () => this.listen());
  }

  emit() { this.dispatchEvent(new Event('change')); }
  get available() { return !!this.provider; }
  get context() { return this.menu?.context; }
  get run() { return this.menu?.run; }
  get running() { return this.run?.state === 'running'; }
  get authoring() { return !!this.editor?.active; }
  get cancelReason() {
    return this.run?.state === 'cancelled' && this.interruption?.id === this.run.id
      ? this.interruption.reason : null;
  }
  get inspecting() { return this.app.replay?.active || this.app.scenes?.active; }
  get stale() { return !this.menu || !!this.problem || performance.now() - this.received > 1200; }
  // A stale result can remain on the menu at the start of the next run.
  // Match the exact controller receipt and the declared step, even for
  // consecutive actions with identical verbs and targets.
  get receipt() {
    const {run, context} = this, result = context?.current;
    if (!result?.id || !run || run.action_id !== result.id || run.total !== run.steps.length
        || !Number.isInteger(run.step) || !sameStep(run.steps[run.step - 1], result.action)
        || !['running', 'succeeded', 'failed', 'cancelled'].includes(result.state)) return null;
    return result;
  }

  // A pickup receipt is permanent. A hold can end while the operator drives,
  // long after the pickup run has finished. Bind the two by receipt identity.
  get possession() {
    const evidence = this.context?.possession, receipt = this.receipt;
    if (!evidence || !receipt) return null;
    if (evidence.pickup.id === receipt.id)
      return sameStep(evidence.pickup.action, receipt.action) ? evidence : null;
    return evidence.observed_action_id === receipt.id ? evidence : null;
  }

  get holdInterrupted() {
    return ['lost', 'unconfirmed'].includes(this.possession?.state);
  }

  get driving() {
    const c = this.controls;
    return c.moving || c.aiming || Object.values(c.inputs).some(axes => axes.some(Boolean));
  }

  // Offer only the exact, uninterrupted sequence of local choices. Repeated
  // actions and another operator's identical choices have different IDs.
  choicesFor(outcomes) {
    if (!outcomes?.length || this.driving || this.stale || this.running || this.pending || this.inspecting
        || this.controls.xr.ownsInputs || outcomes.length > this.recent.length) return null;
    const ids = this.receipts.slice(-outcomes.length);
    if (!outcomes.every((r, i) => r.started && r.id === ids[i] && r.state === 'succeeded'
        && r.source === this.context.source && r.candidate === this.context.candidate_sha256)) return null;
    const steps = this.recent.slice(-outcomes.length);
    return preview(this.context.offers, steps).reason ? null : steps;
  }

  get options() { return this.context?.offers.filter(o => o.requires.includes(this.context.state)) || []; }
  get objects() { return this.context?.objects ?? []; }
  get focus() { return this.objects.find(obj => obj.target === this.focusId); }
  get choices() {
    // A repeat may need to approach the same object from a different
    // starting state. Keep that step in the recipe, off the manual
    // controls when this exact pickup is already in reach.
    const options = this.options.filter(o => !(o.operator_rpc === 'home_arms' && this.controls.armHome?.provider));
    const direct = options.filter(o => !o.reason && o.verb === 'pick' && o.via?.verb === 'approach');
    return groupOffers(options.filter(o => o.verb !== 'approach' || !direct.some(p => sameStep(p.via, o))), this.selected);
  }
  get samples() { return regionSamples(this.options, this.choice); }
  // Other things the provider can do with this exact object. A target
  // name alone can also denote a work area with several different poses.
  get alternative() {
    const current = this.choice;
    if (!current || current.region || this.stale || this.running || this.pending) return null;
    const here = this.choices.filter(o => !o.region && o.target === current.target
      && (o === current || !o.reason)
      && (!o.position || !current.position || Math.hypot(...o.position.map((v, i) => v - current.position[i])) < 0.1));
    const i = here.indexOf(current);
    return i >= 0 && here.length > 1 ? here[(i + 1) % here.length] : null;
  }

  get choice() {
    const options = this.choices;
    if (this.selected) return options.find(o => sameStep(o, this.selected)) || this.selected;
    if (this.focusId) {
      if (!this.focus) return null;
      const actions = options.filter(o => o.target === this.focusId && o.verb !== 'navigate');
      const pick = actions.find(o => o.verb === 'pick');
      if (pick && !pick.reason) return pick;
      // After release the pickup may require a new stance. Its link can
      // name a surface, so resolve it against all current choices. Never
      // substitute travel or an unrelated approach for the focused pick.
      const link = (pick || this.context.offers.find(o => o.verb === 'pick' && o.target === this.focusId))?.via;
      const approach = link?.verb === 'approach' && options.find(o => sameStep(o, link));
      if (approach && !approach.reason) return approach;
      return actions.find(o => !o.reason) || approach || pick || actions[0];
    }
    // A provider can report many objects outside its working area. Never
    // turn the first rejection into a permanent instruction to the operator.
    // A transiently blocked placement must never turn the same X press
    // into a trip across the room. Travel needs an explicit selection.
    const first = options.find(o => !o.reason && o.verb !== 'navigate');
    if (first && this.objects.some(obj => obj.target === first.target))
      return options.find(o => !o.reason && o.target === first.target && o.verb === 'pick') || first;
    return first || (this.objects.length ? null : options.find(o => o.verb !== 'navigate'));
  }

  focusObject(target, revision) {
    if (this.pending || this.running || this.stale || revision !== this.context?.revision) return;
    if (target && !this.objects.some(o => o.target === target)) return;
    this.selected = this.error = null;
    this.focusId = target;
    this.emit();
  }

  discover(modules) {
    const {blueprint} = this.app;
    this.providers = actionProviders(modules);
    const previous = this.runId === blueprint.runId && this.providers.find(p => p.module.id === this.provider?.module.id);
    // A routine, its review and pressed scene targets are bound to a provider.
    // Refreshing metadata for the same endpoint must not drop an open draft.
    if (previous && previous.port.key === this.provider.port.key) {
      Object.assign(this.provider, previous);
      this.providers[this.providers.indexOf(previous)] = this.provider;
      return;
    }
    if (this.runId !== blueprint.runId) this.owned = null;
    this.runId = blueprint.runId;
    this.selectProvider(this.providers[0] || null);
  }

  selectProvider(provider) {
    this.disarm('Action provider changed');
    this.interruption = null;
    this.stepNames = null;
    this.breakSequence();
    this.subscription?.close(); this.subscription = null;
    this.provider = provider; this.menu = this.problem = this.error = this.selected = this.focusId = this.owned = this.pending = null;
    this.listen();
  }

  listen() {
    const {bus} = this.app;
    if (!bus.live || !this.provider) {
      this.breakSequence();
      this.subscription?.close(); this.subscription = null; this.received = -Infinity;
    } else if (!this.subscription) {
      const key = this.provider.port.key, runId = this.runId;
      this.subscription = bus.subscribeDecoded(key, {delivery: 'latest', maxHz: 10}, msg => {
        if (key !== this.provider?.port.key || this.runId !== runId || !bus.live) return;
        try {
          const menu = readMenu(msg.data);
          if (this.stale || this.inspecting || this.controls.xr.ownsInputs) this.breakSequence();
          if (menu.run?.id !== this.run?.id) {
            // An object can leave the collection as soon as it is lifted.
            // Remember only the names shown to the operator. Every action
            // still has to resolve against the current provider's live menu.
            const offers = [...(this.stale ? [] : this.context?.offers || []), ...menu.context.offers];
            this.stepNames = menu.run?.steps.map(s => offers.find(o => sameStep(o, s))?.object_name);
            // The first observation can beat the RPC acknowledgement.
            if (this.pending && !this.pending.seen) this.pending.seen = menu.run?.id;
            else if (!this.owned || this.owned.id !== menu.run?.id) this.breakSequence();
            if (this.owned && this.run?.id === this.owned.id) this.owned = null;
          }
          if (this.context?.state !== menu.context.state || menu.run?.state === 'running') this.focusId = null;
          if (this.context?.revision !== menu.context.revision || this.context?.state !== menu.context.state)
            this.selected = this.error = null;
          const finished = this.running && this.run.id === menu.run?.id && menu.run.state !== 'running';
          const previousLoss = this.holdInterrupted && this.receipt.id;
          this.menu = menu; this.problem = null; this.received = performance.now();
          if (this.holdInterrupted && this.receipt.id !== previousLoss && !this.inspecting)
            this.app.toast(this.possession.detail || 'Hold interrupted. Check the object.', 'warn', 7);
          // A receipt on the menu can precede the HTTP reply. Another
          // operator choosing the same target has a different request ID.
          const token = this.pending;
          if (token?.requestId && menu.run?.request_id === token.requestId) {
            this.error = null;
            this.accept(token, menu.run.id);
          } else if (token?.uncertain && menu.menu_time_ms > token.menuTime + 1200) {
            this.pending = null;
            this.breakSequence();
            this.error = 'No matching start confirmed. Check the current action.';
          }
          if (finished && !this.inspecting && ['failed', 'timeout'].includes(this.run.state))
            this.app.toast(this.run.detail || 'Action failed. See Routines for details.', 'warn', 7);
          this.finishStep();
        } catch (error) { this.breakSequence(); this.problem = error.message; }
        this.emit();
      });
    }
    this.emit();
  }

  choose(offer, revision = this.context?.revision) {
    if (this.pending || this.running || this.stale || revision !== this.context?.revision) return;
    const current = this.options.find(item => sameStep(item, offer));
    if (!current) return;
    this.selected = current; this.focusId = this.error = null; this.emit();
  }

  nudge(direction, depth = false) {
    const choice = this.choice, grid = sampleGrid(this.samples);
    const row = grid.findIndex(cells => cells.includes(choice));
    if (row < 0) return;
    const column = grid[row].indexOf(choice);
    const target = depth ? grid[row + direction]?.[column] : grid[row][column + direction];
    if (target) this.choose(target);
  }

  cycle(direction) {
    const choices = this.choices;
    if (!choices.length) return;
    const index = choices.indexOf(this.choice);
    this.choose(index < 0 ? choices[0] : choices[(index + direction + choices.length) % choices.length]);
  }

  reason(offer = this.choice, revision = this.context?.revision) {
    const c = this.controls, {blueprint, bus} = this.app;
    if (!this.available || !blueprint.running || this.runId !== blueprint.runId || !bus.live) return 'Waiting for robot';
    if (this.inspecting) return 'Return to the live scene';
    if (c.estopLatched) return 'Emergency stop latched';
    if (this.stale) return this.problem || (this.menu ? 'Observation expired' : 'Waiting for observations');
    if (this.pending || this.running || this.context.current?.state === 'running') return 'Action in progress';
    if (this.owned && this.run?.id !== this.owned.id) return 'Waiting for the accepted action';
    if (!offer) return this.context.detail || 'No action here';
    if (revision !== this.context.revision) return 'Selection expired';
    const current = this.options.find(o => sameStep(o, offer));
    if (!current) return 'Action unavailable here';
    if (current.reason) return current.reason;
    if (!c.armed) return 'Arm in Control';
    if (c.xr.ownsInputs || c.xr.sceneInputLocked) return 'Release headset control';
    if (this.driving) return this.context.drive_reason || 'Stop driving first';
    return null;
  }

  async send(method, kwargs, token) {
    try {
      const reply = await gateway.callRpc(token.module, method, kwargs, {timeout: 5000, runId: token.runId});
      if (!reply.ok) throw Error(reply.error || 'Command rejected');
      return reply.result;
    } catch (error) {
      if (token.accepted) return null;
      if (token.runId === this.runId && token.module === this.provider?.module.id) {
        token.uncertain = !!token.requestId && (error.status === 0 || error.status >= 500 || error instanceof TypeError);
        this.error = token.uncertain ? 'No reply. Checking the live action.' : error.message.replace(/^ValueError: /, '');
        this.app.toast(this.error, 'warn');
      }
      return null;
    } finally { this.emit(); }
  }

  // A local draft contains only operator choices. Motion, timing, revisions
  // and RPC responses are never replayed. Each action needs its own receipt.
  breakSequence() {
    this.recent = []; this.receipts = [];
    if (this.pending) this.pending.choice = null;
    if (this.owned) this.owned.choice = null;
  }

  finishStep() {
    const {run, owned} = this;
    // A held object can slip after the pickup run has finished.
    const receipt = this.receipt;
    if (this.holdInterrupted || (receipt && receipt.id === this.receipts.at(-1) && receipt.state !== 'succeeded'))
      this.breakSequence();
    if (!owned || run?.id !== owned.id || this.running) return;
    this.owned = null;
    if (this.holdInterrupted || run.state !== 'succeeded' || run.steps.length !== 1 || !sameStep(run.steps[0], owned.choice)
        || (run.action_id != null && receipt?.state !== 'succeeded')) {
      this.breakSequence();
      return;
    }
    // After lining up, keep the same target selected. A new press is
    // required even when its pickup has just become available.
    if (owned.choice.verb === 'approach') {
      const target = owned.focus || owned.choice.target;
      if (this.objects.some(o => o.target === target)) this.focusId = target;
    }
    // A one-off action such as recovery can disappear as soon as it
    // succeeds. Only advertise a sequence the provider can still compile.
    const chain = [...this.recent, owned.choice].slice(-16);
    if (!this.context.offers.some(o => sameStep(o, owned.choice))) this.breakSequence();
    else {
      this.recent = preview(this.context.offers, chain).reason ? [owned.choice] : chain;
      this.receipts = [...this.receipts, receipt?.id].slice(-this.recent.length);
    }
  }

  // No replay or retry on reconnect. A disarm before acknowledgement cancels
  // that specific run once its ID arrives. Observers never own someone else's run.
  async start(offer, revision, routine = null) {
    const reason = this.reason(offer, revision);
    if (reason) { this.error = reason; this.emit(); return; }
    if (routine) this.breakSequence();
    const menuTime = this.menu.menu_time_ms;
    const token = this.pending = {module: this.provider.module.id, runId: this.runId,
      menuTime, requestId: menuTime === undefined ? null : randomUUID(),
      focus: this.focusId,
      choice: routine ? null : {verb: offer.verb, target: offer.target}};
    this.error = null; this.emit();
    const receipt = token.requestId ? {request_id: token.requestId, menu_time_ms: menuTime} : {};
    const id = routine
      ? await this.send('run_routine', {routine_id: routine.id, targets: (routine.resolved || routine.steps).map(s => s.target), revision, ...receipt}, token)
      : await this.send('run_action', {verb: offer.verb, target: offer.target, revision, ...receipt}, token);
    if (token.accepted || token.uncertain) return;
    if (id) this.accept(token, id);
    else if (this.pending === token) { this.pending = null; this.breakSequence(); }
    this.emit();
  }

  accept(token, id) {
    token.accepted = true;
    if (this.pending === token) this.pending = null;
    if (token.runId !== this.runId) return;
    if (token.cancelled || !this.controls.armed || token.module !== this.provider?.module.id) {
      if (token.cancelReason) this.interruption = {id, reason: token.cancelReason};
      if (this.run?.id !== id || this.running)
        void this.send('cancel_run', {run_id: id}, {module: token.module, runId: token.runId});
      return;
    }
    if (token.seen && token.seen !== id) { this.breakSequence(); token.choice = null; }
    this.owned = {id, choice: token.choice, focus: token.focus};
    this.finishStep();
  }

  async save(name, steps, collection = null) {
    if (!this.provider || this.stale || this.runId !== this.app.blueprint.runId) return null;
    const token = {module: this.provider.module.id, runId: this.runId};
    this.error = null;
    const result = await this.send('save_routine', {name, steps, ...(collection ? {for_each: collection} : {})}, token);
    return token.runId === this.runId && token.module === this.provider?.module.id ? result : null;
  }

  async cancel(id) {
    if (!id || !this.provider || this.app.blueprint.runId !== this.runId) return;
    return this.send('cancel_run', {run_id: id}, {module: this.provider.module.id, runId: this.runId});
  }

  disarm(reason = 'Inputs disarmed') {
    if (this.pending || this.owned) this.breakSequence();
    if (this.pending && !this.pending.cancelled) {
      this.pending.cancelled = true;
      this.pending.cancelReason = reason;
    }
    if (this.owned) {
      this.interruption = {id: this.owned.id, reason};
      const {id} = this.owned;
      this.owned = null;
      return this.cancel(id);
    }
  }
}
