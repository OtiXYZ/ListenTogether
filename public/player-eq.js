import { isBilibiliMediaURL, isCatalogMediaURL } from './app-path.js';

export const EQ_KEY = 'tongpin.player-eq.v1';
export const frequencies = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
export const presets = {
  平直: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  人声: [-3, -2, -1, 0, 1, 3, 4, 2, 0, -1],
  流行: [2, 3, 1, -1, 0, 2, 3, 1, 2, 1],
  低音: [6, 5, 4, 2, 0, -1, -1, 0, 0, 0],
};
const clamp = n => Number.isFinite(n) ? Math.max(-12, Math.min(12, Math.round(n * 2) / 2)) : 0;
const curve = value => ({
  bands: frequencies.map((_, i) => clamp(value?.bands?.[i])),
  preamp: clamp(value?.preamp),
});
const taps = new WeakMap();
export const equalizerTap = media => taps.get(media);

function readSettings(storage) {
  try {
    const data = JSON.parse(storage?.getItem(EQ_KEY) || 'null');
    if (data?.bands?.length === frequencies.length) {
      return { enabled: data.enabled === true, ...curve(data),
        custom: data.custom?.bands?.length === frequencies.length ? curve(data.custom) : null };
    }
  } catch { /* Private mode or an invalid preference. */ }
  return { enabled: false, ...curve(), custom: null };
}

// The media element has already applied mute, device volume, fades and loudness.
// Reserve 24 dB inside the shaper so its input clamp does not hard-clip boosts.
// Below -2 dBFS the mapping is linear. Only peaks enter the soft knee.
function protectionCurve() {
  const values = new Float32Array(16385);
  for (let i = 0; i < values.length; i++) {
    const x = (i / 8192 - 1) * 16;
    const peak = Math.abs(x);
    values[i] = peak <= .8 ? x : Math.sign(x) * (1 - .2 * Math.exp(-5 * (peak - .8)));
  }
  return values;
}

export function buildEqualizer(context) {
  const input = context.createGain();
  const preamp = context.createGain();
  const analyser = context.createAnalyser();
  analyser.fftSize = 2048;
  analyser.smoothingTimeConstant = .32;
  const filters = frequencies.map(hz => {
    const filter = context.createBiquadFilter();
    filter.type = 'peaking';
    filter.frequency.value = Math.min(hz, context.sampleRate * .49);
    filter.Q.value = Math.SQRT2;
    return filter;
  });
  const limiter = context.createWaveShaper();
  limiter.curve = protectionCurve();
  const wet = context.createGain();
  const dry = context.createGain();
  wet.gain.value = 0;
  preamp.gain.value = 1 / 16;
  const nodes = [input, preamp, ...filters, limiter, wet, analyser];
  for (let i = 1; i < nodes.length; i++) nodes[i - 1].connect(nodes[i]);
  input.connect(dry).connect(analyser);
  analyser.connect(context.destination);
  return {
    analyser, input, context,
    apply({ enabled, bands, preamp: db }) {
      const now = context.currentTime;
      const ramp = (param, value) => param.setTargetAtTime(value, now, .009);
      const active = enabled && (db !== 0 || bands.some(Boolean));
      ramp(preamp.gain, 10 ** (db / 20) / 16);
      filters.forEach((filter, index) => ramp(filter.gain, bands[index]));
      ramp(wet.gain, active ? 1 : 0);
      ramp(dry.gain, active ? 0 : 1);
    },
  };
}

// Some WebViews expose all the APIs yet deliver zero PCM. Prove the
// decoder path with a private, inaudible PCM probe before capturing a song.
async function verifyDecoder(context) {
  const bytes = new Uint8Array(8044);
  bytes.set([82, 73, 70, 70, 100, 31, 0, 0, 87, 65, 86, 69, 102, 109, 116, 32,
    16, 0, 0, 0, 1, 0, 1, 0, 128, 62, 0, 0, 128, 62, 0, 0, 1, 0, 8, 0,
    100, 97, 116, 97, 64, 31, 0, 0]);
  for (let i = 44; i < bytes.length; i++) bytes[i] = i % 16 < 8 ? 126 : 130;
  const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/wav' }));
  const probe = new Audio();
  let source, timeout;
  try {
    source = context.createMediaElementSource(probe);
    const analyser = context.createAnalyser();
    const silent = context.createGain();
    silent.gain.value = 0;
    source.connect(analyser).connect(silent).connect(context.destination);
    const samples = new Float32Array(analyser.fftSize);
    probe.src = url;
    const deadline = new Promise(resolve => { timeout = setTimeout(resolve, 1600); });
    const signal = async () => {
      await probe.play();
      while (!probe.paused && !probe.ended && context.state === 'running') {
        await new Promise(resolve => setTimeout(resolve, 45));
        analyser.getFloatTimeDomainData(samples);
        if (samples.some(value => Math.abs(value) > .001)) return true;
      }
    };
    return await Promise.race([deadline, signal()]);
  } finally {
    clearTimeout(timeout);
    probe.pause();
    probe.removeAttribute('src');
    probe.load();
    source?.disconnect();
    URL.revokeObjectURL(url);
  }
}

// MediaElementAudioSourceNode permanently takes ownership of a decoder. Accept
// only our two streaming endpoints. Never probe providers by changing CORS.
function supported(media) {
  if (!media?.src || media.mediaKeys || media.webkitKeys || media.srcObject) return false;
  try {
    const url = new URL(media.src);
    return url.origin === globalThis.location?.origin && !url.username && !url.password
      && (isCatalogMediaURL(url) || isBilibiliMediaURL(url));
  } catch { return false; }
}

