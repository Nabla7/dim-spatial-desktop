// Pair a model response with the request read by its own provider. Names belong
// to the hardware file protocol, never to a particular robot or namespace.
export function modelRequest(blueprint, files) {
  for (const owner of files.writers) {
    const streams = blueprint.module(owner)?.streams || [];
    for (const name of ['hardware_file_request', 'render_file_request']) {
      const stream = streams.find(stream => stream.name === name && stream.direction !== 'out');
      const request = stream && blueprint.topics.get(stream.key);
      if (request?.type === 'std_msgs.String') return {request, hardware: name === 'hardware_file_request'};
    }
  }
  return null;
}

// A mounted camera or gripper is also a model. Follow the articulated parent,
// not whichever model happens to finish loading first, and never the room.
export function rootModel(layers, blueprint, tf) {
  const models = layers.filter(layer => layer.kind === 'robot' && layer.visible);
  const articulated = models.filter(layer => [...(layer.topic?.writers || [])].some(owner =>
    (blueprint.module(owner)?.streams || []).some(s => s.direction === 'out' && s.type === 'sensor_msgs.JointState')));
  const ready = (articulated.length ? articulated : models).filter(layer => layer.rootFrame?.() && layer.position?.());
  const roots = new Set(ready.map(layer => layer.rootFrame()));
  return ready.find(layer => {
    let parent = tf.frames?.get(layer.rootFrame())?.parent;
    const seen = new Set();
    while (parent && !seen.has(parent)) {
      if (roots.has(parent)) return false;
      seen.add(parent); parent = tf.frames?.get(parent)?.parent;
    }
    return true;
  }) || null;
}
