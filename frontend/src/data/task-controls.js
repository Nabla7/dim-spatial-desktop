// Task lifecycle controls come from the coordinator's declared task API, not robot names.
import {gateway} from './gateway.js';
import {choiceOptions} from './rpc-choices.js';

export class TaskControls {
  constructor(controls) {
    this.controls = controls; this.providers = []; this.tasks = []; this.generation = 0;
    this.signature = null; this.loaded = false; this.reading = false; this.error = null;
  }

  discover(modules) {
    const providers = modules.filter(module => ['list_tasks', 'describe_task', 'task_invoke']
      .every(name => module.rpcs.some(rpc => rpc.name === name)));
    const signature = JSON.stringify([this.controls.app.blueprint.runId, providers.map(module => module.id)]);
    this.providers = providers;
    if (signature === this.signature) return;
    this.signature = signature; this.generation++; this.tasks = []; this.loaded = false;
    this.reading = false; this.error = null;
  }

  async call(module, method, kwargs) {
    const answer = await gateway.callRpc(module.id, method, kwargs, {timeout: 5000});
    if (!answer.ok) throw new Error(answer.error || `${method} failed`);
    return answer.result;
  }

  async refresh() {
    if (this.reading || !this.providers.length) return;
    const generation = this.generation;
    this.reading = true;
    try {
      if (!this.loaded) {
        const groups = await Promise.all(this.providers.map(async module => {
          const names = await this.call(module, 'list_tasks', {});
          return Promise.all(names.map(async name => {
            const description = await this.call(module, 'describe_task', {task_name: name});
            return {module, name, key: `${module.id}:${name}`, commands: description?.commands || {}, value: null, error: null, busy: false};
          }));
        }));
        if (generation !== this.generation) return;
        this.tasks = groups.flat(); this.loaded = true;
      }
      await Promise.all(this.tasks.filter(task => !task.busy).map(async task => {
        await Promise.all([
          this.readModeChoices(task, generation),
          (async () => {
            if (!task.commands.status) return;
            try {
              const value = await this.call(task.module, 'task_invoke', {task_name: task.name, method: 'status', kwargs: {}});
              if (generation !== this.generation || task.busy) return;
              task.value = value; task.error = null; task.updatedAt = performance.now();
            } catch (error) { if (generation === this.generation) task.error = error.message; }
          })(),
        ]);
      }));
      if (generation === this.generation) this.error = null;
    } catch (error) { if (generation === this.generation) this.error = error.message; }
    finally {
      if (generation === this.generation) { this.reading = false; this.controls.emit(); }
    }
  }

  canInvoke(task, method) {
    return this.tasks.includes(task) && !!task.commands[method] && this.controls.armed
      && !this.controls.estopLatched && !task.busy && !task.error && !task.value?.fault_reason
      && (!task.commands.status || (task.value && performance.now() - task.updatedAt < 5000));
  }

  modeParameter(task) {
    const parameters = task.commands.set_mode?.parameters || [];
    if (parameters.some(parameter => parameter.name !== 'mode' && parameter.required)) return null;
    return parameters.find(parameter => parameter.name === 'mode');
  }

  async readModeChoices(task, generation) {
    const parameter = this.modeParameter(task), provider = parameter?.choices_from;
    if (!provider) return;
    try {
      const declared = task.commands[provider]?.parameters;
      if (!Array.isArray(declared) || declared.some(param => param.required)) {
        throw new Error('Choice provider is not a declared zero-argument command');
      }
      const values = await this.call(task.module, 'task_invoke', {task_name: task.name, method: provider, kwargs: {}});
      const options = choiceOptions(values, parameter);
      if (generation !== this.generation || task.busy) return;
      task.modeOptions = options; task.modeError = null;
    } catch (error) {
      if (generation !== this.generation) return;
      task.modeOptions = null; task.modeError = `Mode choices: ${error.message}`;
    }
  }

  modeChoices(task) {
    const parameter = this.modeParameter(task);
    if (!parameter) return [];
    if (parameter.choices_from) return task.modeOptions?.choices || [];
    return Array.isArray(parameter.choices) ? parameter.choices : [];
  }

  modeLabel(task, mode) {
    return task.modeOptions?.choiceLabels[this.modeChoices(task).indexOf(mode)] ?? String(mode);
  }

  async invoke(task, method, kwargs = {}) {
    if (!this.canInvoke(task, method)) return false;
    if (method === 'set_mode' && !this.modeChoices(task).includes(kwargs.mode)) return false;
    const generation = this.generation;
    task.busy = true; task.actionError = null; this.controls.emit();
    try {
      const result = await this.call(task.module, 'task_invoke', {task_name: task.name, method, kwargs});
      if (generation !== this.generation) return false;
      if (result === false) throw new Error(`${method} was not accepted`);
      this.controls.app.toast(`${task.name}: ${method} accepted`, 'ok');
      return true;
    } catch (error) {
      if (generation === this.generation) {
        task.actionError = error.message;
        this.controls.app.toast(`${task.name}: ${error.message}`, 'danger');
      }
      return false;
    } finally {
      if (generation === this.generation) {
        task.busy = false; task.updatedAt = -Infinity; this.controls.emit();
        await this.refresh();
      }
    }
  }
}
