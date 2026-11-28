export const LOUDNESS_STORAGE_KEY = 'tongpin.loudness.v1';

export function loudnessGain(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= -30 && value <= 18 ? value : null;
}

export function normalizedVolume(volume, gain, enabled) {
  const decibels = enabled ? Math.max(-18, Math.min(6, loudnessGain(gain) ?? 0)) : 0;
  return Math.max(0, Math.min(1, volume * 10 ** (decibels / 20)));
}

/** A gated RMS estimate for locally decoded files. Quiet gaps do not raise the gain. */
export function estimateFileGain(buffer) {
  const stride = Math.max(1, Math.floor(buffer.sampleRate / 2400));
  const window = Math.max(1, Math.round(buffer.sampleRate * .4));
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) => buffer.getChannelData(index));
  const energy = [];
  for (let start = 0; start < buffer.length; start += window) {
    let total = 0;
    let count = 0;
    const end = Math.min(buffer.length, start + window);
    for (const samples of channels) for (let index = start; index < end; index += stride) {
      total += samples[index] ** 2;
      count++;
    }
    if (count && total / count > 10 ** -5.5) energy.push(total / count);
  }
  if (!energy.length) return null;
  const average = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  const audible = energy.filter(value => value >= average(energy) * 10 ** -1.2);
  return Math.max(-18, Math.min(6, -18 - 10 * Math.log10(average(audible))));
}
