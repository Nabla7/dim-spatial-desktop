// A visual draft describes intent. Only the provider can resolve it for a run.
// Concrete actions and relative roles share one editor, including captured steps.
import {groupOffers, preview, sameStep} from './context-actions.js';
import {words} from '../util.js';

export const step = ({verb, target}) => ({verb, target});
export const title = value => words(value).replace(/^./, c => c.toUpperCase());
const key = o => o.verb + ':' + o.target;

export function collections(context) {
  const groups = new Map();
  for (const object of context.objects || []) {
    for (const name of object.collections || []) {
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(object);
    }
  }
  return groups;
}

function roles(object) {
  return {...object.destinations, item: object.target};
}

function bind(choices, object) {
  if (!object) return choices;
  const targets = roles(object);
  return choices.map(({verb, target}) => ({verb, target: Object.hasOwn(targets, target) ? targets[target] : null}));
}

// Show "Repeat" on a concrete example only when the provider gives every
// argument exactly one meaning relative to the same observed object.
export function repeatExample(context, steps) {
  if (!steps.length) return null;
  const object = context.objects?.find(o => o.collections?.length && o.target === steps[0].target);
  if (!object) return null;
  const bindings = Object.entries(roles(object)), body = [];
  for (const action of steps) {
    const matches = bindings.filter(([, target]) => target === action.target);
    if (matches.length !== 1) return null;
    body.push({verb: action.verb, target: matches[0][0]});
  }
  // Offer the provider's first group. A smaller subset is an explicit
  // choice in Build, never a fallback for an unavailable member.
  const draft = {for_each: object.collections[0], steps: body};
  const plan = draftPlan(context, draft);
  if (plan.items.length < 2) return null;
  if (!plan.reason) return {...draft, items: plan.items};
  // One reachable item may not need a visit. If its destination leaves
  // the next item out of reach, offer the group's explicit visit in the
  // Repeat preview. Revalidate every binding, including the last item.
  const first = plan.chain[0], end = plan.chain.at(-1)?.produces;
  if (!first?.via || !end || first.requires.includes(end)) return null;
  const visit = plan.offers.find(o => sameStep(o, first.via));
  if (!visit?.requires.includes(end) || !first.requires.includes(visit.produces)) return null;
  const loop = {...draft, steps: [step(visit), ...body]};
  return draftPlan(context, loop).reason ? null : {...loop, items: plan.items, visit: step(visit)};
}

export function objectOptions(plan, verb) {
  return plan.next.find(g => g.verb === verb)?.options ?? [];
}

// Project the currently advertised actions onto one item, retaining only
// roles which have the same meaning for every member of this collection.
function sharedOffers(offers, items) {
  const byKey = new Map(offers.map(o => [key(o), o])), result = [];
  const bindings = items.map(roles);
  for (const offer of offers) {
    for (const [role, target] of Object.entries(bindings[0])) {
      if (target !== offer.target) continue;
      const matches = bindings.map(b => b[role] && byKey.get(offer.verb + ':' + b[role]));
      if (matches.some(o => !o)) continue;
      // Preserve an explicit route only if each item declares the same
      // prerequisite relative to itself. Never reuse item one's destination.
      const via = offer.via;
      const routes = via ? Object.keys(bindings[0]).filter(k =>
        matches.every((o, i) => o.via?.verb === via.verb && o.via.target === bindings[i][k] && byKey.has(key(o.via)))) : [];
      result.push({...offer, target: role, object_name: title(role), region: null,
        via: routes.length === 1 ? {verb: via.verb, target: routes[0]} : null});
    }
  }
  return result;
}

// Each button represents one verb. The second choice is its argument.
// The provider can explicitly offer a route to a destination. Show that
// prerequisite in the preview and insert it as a separate reviewable step.
function skills(offers, previous, capacity, loopEntry) {
  if (!capacity) return [];
  const available = o => o.requires.includes(previous);
  const groups = new Map();
  for (const offer of groupOffers(offers)) {
    // A repeat may start the next item somewhere else. Include the
    // advertised visit when it also covers that different starting state.
    const via = capacity > 1 && offer.via && offers.find(o =>
      sameStep(o, offer.via) && available(o) && offer.requires.includes(o.produces) &&
      (!available(offer) || (loopEntry && o.requires.some(state => !offer.requires.includes(state)))));
    if (!available(offer) && !via) continue;
    const options = groups.get(offer.verb) || [];
    options.push({offer, steps: via ? [step(via), step(offer)] : [step(offer)], via: via || null});
    groups.set(offer.verb, options);
  }
  return Array.from(groups, ([verb, options]) => ({verb, options}));
}

export function draftPlan(context, draft) {
  const {steps, for_each: group} = draft;
  const items = group ? collections(context).get(group) || [] : [];
  const offers = group ? items.length ? sharedOffers(context.offers, items) : [] : context.offers;
  const resolved = group ? items.flatMap(obj => bind(steps, obj)) : steps;
  const chain = steps.map(s => offers.find(o => sameStep(o, s)));
  const body = preview(offers, steps);
  const count = resolved.length;
  const last = chain.at(-1), first = chain[0];
  const incomplete = group && first && last && !first.requires.includes(last.produces);
  const issue = group && !items.length ? 'No matching objects here'
    : count > 16 ? 'Select fewer objects or remove a step'
    : group && resolved.some(o => !o.target) ? 'A destination is missing for one of the objects'
    : body.reason || (!incomplete && preview(context.offers, resolved).reason);
  const capacity = Math.floor((16 - count) / (items.length || 1));
  const next = issue ? [] : skills(offers, last?.produces || context.state, capacity, group && !first);
  return {offers, chain, items, resolved, next, reason: issue || (incomplete ? 'Finish each item before repeating' : null)};
}

// A target change can invalidate a dependent destination. Preserve its
// meaning when both objects advertise the same role, otherwise leave it
// visibly unresolved for the author. Never silently choose another spot.
export function changeTarget(context, draft, index, value) {
  const steps = draft.steps.map(step);
  const original = steps[index];
  steps[index] = step(value);
  if (!draft.for_each) {
    const before = context.objects?.find(o => o.target === original.target);
    const after = context.objects?.find(o => o.target === value.target);
    if (before && after) {
      for (let i = index + 1; i < steps.length; ++i) {
        if (context.objects.some(o => o.target === steps[i].target)) break;
        const role = Object.keys(before.destinations || {}).find(k => before.destinations[k] === steps[i].target);
        if (role && after.destinations?.[role]) steps[i].target = after.destinations[role];
      }
    }
  }
  return steps;
}

export function reorder(steps, from, to) {
  const result = steps.map(step);
  if (from >= 0 && to >= 0 && from < steps.length && to < steps.length)
    result.splice(to, 0, ...result.splice(from, 1));
  return result;
}
