import test from 'node:test';
import assert from 'node:assert/strict';
import { extractArtworkPalette, paletteFromPixels } from '../public/artwork-palette.js';

const repeat = (pixel, count) => Array.from({ length: count }, () => pixel).flat();
const channels = color => color.slice(1).match(/.{2}/g).map(channel => Number.parseInt(channel, 16));

test('artwork palette retains a colorful subject against white borders and dark letterboxing', () => {
  const pixels = new Uint8ClampedArray([
    ...repeat([255, 255, 255, 255], 100),
    ...repeat([0, 0, 0, 255], 100),
    ...repeat([225, 112, 45, 255], 20),
    ...repeat([40, 110, 170, 255], 12),
  ]);
  const result = paletteFromPixels(pixels);
  assert.equal(result.sampled, true);
  assert.equal(result.colors.length, 3);
  const [red, green, blue] = channels(result.colors[0]);
  assert.ok(red > green && green > blue, 'the warm subject supplies the dominant tone');
  assert.ok(result.colors.some(color => {
    const [r, g, b] = channels(color);
    return b > g && g > r;
  }), 'secondary blue tone is represented');
  for (const color of result.colors) {
    assert.match(color, /^#[0-9a-f]{6}$/);
    const rgb = channels(color);
    const lightness = (Math.max(...rgb) + Math.min(...rgb)) / 510;
    assert.ok(lightness >= .185 && lightness <= .375);
  }
});

test('monochrome artwork stays neutral rather than introducing a warm color', () => {
  for (const pixel of [[0, 0, 0, 255], [145, 145, 145, 255], [255, 255, 255, 255]]) {
    const result = paletteFromPixels(pixel);
    assert.equal(result.sampled, true);
    assert.ok(result.colors.every(color => new Set(channels(color)).size === 1));
  }
});

test('transparent/invalid samples return independent safe fallback arrays', () => {
  const first = paletteFromPixels([255, 0, 0, 0]);
  const second = paletteFromPixels([]);
  assert.equal(first.sampled, false);
  assert.deepEqual(first, second);
  first.colors[0] = 'invalid';
  assert.notEqual(second.colors[0], 'invalid');
  assert.equal(paletteFromPixels([NaN, 20, 40, 255]).sampled, false);
});

test('unavailable browser sampling degrades safely and cancelled requests remain cancelled', async () => {
  assert.equal((await extractArtworkPalette('/assets/orange-sea.svg')).sampled, false);
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(extractArtworkPalette('/cover.jpg', { signal: controller.signal }), { name: 'AbortError' });
});

test('canvas access failures and in-flight aborts release image handlers', async () => {
  const previousImage = globalThis.Image;
  const previousDocument = globalThis.document;
  const images = [];
  class TestImage {
    constructor() { this.naturalWidth = 48; this.naturalHeight = 48; images.push(this); }
    set src(value) { this.source = value; }
    removeAttribute(name) { if (name === 'src') this.source = null; }
  }
  globalThis.Image = TestImage;
  globalThis.document = {
    createElement() {
      return { getContext: () => ({ drawImage() {}, getImageData() { throw new Error('Canvas is tainted'); } }) };
    },
  };
  try {
    const inaccessible = extractArtworkPalette('https://example.test/no-cors-cover.jpg');
    assert.equal(images[0].crossOrigin, 'anonymous');
    images[0].onload();
    assert.equal((await inaccessible).sampled, false);
    assert.equal(images[0].source, null);
    assert.equal(images[0].onload, null);
    assert.equal(images[0].onerror, null);

    const controller = new AbortController();
    const cancelled = extractArtworkPalette('/never-loaded.svg', { signal: controller.signal });
    controller.abort();
    await assert.rejects(cancelled, { name: 'AbortError' });
    assert.equal(images[1].source, null);
    assert.equal(images[1].onload, null);
    assert.equal(images[1].onerror, null);
  } finally {
    if (previousImage === undefined) delete globalThis.Image; else globalThis.Image = previousImage;
    if (previousDocument === undefined) delete globalThis.document; else globalThis.document = previousDocument;
  }
});
