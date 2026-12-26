// From web/, run node scripts/qa/timeline-recovery.mjs [chromium|webkit] [wav44|aac|wav]. Local tones only.
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, createWave, fixture, fulfillAudio, testAudio, joinPair, playing, queue, start } from './listening-fixture.mjs';

const engine = process.argv[2] || 'chromium';
assert.ok(['chromium', 'webkit'].includes(engine));
const format = process.argv[3] || 'wav44';
const platform = 'netease';
const duration = 40;
const encoding = await testAudio(duration, format);
const snapshot = page => page.evaluate(() => {
  const { store, audio, audioStatus } = window.listeningQA();
  const state = store.getState();
  const media = audio.audio;
  return {
    track: state.currentId, version: state.playbackVersion, playing: state.playing, connected: state.connected,
    queue: state.queue, expected: state.expectedPosition, duration: state.current?.duration,
    media: media.duration, position: media.currentTime, decoded: media.webkitAudioDecodedByteCount,
    paused: media.paused, status: audioStatus.state, code: audioStatus.code,
    note: document.querySelector('.lp-audio-note').textContent,
  };
});

async function verify(browser, sourceSeconds, persistent) {
  const mismatch = createWave(sourceSeconds, 220, 44100);
  const site = await fixture({ platform, duration, count: 2, encoding });
  const pages = [];
  const gate = Promise.withResolvers();
  const report = { engine, format, sourceSeconds, persistent, refresh: [], guestActions: [], errors: [], pass: false };
  try {
    for (const role of ['房主', '访客']) {
      const page = await site.open(browser, '时长' + role, 'classic');
      page.on('pageerror', e => report.errors.push(e.message));
      pages.push(page);
    }
    const [host, guest] = pages;
    await joinPair(host, guest);
    guest.on('request', request => {
      const { pathname, searchParams } = new URL(request.url());
      if (pathname === '/api/resolve' && searchParams.get('trackId') === site.tracks[0].id && !searchParams.has('metadata')) {
        report.refresh.push(searchParams.get('refresh') === '1');
      }
      if (pathname === '/api/room' && request.method() === 'POST') report.guestActions.push(request.postDataJSON().action);
    });
    // Hold the guest's first response until the host seeks. The replacement
    // must align with the latest room clock even if the track ID never changed.
    await guest.route('https://audio.example.invalid/0/*', async route => {
      if (!persistent && report.refresh.length > 1) return route.fallback();
      await gate.promise;
      await fulfillAudio(route, mismatch);
    });
    await Promise.all([
      guest.waitForRequest('https://audio.example.invalid/0/*'),
      queue(host, 2, platform).then(() => start(host)).then(() => playing(host)),
    ]);
    await guest.locator('.ms-mini-song').click();
    await host.evaluate(() => window.listeningQA().store.seek(12));
    await guest.waitForFunction(() => window.listeningQA().store.getExpectedPosition() >= 12);
    report.afterSeek = await snapshot(host);
    gate.resolve();
    await guest.waitForFunction(() => {
      const { audio, audioStatus } = window.listeningQA();
      return audioStatus.state === 'error' || (audioStatus.state === 'playing' && audio.audio.currentTime > 11);
    });
    if (persistent) await guest.locator('.lp-audio-note[data-playback-failed]').waitFor();
    report.before = await Promise.all(pages.map(snapshot));
    await wait(2500);
    report.after = await Promise.all(pages.map(snapshot));
    assert.deepEqual(report.refresh, [false, true], 'expected exactly one fresh lookup for the same track');
    assert.deepEqual(report.errors, []);
    assert.deepEqual(report.guestActions, []);
    for (const row of [...report.before, ...report.after]) {
      assert.equal(row.track, site.tracks[0].id);
      assert.deepEqual(row.queue, [site.tracks[1].id]);
      assert.equal(row.version, report.afterSeek.version);
      assert.ok(row.connected && row.playing);
      assert.equal(row.duration, duration);
    }
    for (const index of persistent ? [0] : [0, 1]) {
      const before = report.before[index], after = report.after[index];
      assert.ok(Math.abs(after.media - duration) < .1);
      assert.equal(after.status, 'playing');
      assert.ok(!after.paused && after.position > before.position + 1);
      if (engine === 'chromium' || before.decoded != null) assert.ok(after.decoded > before.decoded);
      assert.ok(Math.abs(after.position - after.expected) < .75);
    }
    const [a, b] = report.after;
    if (persistent) {
      assert.ok(b.paused && b.status === 'error');
      assert.equal(b.code, 'AUDIO_TIMELINE_MISMATCH');
      assert.ok(b.note.includes(`0:${sourceSeconds}`) && b.note.includes(`0:${duration}`), b.note);
    } else assert.ok(Math.abs(a.position - b.position) < .75);
    report.pass = true;
  } finally {
    gate.resolve();
    console.log(JSON.stringify(report));
    await Promise.all(pages.map(p => p.context().close()));
    await site.app.close();
  }
}

const browser = await browserFor(engine);
try {
  for (const sourceSeconds of [28, 52]) {
    for (const persistent of [false, true]) {
      try { await verify(browser, sourceSeconds, persistent); }
      catch (error) { console.error(error); process.exitCode = 1; }
    }
  }
} finally {
  await browser.close();
}
