import { AudioPlayer } from '../public/audio-player.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EQ_KEY, PlayerEqualizer, equalizerTap, frequencies, presets } from '../public/player-eq.js';
import { LyricBeat } from '../public/lyric-beat.js';

const src = 'http://localhost/api/catalog/media/' + 'a'.repeat(32);
const element = (url = src) => ({ src: url, currentSrc: url, readyState: 3 });
const storage = () => {
  const data = new Map();
  return { getItem: key => data.get(key), setItem: (key, value) => data.set(key, value) };
};

function setup(t, options = {}) {
  const counters = { closed: 0, attached: 0, lost: 0, disconnected: 0 };
  const node = () => ({
    gain: { setTargetAtTime(value) { this.value = value; } },
    connect(next) { return next; },
    disconnect() { counters.disconnected++; },
  });
  class Context {
    state = options.state || 'running';
    currentTime = 0;
    sampleRate = 48000;
    destination = node();
    createGain = node;
    createWaveShaper = node;
    createAnalyser() { return { ...node(), frequencyBinCount: 1024 }; }
    createBiquadFilter() { return { ...node(), frequency: {}, Q: {} }; }
    createMediaElementSource() {
      if (options.rejectSource) throw Error('unavailable');
      counters.attached++;
      return node();
    }
    async close() { this.state = 'closed'; counters.closed++; }
    async resume() {
      if (options.denied) throw Error('no permission');
      this.state = 'running';
    }
  }
  for (const [key, value] of Object.entries({ AudioContext: Context, location: { origin: 'http://localhost' } })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value, configurable: true });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  const events = new EventTarget();
  const eq = new PlayerEqualizer(storage(), events, () => counters.lost++);
  t.after(() => eq.destroy());
  eq.setSolo(true);
  eq.update({ enabled: true, bands: Object.values(presets)[1] });
  return { eq, counters, events };
}

test('ten-band settings remember the working curve separately from saved custom', () => {
  const store = storage();
  const eq = new PlayerEqualizer(store);
  assert(!eq.settings.enabled && eq.settings.bands.every(value => value === 0));
  assert.equal(frequencies.length, 10);
  for (const bands of Object.values(presets)) {
    eq.update({ bands });
    assert.deepEqual(eq.settings.bands, bands);
  }
  eq.update({ enabled: true, preamp: -4.5, bands: [18, -14, .52, Infinity, '6'] }, true);
  eq.update({ bands: Object.values(presets)[0], preamp: 0 });
  const next = new PlayerEqualizer(store);
  assert(next.settings.enabled);
  assert.equal(next.settings.preamp, 0);
  next.update(next.settings.custom);
  assert.deepEqual(next.settings.bands, [12, -12, .5, 0, 0, 0, 0, 0, 0, 0]);
  assert.equal(next.settings.preamp, -4.5);
  store.setItem(EQ_KEY, '{');
  assert.equal(new PlayerEqualizer(store).settings.enabled, false);
  const blocked = new PlayerEqualizer(null);
  blocked.update({ preamp: 3 });
  assert(blocked.temporary && blocked.settings.preamp === 3);
});

test('ordinary opaque, unknown, encrypted and custom decoders always stay native', t => {
  const { eq, counters } = setup(t);
  for (const media of [element('https://example.invalid/audio'), element('http://localhost/file'),
    element('custom-media:1'), { ...element(), mediaKeys: {} }, { ...element(), srcObject: {} },
    { ...element(), currentSrc: 'https://example.invalid/other' }, element(src + '?x')]) {
    eq.select(media);
    eq.attach();
    assert(!equalizerTap(media));
  }
  assert.equal(counters.attached, 0);
});

test('one source per decoder, shared spectrum, two-way fade and release', t => {
  const { eq, counters, events } = setup(t);
  const first = element();
  const next = element(src.replace('catalog', 'bilibili'));
  eq.select(first);
  eq.attach();
  for (let i = 0; i < 10; i++) eq.update({ enabled: i % 2 === 1 });
  const beat = new LyricBeat();
  beat.attach(first);
  assert.equal(beat.analyser, eq.graph.analyser);
  beat.stop();
  assert.equal(counters.closed, 0);
  eq.select(next);
  assert.equal(eq.sources.size, 2);
  assert.equal(equalizerTap(first), equalizerTap(next));
  assert(eq.release(first));
  assert(!eq.release(first));
  assert.equal(counters.attached, 2);
  assert.equal(counters.disconnected, 1);
  assert.equal(equalizerTap(first), undefined);
  eq.setSolo(false);
  assert(eq.settings.enabled);
  eq.select(element());
  assert.equal(counters.attached, 2);
  eq.destroy();
  events.dispatchEvent(new Event('pointerdown'));
  assert.equal(counters.closed, 1);
  assert.equal(counters.disconnected, 2);
});

