// Navigation inputs are discovered from typed ports, including remapped topics. Never offer an
// arm's Cartesian target as a floor goal. Prefer the operator click input over a planner's internal goal.
const TYPES = new Set(['geometry_msgs.PointStamped', 'geometry_msgs.PoseStamped']);
const PORT = /^(clicked_point|goal|goal_request|navigation_goal|nav_goal|way_?point|destination)$/i;
const TOPIC = /(?:^|[/_-])(clicked_point|goal|way_?point|destination)(?:$|[/_-])/i;
const ARM = /(?:^|[/_-])(arm|wrist|gripper|end_effector|cartesian)(?:$|[/_-])/i;

const MAP_TYPES = new Set(['sensor_msgs.PointCloud2', 'nav_msgs.OccupancyGrid']);

function navigationMaps(key, modules) {
  const pending = [key], visited = new Set(), maps = new Set();
  while (pending.length) {
    const input = pending.pop();
    if (visited.has(input)) continue;
    visited.add(input);
    for (const module of modules) {
      if (!module.streams.some(stream => stream.key === input && stream.direction !== 'out')) continue;
      for (const stream of module.streams) {
        if (stream.direction !== 'out' && MAP_TYPES.has(stream.type)) maps.add(stream.key);
        // An operator click can be relayed into a planner's goal by a movement manager.
        if (stream.direction !== 'in' && TYPES.has(stream.type) && PORT.test(stream.name)) pending.push(stream.key);
      }
    }
  }
  return [...maps];
}

export function navigationTargets(commands, modules = []) {
  return commands.filter(target => TYPES.has(target.type) && !ARM.test(target.topic)
    && (target.ports.some(name => PORT.test(name)) || TOPIC.test(target.topic)))
    .sort((a, b) => a.writers.length - b.writers.length
      || Number(b.ports.includes('clicked_point')) - Number(a.ports.includes('clicked_point'))
      || a.topic.localeCompare(b.topic))
    .map(target => ({...target, mapKeys: navigationMaps(target.key, modules)}));
}

export function navigationFrame(layers, target = null) {
  // A simulator can publish a large truth tree alongside the estimated map's tree.
  // Its most populous root does not tell us the coordinate frame of a map click.
  const maps = [...layers.layers.values()]
    .filter(layer => layer.visible && ['cloud', 'grid'].includes(layer.kind) && layer.frameId);
  const linked = target?.mapKeys?.length;
  const selected = linked ? maps.filter(layer => target.mapKeys.includes(layer.topic?.key ?? layer.key)) : maps;
  // Layers are drawn in their own TF root's coordinates (lookup composes to that
  // root), so a table point must be tagged with that root, not the leaf map frame.
  const frames = new Set(selected.map(layer => layers.tf.rootOf?.(layer.frameId) || layer.frameId));
  if (frames.size) return frames.size === 1 ? [...frames][0] : null;
  // With a known map input, wait for it rather than falling back to an unrelated tree.
  return linked ? null : layers.tf.root || null;
}
