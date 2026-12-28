import { normalizedVolume } from './loudness.js';

export const CROSSFADE_STORAGE_KEY = 'tongpin.smart-crossfade.v1';
export const crossfadeChoices = [
  ['off', '关闭'], ['auto', '自动'], ['2', '固定 2 秒'], ['4', '固定 4 秒'],
  ['6', '固定 6 秒'], ['8', '固定 8 秒'],
];

export function crossfadeMode(value) {
  return crossfadeChoices.some(([mode]) => mode === value) ? value : 'off';
}

export function overlapSeconds(mode, outgoing, incoming, buffered, tail = null) {
  if (crossfadeMode(mode) === 'off' || !Number.isFinite(outgoing) || !Number.isFinite(incoming)
    || Math.min(outgoing, incoming) < 6 || !(buffered > 1)) return 0;
  const preferred = mode === 'auto' ? tail == null ? 4 : tail < .035 ? 6 : tail > .18 ? 2.5 : 4.5 : Number(mode);
  const seconds = Math.min(preferred, outgoing / 4, incoming / 4, buffered - .5);
  return seconds >= .8 ? seconds : 0;
}

// Both paths can contain correlated peaks. Reserve up to 3 dB at the
// midpoint so their sum never exceeds full scale, even for identical PCM.
export function powerGains(progress, from, to) {
  const angle = Math.max(0, Math.min(1, progress)) * Math.PI / 2;
  const outgoing = from * Math.cos(angle);
  const incoming = to * Math.sin(angle);
  const headroom = Math.max(1, outgoing + incoming);
  return [outgoing / headroom, incoming / headroom];
}

// Tap only media already decoded by the browser. Never re-route the element
// through a MediaElementSource (opaque responses would become silent).
function meter(media, context) {
  let stream, source;
  const close = () => {
    source?.disconnect();
    stream?.getTracks().forEach(track => track.stop());
  };
  try {
    stream = media.captureStream();
    source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 2048;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);
    return {
      read() {
        analyser.getFloatTimeDomainData(samples);
        let energy = 0;
        for (const sample of samples) energy += sample * sample;
        return energy > 0 ? Math.sqrt(energy / samples.length) : null;
      },
      close,
    };
  } catch { close(); return null; }
}

export class SmartCrossfade {
  constructor(storage) {
    this.mode = 'off';
    try { this.mode = crossfadeMode(storage?.getItem(CROSSFADE_STORAGE_KEY)); }
    catch { /* Device storage may be disabled. */ }
    this.storage = storage;
  }

  configure(value) {
    const mode = crossfadeMode(value);
    if (this.mode === mode) return;
    this.cancel();
    this.mode = mode;
    try { this.storage?.setItem(CROSSFADE_STORAGE_KEY, mode); }
    catch { /* Apply for this session. */ }
  }

  get active() { return Boolean(this.mix); }

  // One owner per existing queue slot. A gapless handoff can check this
  // before claiming the same media. Only take() transfers it to the player.
  owns(next) { return Boolean(this.mix && this.mix.next === next); }

  update({ current, next, key, remaining, limitMs, ahead, level, gain, normalize }) {
    if (this.mix && (next !== this.mix.next || key !== this.mix.key)) this.cancel();
    if (this.mix) {
      Object.assign(this.mix, { level, normalize });
      this.tick();
      return;
    }
    if (!next?.media || next.media === current || next.attempted || this.mode === 'off' || remaining > 9 || remaining < .8) return;
    const incoming = next.media;
    if (!incoming.paused || incoming.ended || incoming.readyState < 3 || incoming.error || incoming.seeking || incoming.currentTime > .05
      || !(ahead(current) >= remaining - .1)) return;
    if (this.mode === 'auto' && !next.probed && current.captureStream && globalThis.AudioContext) {
      next.probed = true;
      try {
        this.context = new AudioContext();
        this.probe = meter(current, this.context);
        if (!this.probe) this.stopMeter();
      } catch { this.stopMeter(); }
    }
    const tail = this.readEnergy(this.probe);
    const seconds = overlapSeconds(this.mode, current.duration, incoming.duration, ahead(incoming), tail);
    if (!seconds || remaining > seconds || remaining * 1000 > limitMs) return;
    const expiry = next.resolved.expiresAt;
    if (expiry != null && !(expiry > Date.now() + (remaining + 3) * 1000)) return;
    next.attempted = true;
    const mix = this.mix = { current, next, incoming, key, level, gain, normalize, tail, remaining, limitMs,
      start: current.currentTime, last: 0, progress: 0, created: performance.now(), events: new AbortController() };
    const cancel = () => { if (this.mix === mix) this.cancel(); };
    try {
      incoming.muted = true;
      incoming.volume = 0;
      if (incoming.volume !== 0 || !incoming.muted || current.volume === 0) return cancel();
      // Some mobile outputs let JavaScript control only one physical path.
      const original = current.volume;
      current.volume = original * .999;
      const writable = current.volume < original;
      current.volume = original;
      if (!writable || incoming.volume !== 0) return cancel();
      for (const event of ['waiting', 'error', 'ended', 'seeking', 'pause']) {
        incoming.addEventListener(event, cancel, { signal: mix.events.signal });
      }
      clearTimeout(next.timer);
      // A muted start alone does not prove permission to mix. Unmute only
      // after verifying independent zero volume, before reducing track A.
      incoming.muted = false;
      if (incoming.muted || incoming.volume !== 0) return cancel();
      Promise.resolve(incoming.play()).then(() => {
        if (this.mix !== mix) return;
        if (incoming.paused || incoming.error || current.paused || current.ended) return cancel();
        mix.ready = true;
        if (this.context && this.probe) this.head = meter(incoming, this.context);
      }).catch(cancel);
      mix.timer = setInterval(() => {
        if (this.mix !== mix) return;
        try { this.tick(); } catch { cancel(); }
      }, 16);
      mix.timer.unref?.();
    } catch { cancel(); }
  }

