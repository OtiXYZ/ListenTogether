// Real media clocks, an isolated local server and synthetic tones.
// node scripts/verify-playback-races.mjs <checkout> <output.json> [case-regexp] [chromium|webkit]
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { browserFor, fixture, joinPair, queue, start, playing } from './qa/listening-fixture.mjs';

const [source, output, pattern = '.', engine = 'chromium'] = process.argv.slice(2);
const filter = new RegExp(pattern);
const browser = await browserFor(engine);
const checks = [];
const observe = page => page.evaluate(() => {
  const { store, audio, audioStatus } = window.listeningQA();
  const state = store.getState(), el = audio.audio;
  const range = el.buffered;
  const current = el.currentSrc && new URL(el.currentSrc);
  return { track: state.currentId, audioTrack: audioStatus.currentId, scope: state.playbackScope, version: state.playbackVersion,
    queue: state.queue, current: el.currentTime, title: document.querySelector('.ms-mini-meta strong')?.textContent,
    button: document.querySelector('.ms-mini-play')?.getAttribute('aria-label'), connected: state.connected, playing: state.playing,
    muted: el.muted, paused: el.paused, state: audioStatus.state, local: !!state.localRoomPaused,
    diagnostic: audioStatus.code || '', quality: audioStatus.quality?.level, change: audioStatus.qualityChange,
    same: window.raceStart === el.currentSrc && window.raceElement === el,
    tone: current?.hostname === 'audio.example.invalid' ? Number(current.pathname.split('/')[1]) : null,
    ahead: range.length ? range.end(range.length - 1) - el.currentTime : 0, events: window.raceEvents };
});
const begin = page => page.evaluate(() => {
  const el = window.listeningQA().audio.audio;
  window.raceStart = el.currentSrc;
  window.raceElement = el;
  window.raceEvents = [];
  const start = performance.now();
  for (const type of ['pause', 'playing', 'waiting', 'seeking', 'loadstart', 'ended', 'error']) {
    document.addEventListener(type, e => {
      if (e.target !== window.listeningQA().audio.audio) return;
      window.raceEvents.push({ type, current: e.target.currentTime, at: Math.round(performance.now() - start) });
    }, true);
  }
});
const checkPair = (left, right, index) => {
  for (const value of [left, right]) {
    assert.ok(value.connected && !value.muted && !value.paused && value.playing);
    assert.equal(value.track, value.audioTrack);
    assert.ok(value.track.endsWith(String(index).padStart(4, '0')));
    assert.ok(value.title.includes('连续播放 ' + (index + 1)));
  }
  assert.equal(left.scope, 'room');
  assert.equal(left.version, right.version);
  assert.deepEqual(left.queue, right.queue);
};
const network = (message = 'fixture') => Object.assign(new Error(message), {
  name: 'ProviderError', status: 503, code: 'PROVIDER_UNREACHABLE' });

async function run(name, options, test) {
  if (!filter.test(name)) return;
  const dir = await mkdtemp(join(tmpdir(), 'tongpin-races-'));
  const config = { source, duration: 80, count: 5, dbPath: join(dir, 'room.sqlite'), ...options };
  let lab = await fixture(config);
  const result = { name, engine, passed: false, errors: [], writes: [] };
  const pages = [];
  try {
    const setup = async (shared = true) => {
      for (const material of shared ? ['classic', 'glass'] : ['glass']) {
        const id = pages.length;
        const page = await lab.open(browser, '时序测试' + id, material);
        pages.push(page);
        page.on('pageerror', error => result.errors.push(error.name));
        page.on('request', req => {
          if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/room') {
            result.writes.push({ id, action: req.postDataJSON().action });
          }
        });
      }
      const [host, other] = pages;
      if (other) await joinPair(host, other);
      await queue(host, 4, config.platform);
      await start(host);
      await Promise.all(pages.map(p => playing(p)));
      await Promise.all(pages.map(begin));
      result.before = await Promise.all(pages.map(observe));
      result.writes.length = 0;
      return pages;
    };
    const restart = async ms => {
      const port = Number(new URL(lab.origin).port);
      const start = performance.now();
      await lab.app.close();
      await delay(Math.max(0, ms - (performance.now() - start)));
      lab = await fixture({ ...config, port });
      result.downMs = Math.round(performance.now() - start);
    };
    await test({ setup, result, restart, lab });
    assert.deepEqual(result.errors, []);
    result.passed = true;
  } catch (error) {
    result.failure = (error.message || error.name).split('\n')[0].slice(0, 152);
    result.at = error.stack.split('\n').find(line => line.includes('verify-playback-races.mjs:'))?.split(':').slice(-2).join(':');
    result.last = await Promise.all(pages.map(page => observe(page).catch(() => null)));
  } finally {
    checks.push(result);
    await writeFile(output, JSON.stringify(checks, null, 2));
    console.log(name, result.passed, result.failure || '', result.at || '');
    await Promise.all(pages.map(p => p.context().close()));
    await lab.app.close();
    await rm(dir, { recursive: true, force: true });
  }
}

