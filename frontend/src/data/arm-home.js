// Optional arm-home protocol. The controller owns the motion and decides whether it can start.
import {gateway} from './gateway.js';

export const armHomeProvider = modules => modules.find(module =>
  ['home_arms', 'cancel_arm_home', 'get_arm_home_status'].every(name => module.rpcs.some(rpc => rpc.name === name))) || null;

const acceptsExecutionId = provider =>
  provider.rpcs.find(r => r.name === 'cancel_arm_home')?.params?.some(p => p.name === 'execution_id');

export class ArmHome {
  constructor(controls) {
    this.controls = controls; this.provider = null; this.request = null;
    this.active = this.busy = false; this.status = this.error = this.timer = null;
  }

  discover(modules) {
    const provider = armHomeProvider(modules), runId = this.controls.app.blueprint?.runId;
    if (provider?.id !== this.provider?.id || runId !== this.runId) {
      clearTimeout(this.timer); this.request = null; this.active = this.busy = false;
      this.status = this.error = null;
    }
    this.provider = provider; this.runId = runId;
  }

  get enabled() { return this.canSend && !this.busy; }

  get canSend() {
    const c = this.controls;
    return !!this.provider && c.armed && !c.estopLatched && c.app.blueprint?.runId === this.runId
      && c.bus?.live !== false && !c.app.replay?.active && !c.app.scenes?.active;
  }

  get message() {
    if (this.error) return this.error;
    if (!this.active) return '';
    if (this.request?.cancelled) return 'Stopping arm return…';
    return this.status?.detail || (this.status?.phase ? 'Returning home · ' + this.status.phase : 'Returning arms home…');
  }

  async call(request, method) {
    const {provider, runId, id} = request;
    const scoped = method === 'cancel_arm_home' && id && acceptsExecutionId(provider);
    const answer = await gateway.callRpc(provider.id, method, scoped ? {execution_id: id} : {}, {runId});
    if (!answer.ok) throw new Error(answer.error || method + ' failed');
    return answer.result;
  }

  async start() {
    if (!this.enabled || this.active) return;
    const c = this.controls;
    const request = this.request = {provider: this.provider, runId: this.runId, cancelled: false};
    c.xr.stop('returning_home');
    c.held?.clear();
    for (const source of ['pad', 'keys', 'sticks']) c.setInput(source, 0, 0, 0);
    if (c.moving) c.send([0, 0, 0]);
    this.active = this.busy = true; this.status = this.error = null; c.emit();
    try {
      const binding = c.xr.binding;
      const keys = [c.drive?.key, binding?.pose?.key, binding?.joy?.key].filter(Boolean);
      if (keys.length) {
        await c.claim(keys);
        if (c.lease.status !== 'held') throw new Error('Could not acquire robot controls');
      }
      if (this.request !== request || request.cancelled || !this.canSend) return;
      // Cancel only a routine this client started. The provider remains
      // authoritative if Home interrupts a different source of motion.
      if (c.contextual?.owned || c.contextual?.pending) {
        await c.contextual.disarm('Returning arms home');
        if (this.request !== request || request.cancelled || !this.canSend) return;
      }
      request.sent = true;
      const result = await this.call(request, 'home_arms');
      request.id = result?.id;
      if (this.request !== request || request.cancelled) return;
      this.status = result;
      if (['blocked', 'rejected', 'failed', 'cancelled'].includes(result?.state)) {
        this.active = false;
        this.error = result.reason || result.detail || 'Arm return unavailable';
        c.app.toast(this.error, 'warn');
      }
    } catch (error) {
      if (this.request === request && !request.cancelled) {
        this.error = error.message; c.app.toast('Arm home: ' + error.message, 'danger');
        if (!request.sent) this.active = false;
      }
    } finally {
      if (this.request === request) {
        this.busy = false;
        // A stop can race a pending command. Stop that request again after it is acknowledged.
        if (!request.sent) this.active = false;
        else if (request.cancelled) await this.cancel();
        else if (this.active) await this.refresh(request);
        c.emit();
      }
    }
  }

  async cancel() {
    const request = this.request;
    if (!request || (!this.active && !this.busy)) return;
    request.cancelled = true; clearTimeout(this.timer);
    if (!request.sent) { this.active = false; this.controls.emit(); return; }
    // A provider with execution IDs can safely target just our own return.
    // Wait for that ID while the start acknowledgement is still in flight.
    if (!request.id && this.busy && acceptsExecutionId(request.provider)) {
      this.controls.emit();
      return;
    }
    try {
      const result = await this.call(request, 'cancel_arm_home');
      if (this.request !== request) return;
      this.status = result;
      if (!this.busy) this.active = false;
    } catch (error) {
      if (this.request === request) this.error = 'Cancel unconfirmed: ' + error.message;
    }
    this.controls.emit();
  }

  async refresh(request) {
    if (this.request !== request || request.cancelled || !this.active) return;
    try {
      const status = await this.call(request, 'get_arm_home_status');
      if (this.request !== request || request.cancelled) return;
      this.error = null;
      this.status = status;
      const current = !request.id || status.id === request.id;
      this.active = status.state === 'moving' && current;
      if (current && status.state === 'reached') this.controls.app.toast('Arms home', 'info');
      if (!this.active && status.reason) {
        this.error = status.reason; this.controls.app.toast(this.error, 'warn');
      }
    } catch (error) {
      if (this.request !== request || request.cancelled) return;
      this.error = error.message;
    }
    this.controls.emit();
    if (this.active && !request.cancelled) this.timer = setTimeout(() => this.refresh(request), 500);
  }
}