test('blocked context never captures media and a later gesture recovers', async t => {
  const options = { state: 'suspended', denied: true };
  const { eq, counters, events } = setup(t, options);
  eq.select(element());
  eq.attach();
  await new Promise(resolve => setImmediate(resolve));
  assert(eq.failed);
  assert.equal(counters.attached, 0);
  options.denied = false;
  events.dispatchEvent(new Event('keydown'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(counters.attached, 1);
  assert.equal(counters.lost, 0);
});

test('source rejection stays native and context loss requests a fresh decoder once', t => {
  const options = { rejectSource: true };
  const { eq, counters, events } = setup(t, options);
  eq.select(element());
  assert(eq.failed);
  assert.equal(counters.lost, 0);
  options.rejectSource = false;
  events.dispatchEvent(new Event('pointerdown'));
  assert.equal(counters.attached, 1);
  const context = eq.context;
  context.state = 'closed';
  context.onstatechange();
  context.onstatechange();
  assert.equal(counters.lost, 1);
  assert.equal(eq.sources.size, 0);
});

test('player hands off both local decoders and retires them before an opaque source', async t => {
  const { eq, counters } = setup(t);
  class Decoder extends EventTarget {
    readyState = 3;
    duration = 80;
    currentTime = 0;
    paused = true;
    volume = 1;
    playbackRate = 1;
    src = '';
    get currentSrc() { return this.src; }
    load() {}
    pause() { this.paused = true; }
    removeAttribute(key) { if (key === 'src') this.src = ''; }
  }
  const state = { currentId: 'bilibili:fixture', current: { id: 'bilibili:fixture', duration: 80 },
    connected: true, playbackScope: 'solo', playing: false, queue: [], volume: .5 };
  const client = {
    subscribe: () => () => {},
    getState: () => state,
    getExpectedPosition: () => 0,
    resolveTrack: async () => ({ kind: 'full', url: src, source: 'catalog-media' }),
  };
  const first = new Decoder();
  const player = new AudioPlayer(client, { audio: first, storage: eq.storage,
    syncInterval: 0, createPreloadAudio: () => new Decoder() });
  t.after(() => player.destroy());
  await new Promise(resolve => setImmediate(resolve));
  first.dispatchEvent(new Event('loadedmetadata'));
  assert.equal(player.equalizer.sources.size, 1);
  const second = new Decoder();
  second.volume = 0;
  second.src = src.replace('catalog', 'bilibili');
  player._commitAudio({ resolved: { kind: 'full' }, url: second.src,
    onError() {}, check() {}, quality: 'standard' }, first, second, .5, true);
  assert.equal(player.equalizer.sources.size, 2);
  player._finishAudioFade();
  assert.equal(player.equalizer.sources.size, 1);
  assert.equal(player._alternateAudio, null);
  assert.equal(first.src, '');
  await player.reloadSource({ kind: 'full', url: 'https://example.invalid/audio' });
  assert.notEqual(player.audio, second);
  assert.equal(player.audio.src, 'https://example.invalid/audio');
  assert.equal(player.equalizer.sources.size, 0);
  assert.equal(counters.attached, 2);
  assert.equal(counters.disconnected, 2);
});

test('an interruption after attachment resumes output or releases and recovers the decoder', async t => {
  const options = {};
  const { eq, counters } = setup(t, options);
  const media = element();
  eq.select(media);
  const context = eq.context;
  context.state = 'suspended';
  context.onstatechange();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(context.state, 'running');
  assert.equal(counters.attached, 1);
  assert.equal(counters.lost, 0);
  options.denied = true;
  context.state = 'interrupted';
  context.onstatechange();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(counters.lost, 1);
  assert.equal(eq.sources.size, 0);
  assert.equal(equalizerTap(media), undefined);
});
