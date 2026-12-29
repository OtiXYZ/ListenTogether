import { animationRate } from './animation-performance.js';
import { appURL } from './app-path.js';

const messagePrefix = 'tongpin:folia-';
const loadTimeout = 15000;

export class FoliaLyrics {
  constructor(stage, onState) {
    this.stage = stage;
    this.onState = onState;
    this.requestId = 0;
    window.addEventListener('message', event => this.receive(event));
  }

  receive(event) {
    if (event.origin !== location.origin || !this.frame || event.source !== this.frame.contentWindow) return;
    const message = event.data;
    if (message?.type === `${messagePrefix}ready`) {
      this.ready = true;
      this.sendTrack();
      return;
    }
    if (!this.track || message?.mode !== this.track.mode || message.trackId !== this.track.track.id
      || message.requestId !== this.track.requestId) return;
    if (message.type === `${messagePrefix}rendered`) {
      clearTimeout(this.timeout);
      this.onState('rendered');
    }
    if (message.type === `${messagePrefix}error`) this.fail();
  }

  show(track) {
    this.track = { ...track, requestId: ++this.requestId };
    this.lastClock = undefined;
    this.failed = false;
    this.onState('loading');
    clearTimeout(this.timeout);
    this.timeout = setTimeout(() => this.fail(), loadTimeout);
    if (this.frame) {
      this.sendTrack();
      return;
    }
    const frame = document.createElement('iframe');
    frame.title = 'Folia 歌词动画';
    frame.setAttribute('aria-hidden', 'true');
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin');
    frame.tabIndex = -1;
    frame.src = appURL('folia/index.html');
    this.frame = frame;
    this.stage.append(frame);
  }

  send(type, data) {
    if (this.ready) this.frame?.contentWindow?.postMessage({ type: messagePrefix + type, ...data }, location.origin);
  }

  sendTrack() {
    if (this.track) this.send('track', this.track);
    if (this.lastClock) this.send('clock', this.lastClock);
  }

  setColors(colors) {
    if (!this.track) return;
    this.track = { ...this.track, colors };
    this.send('colors', { colors, trackId: this.track.track.id, requestId: this.track.requestId });
  }

  setWheelCenterY(wheelCenterY) {
    if (!this.track || this.track.wheelCenterY === wheelCenterY) return;
    this.track.wheelCenterY = wheelCenterY;
    this.send('layout', { wheelCenterY, requestId: this.track.requestId });
  }

  setPendoloOptions({ pendoloDensity, smoothPendolo = this.track?.smoothPendolo }) {
    if (this.track?.pendoloDensity === undefined || (this.track.pendoloDensity === pendoloDensity
      && this.track.smoothPendolo === smoothPendolo)) return;
    Object.assign(this.track, { pendoloDensity, smoothPendolo });
    this.send('pendolo-options', { pendoloDensity, smoothPendolo, requestId: this.track.requestId });
  }

  setCappellaOptions({ cappellaStickers, cappellaAvatars }) {
    if (this.track?.mode !== 'cappella') return;
    const previous = this.track.cappellaAvatars;
    const right = cappellaAvatars.right;
    if (this.track.cappellaStickers === cappellaStickers && previous?.left[0] === cappellaAvatars.left[0]
      && previous.right?.label === right.label && previous.right.initials === right.initials
      && previous.right.color === right.color && previous.right.url === right.url) return;
    Object.assign(this.track, { cappellaStickers, cappellaAvatars });
    this.send('cappella-options', { cappellaStickers, cappellaAvatars, requestId: this.track.requestId });
  }

  tick(clock, stamp, readBands) {
    if (!this.frame) return;
    const frameRate = animationRate() === '60' ? 60 : 'off';
    const previous = this.lastClock;
    const sameOffset = previous?.offsetMs === clock.offsetMs && previous?.frameRate === frameRate;
    // Pass fresh audio bands at the display cadence. Without bands the iframe
    // already advances its own clock on every paint, so only send corrections.
    const continuous = sameOffset && previous?.playing && clock.playing && previous.reducedMotion === clock.reducedMotion;
    const elapsed = stamp - this.clockSentAt;
    if (continuous && (elapsed === 0 || (!readBands && elapsed < 1000 / 30))
      && Math.abs(previous.seconds - clock.seconds) < .2) return;
    if (sameOffset && !clock.playing && previous?.seconds === clock.seconds && previous.playing === clock.playing
      && previous.reducedMotion === clock.reducedMotion && previous.beat === clock.beat) return;
    this.lastClock = { ...clock, frameRate, requestId: this.track.requestId, bands: readBands?.() };
    this.clockSentAt = stamp;
    this.send('clock', this.lastClock);
  }

  hide() {
    clearTimeout(this.timeout);
    this.frame?.remove();
    this.frame = null;
    this.ready = false;
    this.failed = false;
    this.track = null;
    this.lastClock = undefined;
  }

  fail() {
    this.hide();
    this.failed = true;
    this.onState('failed');
  }
}
