const DEFAULT_COLORS = ['#665044', '#384547', '#2d2c35'];
const paletteCache = new Map();
const fallback = () => ({ colors: [...DEFAULT_COLORS], sampled: false });
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function rgbToHsl(red, green, blue) {
  const r = red / 255, g = green / 255, b = blue / 255;
  const max = Math.max(r, g, b), min = Math.min(r, g, b);
  const delta = max - min;
  const lightness = (max + min) / 2;
  if (!delta) return { hue: 0, saturation: 0, lightness };
  let hue = max === r ? (g - b) / delta + (g < b ? 6 : 0)
    : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  hue *= 60;
  return { hue, saturation: delta / (1 - Math.abs(2 * lightness - 1)), lightness };
}

function distance(first, second) {
  return Math.hypot(first.red - second.red, first.green - second.green, first.blue - second.blue) / 441.673;
}

/** Quantize RGBA artwork pixels without retaining either the image or its canvas. */
export function paletteFromPixels(pixels) {
  if (!pixels || !Number.isInteger(pixels.length) || pixels.length < 4 || pixels.length % 4) return fallback();
  const buckets = new Map();
  for (let index = 0; index < pixels.length; index += 4) {
    const red = Number(pixels[index]), green = Number(pixels[index + 1]);
    const blue = Number(pixels[index + 2]), alpha = Number(pixels[index + 3]) / 255;
    if (![red, green, blue, alpha].every(Number.isFinite) || alpha < .15 || red < 0 || red > 255 || green < 0 || green > 255 || blue < 0 || blue > 255 || alpha > 1) continue;
    const { saturation, lightness } = rgbToHsl(red, green, blue);
    // Printed borders and black letterboxing should not drown out artwork colors.
    // Keep a small weight so monochrome covers still produce a neutral palette.
    const toneWeight = lightness < .08 ? .035 : lightness > .94 ? .025 : .45 + .55 * (1 - Math.abs(lightness - .5) * 2);
    const weight = alpha * toneWeight * (.2 + saturation * 1.8);
    const key = (red >> 4) * 256 + (green >> 4) * 16 + (blue >> 4);
    const bucket = buckets.get(key) || { weight: 0, red: 0, green: 0, blue: 0 };
    bucket.weight += weight;
    bucket.red += red * weight;
    bucket.green += green * weight;
    bucket.blue += blue * weight;
    buckets.set(key, bucket);
  }
  if (!buckets.size) return fallback();
  const candidates = [...buckets.values()].map(bucket => ({
    weight: bucket.weight,
    red: bucket.red / bucket.weight,
    green: bucket.green / bucket.weight,
    blue: bucket.blue / bucket.weight,
  })).sort((a, b) => b.weight - a.weight).slice(0, 48);
  const selected = [candidates.shift()];
  while (selected.length < 3 && candidates.length) {
    // Favor a different color family while retaining the cover's dominant tones.
    let bestIndex = 0, bestScore = -1;
    candidates.forEach((candidate, index) => {
      const separation = Math.min(...selected.map(color => distance(candidate, color)));
      const score = Math.pow(candidate.weight, .75) * (.06 + separation * separation);
      if (score > bestScore) { bestScore = score; bestIndex = index; }
    });
    selected.push(candidates.splice(bestIndex, 1)[0]);
  }
  while (selected.length < 3) selected.push(selected[0]);
  const colors = selected.map((color, index) => {
    const { hue, saturation, lightness } = rgbToHsl(color.red, color.green, color.blue);
    // Dark, softened pigments leave room for the view's dark overlay and white type.
    const softenedSaturation = clamp(saturation * .72, 0, .62);
    const softenedLightness = clamp(.23 + lightness * .2 - index * .035, .19, .37);
    return `hsl(${Math.round(hue)} ${Math.round(softenedSaturation * 100)}% ${Math.round(softenedLightness * 100)}%)`;
  });
  return { colors, sampled: true };
}

function abortError() {
  if (typeof DOMException === 'function') return new DOMException('Artwork sampling was aborted.', 'AbortError');
  const error = new Error('Artwork sampling was aborted.');
  error.name = 'AbortError';
  return error;
}

/**
 * Extract three dark gradient colors from a small CORS-safe artwork sample.
 * Unavailable/cross-origin artwork returns a warm fallback; cancellation rejects
 * with AbortError. Displaying the original blurred image can still work when its
 * server does not grant canvas access.
 */
export async function extractArtworkPalette(src, { signal } = {}) {
  if (signal?.aborted) throw abortError();
  if (typeof src !== 'string' || !src.trim() || typeof Image !== 'function' || typeof document === 'undefined') return fallback();
  const cached = paletteCache.get(src);
  if (cached) return { colors: [...cached], sampled: true };
  return new Promise((resolve, reject) => {
    const image = new Image();
    let settled = false;
    let timer;
    const finish = (result, error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      image.onload = null;
      image.onerror = null;
      image.removeAttribute('src');
      if (error) reject(error);
      else resolve(result);
    };
    const onAbort = () => finish(null, abortError());
    image.crossOrigin = 'anonymous';
    image.referrerPolicy = 'no-referrer';
    image.decoding = 'async';
    image.onerror = () => finish(fallback());
    image.onload = () => {
      try {
        if (!image.naturalWidth || !image.naturalHeight) return finish(fallback());
        const scale = 48 / Math.max(image.naturalWidth, image.naturalHeight);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext('2d', { willReadFrequently: true });
        if (!context) return finish(fallback());
        context.drawImage(image, 0, 0, canvas.width, canvas.height);
        const palette = paletteFromPixels(context.getImageData(0, 0, canvas.width, canvas.height).data);
        if (palette.sampled) {
          paletteCache.set(src, [...palette.colors]);
          if (paletteCache.size > 32) paletteCache.delete(paletteCache.keys().next().value);
        }
        finish(palette);
      } catch { finish(fallback()); }
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) return onAbort();
    timer = setTimeout(() => finish(fallback()), 7000);
    try { image.src = src; }
    catch { finish(fallback()); }
  });
}
