// A temporary presentation of existing layers. No new map, TF subscriber or
// renderer. The original layer selection comes back on exit. Manual changes
// in Layers take precedence over this view.
import * as THREE from 'three';
import {regionSamples, sameStep, sceneChoices} from '../data/context-actions.js';

const delta = angle => Math.atan2(Math.sin(angle), Math.cos(angle));

export class ActionView {
  constructor(app) {
    this.app = app;
    this.layers = app.layers;
    this.model = app.controls.contextual;
    this.saved = new Map(); this.runId = null;
    this.active = false; this.available = false;
    this.anchor = new THREE.Group();
    this.anchor.visible = false;
    this.anchor.name = 'action focus';
    this.layers.root.add(this.anchor);
    const canvas = document.createElement('canvas');
    canvas.width = 512; canvas.height = 144;
    this.ctx = canvas.getContext('2d');
    this.texture = new THREE.CanvasTexture(canvas);
    this.texture.colorSpace = THREE.SRGBColorSpace;
    const material = new THREE.SpriteMaterial({map: this.texture, transparent: true, depthTest: false, depthWrite: false});
    this.badge = new THREE.Sprite(material);
    this.badge.renderOrder = 17;
    this.badge.center.set(0.5, 0); this.anchor.add(this.badge);
    this.ring = new THREE.Mesh(new THREE.RingGeometry(0.126, 0.134, 64),
      new THREE.MeshBasicMaterial({depthWrite: false, depthTest: false, transparent: true, opacity: 0.78, side: THREE.DoubleSide}));
    this.ring.renderOrder = 16; this.anchor.add(this.ring);
    this.outline = new THREE.LineLoop(new THREE.BufferGeometry(),
      new THREE.LineBasicMaterial({depthWrite: false, depthTest: false, transparent: true}));
    this.outline.renderOrder = 16;
    this.outline.visible = false;
    this.anchor.add(this.outline);
    this.fill = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial({
      depthWrite: false, depthTest: false, transparent: true, opacity: 0.18, side: THREE.DoubleSide
    }));
    this.fill.renderOrder = 15;
    this.fill.position.z = 0.014;
    this.outline.add(this.fill);
    this.spots = null;
    this.pins = new Map(); this.hovered = null;
    // Keep an off-table cue inside the hexagon, pointing along the actual
    // displacement in the current TF root. A cue never changes a target.
    const tip = new THREE.Shape();
    tip.moveTo(0.06, 0); tip.lineTo(-0.04, 0.06); tip.lineTo(-0.01, 0);
    tip.lineTo(-0.04, -0.06); tip.closePath();
    this.arrow = new THREE.Mesh(new THREE.ShapeGeometry(tip), this.ring.material);
    this.arrow.renderOrder = 16; this.anchor.add(this.arrow);
    app.theme.addEventListener('change', () => { this.last = null; });
    app.blueprint.addEventListener('modules', () => this.discover());
    // Module discovery can win the race with the first bus connection. Layers
    // are built on whichever event comes last.
    app.bus.addEventListener('state', () => { if (app.bus.live && this.active) this.focus(); });
  }

  discover() {
    const {blueprint} = this.app;
    if (this.runId === blueprint.runId) return;
    if (this.active) this.set(false);
    this.runId = blueprint.runId;
    this.mapZoom = this.taskZoom = null;
    this.available = this.model.available && blueprint.modules.some(m => m.streams.some(s =>
      s.direction === 'out' && s.type === 'tf2_msgs.TFMessage' && s.name === 'scene_object_poses'));
    if (!this.available) return;
    const preference = this.layers.choices[blueprint.name + '|@task'];
    // Keep an explicitly configured map on first use.
    const configured = Object.keys(this.layers.choices).some(k => k.startsWith(blueprint.name + '|') && !k.endsWith('|@room'));
    if (preference ?? !configured) this.set(true);
  }

  toggle() {
    if (!this.available) return;
    // Table and Map can both follow the robot, but only Map needs space
    // for the aisle and walls. Keep independent zoom choices for this run.
    const {stage, xr} = this.app;
    const desktop = this.layers.framed && !this.model.inspecting && !stage.lifeSize && !xr?.presenting && !xr?.native;
    if (this.active && desktop) {
      this.widen(false);
      const focus = stage.target.scale;
      this.set(false);
      if (this.layers.list().some(layer => layer.visible && ['cloud', 'grid'].includes(layer.kind))) {
        this.taskZoom = focus;
        const size = this.layers.robotModel()?.bounds?.()?.getSize(new THREE.Vector3());
        const radius = size ? 3 * Math.max(1, size.x, size.y, size.z) : 0;
        if (this.mapZoom) stage.target.scale = this.mapZoom;
        else if (Number.isFinite(radius) && radius > 0) stage.target.scale = Math.min(stage.target.scale, stage.radius / radius);
      }
    } else {
      if (desktop) this.mapZoom = stage.target.scale;
      this.set(!this.active);
      if (desktop && this.taskZoom) {
        stage.target.scale = this.taskZoom;
        this.viewScale = {map: this.mapZoom, focus: this.taskZoom};
      }
    }
    this.layers.choices[this.app.blueprint.name + '|@task'] = this.active;
    this.layers.saveChoices();
  }

  // A wider desktop view keeps the room around the followed robot. Each
  // setting goes back only if it still has the value this view selected.
  get canWiden() {
    const {stage, xr} = this.app;
    return this.active && this.layers.framed && !this.model.inspecting &&
      !stage.lifeSize && !xr?.presenting && !xr?.native;
  }

  chooseRoom(on) {
    if (!this.canWiden) return;
    this.widen(on);
    if (!!this.room !== on) return;
    this.initialRoom = false;
    this.layers.choices[this.app.blueprint.name + '|@room'] = on;
    this.layers.saveChoices();
  }

  widen(on) {
    if (on === !!this.room) return;
    const {stage} = this.app, {target, table} = stage;
    if (on) {
      if (!this.canWiden) return;
      const bounds = this.layers.robotModel()?.bounds?.();
      if (!bounds || bounds.isEmpty()) return;
      const size = bounds.getSize(new THREE.Vector3());
      const height = Math.max(size.z, 0.6);
      if (![height, size.x, size.y].every(Number.isFinite)) return;
      const span = Math.max(height, size.x, size.y, 1);
      const scale = 0.88 / span;
      // Leave space below the feet for the landing marker and dock. The
      // vertical bounds include clearance above and below the link centres.
      const z = target.center.z + 0.24 * height;
      this.room = {priorScale: target.scale, floor: target.center.z, table: table.visible,
        clip: stage.clipping, scale, span, z, follow: this.layers.follow, autoFollow: this.layers.autoFollow,
        center: target.center.clone(), yaw: target.yaw};
      if (!this.layers.follow) {
        this.layers.setFollow(true);
        this.room.lock = this.layers.follow;
      }
      target.scale = scale; target.center.z = z;
      table.visible = false;
      stage.setClipping(false);
    } else {
      this.inspect(false);
      this.nearby = null;
      const room = this.room;
      if (target.scale === room.scale && !stage.lifeSize) target.scale = room.priorScale;
      if (target.center.z === room.z) target.center.z = room.floor;
      if (room.lock && this.layers.follow === room.lock && !stage.lifeSize) {
        // Manual orbit, map dragging or a new follow target takes precedence.
        this.layers.follow = room.follow;
        this.layers.autoFollow = room.autoFollow;
        target.center.x = room.center.x; target.center.y = room.center.y;
        target.yaw = room.yaw;
        this.layers.emit();
      }
      if (!stage.lifeSize) table.visible = room.table;
      if (!stage.clipping && room.clip) stage.setClipping(true);
      this.room = null;
    }
    this.model.emit();
  }

  // Magnify a patch of the work surface. Stay on that spot during
  // a grasp instead of following every small motion of either hand.
  get canInspect() {
    return !!this.room && this.canWiden && !!this.layers.follow && !!this.nearby
      && !this.model.stale && !this.app.controls.moving;
  }

  inspect(on) {
    if (!!this.closeup === on) return;
    const {stage} = this.app, {target} = stage;
    if (on) {
      if (!this.canInspect) return;
      const center = this.nearby.clone();
      center.z += 0.07 * this.room.span;
      const scale = Math.min(4, Math.max(target.scale, 2.45 / this.room.span));
      this.closeup = {center, scale, prior: target.scale, z: target.center.z, follow: this.layers.follow,
        stance: this.stance};
      target.scale = scale;
    } else {
      const {scale, prior, center, z} = this.closeup;
      if (target.scale === scale && !stage.lifeSize) target.scale = prior;
      if (target.center.z === center.z) target.center.z = z;
      this.closeup = null;
    }
    this.model.emit();
  }

  frameDetail() {
    const {closeup, layers, app, model} = this;
    if (!closeup) return;
    const target = app.stage.target;
    if (model.stale || app.controls.moving || layers.follow !== closeup.follow
        || target.scale !== closeup.scale || !model.available
        || Math.hypot(closeup.center.x - target.center.x, closeup.center.y - target.center.y) > this.room.span) {
      this.inspect(false);
      return;
    }
    // Opening Detail mid-approach initially frames the stance on the floor.
    // Move to the first workpiece once, then stay still through the grasp.
    if (closeup.stance && this.nearby && !this.stance) {
      closeup.center.copy(this.nearby);
      closeup.center.z += 0.07 * this.room.span;
      closeup.stance = false;
    }
    target.center.copy(closeup.center);
  }

  // A chase camera can end up outside a window or behind a wall. Cut
  // through the foreground in the world pass only. Hold enough depth for
  // the followed model even while zooming. Pointer and HUD rays still use
  // the original camera. The two projections differ only in depth.
  worldCamera(camera) {
    if (!this.room || !this.layers.follow) return camera;
    const {root, view} = this.app.stage;
    const near = camera.position.distanceTo(root.position) - 0.72 * this.room.span * view.scale;
    if (near <= camera.near) return camera;
    const cut = this.cutaway ??= new THREE.PerspectiveCamera();
    cut.copy(camera, false);
    cut.near = near;
    cut.updateProjectionMatrix();
    return cut;
  }

  focus() {
    for (const layer of this.layers.list()) {
      if (this.saved.has(layer)) continue;
      if (layer.kind === 'robot') {
        this.saved.set(layer, layer.style); layer.setStyle('solid');
      } else if (['cloud', 'pose', 'grid'].includes(layer.kind) && layer.visible) {
        this.saved.set(layer, true); layer.setVisible(false);
      }
    }
  }

  set(on) {
    if (!on) this.widen(false);
    this.active = on;
    const stage = this.app.stage;
    if (on) {
      this.yaw = stage.target.yaw;
      this.initialRoom = this.layers.choices[this.app.blueprint.name + '|@room'] !== false;
      this.viewScale = null;
      this.focus();
    } else {
      for (const [layer, previous] of this.saved) {
        if (this.layers.get(layer.key) !== layer) continue;
        if (layer.kind === 'robot') { if (layer.style === 'solid') layer.setStyle(previous); }
        else if (!layer.visible) layer.setVisible(previous);
      }
      this.saved.clear();
      if (this.layers.follow) stage.target.yaw += delta(this.yaw - stage.target.yaw);
      if (this.viewScale && stage.target.scale === this.viewScale.focus && !stage.lifeSize)
        stage.target.scale = this.viewScale.map;
      this.viewScale = null;
    }
    this.layers.emit();
    this.model.emit();
  }

  draw(label, ready) {
    const theme = this.app.theme, ctx = this.ctx;
    const color = ready ? 'primary' : 'fg', signature = color + label;
    if (signature === this.last) return;
    this.last = signature;
    this.ring.material.color.copy(theme.three[color]);
    ctx.clearRect(0, 0, 512, 144);
    ctx.font = '600 42px ' + theme.font.sans;
    const width = Math.min(496, Math.ceil(ctx.measureText(label).width) + 60), x = 256 - width / 2;
    ctx.beginPath();
    ctx.roundRect(x, 6, width, 84, 19);
    ctx.fillStyle = theme.c('bg', 0.93); ctx.fill();
    ctx.strokeStyle = theme.c(color); ctx.lineWidth = 4; ctx.stroke();
    ctx.fillStyle = theme.c(color); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(label, 256, 49, width - 36);
    ctx.beginPath(); ctx.moveTo(236, 104); ctx.lineTo(256, 130); ctx.lineTo(276, 104); ctx.fill();
    this.texture.needsUpdate = true;
  }

  preview(target, pose, ready) {
    const {app, model, outline} = this;
    const points = regionSamples(model.options, target);
    const colors = app.theme.three;
    if (target.footprint) {
      // The vertices are offsets in the provider's frame, not screen pixels.
      const shape = JSON.stringify(target.footprint);
      if (this.shape !== shape) {
        this.shape = shape;
        outline.geometry.dispose();
        outline.geometry = new THREE.BufferGeometry().setFromPoints(
          target.footprint.map(([x, y]) => new THREE.Vector3(x, y, 0.015)));
        this.fill.geometry.dispose();
        this.fill.geometry = new THREE.ShapeGeometry(new THREE.Shape(
          target.footprint.map(([x, y]) => new THREE.Vector2(x, y))));
      }
      outline.quaternion.setFromRotationMatrix(pose);
      outline.material.color.copy(target.reason ? colors.warn : ready ? colors.primary : colors.fg);
      this.fill.material.color.copy(outline.material.color);
      outline.visible = true;
      this.ring.visible = false;
    }
    if (!app.dock.has('context:deck') || !points.includes(target) || points.length < 2) return;
    if (!this.spots || this.spots.instanceMatrix.count < points.length) {
      if (this.spots) {
        app.pointers.unpick(this.spots);
        this.spots.removeFromParent();
        this.spots.geometry.dispose(); this.spots.material.dispose(); this.spots.dispose();
      }
      const dots = this.spots = new THREE.InstancedMesh(new THREE.CircleGeometry(0.012, 16),
        new THREE.MeshBasicMaterial({depthWrite: false, depthTest: false, side: THREE.DoubleSide, transparent: true}),
        points.length);
      dots.renderOrder = 16;
      this.layers.root.add(dots);
      app.pointers.pick(dots, {onClick: hit => {
        if (!dots.visible || model.inspecting || model.stale) return;
        // Neighbouring hit areas overlap. Choose the closest actual centre.
        const cursor = dots.worldToLocal(hit.point.clone());
        const matrix = new THREE.Matrix4(), pos = new THREE.Vector3();
        let best = Infinity, index;
        for (let i = 0; i < dots.count; i++) {
          dots.getMatrixAt(i, matrix);
          const d = pos.setFromMatrixPosition(matrix).distanceToSquared(cursor);
          if (d < best) { best = d; index = i; }
        }
        model.choose(this.points[index], this.revision);
      }});
    }
    const dots = this.spots;
    this.points = points; this.revision = model.context.revision;
    dots.count = points.length;
    const matrix = new THREE.Matrix4();
    for (const [i, p] of points.entries()) {
      const [x, y, z] = p.position;
      matrix.makeTranslation(x, y, z + 0.018).premultiply(pose);
      if (p === target) matrix.scale(new THREE.Vector3(1.7, 1.7, 1));
      dots.setMatrixAt(i, matrix);
      dots.setColorAt(i, p.reason ? colors.warn : p === target ? colors.fg : colors.primary);
    }
    dots.instanceMatrix.needsUpdate = dots.instanceColor.needsUpdate = true;
    dots.computeBoundingSphere();
    dots.visible = true;
  }

  // A separate pick object per offer keeps a release on a different
  // revision, target or provider from changing the operator's selection.
  refreshPins(pose, choices, center, limit) {
    const {app, model, pins} = this;
    const revision = model.context?.revision, provider = model.provider;
    for (const [key, pin] of pins) {
      if (pin.provider === provider && pin.revision === revision &&
          choices.some(o => sameStep(o, pin.offer) && o.draft === pin.offer.draft)) continue;
      app.pointers.unpick(pin.mesh);
      pin.mesh.removeFromParent();
      pins.delete(key);
      if (this.hovered === pin) { this.hovered = null; model.emit(); }
    }
    if (!choices.length) return;
    this.pinGeometry ??= new THREE.SphereGeometry(1, 16, 10);
    const paint = () => new THREE.MeshBasicMaterial({depthWrite: false, depthTest: false, transparent: true});
    this.pinEdge ??= paint(); this.pinFill ??= paint(); this.pinMuted ??= paint();
    this.pinEdge.color.copy(app.theme.three.bg);
    this.pinFill.color.copy(app.theme.three.primary);
    this.pinMuted.color.copy(app.theme.three.muted || app.theme.three.primary);
    for (const offer of choices) {
      const key = JSON.stringify([offer.verb, offer.target]);
      let pin = pins.get(key);
      if (!pin) {
        const mesh = new THREE.Mesh(this.pinGeometry, this.pinEdge);
        mesh.renderOrder = 14;
        const dot = new THREE.Mesh(this.pinGeometry, this.pinFill);
        dot.renderOrder = 15; dot.scale.setScalar(0.7);
        mesh.add(dot);
        this.layers.root.add(mesh);
        pin = {mesh, revision, provider, offer};
        pins.set(key, pin);
        app.pointers.pick(mesh, {
          onHover: on => {
            if (pins.get(key) !== pin) return;
            if (on) this.hovered = pin;
            else if (this.hovered === pin) this.hovered = null;
            model.emit();
          },
          onClick: () => {
            if (!mesh.visible || pins.get(key) !== pin || provider !== model.provider || model.inspecting) return;
            if (pin.offer.draft) model.editor?.select(pin.offer, revision);
            else if (pin.offer.object) model.focusObject(pin.offer.target, revision);
            else model.choose(pin.offer, revision);
          },
        });
      }
      pin.offer = offer;
      const {mesh} = pin;
      mesh.children[0].material = offer.object && offer.reason && !offer.draft && this.hovered !== pin
        ? this.pinMuted : this.pinFill;
      mesh.position.fromArray(offer.position).applyMatrix4(pose);
      if (offer.object || offer.draft) mesh.position.z += 0.07;
      mesh.visible = Math.hypot(mesh.position.x - center.x, mesh.position.y - center.y) < limit;
      const radius = THREE.MathUtils.clamp(0.012 / app.stage.view.scale, 0.026, offer.object && !offer.draft ? 0.052 : 0.031);
      mesh.scale.setScalar(radius * (this.hovered === pin ? 1.24 : 1));
    }
  }

  // Stabilize only the wide desktop camera. Follow travel more closely
  // than the alternating weight shifts across the direction of travel.
  // Leave TF, rendered links, markers and command timing untouched.
  followRoom(m, dt) {
    const {room, layers} = this, {target} = this.app.stage;
    const heading = Math.atan2(m[1], m[0]);
    const x = m[12], y = m[13];
    let track = room.track;
    if (!track || track.frame !== layers.follow || Math.hypot(track.x - x, track.y - y) > room.span) {
      track = room.track = {frame: layers.follow, x, y, heading};
    }
    const cos = Math.cos(heading), sin = Math.sin(heading);
    const dx = track.x - x, dy = track.y - y;
    const forward = (cos * dx + sin * dy) * Math.exp(-4 * dt);
    const side = (cos * dy - sin * dx) * Math.exp(-dt);
    // Keep a fast turn or strafe in frame, even on a small model.
    const scale = room.span * 0.09 / Math.max(room.span * 0.09, Math.hypot(forward, side));
    track.x = x + (cos * forward - sin * side) * scale;
    track.y = y + (sin * forward + cos * side) * scale;
    target.center.x = track.x;
    target.center.y = track.y;

    // Cross ±π on the short arc and roll off the pan speed continuously.
    track.heading += delta(heading - track.heading) * (1 - Math.exp(-3 * dt));
    const error = delta(-track.heading - 0.72 - target.yaw);
    const pan = Math.max(0, Math.abs(error) - 0.04) * (1 - Math.exp(-3 * dt));
    target.yaw += Math.sign(error) * Math.min(dt * 2.4, pan);
  }

  update(dt) {
    const {model, layers, anchor} = this, {stage} = this.app;
    anchor.visible = this.outline.visible = false;
    if (this.spots) this.spots.visible = false;
    if (this.room && (!this.canWiden || !model.available || stage.clipping)) this.widen(false);
    this.frameDetail();
    if (this.room && (this.closeup || !layers.follow || model.stale)) this.room.track = null;
    this.nearby = null;
    const clear = () => { if (this.pins.size) this.refreshPins(null, []); };
    if (!model.available || model.inspecting || model.stale) return clear();
    // Wait for the room, observations and robot bounds before framing a new
    // tabletop session. Respect a manual Table choice and XR's own scale.
    if (this.initialRoom && this.canWiden && model.objects?.length) {
      this.widen(true);
      if (this.room) this.initialRoom = false;
    }
    const context = model.context, tf = layers.tf;
    if (this.active && layers.follow && !stage.lifeSize && !this.app.xr.presenting) {
      // Soft three-quarter chase angle. Ignore the small side-to-side swing
      // of a walking base. Orbiting or grabbing the stage ends follow.
      if (!this.viewScale && layers.framed && !this.room) {
        const map = stage.target.scale, size = layers.robotModel()?.bounds?.()?.getSize(new THREE.Vector3());
        if (size && Number.isFinite(size.z) && size.z > 0) {
          const limit = stage.volume * 0.85 / Math.max(size.x, size.y, size.z);
          const focus = Math.max(map, Math.min(map * 1.24, limit));
          stage.target.scale = focus;
          this.viewScale = {map, focus};
        }
      }
      const m = tf.knows(layers.follow) && tf.lookup(layers.follow)?.elements;
      if (m && this.room && !this.closeup) this.followRoom(m, dt);
      else if (m) {
        const angle = this.closeup ? 1.15 : 0.72;
        const error = delta(-Math.atan2(m[1], m[0]) - angle - stage.target.yaw);
        if (Math.abs(error) > 0.09) stage.target.yaw += Math.sign(error) * Math.min(dt * 2.4, Math.abs(error) * dt * 3);
      }
    }
    if (!tf.knows(context.frame_id) || tf.rootOf(context.frame_id) !== tf.root) return clear();
    const pose = tf.lookup(context.frame_id), current = context.current;
    const active = current?.state === 'running';
    const {center, scale} = stage.view;
    const limit = stage.radius * 0.76 / scale;
    const visible = pose && this.active && !active && !model.running && !model.pending
      && (this.app.dock.has('context:deck') || this.app.dock.has('control') || this.app.dock.has('routines'))
      && !this.app.controls.moving && !this.app.controls.aiming;
    const choice = model.choice, objects = model.objects || [];
    // Keep the same physical marker while targeting or hovering an object.
    // A held load switches the scene to placement, leaving both hands clear.
    const choosing = objects.length && model.options.some(o => objects.some(obj => obj.target === o.target));
    const draft = visible && model.editor?.targets;
    if (visible) {
      const pins = draft || (choosing ? objects.map(obj => ({object: true, target: obj.target, object_name: obj.name,
        position: obj.position, distance_m: obj.distance_m, reason: obj.hint})) : sceneChoices(model.choices, choice));
      this.refreshPins(pose, pins, center, stage.clipping && !stage.lifeSize ? limit : Infinity);
    } else clear();
    const hovered = this.hovered?.mesh.visible && this.hovered.offer;
    const inspecting = hovered && hovered.target !== choice?.target;
    const focus = model.focus;
    const target = active ? context.offers.find(o => sameStep(o, current.action))
      : draft ? hovered || draft[0]
      : inspecting ? hovered : choice || (focus && {object: true, object_name: focus.name, position: focus.position,
        distance_m: focus.distance_m, reason: focus.hint});
    const pos = target?.position;
    if (!pose || !Array.isArray(pos) || pos.length !== 3 || !pos.every(Number.isFinite)) return;
    if ((model.driving || !this.active) && objects.length && !model.focusId && !model.selected) return;
    anchor.position.fromArray(pos).applyMatrix4(pose);
    const dx = anchor.position.x - center.x, dy = anchor.position.y - center.y;
    const range = Math.hypot(dx, dy);
    const far = stage.clipping && !stage.lifeSize && range > limit;
    if (this.room && range < this.room.span) {
      this.nearby = anchor.position;
      this.stance = !!target.footprint && !target.region && Math.abs(anchor.position.z - this.room.floor) < 0.1 * this.room.span;
    }
    // The deck shows progress. Keep the grasp, placement and feet unobscured.
    if (active && !far) return;
    if (far) {
      if (!this.active) return;
      anchor.position.set(center.x + dx * limit / range, center.y + dy * limit / range, center.z);
      this.arrow.rotation.z = Math.atan2(dy, dx);
      this.arrow.scale.setScalar(0.45 / scale);
      this.arrow.position.z = 0.005 / scale;
    }
    const ready = !model.authoring && !inspecting && !target.object && !active && !model.reason(target);
    const showRange = far || target.object || (!ready && target.footprint && !target.region);
    const distance = showRange && Number.isFinite(target.distance_m) ? ' · ' + target.distance_m.toFixed(1) + ' m' : '';
    this.draw(ready && !far ? 'X   ' + target.label : target.object_name + distance, ready);
    const width = THREE.MathUtils.clamp((this.room ? 0.27 : 0.23) / scale, this.closeup ? 0.14 : 0.28, 1.1);
    this.badge.scale.set(width, width * 144 / 512, 1);
    this.badge.position.z = far ? 0.045 / scale : this.closeup || choosing || draft ? 0.15 : this.room ? 0.27 : 0.23;
    this.ring.position.z = 0.018;
    this.ring.scale.setScalar(choosing ? 0.42 : this.pins.size ? 0.62 : 1);
    this.ring.visible = !far;
    this.arrow.visible = far;
    if (!far && !model.running && !model.pending && (target.footprint || target.region) && model.options.includes(target))
      this.preview(target, pose, ready);
    anchor.visible = true;
  }
}
