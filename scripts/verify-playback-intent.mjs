/** Browser regression for explicit intent during an interruption. Only uses the local fixture. */
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, fixture, joinPair, playing, queue, start } from './qa/listening-fixture.mjs';

const [source, output] = process.argv.slice(2);
assert.ok(output, 'Usage: <checkout> <result.json>');
const browser = await browserFor();
const results = [];
const snapshot = page => page.evaluate(() => {
  const { store, audio, audioStatus } = window.listeningQA();
  const s = store.getState(), a = audio.audio;
  const button = document.querySelector('.ms-mini-play');
  return { track: s.currentId, version: s.playbackVersion, scope: s.playbackScope, active: s.playing,
    connected: s.connected, recovering: s.recoveringSync, paused: a.paused, time: a.currentTime, status: audioStatus.state,
    pauseHere: !!(s.localRoomPaused || s.localSoloPaused), label: button.getAttribute('aria-label'), disabled: button.disabled,
    nextDisabled: document.querySelector('.ms-mini-next').disabled };
});

async function run(name, options, test) {
  const lab = await fixture({ source, duration: 90, ...options });
  const pages = [];
  const result = { name, errors: [], passed: false };
  try {
    const create = async (theme = 'night', username = '中断巡检' + pages.length, register = true) => {
      const page = await lab.open(browser, username, theme, { register, viewport: { width: 1260, height: 810 } });
      page.on('pageerror', error => result.errors.push(error.name));
      pages.push(page);
      return page;
    };
    await test(create, result, lab);
    assert.deepEqual(result.errors, []);
    result.passed = true;
  } catch (error) {
    result.failure = error.message.split('\n')[0].slice(0, 140);
  } finally {
    results.push(result);
    console.log(name, result.passed, result.failure || '');
    await writeFile(output, JSON.stringify(results, null, 2) + '\n');
    await Promise.all(pages.map(page => page.context().close()));
    await lab.app.close();
  }
}
const online = async page => {
  await page.context().setOffline(false);
  await page.waitForFunction(() => window.listeningQA().store.getState().connected);
  await wait(500);
};
const offline = async page => {
  await page.context().setOffline(true);
  await page.waitForFunction(() => !window.listeningQA().store.getState().connected);
};

