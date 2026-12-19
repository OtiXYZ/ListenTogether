export const NEXT_PRELOAD_WINDOW = 25;
// Shorter than the maximum observation gap. Bound how late a buffered
// range can validate an already completed seek.
export const MAX_SEEK_RANGE_WAIT_MS = 850;
const MAX_CLOCK_DELAY_MS = 350;
const CLOCK_STEP_MS = 130;
const CLOCK_AGREEMENT_MS = 85;
const MAX_OBSERVATION_GAP_MS = 1250;
const MAX_VERIFIED_GAP_MS = 5000;
const SETTLE_AFTER_SEEK_MS = 3000;
const MIN_VERIFIED_PLAYBACK_MS = 750;
const MAX_STEP_SECONDS = .18;
const RATE_THRESHOLD_SECONDS = .27;
const ALIGNMENT_JITTER_SECONDS = .02;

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
  get sampleExpired() { return !this._clockUncertain && !this.trusted; }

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

// A native dialog or a long main-thread task can block JS while the decoder
// keeps playing. A buffered range alone is not evidence of playback.
function sameDecoder(previous, current) {
  return previous && current && previous.media === current.media && previous.generation === current.generation;
}

function playedThrough(previous, current, elapsed) {
  if (!sameDecoder(previous, current) || elapsed < 0 || elapsed > MAX_VERIFIED_GAP_MS
    || Math.abs(current.position - previous.position - elapsed / 1000) > ALIGNMENT_JITTER_SECONDS) return false;
  try {
    const ranges = current.media.played;
    for (let i = 0; i < ranges?.length; i++) {
      if (ranges.start(i) <= previous.position && ranges.end(i) >= current.position - ALIGNMENT_JITTER_SECONDS) return true;
    }
  } catch { /* An invalidated range cannot confirm continuous playback. */ }
  return false;
}

export class PlaybackDrift {
  constructor() { this.reset(); }

  reset() {
    this.pending = null;
    this.rate = null;
    this.lastSampleAt = -Infinity;
    this.neutralUntil = -Infinity;
    this.alignment = null;
    this._lastDecoder = null;
    this._settlingDecoder = null;
    this._expiredDecoder = null;
  }

  aligned(now, target, restart = false) {
    this.reset();
    this.alignment = { now, target, restart };
    this.lastSampleAt = now;
  }

  background() {
    // Discard pending corrections. Only a measured, running decoder can
    // keep its offset, and it must prove continuous playback on return.
    if (!this.alignment || !this._lastDecoder) this.reset();
    else this.alignment.verifyReturn = true;
  }

  // On some decoders each seek or rate change itself stops the clock briefly,
  // even for a fully buffered target. Repeating it for the resulting *fixed*
  // offset can produce an audible skip every four seconds. Only learn that
  // offset directly after our own alignment, with a moving room clock.
  _followsAlignment(actual, target, now) {
    const start = this.alignment;
    const elapsed = (now - start.now) / 1000;
    const lag = target - actual;
    if (Math.abs(target - start.target - elapsed) > MAX_STEP_SECONDS || lag < -.1 || lag > 2) return false;
    if (now - start.now < SETTLE_AFTER_SEEK_MS) return true;
    if (start.lag == null) {
      if (actual - start.target < MIN_VERIFIED_PLAYBACK_MS / 1000) return false;
      start.lag = lag;
    }
    // A decoder with a stable 270 ms offset may read just below the rate
    // threshold on the first sample. Retain only a small jitter allowance
    // in that case, measured from the original sample so real drift wins.
    const tolerance = start.lag < RATE_THRESHOLD_SECONDS ? ALIGNMENT_JITTER_SECONDS : MAX_STEP_SECONDS;
    return lag >= .1 && lag <= start.lag + tolerance;
  }

