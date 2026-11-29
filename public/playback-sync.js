export const NEXT_PRELOAD_WINDOW = 25;
const MAX_CLOCK_DELAY_MS = 350;
const CLOCK_STEP_MS = 130;
const CLOCK_AGREEMENT_MS = 85;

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
    this._trustedAt = -Infinity;
    this._clockCandidate = null;
    this._hasEstimate = false;
    this._clockUncertain = true;
  }

  localNow() { return this._wallAnchor + this.monotonicNow() - this._monotonicAnchor; }
  now() { return this.localNow() + this.offset; }
  begin() { return { localTime: this.localNow(), monotonicTime: this.monotonicNow() }; }
  get trusted() { return !this._clockUncertain && this.monotonicNow() - this._trustedAt <= 45_000; }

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
    if (sample.delay > MAX_CLOCK_DELAY_MS) {
      // An initial estimate still lets a listener join. Once established, keep
      // the previous time base while asymmetry makes new estimates unreliable.
      if (!this._hasEstimate) { this.offset = sample.offset; this._hasEstimate = true; }
      this._clockCandidate = null;
      this._clockUncertain = true;
      return false;
    }
    const bestDelay = Math.min(sample.delay, ...this._samples.map(value => value.delay));
    // A newly delayed response must not replace a recent, more precise clock sample.
    if (sample.delay > bestDelay + Math.max(10, bestDelay * .25)) {
      this._clockCandidate = null;
      return false;
    }
    if (this._hasEstimate && Math.abs(sample.offset - this.offset) > CLOCK_STEP_MS) {
      const previous = this._clockCandidate;
      if (!previous || receivedMono - previous.at > 30_000
        || Math.abs(sample.offset - previous.offset) > CLOCK_AGREEMENT_MS) {
        this._clockCandidate = sample;
        this._clockUncertain = true;
        return false;
      }
      this._samples = [previous];
    }
    this._clockCandidate = null;
    this._samples.push(sample);
    this._samples = this._samples.slice(-12);
    const good = this._samples.filter(value => value.delay <= bestDelay + Math.max(10, bestDelay * .25))
      .map(value => value.offset).sort((a, b) => a - b);
    const middle = Math.floor(good.length / 2);
    this.offset = good.length % 2 ? good[middle] : (good[middle - 1] + good[middle]) / 2;
    this._clockUncertain = false;
    this._hasEstimate = true;
    this._trustedAt = receivedMono;
    return true;
  }
}

export class PlaybackDrift {
  constructor() { this.reset(); }

  reset() {
    this.pending = null;
    this.rate = null;
    this.lastSampleAt = -Infinity;
    this.neutralUntil = -Infinity;
  }

  observe(actual, target, { now, force, playing, trusted, targetBuffered }) {
    const steady = { playbackRate: 1, seek: null };
    if (!Number.isFinite(actual) || !Number.isFinite(target)) return steady;
    const error = target - actual;
    const distance = Math.abs(error);
    const direction = Math.sign(error);
    if (force || !playing) {
      this.reset();
      return distance < .1 ? steady : { ...steady, seek: Math.max(0, target), reason: 'playback-intent' };
    }
    const interrupted = now - this.lastSampleAt > 1250;
    this.lastSampleAt = now;
    if (interrupted) this.pending = null;
    if (!trusted || distance < .1 || this.rate?.direction === -direction
      || (this.rate && (interrupted || now >= this.rate.until))) {
      if (this.rate) this.neutralUntil = now + 3000;
      this.pending = null;
      this.rate = null;
      return steady;
    }
    if (now < this.neutralUntil || (distance < .27 && !this.rate)) {
      this.pending = null;
      return steady;
    }
    // Even a full four-second correction changes position by at most 80 ms.
    const large = distance > .55;
    if (this.pending?.direction !== direction || this.pending.large !== large) {
      this.pending = { direction, large, since: now };
    }
    if (now - this.pending.since < 850) return { ...steady, playbackRate: this.rate?.value ?? 1 };
    if (large && targetBuffered) {
      this.reset();
      this.neutralUntil = now + 3000;
      return { ...steady, seek: Math.max(0, target), reason: 'buffered-convergence' };
    }
    if (large) {
      this.rate = null;
      return steady;
    }
    this.rate ??= { direction, value: direction > 0 ? 1.02 : .98, until: now + 4000 };
    return { ...steady, playbackRate: this.rate.value, reason: 'sustained-drift' };
  }
}