try {
  for (const mode of ['solo', 'room', 'system', 'timer']) {
    await run('pause-on-disconnect-' + mode, {}, async (create, result) => {
      const host = await create();
      const guest = mode === 'room' ? await create('classic') : null;
      if (guest) await joinPair(host, guest);
      await queue(host, 3);
      await start(host);
      await playing(host);
      if (guest) await playing(guest);
      const listener = guest || host;
      if (mode === 'timer') await listener.evaluate(() => window.listeningQA().sleepTimer.set(15));
      const writes = [];
      listener.on('request', request => {
        if (new URL(request.url()).pathname === '/api/room' && request.method() === 'POST') writes.push(request.postDataJSON().action);
      });
      await offline(listener);
      result.during = await snapshot(listener);
      if (mode === 'timer') {
        await listener.evaluate(() => {
          const { sleepTimer } = window.listeningQA();
          sleepTimer.timer.deadline = Date.now() - 1;
          sleepTimer.update();
        });
      } else if (mode === 'system') await listener.evaluate(() => window.listeningQA().webMedia.handlers.onPause());
      else if (!result.during.disabled) await listener.locator('.ms-mini-play').click();
      await wait(300);
      result.held = await snapshot(listener);
      await online(listener);
      result.after = await snapshot(listener);
      result.writes = writes;
      assert.equal(result.held.paused, true, 'Pause ignored while disconnected');
      assert.equal(result.after.paused, true, 'Resumed without user action');
      if (guest) {
        result.peer = await snapshot(host);
        assert.equal(result.peer.paused, false);
        assert.equal(result.peer.version, result.during.version);
        assert.deepEqual(writes, []);
      } else if (mode !== 'timer') {
        await listener.locator('.ms-mini-play').click();
        await playing(listener);
        result.resumed = await snapshot(listener);
      }
    });
  }

  await run('active-room-media-commands', {}, async (create, result) => {
    const host = await create('classic');
    const guest = await create('night');
    await joinPair(host, guest);
    await queue(host, 3);
    await start(host);
    await Promise.all([playing(host), playing(guest)]);
    result.before = await snapshot(guest);
    // Dispatch the actual browser bindings through a fixture MediaSession,
    // without sending media keys to any other session on the host.
    await guest.evaluate(() => {
      const { store, webMedia } = window.listeningQA();
      const diagnostic = store.reportDiagnostic.bind(store);
      const log = window.mediaEntryLog = [];
      store.reportDiagnostic = (type, data) => {
        if (type === 'user-action') log.push({ action: data.action, playing: data.playing,
          paused: data.paused, shared: data.shared, connected: data.connected });
        return diagnostic(type, data);
      };
      const handlers = window.testMediaKeys = {};
      new webMedia.constructor({ handlers: webMedia.handlers, Metadata: class {},
        session: { setActionHandler(name, fn) { handlers[name] = fn; } } });
    });
    const post = [];
    guest.on('request', req => {
      if (req.method() === 'POST' && new URL(req.url()).pathname === '/api/room') post.push(req.postDataJSON().action);
    });
    await guest.evaluate(() => window.testMediaKeys.pause());
    for (const p of [host, guest]) await p.waitForFunction(() => {
      const { store, audio } = window.listeningQA();
      return !store.getState().playing && audio.audio.paused;
    });
    await guest.evaluate(() => window.testMediaKeys.stop());
    await wait(350);
    result.paused = await Promise.all([host, guest].map(snapshot));
    assert.ok(result.paused.every(s => s.paused && !s.active));
    assert.equal(post.length, 1, 'stop after pause should not toggle or repeat the write');
    await guest.evaluate(() => window.testMediaKeys.play());
    await Promise.all([playing(host), playing(guest)]);
    result.after = await Promise.all([host, guest].map(snapshot));
    result.writes = post;
    result.commands = await guest.evaluate(() => window.mediaEntryLog);
    const entries = result.commands.filter(r => r.action?.startsWith('web-media-'));
    assert.deepEqual(entries.map(e => e.action), ['web-media-pause', 'web-media-stop', 'web-media-play']);
    assert.ok(entries.every(e => e.connected && e.shared));
    assert.ok(entries[0].playing && !entries[0].paused && !entries[1].playing && entries[1].paused);
    assert.equal(post.length, 2);
    assert.ok(result.after.every(s => s.track === result.before.track && !s.paused));
  });

  await run('system-pause-after-source-failure', {
    resolveFault: ({ attempt }) => {
      if (attempt === 1) throw Object.assign(new Error('Fixture unavailable'), {
        name: 'ProviderError', code: 'AUDIO_UNAVAILABLE', status: 422, playback: { platformLogin: 'rejected' } });
    },
  }, async (create, result, lab) => {
    const page = await create();
    await queue(page, 2);
    await start(page);
    await page.waitForFunction(() => window.listeningQA().audioStatus.state === 'error');
    result.before = await snapshot(page);
    await page.evaluate(() => window.listeningQA().webMedia.handlers.onPause());
    await wait(900);
    result.after = await snapshot(page);
    result.attempts = lab.attempts[0];
    assert.equal(result.attempts, 1, 'System pause retried the failed source');
    assert.equal(result.after.paused, true);
    assert.equal(result.after.active, false);
  });

  for (const intent of ['pause', 'leave', 'next', 'local']) {
    let recovered = false;
    await run('intent-during-retry-' + intent, {
      resolveFault: ({ index, attempt }) => {
        if (!index && attempt === 1) throw Object.assign(new Error('Recoverable fixture'), {
          name: 'ProviderError', status: 503, code: 'PROVIDER_UNREACHABLE' });
        if (!index) recovered = true;
      },
    }, async (create, result) => {
      const page = await create();
      const peer = ['leave', 'local'].includes(intent) ? await create('classic') : null;
      if (peer) await joinPair(page, peer);
      await queue(page, 3);
      await start(page);
      const victim = peer && await peer.evaluate(() => window.listeningQA().audioStatus.state === 'recovering-source') ? peer : page;
      const healthy = peer && (victim === peer ? page : peer);
      await victim.waitForFunction(() => window.listeningQA().audioStatus.state === 'recovering-source', null, { timeout: 3000 });
      result.before = await snapshot(victim);
      if (intent === 'pause') await victim.locator('.ms-mini-play').click();
      if (intent === 'leave') await victim.evaluate(() => window.listeningQA().store.leaveRoom().then(() => null));
      if (intent === 'local') await victim.evaluate(() => window.listeningQA().store.pauseLocalRoom());
      if (intent === 'next') await victim.locator('.ms-mini-next').click();
      await wait(2900);
      result.after = await snapshot(victim);
      result.resolved = recovered;
      if (healthy) {
        await playing(healthy);
        result.peer = await snapshot(healthy);
        assert.equal(result.peer.version, result.before.version);
      }
      if (intent === 'next') {
        await playing(victim, 1);
        assert.notEqual(result.before.track, result.after.track);
      } else {
        if (intent === 'leave') assert.equal(result.after.scope, 'solo');
        assert.equal(result.after.paused, true);
      }
    });
  }

  await run('rejoin-after-peer-skip', {}, async (create, result) => {
    const host = await create('classic');
    const guest = await create();
    await joinPair(host, guest);
    await queue(host, 3);
    await start(host);
    await Promise.all([playing(host), playing(guest)]);
    await guest.evaluate(() => window.listeningQA().store.voteSkip().then(() => null));
    await offline(guest);
    result.before = await snapshot(guest);
    await host.evaluate(() => window.listeningQA().store.voteSkip().then(() => null));
    await playing(host, 1);
    await online(guest);
    await playing(guest, 1);
    result.peer = await snapshot(host);
    result.after = await snapshot(guest);
    assert.equal(result.after.track, result.peer.track);
    assert.equal(result.after.version, result.peer.version);
  });

  await run('another-login-plays-independently', {}, async (create, result) => {
    const original = await create();
    await queue(original, 2);
    await start(original);
    await playing(original);
    const next = await create('classic', '中断巡检0', false);
    await offline(original);
    result.before = await snapshot(original);
    // Two logins share a library, but the current web client has independent solo queues.
    const initial = await snapshot(next);
    assert.equal(initial.track, null);
    assert.equal(initial.paused, true);
    await next.evaluate(async () => {
      const { store } = window.listeningQA();
      const { tracks } = await store.searchTracks('fixture', { platform: 'bilibili' });
      await store.addTrack(tracks[1].id);
    });
    await next.locator('.ms-mini-play').click();
    await playing(next, 1);
    await online(original);
    await playing(original, 0);
    result.after = await snapshot(original);
    result.peer = await snapshot(next);
    assert.equal(result.after.track, result.before.track);
    assert.notEqual(result.after.track, result.peer.track);
    assert.equal(result.after.paused, false);
    assert.equal(result.peer.paused, false);
    await next.locator('.ms-mini-play').click();
    await next.waitForFunction(() => window.listeningQA().audio.audio.paused);
    await playing(original, 0);
  });
} finally { await browser.close(); }
if (results.some(r => !r.passed)) process.exitCode = 1;
