// Finite values are declared by the backend, never guessed from a command's name.
export function choiceOptions(result, param) {
  const entries = Array.isArray(result) ? result.map(value => [String(value), value])
    : result && typeof result === 'object' ? Object.entries(result) : null;
  if (!entries || entries.some(([, value]) => value !== null && !['string', 'number', 'boolean'].includes(typeof value))) {
    throw new Error('Choice provider must return scalar values or a label-to-value mapping');
  }
  if (/\bNone\b|Optional\[/.test(param.type || '') && !entries.some(([, value]) => value === null)) entries.push(['None', null]);
  return {choices: entries.map(([, value]) => value), choiceLabels: entries.map(([label]) => label)};
}

export function taskRpcs(task) {
  return Object.entries(task.commands).map(([method, command]) => ({
    name: `${task.name} / ${method}`, method, task, owner: command.owner,
    params: command.parameters || [], schemaMissing: !Array.isArray(command.parameters),
    doc: command.doc || '', returns: null, skill: false,
  }));
}

export function invocation(rpc, kwargs) {
  return rpc.task ? {method: 'task_invoke', kwargs: {task_name: rpc.task.name, method: rpc.method, kwargs}}
    : {method: rpc.name, kwargs};
}
