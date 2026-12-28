import { equalizerTap } from './player-eq.js';
/** Sample an optional, silent tap of local playback. The audio element keeps its original output. */
export class LyricBeat {
  constructor() {
    this.shared = undefined;
    this.audio = null;
    this.source = '';
    this.level = 0;
    this.samples = new Map();
    this.spectrum = new Uint8Array(32);
  }

  attach(audio) {
    const source = audio?.currentSrc || '';
    const shared = equalizerTap(audio);
    if (audio === this.audio && source === this.source && this.shared === shared) return;
    this.stop();
    this.audio = audio;
    this.source = source;
    if (shared) {
      this.shared = shared;
      this.context = shared.context;
      this.useAnalyser(shared.analyser);
      return;
    }
    const capture = audio?.captureStream || audio?.mozCaptureStream;
    const Context = globalThis.AudioContext || globalThis.webkitAudioContext;
    if (!source || !Context) return;
    if (!capture) {
      this.loadSample(source);
      return;
    }

    try {
      const stream = capture.call(audio);
      this.stream = stream;
      if (!stream.getAudioTracks().length) {
        stream.addEventListener('addtrack', () => {
          if (this.stream === stream && stream.getAudioTracks().length) this.connect(stream, Context);
        }, { once: true });
        return;
      }
      this.connect(stream, Context);
    } catch { /* Some providers and browsers do not expose the decoded audio. */ }
  }

  connect(stream, Context) {
    try {
      this.context = new Context();
      const tap = this.context.createMediaStreamSource(stream);
      const analyser = this.context.createAnalyser();
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = .32;
      tap.connect(analyser);
      this.useAnalyser(analyser);
      this.context.resume().catch(() => {});
    } catch { /* Keep the ambient background when audio analysis is unavailable. */ }
  }

  useAnalyser(analyser) {
    this.analyser = analyser;
    this.bins = new Uint8Array(analyser.frequencyBinCount);
    this.firstBin = Math.max(1, Math.round(38 * analyser.fftSize / this.context.sampleRate));
    this.lastBin = Math.max(this.firstBin + 2, Math.ceil(155 * analyser.fftSize / this.context.sampleRate));
  }

  resume() {
    if (this.context?.state === 'suspended') this.context.resume().catch(() => {});
  }

  loadSample(source) {
    const duration = this.audio?.duration;
    if (this.allowDownload === false || !source || this.request || this.samples.has(source) || !Number.isFinite(duration) || duration > 720
      || navigator.connection?.saveData || !globalThis.OfflineAudioContext) return;
    let url;
    try { url = new URL(source); }
    catch { return; }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
    const controller = new AbortController();
    this.request = controller;
    const limit = 5 * 1024 * 1024;
    const timeout = setTimeout(() => controller.abort(), 6500);
    // Some browsers lack captureStream. A small CORS-readable copy is decoded without connecting it to playback.
    fetch(url, { signal: controller.signal, credentials: 'omit', priority: 'low', referrerPolicy: 'no-referrer' })
      .then(async response => {
        const size = Number(response.headers.get('Content-Length'));
        const type = response.headers.get('Content-Type') || '';
        if (!response.ok || !size || size > limit || !/^(audio\/|application\/octet-stream)/i.test(type)) {
          await response.body?.cancel();
          return null;
        }
        const bytes = await response.arrayBuffer();
        if (controller.signal.aborted || bytes.byteLength > limit) return null;
        const context = new OfflineAudioContext(1, 1, 8000);
        const pcm = await context.decodeAudioData(bytes);
        return lowFrequencyEnvelope(pcm);
      }).catch(() => null).then(envelope => {
        if (controller.signal.aborted && this.request !== controller) return;
        if (this.samples.size >= 6) this.samples.delete(this.samples.keys().next().value);
        this.samples.set(source, envelope);
      }).finally(() => {
        clearTimeout(timeout);
        if (this.request === controller) this.request = null;
      });
  }