export class PlayerEqualizer {
  constructor(storage, events, onLost) {
    this.storage = storage;
    this.settings = readSettings(storage);
    this.events = events;
    this.onLost = onLost;
    this.sources = new Map();
    this.solo = false;
    this.gesture = () => this.activate(true);
    for (const type of ['pointerdown', 'keydown']) events?.addEventListener(type, this.gesture, true);
  }

  get status() {
    if (!this.solo) return '仅独听生效，一起听使用原声。';
    if (!this.settings.enabled) return '已关闭，使用原声。';
    if (!this.media) return '播放支持的曲目后生效。';
    if (!supported(this.media)) return '当前为外链、受保护或平台管理的音源，已直放原声。';
    if (this.checking) return '正在检查设备支持，当前直放原声。';
    if (this.unsupported) return '设备无法确认音频处理输出，已直放原声。';
    if (this.sources.has(this.media) && this.context?.state === 'running') return '十段均衡器已生效 · 峰值保护开启';
    return this.failed ? '设备暂时无法处理音频，已直放原声。轻触重试。' : '当前直放原声，点按启用音频处理。';
  }

  update(patch, save = false) {
    const settings = { ...this.settings, ...patch };
    this.settings = { ...settings, ...curve(settings) };
    if (save) this.settings.custom = curve(this.settings);
    try {
      this.storage.setItem(EQ_KEY, JSON.stringify(this.settings));
      this.temporary = false;
    } catch { this.temporary = true; }
    this.apply();
    this.activate();
  }

  setSolo(solo) {
    if (this.solo === solo) return;
    this.solo = solo;
    this.apply();
    this.activate();
  }

  apply() {
    this.graph?.apply({ ...this.settings, enabled: this.solo && this.settings.enabled });
    this.onChange?.();
  }

  select(media) {
    this.media = media;
    this.activate();
    this.onChange?.();
  }

  activate(retry = false) {
    if (this.sources.has(this.media) && this.context?.state !== 'running') {
      this.recoverOutput();
      return;
    }
    if (this.destroyed || this.unsupported || !this.solo || !this.settings.enabled || !supported(this.media)
      || (this.failed && !retry)) return;
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!Context) { this.failed = true; this.onChange?.(); return; }
    if (!this.context) {
      try {
        const context = new Context();
        this.context = context;
        context.onstatechange = () => {
          if (context !== this.context) return;
          if (context.state === 'running') this.attach();
          else if (context.state === 'closed') this.fallback();
          else if (this.sources.size) this.recoverOutput();
        };
        this.graph = buildEqualizer(context);
        this.apply();
      } catch { this.fallback(); return; }
    }
    const context = this.context;
    if (context.state === 'running') return this.attach();
    if (this.resuming === context && !retry) return;
    this.resuming = context;
    // A blocked resume may never settle. Keep native playback until running.
    try {
      context.resume().then(() => {
        if (this.resuming === context) this.resuming = null;
        if (context === this.context && context.state === 'running') this.attach();
      }, () => { if (context === this.context) this.fallback(); });
    } catch { this.fallback(); }
  }

  recoverOutput() {
    const context = this.context;
    if (!context || this.recovering === context) return;
    this.recovering = context;
    const done = () => {
      if (this.recovering !== context) return;
      this.recovering = null;
      clearTimeout(this.resumeTimeout);
      if (this.context === context && context.state !== 'running' && this.sources.size) this.fallback();
    };
    // A decoder already owned by Web Audio has no native output while
    // suspended. If resume stalls, return to a fresh native decoder.
    this.resumeTimeout = setTimeout(done, 1200);
    try { context.resume().then(done, done); } catch { done(); }
  }

  attach() {
    const media = this.media;
    if (this.context?.state !== 'running' || !this.graph || !this.solo || !this.settings.enabled || !supported(media)
      || this.sources.has(media) || media.readyState < 1 || media.currentSrc !== media.src) return;
    if (!this.verified && globalThis.HTMLMediaElement && media instanceof HTMLMediaElement) {
      if (this.checking) return;
      const context = this.context;
      this.checking = true;
      this.onChange?.();
      verifyDecoder(context).then(ok => {
        if (context !== this.context) return;
        this.checking = false;
        if (!ok) {
          this.unsupported = true;
          this.fallback();
          return;
        }
        this.verified = true;
        this.attach();
      }, () => { if (context === this.context) this.fallback(); });
      return;
    }
    try {
      const source = this.context.createMediaElementSource(media);
      this.sources.set(media, source);
      source.connect(this.graph.input);
      taps.set(media, this.graph);
      this.failed = false;
      this.onChange?.();
    } catch { this.fallback(); }
  }

  release(media) {
    if (media === this.media) this.media = null;
    const source = this.sources.get(media);
    if (!source) return false;
    source.disconnect();
    taps.delete(media);
    this.sources.delete(media);
    return true;
  }

  fallback() {
    const context = this.context;
    clearTimeout(this.resumeTimeout);
    this.graph = this.context = this.resuming = this.recovering = null;
    this.verified = this.checking = false;
    this.failed = true;
    const captured = this.sources.has(this.media);
    if (captured) this.onLost?.();
    for (const media of this.sources.keys()) this.release(media);
    if (context && context.state !== 'closed') context.close().catch(() => {});
    this.onChange?.();
  }

  destroy() {
    this.destroyed = true;
    clearTimeout(this.resumeTimeout);
    this.onChange = null;
    for (const type of ['pointerdown', 'keydown']) this.events?.removeEventListener(type, this.gesture, true);
    for (const media of this.sources.keys()) this.release(media);
    const context = this.context;
    this.context = this.graph = this.media = null;
    if (context && context.state !== 'closed') context.close().catch(() => {});
  }
}
