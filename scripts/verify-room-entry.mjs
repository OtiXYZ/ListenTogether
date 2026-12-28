// node scripts/verify-room-entry.mjs <checkout> <new-results> [chromium|webkit] [3]
// Two isolated local accounts. Only save counts, state and relative times.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, fixture, queue, start, playing, testAudio } from './qa/listening-fixture.mjs';

const [source, dest, engine = 'chromium', rounds = '3'] = process.argv.slice(2);
assert.ok(source && dest && ['chromium', 'webkit'].includes(engine) && Number.isSafeInteger(+rounds) && +rounds > 0);
const duration = 60;
const encoding = await testAudio(duration, 'aac');
await mkdir(dest);
const browser = await browserFor(engine);

function inspect() {
  const { store, audio, audioStatus } = window.listeningQA();
  const s = store.getPlaybackState();
  const a = audio.audio;
  return {
    room: !!s.joinedRoomId, connected: s.connected, changing: s.scopeChanging, version: s.playbackVersion,
    song: s.currentId?.endsWith('0000') === true, loaded: !!a.currentSrc && audioStatus.currentId === s.currentId,
    queued: store.getState().queue.length, ready: a.readyState, playing: s.playing, paused: a.paused,
    header: !!document.querySelector('.ms-room-header'), time: a.currentTime, status: audioStatus.state,
  };
}

async function run(n, mode) {
  const site = await fixture({ source, count: 3, duration, encoding });
  const theme = n % 2 ? 'night' : 'classic';
  const row = { n, mode, engine, theme, errors: [], reads: [], posts: 0, commands: 0, ok: false };
  const pages = [];
  let waiting = true;
  try {
    const host = await site.open(browser, '创建测试', theme === 'night' ? 'classic' : 'night', { hasTouch: true });
    pages.push(host);
    const guest = await site.open(browser, '进入测试', theme, { hasTouch: true });
    pages.push(guest);
    for (const p of pages) p.on('pageerror', e => row.errors.push(e.name));
    const code = randomUUID().slice(0, 12);
    await host.evaluate(code => window.listeningQA().store.createRoom({ name: '连续播放测试', code }).then(() => null), code);
    await queue(host, 2);
    await start(host);
    await playing(host);
    await guest.locator('.ms-tabs [data-ms-tab=room]').tap();
    await guest.locator('[data-ms-action=lobby-join]').tap();
    const form = guest.locator('[data-listening-room-form=join]');
    await form.locator('[name=code]').fill(code);
    row.hostBefore = await host.evaluate(inspect);
    const began = Date.now();
    guest.on('request', req => {
      if (req.method() !== 'POST') return;
      const path = new URL(req.url()).pathname;
      if (path === '/api/spaces') row.posts++;
      if (path === '/api/room') row.commands++;
    });
    await guest.route(url => url.origin === site.origin && url.pathname === '/api/room' && url.searchParams.get('space') === 'room',
      route => {
        const req = route.request();
        if (req.method() !== 'GET') return route.continue();
        const abort = waiting && (mode === 'manual' || !row.reads.length);
        row.reads.push({ at: Date.now() - began, passive: new URL(req.url()).searchParams.get('observe') === '1', abort });
        return abort ? route.abort('connectionreset') : route.continue();
      });
    if (mode === 'manual') {
      // Keep the fault until an actual rejection. Retry before the periodic
      // poll, while server membership already exists but the room is empty locally.
      row.rejected = await guest.evaluate(code => window.listeningQA().store.joinRoom(code).then(() => false,
        e => e.code === 'NETWORK_ERROR'), code);
      row.beforeRetry = await guest.evaluate(inspect);
      waiting = false;
      row.manualAt = Date.now() - began;
      await guest.evaluate(() => window.listeningQA().store.resumeRoom().then(() => null));
      row.returned = await guest.evaluate(inspect);
    } else {
      await guest.evaluate(() => {
        const store = window.listeningQA().store;
        const join = store.joinRoom.bind(store);
        store.joinRoom = async (...args) => {
          try {
            const result = await join(...args);
            window.firstEntry = result.connected && result.roomJoined ? 'ready' : 'missing';
            return result;
          } catch (e) {
            window.firstEntry = e.code || e.name;
            throw e;
          }
        };
      });
      await form.locator('[type=submit]').tap();
    }
    await playing(guest, 0, 6800);
    const snapshot = () => Promise.all(pages.map(p => p.evaluate(inspect)));
    row.first = await snapshot();
    row.firstAt = Date.now() - began;
    if (mode === 'form') row.entry = await guest.evaluate(() => window.firstEntry);
    await wait(1350);
    row.last = await snapshot();
    assert.equal(row.posts, 1);
    assert.equal(row.commands, 0);
    assert.deepEqual(row.errors, []);
    assert.ok(row.reads[0]?.abort && !row.reads.at(-1)?.abort);
    assert.ok(row.first.every((x, i) => x.connected && x.room && !x.changing && x.song && x.loaded && x.queued === 1
      && x.version === row.hostBefore.version && x.playing && !x.paused && row.last[i].time > x.time + .5));
    assert.ok(row.last[1].header);
    if (mode === 'manual') {
      assert.ok(row.rejected && !row.beforeRetry.connected && !row.beforeRetry.song);
      assert.ok(row.returned.connected && row.returned.song && row.returned.room, 'resumed without a room snapshot');
      assert.equal(row.reads.filter(r => r.abort).length, 2);
    } else {
      assert.equal(row.entry, 'ready');
      assert.ok(row.reads[1].passive && row.reads[1].at - row.reads[0].at < 1200, 'missed first read recovery');
    }
    row.ok = true;
  } catch (e) {
    row.failure = e.name;
    row.line = e.stack?.match(/verify-room-entry\.mjs:\d+/)?.[0];
    process.exitCode = 1;
  } finally {
    waiting = false;
    await Promise.all(pages.map(p => p.context().close()));
    await site.app.close();
    await writeFile(join(dest, n + '-' + mode + '.json'), JSON.stringify(row, null, 2) + '\n', { flag: 'wx' });
    console.log(n, engine, mode, row.ok, row.line || '', row.reads.map(v => v.at), row.returned?.connected, row.firstAt);
  }
}

try {
  for (let i = 1; i <= +rounds; i++) {
    for (const mode of ['form', 'manual']) await run(i, mode);
  }
} finally {
  await browser.close();
}