  sample(audio, stamp, allowDownload = true) {
    if (this.allowDownload !== allowDownload) {
      if (!allowDownload) this.stop();
      this.allowDownload = allowDownload;
    }
    this.attach(audio);
    const envelope = this.samples.get(this.source);
    if (envelope?.length) {
      const index = Math.max(0, audio.currentTime * 40);
      const lower = Math.floor(index);
      const fraction = index - lower;
      return (envelope[lower] || 0) * (1 - fraction) + (envelope[lower + 1] || 0) * fraction;
    }
    if (!this.analyser || this.context.state !== 'running') {
      this.loadSample(this.source);
      return 0;
    }
    this.analyser.getByteFrequencyData(this.bins);
    let low = 0;
    for (let i = this.firstBin; i <= this.lastBin; i++) low += this.bins[i];
    low /= (this.lastBin - this.firstBin + 1) * 255;
    if (low > 0) this.lastSignal = stamp;
    this.lastSignal ??= stamp;
    if (stamp - this.lastSignal > 1400) this.loadSample(this.source);
    const dt = this.stamp === undefined ? 0 : Math.min(.12, Math.max(0, (stamp - this.stamp) / 1000));
    this.stamp = stamp;
    this.average ??= low;
    this.average += (low - this.average) * (1 - Math.exp(-dt * 2.8));
    const onset = Math.min(1, Math.max(0, (low - this.average - .034) * 4.4));
    this.level += (onset - this.level) * (1 - Math.exp(-dt * (onset > this.level ? 22 : 5)));
    return this.level;
  }

  bands() {
    if (!this.analyser || this.context?.state !== 'running' || !this.bins?.length) return undefined;
    // Read the same silent tap at the clock's send rate. Log spacing keeps bass and vocals
    // visible instead of filling the spectrum with mostly inaudible upper frequencies.
    const hzPerBin = this.context.sampleRate / this.analyser.fftSize;
    const average = (lower, upper) => {
      const first = Math.max(1, Math.floor(lower / hzPerBin));
      const last = Math.min(this.bins.length, Math.max(first + 1, Math.ceil(upper / hzPerBin)));
      let total = 0;
      for (let index = first; index < last; index++) total += this.bins[index];
      return last > first ? Math.round(total / (last - first)) : 0;
    };
    const upper = Math.min(14000, this.context.sampleRate / 2);
    const bandEdge = i => 45 * (upper / 45) ** (i / this.spectrum.length);
    for (let index = 0; index < this.spectrum.length; index++) {
      this.spectrum[index] = average(bandEdge(index), bandEdge(index + 1));
    }
    return { bass: average(38, 155), lowMid: average(155, 380), mid: average(380, 1800),
      vocal: average(280, 3400), treble: average(3400, upper), spectrum: this.spectrum };
  }

  stop() {
    this.request?.abort();
    this.request = null;
    this.stream?.getTracks().forEach(track => track.stop());
    if (!this.shared) this.context?.close().catch(() => {});
    this.shared = undefined;
    this.audio = null;
    this.source = '';
    this.stream = this.context = this.analyser = this.bins = null;
    this.stamp = this.average = this.lastSignal = undefined;
    this.level = 0;
  }
}

function lowFrequencyEnvelope(buffer) {
  const data = buffer.getChannelData(0);
  const window = Math.floor(buffer.sampleRate / 40);
  const length = Math.ceil(data.length / window);
  const envelope = new Float32Array(length);
  let low = 0;
  let bass = 0;
  let average = 0;
  let pulse = 0;
  for (let frame = 0; frame < length; frame++) {
    let energy = 0;
    for (let i = frame * window, end = Math.min(data.length, i + window); i < end; i++) {
      low += (data[i] - low) * .11;
      bass += (low - bass) * .027;
      energy += (low - bass) ** 2;
    }
    energy = Math.sqrt(energy / window);
    average += (energy - average) * .07;
    const onset = Math.min(1, Math.max(0, (energy - average * 1.1) / Math.max(.037, average * .82)));
    pulse += (onset - pulse) * (onset > pulse ? .56 : .14);
    envelope[frame] = pulse;
  }
  return envelope;
}
