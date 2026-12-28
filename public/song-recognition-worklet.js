// The audio rendering thread enforces the sample limit even if the UI is busy.
class SongClip extends AudioWorkletProcessor {
  constructor() {
    super();
    this.frames = new Float32Array(8 * sampleRate);
    this.offset = 0;
  }

  process(inputs) {
    const mono = inputs[0][0];
    if (!mono) return true;
    const count = Math.min(mono.length, this.frames.length - this.offset);
    this.frames.set(mono.subarray(0, count), this.offset);
    this.offset += count;
    const first = 4 * sampleRate;
    if (this.offset >= first && this.offset - count < first) {
      const preview = this.frames.slice(0, first);
      this.port.postMessage(preview, [preview.buffer]);
    }
    if (this.offset < this.frames.length) return true;
    this.port.postMessage(this.frames, [this.frames.buffer]);
    return false;
  }
}

registerProcessor('song-clip', SongClip);