try {
  await run('late-snapshot-after-peer-skip', {}, async ({ setup, result }) => {
    const [host, guest] = await setup();
    await guest.evaluate(async () => window.listeningQA().store.voteSkip().then(() => true));
    // Keep a genuine, already returned response pending at the transport boundary.
    // A stale snapshot must neither block the new network nor undo the new song.
    await guest.evaluate(() => {
      const { store } = window.listeningQA();
      const send = store._fetch;
      store._fetch = async (url, init) => {
        if (!new URL(url, location.href).pathname.endsWith('/api/room') || (init.method || 'GET') !== 'GET') return send(url, init);
        store._fetch = send;
        const response = await send(url, init);
        const data = await response.text();
        const held = new Response(data, { status: response.status, headers: response.headers });
        await new Promise(resolve => { window.releaseSnapshot = resolve; });
        return held;
      };
      window.heldPoll = store.refresh().then(() => true);
    });
    await guest.waitForFunction(() => window.releaseSnapshot);
    await guest.context().setOffline(true);
    await guest.waitForFunction(() => !window.listeningQA().store.getState().connected);
    await host.evaluate(() => window.listeningQA().store.voteSkip().then(() => true));
    await playing(host, 1);
    await guest.context().setOffline(false);
    const restored = performance.now();
    await playing(guest, 1, 3600).catch(() => {});
    result.beforeOldResponse = await observe(guest);
    result.firstWaitMs = Math.round(performance.now() - restored);
    await guest.evaluate(() => { window.releaseSnapshot(); return window.heldPoll; });
    await playing(guest, 1);
    await delay(450);
    result.after = await Promise.all([observe(host), observe(guest)]);
    checkPair(...result.after, 1);
    assert.equal(result.beforeOldResponse.track, result.after[1].track, 'Waiting for the old connection blocked the fresh snapshot');
    assert.equal(result.after[0].queue.length, 2);
  });

  await run('simultaneous-votes', {}, async ({ setup, result }) => {
    const pages = await setup();
    await Promise.all(pages.map(page => page.evaluate(() => window.listeningQA().store.voteSkip().then(() => true))));
    await Promise.all(pages.map(page => playing(page, 1)));
    await delay(550);
    result.after = await Promise.all(pages.map(observe));
    checkPair(...result.after, 1);
    assert.equal(result.after[0].queue.length, 2);
    assert.equal(result.writes.filter(write => write.action === 'vote').length, 2);
    assert.ok(!result.writes.some(write => write.action === 'next' || write.action === 'pause'));
  });

  await run('recoverable-quality-change', {
    platform: 'netease',
    resolveFault: async ({ index, attempt }) => {
      if (index === 0 && attempt === 2) { await delay(1150); throw network(); }
    },
  }, async ({ setup, result, lab }) => {
    const [page] = await setup(false);
    await page.evaluate(() => { window.quality = window.listeningQA().audio.setQualityPreference('high').catch(() => false); });
    await delay(680);
    result.pending = await observe(page);
    await page.evaluate(() => window.quality);
    await delay(2600);
    result.after = await observe(page);
    result.resolutions = lab.attempts[0];
    assert.ok(result.pending.same && result.pending.current > result.before[0].current + .3, 'Pending quality change discarded good audio');
    assert.ok(!result.after.paused && result.after.current > result.before[0].current + 3);
    assert.equal(result.after.version, result.before[0].version);
    assert.ok(!result.after.events.some(e => e.type === 'pause' || e.type === 'waiting'));
    assert.equal(result.after.change, 'deferred');
    assert.equal(result.resolutions, 2);
  });

  await run('quality-handoff', { platform: 'netease' }, async ({ setup, result }) => {
    const [page] = await setup(false);
    await page.evaluate(() => window.listeningQA().audio.setQualityPreference('high'));
    await page.waitForFunction(() => {
      const { audio } = window.listeningQA();
      return audio.audio.currentSrc !== window.raceStart && !audio.audio.paused && audio.audio.volume > 0;
    }, null, { timeout: 5000 });
    await delay(480);
    result.after = await observe(page);
    assert.equal(result.after.change, undefined);
    assert.equal(result.after.version, result.before[0].version);
    assert.equal(result.after.tone, 0);
    assert.equal(result.after.paused, false);
    assert.ok(result.after.current > result.before[0].current + .3);
    assert.equal(result.writes.length, 0);
  });

  await run('room-local-error-and-system-pause', {}, async ({ setup, result }) => {
    const [host, guest] = await setup();
    await guest.evaluate(() => {
      const { audio } = window.listeningQA();
      audio._fail(Object.assign(new Error('模拟本机解码失败'), { code: 'DECODE_ERROR' }));
    });
    await guest.waitForFunction(() => window.listeningQA().audioStatus.state === 'error');
    await guest.evaluate(() => window.listeningQA().webMedia.handlers.onPause());
    await delay(700);
    result.after = await Promise.all([observe(host), observe(guest)]);
    assert.ok(!result.after[0].paused && result.after[1].playing, 'Local failure paused the room');
    assert.equal(result.after[0].version, result.before[0].version);
    assert.equal(result.after[1].paused, true);
    assert.equal(result.after[1].local, true);
    assert.ok(!result.writes.some(write => write.action === 'pause'));
  });

  for (const outage of [1250, 7100]) await run('restart-' + outage, {}, async ({ setup, result, restart }) => {
    const pages = await setup();
    await restart(outage);
    const t = performance.now();
    await Promise.all(pages.map(page => page.waitForFunction(() => window.listeningQA().store.getState().connected)));
    await Promise.all(pages.map(page => playing(page)));
    await delay(350);
    result.observedAfterMs = Math.round(performance.now() - t);
    result.after = await Promise.all(pages.map(observe));
    checkPair(...result.after, 0);
    for (const [i, item] of result.after.entries()) {
      assert.equal(item.version, result.before[i].version);
      assert.deepEqual(item.queue, result.before[i].queue);
      if (outage < 5000) assert.ok(!item.events.some(e => e.type === 'pause'));
    }
  });

  await run('preload-failure-current-buffer', {
    duration: 13, platform: 'netease',
    resolveFault: ({ index, attempt }) => { if (index === 1 && attempt === 1) throw network(); },
  }, async ({ setup, result, lab }) => {
    const [page] = await setup(false);
    await delay(4200);
    result.during = await observe(page);
    result.preloads = lab.attempts[1];
    assert.ok(result.preloads > 0 && result.during.ahead > 2);
    assert.ok(!result.during.paused && result.during.current > 3 && result.during.same);
    assert.ok(!result.during.events.some(e => ['pause', 'waiting', 'loadstart'].includes(e.type)));
    await playing(page, 1, 17500);
    result.after = await observe(page);
    assert.equal(result.after.tone, 1);
    assert.equal(result.after.queue.length, 2);
  });
} finally {
  await browser.close();
}
if (checks.some(check => !check.passed) || !checks.length) process.exitCode = 1;
