// What the running blueprint's streams look like on the table. A layer is made for each topic whose
// message type has a drawing here; nothing is keyed to a robot or a module name. A layer subscribes
// only while it is shown, so a hidden camera or cloud costs no bandwidth.
import * as THREE from 'three';
import {MODEL_DELAY_MS, TfTree} from './tf.js';
import {modelRequest, rootModel} from '../data/hardware-models.js';
import {Feeds} from './feeds.js';
import {CloudLayer} from './viz/cloud.js';
import {RgbdLayer, CameraLayer} from './viz/rgbd.js';
import {RobotLayer} from './viz/robot.js';
import {FramesLayer} from './viz/frames.js';
import {PoseLayer, PathLayer, GridLayer} from './viz/nav.js';

const POSE_TYPES = ['nav_msgs.Odometry', 'geometry_msgs.PoseStamped', 'geometry_msgs.PoseWithCovarianceStamped'];
const IMAGE_TYPES = ['sensor_msgs.Image', 'sensor_msgs.CompressedImage', 'foxglove_msgs.CompressedVideo'];
const isDepth = topic => /depth/i.test(topic.topic);

export class Layers extends EventTarget {
  constructor(app) {
    super();
    this.app = app; this.bus = app.bus; this.stage = app.stage; this.theme = app.theme;
    this.tf = new TfTree(); this.feeds = new Feeds(app.bus);
    this.layers = new Map(); this.tfSubscriptions = new Map(); this.framed = false; this.follow = null; this.autoFollow = true;
    // Taking hold of the world (a drag, a pinch, a stick) ends following: the user is placing the view now.
    this.stage.onManualMove = () => { if (this.follow) { this.follow = null; this.autoFollow = false; this.emit(); } };
    this.stage.following = () => !!this.follow;
    this.root = new THREE.Group(); this.root.name = 'layers'; this.stage.world.add(this.root);
    this.feeds.addEventListener('visibilitychange', () => this.refresh());
    this.choices = this.loadChoices();
    app.blueprint.addEventListener('modules', () => this.sync());
    app.bus.addEventListener('state', () => {
      this.tf.resetHistory();
      if (app.bus.live) this.sync();
    });
  }

  loadChoices() { try { return JSON.parse(localStorage.getItem('spatial.layers') || '{}'); } catch { return {}; } }
  saveChoices() { try { localStorage.setItem('spatial.layers', JSON.stringify(this.choices)); } catch { /* private mode */ } }

  get(key) { return this.layers.get(key) || null; }
  list() { return [...this.layers.values()]; }
  emit() { this.dispatchEvent(new Event('change')); }

  get active() { return this.root.visible && !this.feeds.hidden; }

  setTableVisible(visible) {
    this.root.visible = visible;
    this.refresh();
  }

  refresh() {
    if (this.active && this.bus.live) this.sync();
    else if (!this.active) {
      this.syncTransforms([]);
      for (const layer of this.layers.values()) layer.refresh();
    }
  }

  // Reconcile by key. A degraded/connected transition does not need new receivers.
  syncTransforms(topics) {
    const keys = new Set(topics.map(topic => topic.key));
    for (const [key, subscription] of this.tfSubscriptions) {
      if (keys.has(key)) continue;
      this.tfSubscriptions.delete(key);
      subscription.close();
    }
    if (!keys.size) this.tf.clear();
    for (const key of keys) {
      if (this.tfSubscriptions.has(key)) continue;
      const subscription = this.bus.subscribeDecoded(key, {delivery: 'reliable', bandwidthPriority: 4}, message => {
        if (this.tfSubscriptions.get(key) === subscription) this.tf.add(message, performance.now());
      });
      this.tfSubscriptions.set(key, subscription);
    }
  }

  // Room is for following motion. Elsewhere start with the latest transform
  // so that the model and inspection overlays agree. Remember each view.
  get roomView() {
    const view = this.app.actionView;
    return !!(view?.room && !view.closeup && !this.app.xr?.presenting);
  }
  get motionKey() { return this.app.blueprint.name + (this.roomView ? '|@roomMotion' : '|@modelMotion'); }
  get modelDelay() { return (this.choices[this.motionKey] ?? this.roomView) ? MODEL_DELAY_MS : 0; }
  setSmoothModels(on) {
    this.choices[this.motionKey] = on;
    this.saveChoices(); this.emit();
  }