  // A short control outage can leave the same buffered decoder playing.
  // Continue measuring only the alignment already in progress. A pending
  // correction must not survive a loss of control, or start during it.
  hold(actual, target, options) {
    if (!this._trackAlignment(actual, target, options)) this.reset();
  }

  _trackAlignment(actual, target, { now, trusted, targetBuffered, clockSampleExpired, paused, hidden, decoder }) {
    // A heartbeat may renew clock trust long after a buffered restart. A
    // change of target, a sample gap or growing lag ends this observation.
    const start = this.alignment;
    if (!start || !targetBuffered) return false;
    const gap = now - this.lastSampleAt;
    const output = !paused && (!hidden || start.verifyReturn) ? decoder : null;
    if (start.verifyReturn && (!trusted || !sameDecoder(this._lastDecoder, output))) return false;
    const returning = start.verifyReturn && !hidden;
    if (gap > MAX_OBSERVATION_GAP_MS || returning) {
      // Do not learn an offset across a gap. Verify elapsed playback and
      // recheck both clocks against the original, trusted alignment.
      if (!trusted || start.lag == null || !playedThrough(this._lastDecoder, output, gap)) return false;
      if (returning) start.verifyReturn = false;
      start.checkRefresh = true;
    }
    // When a new track starts at zero, a transiently uncertain server clock
    // can become usable just after metadata. Only bridge that first settle
    // window. The offset must not be learned until trust is actually back.
    if (start.awaitingClock) {
      if (now - start.now >= SETTLE_AFTER_SEEK_MS) return false;
      if (trusted) start.awaitingClock = false;
    }
    // A seek may finish just before the last precise clock sample expires.
    // Save an earlier trusted observation, without shortening the normal
    // settling window. Only actual playback can validate this observation.
    if (trusted && !start.restart && start.lag == null && now - start.now < SETTLE_AFTER_SEEK_MS) {
      const anchor = this._settlingDecoder;
      if (!output || actual - start.target < MIN_VERIFIED_PLAYBACK_MS / 1000) this._settlingDecoder = null;
      else if (!sameDecoder(anchor, output) || Math.abs(target - actual - anchor.lag) > ALIGNMENT_JITTER_SECONDS) {
        this._settlingDecoder = { ...output, now, lag: target - actual };
      }
    }
    // Several slower heartbeats can age out the precise clock sample while
    // both timelines are still advancing normally. Do not learn any new lag
    // or apply a correction during expiry. Compare every observation, even
    // the first trusted one, to the original measured offset and room time.
    if (!trusted && !start.restart && !start.awaitingClock) {
      if (!clockSampleExpired) return false;
      if (start.lag == null) {
        const anchor = this._settlingDecoder;
        if (!anchor || this.lastSampleAt - anchor.now < MIN_VERIFIED_PLAYBACK_MS
          || !playedThrough(anchor, output, now - anchor.now)) return false;
        start.lag = anchor.lag;
      }
      start.checkRefresh = true;
    }
    if (start.checkRefresh) {
      if (this._settlingDecoder && !sameDecoder(this._settlingDecoder, output)) return false;
      const lagChange = target - actual - start.lag;
      const clockChange = target - start.target - (now - start.now) / 1000;
      const shift = Math.max(Math.abs(lagChange), Math.abs(clockChange));
      // Old and renewed time estimates can straddle the jitter bound.
      // Require a continuous native clock and account for both estimates
      // only on that first refresh. Never accumulate a new baseline.
      if (shift > ALIGNMENT_JITTER_SECONDS && (!trusted || Math.abs(clockChange) <= ALIGNMENT_JITTER_SECONDS
        || shift > 2 * ALIGNMENT_JITTER_SECONDS
        || Math.abs(lagChange - clockChange) > ALIGNMENT_JITTER_SECONDS
        || !playedThrough(this._expiredDecoder, output, gap))) return false;
      if (trusted) start.checkRefresh = false;
    }
    if (!this._followsAlignment(actual, target, now)) return false;
    if (trusted && start.lag != null) this._settlingDecoder = null;
    this._lastDecoder = trusted && start.lag != null ? output : null;
    this._expiredDecoder = !trusted && start.checkRefresh ? output : null;
    this.lastSampleAt = now;
    return true;
  }

