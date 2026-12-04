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