  toggle(key, on = null) {
    const layer = this.layers.get(key);
    if (!layer) return;
    const next = on ?? !layer.visible;
    this.choices[`${this.app.blueprint.name}|${key}`] = next; this.saveChoices();
    layer.setVisible(next); this.emit();
  }

  // Rebuild the set of layers from the blueprint's topics.
  sync() {
    const blueprint = this.app.blueprint, topics = [...blueprint.topics.values()], wanted = new Map();
    if (!this.bus.live) return;
    if (this.runId !== blueprint.runId) {
      this.runId = blueprint.runId;
      this.syncTransforms([]);
      for (const layer of this.layers.values()) layer.dispose();
      this.layers.clear();
      this.framed = false; this.firstData = 0; this.follow = null; this.autoFollow = true;
    }
    const add = (key, make, visible) => wanted.set(key, {make, visible});
    const byTopic = name => topics.find(topic => topic.topic === name);
    const inModule = (topic, test) => {
      for (const id of topic.writers) for (const stream of blueprint.module(id)?.streams || []) {
        const other = blueprint.topics.get(stream.key);
        if (other && other !== topic && stream.direction !== 'in' && test(other)) return other;
      }
      return null;
    };
    const robotModel = topics.some(topic => topic.type === 'files.File');
    const paired = new Set();
    // The first of the names that is another topic of the wanted kind.
    const named = (own, names, test) => { for (const name of names) { const topic = name !== own.topic && byTopic(name); if (topic && test(topic)) return topic; } return null; };
    const isColor = topic => IMAGE_TYPES.includes(topic.type) && !isDepth(topic), isInfo = topic => topic.type === 'sensor_msgs.CameraInfo';
    for (const topic of topics) {
      if (!IMAGE_TYPES.includes(topic.type) || !isDepth(topic)) continue;
      // A depth image, the colour image beside it and the intrinsics for both make one textured surface.
      // Found by name (/left_wrist_depth + /left_wrist + /left_wrist_info; /depth_image + /color_image +
      // /camera_info; /camera/depth/image_raw + /camera/color/image_raw), else by being the same module's.
      const name = topic.topic, parent = name.replace(/[^/]*$/, '');
      const color = named(topic, [name.replace(/_depth/i, ''), name.replace(/depth/i, 'color'), name.replace(/depth/i, 'rgb'), name.replace(/depth_?/i, '')], isColor)
        || inModule(topic, other => isColor(other) && !paired.has(other.key));
      const info = named(topic, [name.replace(/_depth.*/i, '_info'), name.replace(/depth_image.*/i, 'camera_info'), `${parent}camera_info`, name.replace(/depth/i, 'color').replace(/[^/]*$/, 'camera_info')], isInfo)
        || inModule(topic, isInfo);
      if (!info) continue;
      // The colour camera's own intrinsics, by its name (/head_left_color + /head_left_color_info), when
      // they are not the depth image's: its picture is then put on the surface through that camera.
      const own = color && named(color, [color.topic.replace(/(_image)?$/, '_info'), color.topic.replace(/[^/]*$/, 'camera_info')], isInfo);
      paired.add(topic.key); if (color) paired.add(color.key);
      add(`rgbd:${topic.key}`, () => new RgbdLayer(this, {depth: topic, color, info, colorInfo: own && own !== info ? own : null}), true);
    }
    for (const topic of topics) {
      if (topic.type === 'sensor_msgs.PointCloud2') add(topic.key, () => new CloudLayer(this, topic), !/raw/i.test(topic.topic));
      else if (IMAGE_TYPES.includes(topic.type) && !paired.has(topic.key)) {
        const name = topic.topic, info = named(topic, [name.replace(/(_image)?$/, '_info'), name.replace(/[^/]*$/, 'camera_info')], isInfo) || inModule(topic, isInfo);
        add(topic.key, () => new CameraLayer(this, {color: topic, info}), false);
      }
      else if (POSE_TYPES.includes(topic.type)) add(topic.key, () => new PoseLayer(this, topic), true);
      else if (topic.type === 'nav_msgs.Path') add(topic.key, () => new PathLayer(this, topic), true);
      else if (topic.type === 'nav_msgs.OccupancyGrid') add(topic.key, () => new GridLayer(this, topic), true);
      else if (topic.type === 'files.File') {
        const provider = modelRequest(blueprint, topic);
        if (provider) add(topic.key, () => new RobotLayer(this, {files: topic, ...provider}), true);
      }
    }
    const tfTopics = topics.filter(topic => topic.type === 'tf2_msgs.TFMessage');
    if (tfTopics.length) add('frames', () => new FramesLayer(this), !robotModel);

    for (const [key, layer] of this.layers) if (!wanted.has(key)) { layer.dispose(); this.layers.delete(key); }
    this.syncTransforms(this.active ? tfTopics : []);
    for (const [key, {make, visible}] of wanted) {
      const existing = this.layers.get(key);
      if (existing) { existing.refresh(); continue; }
      const layer = make(); layer.key = key; this.layers.set(key, layer); this.root.add(layer.object);
      layer.setVisible(this.choices[`${blueprint.name}|${key}`] ?? visible);
    }
    this.emit();
  }