  tick(volume, normalization) {
    const mix = this.mix;
    if (!mix) return;
    if (volume != null) {
      mix.level = volume;
      mix.normalize = normalization;
    }
    if (mix.offset) {
      mix.incoming.volume = normalizedVolume(mix.level, mix.next.resolved.loudnessGainDb, mix.normalize);
      return;
    }
    const { current, incoming, next, level, normalize } = mix;
    if (current.seeking || current.muted || current.error || incoming.error || incoming.ended
      || (!current.ended && (current.paused || current.readyState < 3)) || current.currentTime < mix.start - .05) return this.cancel();
    if (!mix.ready || !(incoming.currentTime > 0)) {
      if (performance.now() - mix.created > 600) this.cancel();
      return;
    }
    if (incoming.paused || incoming.readyState < 3 || Math.abs(current.currentTime - mix.start - incoming.currentTime) > .45) {
      return this.cancel();
    }
    const fraction = (current.currentTime - mix.start) / mix.remaining;
    const head = this.readEnergy(this.head);
    // Keep a loud opening lower for longer when the outgoing tail is quiet.
    // Smooth changes so crossing a gate cannot jump either level.
    const bias = head && mix.tail ? Math.max(-.65, Math.min(.65, (mix.tail - head) / (mix.tail + head))) : 0;
    mix.progress = Math.max(mix.progress, Math.min(mix.progress + .045, fraction + bias * fraction * (1 - fraction)));
    const [out, into] = powerGains(mix.progress, normalizedVolume(level, mix.gain, normalize),
      normalizedVolume(level, next.resolved.loudnessGainDb, normalize));
    current.volume = out;
    incoming.volume = into;
    mix.last = incoming.currentTime;
  }

  // Only a native, natural end may offer an offset to the solo clock.
  finish() {
    const mix = this.mix;
    if (!mix) return null;
    if (!mix.current.ended || mix.progress < .85 || !mix.last || mix.incoming.paused || mix.incoming.error) {
      this.cancel();
      return null;
    }
    mix.offset = Math.min(Math.floor(mix.limitMs), Math.round(mix.incoming.currentTime * 1000));
    if (!Number.isSafeInteger(mix.offset) || mix.offset <= 0) {
      this.cancel();
      return null;
    }
    clearInterval(mix.timer);
    this.stopMeter();
    mix.incoming.volume = normalizedVolume(mix.level, mix.next.resolved.loudnessGainDb, mix.normalize);
    // Bound speculative playback even if the end acknowledgement never arrives.
    mix.timer = setTimeout(() => this.cancel(), 1200);
    mix.timer.unref?.();
    return { trackId: mix.next.trackId, positionMs: mix.offset };
  }

  take(next) {
    const mix = this.mix;
    if (!mix?.offset || mix.next !== next || mix.incoming.paused || mix.incoming.error) return null;
    this.cleanup();
    next.media = null;
    return mix.incoming;
  }

  readEnergy(probe) {
    try { return probe?.read(); }
    catch { this.stopMeter(); return null; }
  }

  stopMeter() {
    this.probe?.close();
    this.head?.close();
    this.context?.close().catch(() => {});
    this.context = this.probe = this.head = null;
  }

  cleanup() {
    const mix = this.mix;
    this.mix = null;
    this.stopMeter();
    if (!mix) return;
    clearInterval(mix.timer);
    clearTimeout(mix.timer);
    mix.events.abort();
  }

  cancel() {
    const mix = this.mix;
    this.cleanup();
    if (!mix) return;
    mix.incoming.muted = true;
    mix.incoming.pause();
    try { mix.current.volume = normalizedVolume(mix.level, mix.gain, mix.normalize); }
    catch { /* Native volume controls own this output. */ }
  }
}
