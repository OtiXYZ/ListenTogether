import { extractArtworkPalette } from './artwork-palette.js';

const sampleSize = 48;
const coverSamples = new Map();
const imageSamples = new WeakMap();
const inkRegions = [
  ['icon', '.listening-platform-icon svg'],
  ['date', 'time'],
  ['copy', '.listening-platform-copy'],
];

const linearChannel = Array.from({ length: 256 }, (_, value) => {
  const srgb = value / 255;
  return srgb <= .04045 ? srgb / 12.92 : ((srgb + .055) / 1.055) ** 2.4;
});

function sampleArtwork(image) {
  if (!image.naturalWidth || !image.naturalHeight) return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = sampleSize;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(image, 0, 0, sampleSize, sampleSize);
    const pixels = context.getImageData(0, 0, sampleSize, sampleSize).data;
    return { width: image.naturalWidth, height: image.naturalHeight, pixels };
  } catch { return null; }
}

async function sampleProxy(path) {
  const image = new Image();
  image.src = path;
  try {
    await image.decode();
    return sampleArtwork(image);
  } catch { return null; }
}

function regionInk(sample, artwork, region) {
  const scale = Math.max(artwork.width / sample.width, artwork.height / sample.height);
  const width = sample.width * scale;
  const height = sample.height * scale;
  const left = artwork.left + (artwork.width - width) * .5;
  const top = artwork.top + (artwork.height - height) * .48;
  const pixel = fraction => Math.max(0, Math.min(sampleSize - 1, Math.floor(fraction * sampleSize)));
  const xStart = pixel((region.left - left) / width);
  const xEnd = pixel((region.right - left) / width);
  const yStart = pixel((region.top - top) / height);
  const yEnd = pixel((region.bottom - top) / height);
  let light = 0, weight = 0;
  for (let y = yStart; y <= yEnd; y++) {
    for (let x = xStart; x <= xEnd; x++) {
      const index = (y * sampleSize + x) * 4;
      const alpha = sample.pixels[index + 3] / 255;
      light += alpha * (.2126 * linearChannel[sample.pixels[index]] +
        .7152 * linearChannel[sample.pixels[index + 1]] + .0722 * linearChannel[sample.pixels[index + 2]]);
      weight += alpha;
    }
  }
  // At this relative luminance, black and white give the same contrast ratio.
  return weight > 0 && light / weight > .179 ? '#000' : '#fff';
}

function updateInk(image) {
  const sample = imageSamples.get(image);
  const card = image.closest('.listening-platform-card[data-has-cover]');
  if (!sample || !card) return;
  const artwork = image.getBoundingClientRect();
  if (!artwork.width || !artwork.height) return;
  const inks = inkRegions.flatMap(([name, selector]) => {
    const label = card.querySelector(selector);
    if (!label) return [];
    const bounds = name === 'date' ? document.createRange() : label;
    if (name === 'date') bounds.selectNodeContents(label);
    return [[`--tile-${name}-ink`, regionInk(sample, artwork, bounds.getBoundingClientRect())]];
  });
  for (const [property, ink] of inks) card.style.setProperty(property, ink);
}

export async function applyHomeCoverContrast(image, artworkPath) {
  const source = image.currentSrc;
  if (!source || !image.isConnected) return;
  const key = `${artworkPath} ${source}`;
  let pending = coverSamples.get(key);
  if (!pending) {
    const sample = sampleArtwork(image);
    pending = sample || !artworkPath ? Promise.resolve(sample) : sampleProxy(artworkPath);
    coverSamples.set(key, pending);
    if (coverSamples.size > 24) coverSamples.delete(coverSamples.keys().next().value);
  }
  const sample = await pending;
  if (sample && image.currentSrc === source && image.isConnected) {
    imageSamples.set(image, sample);
    updateInk(image);
  }
}

export function refreshHomeCoverContrast(root) {
  for (const image of root.querySelectorAll('.listening-platform-photo > img')) updateInk(image);
}
export async function applyHomeFeaturePalette(image, artworkPath) {
  const feature = image.closest('.tg-home-feature');
  const source = image.currentSrc;
  if (!feature || !source || source.endsWith('/favicon.svg')) return;
  const sources = new Set([source, artworkPath].filter(Boolean));
  for (const url of sources) {
    const palette = await extractArtworkPalette(url, { timeoutMs: 1800, cacheKey: url === source ? source : `${url}\n${source}` });
    if (!image.isConnected || image.currentSrc !== source) return;
    if (!palette.sampled) continue;
    feature.style.setProperty('--tg-feature-primary', palette.colors[0]);
    feature.style.setProperty('--tg-feature-secondary', palette.colors[1]);
    return;
  }
}