  // Bring what is drawn onto the table. With a robot model the view is the robot and the few metres around
  // it (a building-sized map would shrink the robot to a dot); without one it is everything drawn.
  frameAll() {
    const box = new THREE.Box3(), robot = this.robotPosition();
    // The lowest link is a wheel's or a foot's centre: the floor is a little under it.
    if (robot) {
      const model = this.robotModel();
      const bounds = model?.bounds?.(), size = bounds?.getSize(new THREE.Vector3());
      // Frame the measured model, including its height, rather than giving every
      // robot five metres of empty table. Keep the floor at the lowest link.
      const span = size ? Math.max(size.x, size.y, size.z, 1) * 1.3 : 5;
      box.setFromCenterAndSize(robot, new THREE.Vector3(span, span, 0)).min.z = robot.z - 0.08;
    }
    else {
      for (const layer of this.layers.values()) if (layer.visible && layer.bounds) { const bounds = layer.bounds(); if (bounds && !bounds.isEmpty()) box.union(bounds); }
      if (box.isEmpty()) return false;
      const size = box.getSize(new THREE.Vector3()), limit = 14;
      if (Math.max(size.x, size.y) > limit) {
        const focus = box.getCenter(new THREE.Vector3());
        box.min.set(focus.x - limit / 2, focus.y - limit / 2, box.min.z); box.max.set(focus.x + limit / 2, focus.y + limit / 2, box.max.z);
      }
    }
    this.stage.frame(box);
    return true;
  }

  robotRoot() {
    return this.robotModel()?.rootFrame() || null;
  }

  robotModel() { return rootModel([...this.layers.values()], this.app.blueprint, this.tf); }

  setFollow(on) { this.autoFollow = false; this.follow = on ? this.robotRoot() : null; this.emit(); }

  robotPosition() {
    return this.robotModel()?.position() || null;
  }

  update(dt, now) {
    if (!this.active) return;
    for (const layer of this.layers.values()) if (layer.visible) layer.update(now, dt);
    const root = this.robotRoot();
    if (this.autoFollow && root && root !== this.follow) { this.follow = root; this.framed = false; this.emit(); }
    // The first framing waits a moment for data, and for the robot's pose when there is a robot to wait for.
    if (!this.framed && this.layers.size) {
      const waited = now - (this.firstData || (this.firstData = now)), robot = [...this.layers.values()].some(layer => layer.kind === 'robot' && layer.visible);
      if (waited > 1500 && (!robot || this.robotPosition() || waited > 8000)) this.framed = this.frameAll();
    }
    // The gateway owns negotiation, reconnect and stream recovery. A source's rate
    // does not mean this viewer has finished negotiating or has bandwidth allocated:
    // restarting layers on silence cancels pending tracks and starts that work over.
    // A robot that drives is kept at the middle of the table until the user takes hold of the world.
    if (this.autoFollow && !this.follow) { const root = this.robotRoot(); if (root && this.tf.knows(root)) { this.follow = root; this.emit(); } }
    if (this.follow) {
      const pose = this.tf.knows(this.follow) ? this.tf.lookup(this.follow) : null;
      if (pose) { const p = new THREE.Vector3().setFromMatrixPosition(pose); this.stage.target.center.x = p.x; this.stage.target.center.y = p.y; }
    }
  }
}
