// A low-level WAV changes pitch at known offsets, with no external audio.
// Both pages use the same source. The meter has a zero-gain destination.
import { createWave } from './listening-fixture.mjs';

export function positionEncoding() {
  const rate = 44100;
  const bytes = createWave(54, 220, rate);
  const offset = seconds => 44 + 2 * rate * seconds;
  createWave(54, 440, rate).copy(bytes, offset(28), offset(28), offset(34));
  createWave(54, 660, rate).copy(bytes, offset(34), offset(34));
  return { bytes, mime: 'audio/wav', format: 'WAV', bitrate: rate * 16 };
}

// Passed directly to the browser. No access to Node or test module variables.
export async function attachMeter() {
  const { store, audio } = window.listeningQA();
  const media = audio.audio;
  const context = new AudioContext();
  const analyser = context.createAnalyser();
  analyser.fftSize = 1024;
  analyser.smoothingTimeConstant = 0;
  const tap = context.createMediaElementSource(media);
  const gain = context.createGain();
  gain.gain.value = 0;
  tap.connect(analyser).connect(gain).connect(context.destination);
  await context.resume();
  const data = new Float32Array(analyser.fftSize);
  const bins = new Float32Array(analyser.frequencyBinCount);
  window.lateSeekPCM = () => {
    analyser.getFloatTimeDomainData(data);
    analyser.getFloatFrequencyData(bins);
    let sum = 0, peak = 0;
    for (const n of data) sum += n ** 2;
    for (let n = 1; n < bins.length; n++) if (bins[n] > bins[peak]) peak = n;
    return { rms: +Math.sqrt(sum / data.length).toFixed(6), hz: +(peak * context.sampleRate / data.length).toFixed(1),
      volume: media.volume, userLevel: store.getState().volume, outputMuted: media.muted,
      same: media === audio.audio, graph: context.state, contextTime: +context.currentTime.toFixed(3) };
  };
  await new Promise(resolve => setTimeout(resolve, 1450));
}

export function measureOutput(run, began, samples, stale, peer) {
  const stamp = run.follow || run.release;
  const active = s => s.rms > .0001 && s.graph === 'running' && s.same;
  const hits = (xs, hz) => xs.filter(s => active(s) && Math.abs(s.hz - hz) < 36);
  const out = samples.filter(s => s.at > stamp);
  // Short waits should play 440 Hz first. With a 2.56 s delay, the shared
  // position has already passed the 34 s boundary when data becomes available.
  const old = hits(out, 440);
  const current = hits(out, 660);
  const live = run.mode === 'quick' ? old : current;
  const end = out.slice(-25);
  const during = s => s.at > began + 175 && s.at < run.release;
  const held = samples.filter(during);
  const other = peer.samples.filter(during);
  const afterRelease = samples.filter(s => s.at >= run.release);
  const earlier = hits(afterRelease, 220);
  const before = run.before[run.victim];
  const first = arr => arr.length ? arr[0].at - stamp : null;
  const silent = samples.find(s => s.at > began && s.rms <= .0001);
  run.pcm = {
    firstOutputMs: first(live), firstCurrentMs: first(current),
    atOldPosition: old.length, firstOldMs: first(old),
    lastOldMs: old.length ? old.at(-1).at - stamp : null,
    leading: hits(held, 220).length, priorAfter: earlier.length,
    waiting: held.length, duringActive: held.filter(active).length,
    lastPriorAfterMs: earlier.length ? earlier.at(-1).at - run.release : null,
    audibleLag: stale.filter(active).length,
    loadingLag: stale.filter(s => s.status === 'loading' && s.volume === 0 && s.rms <= .0001).length,
    firstSilenceMs: silent ? silent.at - began : null,
    afterUserStop: run.follow ? samples.filter(s => s.at > run.tap + 350 && s.at < run.follow && active(s)).length : null,
    volumeAfter: end.at(-1)?.volume, volumeBefore: before.volume,
    peerHeld: other.length, peerActive: other.filter(active).length,
    silentAfterReturn: live.length ? out.filter(s => s.at > live[0].at && !active(s)).length : null,
  };
  Object.assign(run.checks, {
    volume: end.every(s => s.volume === before.volume && s.userLevel === before.userLevel && s.outputMuted === before.outputMuted),
    beforePCM: hits(run.before, 220).length === 2,
    currentPCM: hits(end, 660).length >= 22 && current.length >= 80,
    freshPCM: (run.mode === 'quick' ? !!old.length : !old.length) && !earlier.length,
    silentDuringHold: held.length > 0 && !run.pcm.duringActive && !run.pcm.afterUserStop,
    peerDuringHold: other.length > 0 && run.pcm.peerActive >= .9 * other.length,
    // Keep the raw stale clock check separate. A muted decoder can advance
    // while draining its old samples without putting them in the output.
    outputPosition: !run.pcm.audibleLag && stale.length === run.pcm.loadingLag,
  });
}
