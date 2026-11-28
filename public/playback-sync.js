export const NEXT_PRELOAD_WINDOW = 25;

/** NTP-style samples on a monotonic local timeline, immune to wall-clock changes. */
export class ServerClock {
  constructor({ wallNow = Date.now, monotonicNow = () => performance.now(), sampleAge = 120_000 } = {}) {
    this.wallNow = wallNow;
    this.monotonicNow = monotonicNow;
    this.sampleAge = sampleAge;
    this.reset();
  }

  reset() {
    this._wallAnchor = this.wallNow();
    this._monotonicAnchor = this.monotonicNow();
    this.offset = 0;
    this._samples = [];
    this._lastSequence = -1;
  }

  localNow() { return this._wallAnchor + this.monotonicNow() - this._monotonicAnchor; }
  now() { return this.localNow() + this.offset; }
  begin() { return { localTime: this.localNow(), monotonicTime: this.monotonicNow() }; }

  observe(sent, data, sequence) {
    if (!sent || !Number.isFinite(data?.serverTime) || sequence < this._lastSequence) return false;
    const receivedMono = this.monotonicNow();
    const receivedLocal = this._wallAnchor + receivedMono - this._monotonicAnchor;
    const serverSent = data.serverTime;
    // Older servers provide only one timestamp. Four timestamps remove server processing time.
    const serverReceived = Number.isFinite(data.serverReceivedAt) ? data.serverReceivedAt : serverSent;
    const serverDuration = serverSent - serverReceived;
    const delay = receivedMono - sent.monotonicTime - serverDuration;
    if (serverDuration < 0 || delay < -5 || !Number.isFinite(delay)) return false;
    this._lastSequence = sequence;
    this._samples = this._samples.filter(sample => receivedMono - sample.at <= this.sampleAge);
    const sample = {
      at: receivedMono,
      delay: Math.max(0, delay),
      offset: ((serverReceived - sent.localTime) + (serverSent - receivedLocal)) / 2,
    };
    const bestDelay = Math.min(sample.delay, ...this._samples.map(value => value.delay));
    // A newly delayed response must not replace a recent, more precise clock sample.
    if (sample.delay > bestDelay + Math.max(10, bestDelay * .25)) return false;
    this._samples.push(sample);
    this._samples = this._samples.slice(-12);
    const good = this._samples.filter(value => value.delay <= bestDelay + Math.max(10, bestDelay * .25))
      .map(value => value.offset).sort((a, b) => a - b);
    const middle = Math.floor(good.length / 2);
    this.offset = good.length % 2 ? good[middle] : (good[middle - 1] + good[middle]) / 2;
    return true;
  }
}

/** Small errors converge gently; larger errors and explicit seeks use the shared timeline. */
export function driftCorrection(actual, target, { force = false, playing = true, playbackRate = 1 } = {}) {
  if (!Number.isFinite(actual) || !Number.isFinite(target)) return { playbackRate: 1, seek: null };
  const error = target - actual;
  const distance = Math.abs(error);
  if (distance < .1) return { playbackRate: 1, seek: null };
  if (force || !playing || distance > .75) return { playbackRate: 1, seek: Math.max(0, target) };
  // Start at 200 ms and finish within 100 ms, with one steady rate per correction.
  const correcting = Math.sign(playbackRate - 1) === Math.sign(error);
  if (distance < .2 && !correcting) return { playbackRate: 1, seek: null };
  return { playbackRate: error > 0 ? 1.02 : .98, seek: null };
}
