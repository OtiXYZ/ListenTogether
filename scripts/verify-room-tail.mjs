// node scripts/verify-room-tail.mjs <checkout> <new-report.json> [chromium|webkit] [glass|classic]
// Four real-time tracks on a loopback server. Probe the decoded signal before
// the silent output. Frequencies identify the actual audio, even if the UI
// and the worklet disagree about when a new track started.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, createWave, fixture, joinPair, playing, queue, start } from './qa/listening-fixture.mjs';
import { attachToneMeter } from './qa/continuity-signal.mjs';

const [source, output, host = 'chromium', theme = 'glass'] = process.argv.slice(2);
assert.ok(source && output && ['chromium', 'webkit'].includes(host) && ['classic', 'glass'].includes(theme));
const rate = 44100, duration = 12, delay = 550;
const engines = [host, host === 'chromium' ? 'webkit' : 'chromium', 'webkit'];
const markers = [0, 1, 2, 3].map(i => ({ intro: 2100 + i * 100, body: 250 + i * 100, tail: 1400 + i * 100 }));
const tones = markers.map(({ intro, body, tail }) => {
  const wave = createWave(duration, body, rate);
  const edge = 2 * Math.round(.4 * rate);
  createWave(duration, intro, rate).copy(wave, 44, 44, 44 + edge);
  createWave(duration, tail, rate).copy(wave, wave.length - edge, wave.length - edge);
  return wave;
});
const encoding = { tones, mime: 'audio/wav', format: 'WAV', bitrate: rate * 16 };
const lab = await fixture({ source, duration, encoding });
const pages = [], browsers = new Map();
const report = { engines, theme, duration, markers, delay, delayed: [], actions: [], errors: [], outputs: [], passed: false };

function observe() {
  const { audio, store } = window.listeningQA();
  const events = [], states = [], element = audio.audio;
  const sample = () => {
    const room = store.getPlaybackState();
    return { at: Date.now(), id: room.currentId, media: audio._currentId, generation: room.playbackVersion,
      connected: room.connected, shared: !!room.joinedRoomId, playing: room.playing, paused: element.paused,
      position: Math.round(element.currentTime * 1000), status: audio.getStatus().state, same: element === audio.audio };
  };
  for (const kind of ['seeking', 'ended', 'playing', 'pause', 'error']) {
    element.addEventListener(kind, () => events.push({ kind, ...sample() }));
  }
  const interval = setInterval(() => states.push(sample()), 100);
  window.collectEndings = () => {
    clearInterval(interval);
    const { rows, probe, error } = window.qaTone;
    return { states, events, rows, rate: probe.sampleRate, valid: probe.state === 'running' && !error };
  };
}

function evaluate({ states, events, rows, rate: sampleRate, valid }, index) {
  // A single window straddling two different tones can resemble a third.
  // Require two consecutive windows, not just an isolated frequency match.
  function find(hz, after) {
    const match = s => s.hz >= hz - 20 && s.hz <= hz + 20 && s.rms > .0001 && s.delay < 300;
    return rows.findIndex((s, i) => i > after && match(s) && rows[i + 1] && match(rows[i + 1]));
  }
  let end = -1;
  const signals = markers.map((m, i) => {
    const intro = i ? find(m.intro, end) : null;
    const body = find(m.body, intro ?? end);
    end = find(m.tail, body);
    return { intro, body, tail: end };
  });
  const sequence = states.filter((s, i) => !i || s.id !== states[i - 1].id).map(s => s.id);
  const checks = {
    signal: signals.every(({ intro, body, tail }) => (intro === null || intro >= 0) && body >= 0 && tail >= 0),
    continuous: valid && rows.length > duration * 4 * 9
      && rows.every((s, i) => !i || s.end - rows[i - 1].end === Math.round(sampleRate / 10)),
    sequence: sequence.length === 4 && sequence.every((id, i) => id === lab.tracks[i].id),
    connected: states.every(s => s.same && s.connected && s.shared === (index < 2)),
    health: !events.some(s => s.kind === 'error' || s.kind === 'seeking' && s.position > 120 && s.position < 1200),
    stopped: states.slice(-5).every(s => !s.playing && s.paused && s.status === 'paused' && s.id === s.media),
  };
  return { checks, signals, sequence };
}

try {
  for (const [i, engine] of engines.entries()) {
    if (!browsers.has(engine)) browsers.set(engine, await browserFor(engine));
    const page = await lab.open(browsers.get(engine), ['收尾甲', '收尾乙', '独听丙'][i], engine === 'webkit' ? theme : 'classic');
    pages.push(page);
    page.on('pageerror', e => report.errors.push({ i, name: e.name }));
    page.on('request', request => {
      if (request.method() !== 'POST' || new URL(request.url()).pathname !== '/api/room') return;
      const { action, tailMs, playbackVersion } = request.postDataJSON();
      if (['ended', 'ready', 'play', 'seek', 'pause', 'vote', 'next'].includes(action)) {
        report.actions.push({ i, action, tailMs, playbackVersion, at: Date.now() });
      }
    });
    if (i < 2) await page.route('**/api/resolve?*', async route => {
      const id = new URL(route.request().url()).searchParams.get('trackId');
      const n = lab.tracks.findIndex(t => t.id === id);
      if (n > 0 && n % 2 === i) {
        const at = Date.now();
        await wait(delay);
        report.delayed.push({ i, n, at, ms: Date.now() - at });
      }
      await route.continue();
    });
  }
  const [a, b, solo] = pages;
  await joinPair(a, b);
  await Promise.all([a, solo].map(p => queue(p, 4)));
  await Promise.all(pages.map(page => attachToneMeter(page)));
  await Promise.all(pages.map(p => p.evaluate(observe)));
  report.begin = Date.now();
  await Promise.all([a, solo].map(start));
  await Promise.all(pages.map(p => playing(p)));
  for (let i = 1; i < 4; i++) await Promise.all(pages.map(p => playing(p, i, 24000)));
  await wait((duration + 2) * 1000);
  report.outputs = await Promise.all(pages.map(p => p.evaluate(() => window.collectEndings())));
  report.results = report.outputs.map(evaluate);
  const hints = report.actions.filter(s => s.tailMs);
  const writes = report.actions.filter(s => s.action === 'ended' || s.tailMs);
  const unique = new Set(writes.map(s => [s.i, s.action, s.playbackVersion].join('-')));
  report.passed = !report.errors.length && report.results.every(r => Object.values(r.checks).every(Boolean))
    && [1, 2, 3].every(n => report.delayed.some(s => s.n === n && s.ms >= delay - 2))
    && hints.every(h => h.i < 2 && h.tailMs >= 140 && h.tailMs <= 480) && unique.size === writes.length
    && report.actions.every(s => ['ready', 'play', 'ended'].includes(s.action));
  console.log(JSON.stringify({ passed: report.passed, hints: hints.length, results: report.results }));
  assert.ok(report.passed, 'Inspect the saved marker, action and media traces');
} finally {
  await Promise.all([...browsers.values()].map(b => b.close()));
  await lab.app.close();
  await writeFile(output, JSON.stringify(report) + '\n', { flag: 'wx' });
}