  observe(actual, target, options) {
    const { now, force, playing, paused = false, trusted, targetBuffered, hidden = false, completedSeek } = options;
    const steady = { playbackRate: 1, seek: null };
    if (!Number.isFinite(actual) || !Number.isFinite(target)) return steady;
    const error = target - actual;
    // A delayed seek can finish several seconds behind the same timeline.
    // Catch up before playing a stale fragment, only on the first completion
    // of an explicit alignment. Automatic corrections never arm another one.
    if (completedSeek) {
      const elapsed = (now - completedSeek.now) / 1000;
      // A delayed native seeked event and an updated buffered range
      // can arrive separately. Keep the original landing as the reference.
      // If seeked arrived early and the clock stayed at the original
      // target, the usual direct check still applies when data arrives.
      const reported = (completedSeek.suppressUntil === 'drain' || completedSeek.awaitingRange) && completedSeek.landedAt != null
        && now - completedSeek.landedAt <= MAX_SEEK_RANGE_WAIT_MS;
      const landed = reported ? completedSeek.landed : actual;
      const age = reported ? (now - completedSeek.landedAt) / 1000 : 0;
      // A new room song may finish its first seek before the tab returns.
      // Only verify that landing. Never trigger a catch-up while hidden.
      if (force || !playing || paused || !trusted || (hidden && !completedSeek.metadataStart) || !targetBuffered
        || Math.abs(landed - completedSeek.target) > MAX_STEP_SECONDS
        || age < 0 || actual < landed - MAX_STEP_SECONDS || actual - landed > age + MAX_STEP_SECONDS
        || Math.abs(target - completedSeek.target - elapsed) > MAX_STEP_SECONDS) return steady;
      if (elapsed - age <= .55 && !this.alignment) {
        // The initial request lacked buffered data, but arrived in time to
        // observe this alignment with the usual decoder-start safeguards.
        this.aligned(completedSeek.now, completedSeek.target);
      } else if (!hidden && error > 2) {
        this.aligned(now, target);
        this.neutralUntil = now + SETTLE_AFTER_SEEK_MS;
        return { ...steady, seek: target, reason: 'delayed-seek' };
      }
      return steady;
    }
    const distance = Math.abs(error);
    const direction = Math.sign(error);
    if (force || !playing) {
      const restart = paused && targetBuffered && distance >= .1;
      if (playing && (restart || (trusted && (targetBuffered || target <= .35)))) this.aligned(now, target, restart);
      else if (playing && !trusted && actual >= 0 && actual < .1 && target >= 0 && target <= .35) {
        this.aligned(now, target);
        this.alignment.awaitingClock = true;
      } else this.reset();
      return distance < .1 ? steady : { ...steady, seek: Math.max(0, target), reason: 'playback-intent' };
    }
    if (this._trackAlignment(actual, target, options)) return steady;
    this.alignment = null;
    this._lastDecoder = null;
    this._settlingDecoder = null;
    this._expiredDecoder = null;
    const interrupted = now - this.lastSampleAt > MAX_OBSERVATION_GAP_MS;
    this.lastSampleAt = now;
    if (interrupted) this.pending = null;
    if (hidden || !trusted || distance < .1 || this.rate?.direction === -direction
      || (this.rate && (interrupted || now >= this.rate.until))) {
      if (this.rate) this.neutralUntil = now + 3000;
      this.pending = null;
      this.rate = null;
      return steady;
    }
    if (now < this.neutralUntil || (distance < RATE_THRESHOLD_SECONDS && !this.rate)) {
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
      this.aligned(now, target);
      this.neutralUntil = now + SETTLE_AFTER_SEEK_MS;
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
