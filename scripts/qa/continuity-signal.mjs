// Optional probe for the same-origin synthetic test tones only. This reads
// the media element before the system mixer. It never opens a microphone,
// captures the desktop or transmits samples. The worklet outputs zeroes.
function registerToneProcessor() {
  class ToneProcessor extends AudioWorkletProcessor {
    constructor() {
      super();
      this.size = Math.round(sampleRate / 10);
      this.sum = this.n = this.rises = 0;
      this.armed = false;
    }
    process(inputs, outputs) {
      const channel = inputs[0][0];
      const count = outputs[0][0].length;
      for (let i = 0; i < count; i++) {
        const x = channel?.[i] ?? 0;
        this.sum += x * x;
        // All four test tones are sinusoids. Hysteresis ignores codec noise
        // near zero. A 100 ms window resolves their frequencies to 10 Hz.
        if (x < -.0001) this.armed = true;
        else if (x > .0001 && this.armed) { this.rises++; this.armed = false; }
        if (++this.n === this.size) {
          this.port.postMessage({ end: currentFrame + i + 1,
            rms: Math.round(1e7 * Math.sqrt(this.sum / this.size)) / 1e7,
            hz: Math.round(this.rises * sampleRate / this.size) });
          this.sum = this.n = this.rises = 0;
        }
      }
      return true;
    }
  }
  registerProcessor('qa-tone', ToneProcessor);
}

export async function attachToneMeter(page) {
  return page.evaluate(async code => {
    const probe = new AudioContext();
    const blob = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
    try { await probe.audioWorklet.addModule(blob); }
    finally { URL.revokeObjectURL(blob); }
    const { audio, store } = window.listeningQA();
    const media = audio.audio;
    const source = probe.createMediaElementSource(media);
    const meter = new AudioWorkletNode(probe, 'qa-tone');
    const rows = [];
    const state = window.qaTone = { probe, meter, source, rows, error: false };
    meter.onprocessorerror = () => { state.error = true; };
    meter.port.onmessage = ({ data }) => {
      if (media !== audio.audio) state.error = true;
      const s = store.getPlaybackState();
      rows.push({ ...data, track: s.currentId, time: Math.round(media.currentTime * 1000),
        paused: media.paused, aligning: !!(s.startInMs || s.transition), ready: media.readyState,
        delay: Math.round(1000 * (probe.currentTime - data.end / probe.sampleRate)) });
    };
    source.connect(meter).connect(probe.destination);
    await probe.resume();
    return probe.sampleRate;
  }, '(' + registerToneProcessor.toString() + ')()');
}

export function newSignal(rate) {
  return { rate, windows: 0, interior: 0, quiet: 0, mismatch: 0, covered: {}, maxLag: 0,
    missed: 0, failed: 0, unclassified: 0, quietRuns: [], firstFailure: null, lastFrame: null };
}

// Keep transition windows in the trace and silence runs. Only compare a
// block's frequency to a title when safely inside that title. Message
// delivery lag can otherwise attribute the previous tone to a new song.
export function observeSignal(stats, sample, duration, tones) {
  if (sample.error || sample.state !== 'running') stats.failed++;
  for (const row of sample.rows) {
    if (stats.lastFrame !== null && row.end - stats.lastFrame !== Math.round(stats.rate / 10)) stats.missed++;
    stats.lastFrame = row.end;
    stats.windows++;
    stats.maxLag = Math.max(stats.maxLag, row.delay);
    const quiet = row.rms <= .0001;
    const name = row.track;
    if (quiet) {
      const last = stats.quietRuns.at(-1);
      if (last && last.start + last.count === stats.windows) last.count++;
      else stats.quietRuns.push({ start: stats.windows, count: 1, track: name, time: row.time });
    }
    if (row.delay > 300 || !tones.has(name)) { stats.unclassified++; continue; }
    if (row.time < 850 || row.time > duration * 1000 - 350 || row.aligning) continue;
    stats.interior++;
    if (quiet) stats.quiet++;
    else if (Math.abs(row.hz - tones.get(name)) > 18) stats.mismatch++;
    else {
      stats.covered[name] = (stats.covered[name] || 0) + 1;
      continue;
    }
    stats.firstFailure ??= row;
  }
}

export function signalPassed(stats, elapsedSeconds, tracks) {
  const gaps = stats.quietRuns.some(run => run.count * .1 > 2);
  // Reject a suspended processor even if no bad samples were delivered.
  return !stats.failed && !stats.missed && !stats.quiet && !stats.mismatch && !gaps
    && Math.abs(stats.windows / 10 - elapsedSeconds) <= 2
    && stats.unclassified <= stats.windows / 200
    && stats.interior >= elapsedSeconds * 5 && tracks.every(id => stats.covered[id]);
}
