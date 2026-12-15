// One WebRTC subscription, video element and texture per topic, shared by screens and 3D surfaces.
// Lifecycle and view/preview policy follow dimensionalOS/dim-controller's VideoSources.
import * as THREE from 'three';
import {VIDEO_PRESETS, videoOptions, optionChanges, needsNewReceiver} from './video-policy.js';

const QUALITY_KEY = 'spatial.video.quality';
const RETRY_MS = 3000;

export class Feeds extends EventTarget {
  constructor(bus, {document: doc = globalThis.document, storage} = {}) {
    super();
    if (storage === undefined) { try { storage = globalThis.localStorage; } catch { /* private mode */ } }
    this.bus = bus; this.feeds = new Map(); this.document = doc; this.storage = storage;
    this.main = null; this.interactive = false; this.xrVisible = null;
    this.hidden = !!doc?.hidden; this.nextCheck = 0;
    try { this.qualities = JSON.parse(storage?.getItem(QUALITY_KEY) || '{}') || {}; } catch { this.qualities = {}; }
    // Hide immediately. On return the SDK's own visibility listener may drop the
    // current peer. Wait until a visible draw with a live bus before subscribing.
    this.onVisibility = () => { if (doc.hidden) this.refreshVisibility(); };
    doc?.addEventListener('visibilitychange', this.onVisibility);
  }

  acquire(topic, use = 'view') {
    if (!['view', 'preview'].includes(use)) throw new Error(`Unknown camera use: ${use}`);
    let feed = this.feeds.get(topic.key);
    if (!feed) {
      const video = this.document.createElement('video');
      video.muted = true; video.playsInline = true; video.autoplay = true;
      const texture = new THREE.VideoTexture(video);
      texture.colorSpace = THREE.SRGBColorSpace; texture.generateMipmaps = false; texture.minFilter = THREE.LinearFilter;
      feed = {key: topic.key, topic, video, texture, users: 0, uses: {view: 0, preview: 0}, options: {},
        quality: VIDEO_PRESETS[this.qualities[topic.key]] ? this.qualities[topic.key] : 'balanced',
        frameId: '', lastAt: 0, width: 0, height: 0, error: null, subscription: null, generation: 0, retries: 0};
      this.feeds.set(topic.key, feed);
    }
    feed.users++; feed.uses[use]++;
    if (use === 'view' && this.main === null) this.setMain(topic.key);
    this.retune(feed);
    return feed;
  }

  wanted(feed) { return videoOptions(feed.uses, feed.quality, feed.key === this.main, this.interactive); }

  open(feed, options) {
    if (this.hidden || !feed.users || this.bus.live === false) return;
    feed.options = options; feed.error = null;
    feed.openedAt = feed.waitSince = performance.now();
    feed.acceptedAt = feed.firstFrameAt = null;
    const generation = ++feed.generation;
    const encoding = feed.topic.type === 'foxglove_msgs.CompressedVideo' ? 'dimos_lcm_compressed_video'
      : feed.topic.type === 'sensor_msgs.CompressedImage' ? 'dimos_lcm_compressed_image' : 'dimos_lcm_image';
    const subscription = this.bus.subscribe(feed.key, {delivery: 'latest', encoding, ...options}, message => {
      if (feed.generation !== generation) return;
      this.attach(feed, message.mediaStream);
      if (message.header?.frameId) feed.frameId = message.header.frameId;
      feed.width = message.video?.width || feed.video.videoWidth || feed.width;
      feed.height = message.video?.height || feed.video.videoHeight || feed.height;
    });
    feed.subscription = subscription;
    subscription.ready?.().then(() => {
      if (feed.generation !== generation) return;
      feed.acceptedAt = feed.waitSince = performance.now();
      this.attach(feed, subscription.mediaStream);
    }).catch(error => { if (feed.generation === generation) feed.error = error.message; });
  }

  attach(feed, stream) {
    if (!stream || feed.video.srcObject === stream) return;
    feed.video.srcObject = stream;
    feed.video.play().catch(error => { if (feed.video.srcObject === stream) feed.error = error.message; });
  }

  // Like Controller, check playback while drawing. Metadata can arrive without a
  // decoded picture. A quiet source or a pending SDK negotiation is not a failure.
  update(now) {
    if (this.bus.live === false) return;
    if (this.hidden) this.refreshVisibility();
    if (this.hidden || now < this.nextCheck) return;
    const resumed = now - this.nextCheck > 1500;
    this.nextCheck = now + 250;
    for (const feed of this.feeds.values()) {
      const sub = feed.subscription, video = feed.video;
      if (!sub) { this.retune(feed); continue; }
      if (sub.state === 'rejected') { feed.error = sub.rejectionReason; continue; }
      if (!sub.channel || sub.channel.readyState === 'connecting') { feed.waitSince = now; continue; }
      if (resumed) feed.waitSince = now;
      // Negotiation has finished once the channel opens. Allow the gateway its
      // full handshake timeout if the acknowledgement never follows.
      if (sub.state === 'connecting' && now - feed.waitSince < 10000) continue;
      this.attach(feed, sub.mediaStream);
      const sent = sub.gatewayStats?.stats?.sent;
      if (sent > (feed.sent ?? 0)) feed.sentAt = now;
      feed.sent = sent;
      const frames = video.getVideoPlaybackQuality?.().totalVideoFrames ?? video.currentTime;
      if (video.readyState >= 2 && video.videoWidth && frames !== feed.frames) {
        feed.frames = frames;
        feed.firstFrameAt ??= now;
        feed.lastAt = feed.waitSince = now;
        feed.error = null; feed.retries = 0;
        continue;
      }
      // Reopen a closed channel, an accepted subscription missing from gateway
      // stats, or a receiver that got frames but stopped presenting them.
      if (sub.channel.readyState === 'open' && sent != null && (!sent || now - feed.sentAt > RETRY_MS)) continue;
      if (now - feed.waitSince < Math.min(RETRY_MS * 2 ** feed.retries, 30000)) continue;
      feed.retries++;
      this.close(feed); this.retune(feed);
    }
  }

  close(feed) {
    feed.generation++;
    feed.subscription?.close?.(); feed.subscription = null;
    feed.video.pause(); feed.video.srcObject = null; feed.lastAt = 0;
    feed.frames = feed.firstFrameAt = feed.acceptedAt = null;
    feed.sent = feed.sentAt = null;
    feed.width = feed.height = 0; feed.frameId = '';
  }

  retune(feed) {
    if (this.hidden || !feed.users) return;
    const before = feed.options, wanted = this.wanted(feed), subscription = feed.subscription;
    if (!subscription) return this.open(feed, wanted);
    if (JSON.stringify(before) === JSON.stringify(wanted)) return;
    feed.options = wanted;
    const reopen = () => {
      if (feed.subscription !== subscription || feed.options !== wanted || !feed.users || this.hidden) return;
      this.close(feed); this.open(feed, wanted);
    };
    if (!subscription.update || needsNewReceiver(before, wanted)) return reopen();
    Promise.resolve(subscription.update(optionChanges(before, wanted))).catch(reopen);
  }

  setMain(key) {
    if (this.main === key) return;
    const previous = this.main; this.main = key;
    for (const changed of [previous, key]) { const feed = this.feeds.get(changed); if (feed) this.retune(feed); }
  }

  setQuality(feed, quality) {
    if (!VIDEO_PRESETS[quality] || feed.quality === quality) return;
    feed.quality = quality; this.qualities[feed.key] = quality;
    try { this.storage?.setItem(QUALITY_KEY, JSON.stringify(this.qualities)); } catch { /* private mode */ }
    this.retune(feed);
  }

  setInteractive(on) {
    if (this.interactive === !!on) return;
    this.interactive = !!on;
    for (const feed of this.feeds.values()) this.retune(feed);
  }

  // An immersive session's visibility is authoritative: its DOM page can be hidden while XR is visible.
  setXrVisibility(visible) { this.xrVisible = visible; this.refreshVisibility(); }

  refreshVisibility() {
    const hidden = this.xrVisible === null ? !!this.document?.hidden : !this.xrVisible;
    if (hidden === this.hidden) return;
    this.hidden = hidden;
    this.nextCheck = 0;
    this.dispatchEvent(new Event('visibilitychange'));
    for (const feed of this.feeds.values()) {
      if (hidden) { this.close(feed); feed.retries = 0; } else this.retune(feed);
    }
  }

  release(feed, use = 'view') {
    if (!feed || !feed.uses[use]) return;
    feed.uses[use]--; feed.users--;
    if (feed.key === this.main && !feed.uses.view) {
      this.setMain([...this.feeds.values()].find(other => other !== feed && other.uses.view)?.key || null);
    }
    if (feed.users) return this.retune(feed);
    this.close(feed); feed.texture.dispose(); this.feeds.delete(feed.key);
  }

  dispose() {
    this.document?.removeEventListener('visibilitychange', this.onVisibility);
    for (const feed of this.feeds.values()) { this.close(feed); feed.texture.dispose(); }
    this.feeds.clear();
  }
}
