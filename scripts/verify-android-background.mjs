// Isolated, signed-in QA emulator on the Home tab. Use serve-android-continuity.mjs
// and verify-android-session.mjs first. No changes to device Wi-Fi or system volume.
// node scripts/verify-android-background.mjs <file.json> emulator-NNNN <mode> [glass|classic]
// Use 90 s songs except for natural (18 s). Each run picks a fresh result.
// TONGPIN_QA_TRACE=1 also records bounded, sanitized diagnostics including drift corrections.
// Optional TONGPIN_QA_FOREGROUND_SECONDS=35 observes later heartbeat clock samples. Use 180 s songs.
// TONGPIN_QA_STRICT=1 rejects extra seeks and source reloads during fully buffered recovery.
// TONGPIN_QA_DRAIN=open|hung requires a matching server, double and wav44.
// Check that the *second* reconnect actually follows a buffer underrun.
// TONGPIN_QA_REPEAT_START=1 with trace + natural re-emits the same room snapshot
// on the next element play event, before its playing event confirms output.
// Only for a baseline predating automatic search dismissal, TONGPIN_QA_MANUAL_CLOSE=1
// permits a manual close *after* confirming playback. Record it separately from network recovery.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';

const [file, serial, mode = 'cycle', material = 'glass'] = process.argv.slice(2);
const drain = process.env.TONGPIN_QA_DRAIN;
if (drain) assert.ok(mode === 'double' && ['open', 'hung'].includes(drain) && process.env.TONGPIN_QA_TRACE === '1');
const repeatStart = process.env.TONGPIN_QA_REPEAT_START === '1';
if (repeatStart) assert.ok(mode === 'natural' && process.env.TONGPIN_QA_TRACE === '1');
const observeSeconds = Number(process.env.TONGPIN_QA_FOREGROUND_SECONDS || 7);
assert.ok(Number.isInteger(observeSeconds) && observeSeconds >= 7 && observeSeconds <= 60);
const modes = { cycle: [2100, 7300, 2100, 7300, 2100, 7300], double: [29800, 29800],
  'pause-early': [7300], 'pause-late': [7300], key: [40500], open: [40500], natural: [] };
assert.ok(file && Object.hasOwn(modes, mode));
assert.match(serial, /^emulator-\d+$/);
assert.ok(['glass', 'classic'].includes(material));
const app = 'xyz.otisuki.tongpin.weakqa';
const shell = (...args) => execFileSync('adb', ['-s', serial, 'shell', ...args], { encoding: 'utf8' }).trim();
const key = n => shell('input', 'keyevent', String(n));
const command = action => shell('cmd', 'media_session', 'dispatch', action);
const foreground = () => shell('dumpsys', 'activity', 'activities').split('\n')
  .some(line => line.includes('ResumedActivity') && line.includes(app + '/'));
const awake = () => shell('dumpsys', 'power').includes('mWakefulness=Awake');
function service() {
  const text = shell('dumpsys', 'activity', 'services', app).split(' * ServiceRecord')
    .find(s => s.includes('.RoomMediaService')) || '';
  const media = shell('dumpsys', 'media_session').split('TongpinRoom').find(s => s.includes('PlaybackState {state=')) || '';
  return { active: /isForeground=true\b/.test(text), starts: Number(text.match(/startForegroundCount=(\d+)/)?.[1] || 0),
    state: media.match(/PlaybackState \{state=([A-Z_0-9]+)/)?.[1] };
}
function wake() {
  if (!awake()) { key(224); shell('wm', 'dismiss-keyguard'); }
  if (!foreground()) shell('am', 'start', '-W', '-n', app + '/xyz.otisuki.tongpin.MainActivity');
}
assert.equal(shell('getprop', 'ro.kernel.qemu'), '1');
assert.ok(foreground() && awake());
const { chromium } = await import('playwright').catch(() => import(pathToFileURL(process.env.TONGPIN_PLAYWRIGHT ||
  join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs'))));
const browser = await chromium.connectOverCDP('http://127.0.0.1:45200', { noDefaults: true });
const page = browser.contexts().flatMap(c => c.pages()).find(p => p.url() === 'https://127.0.0.1:4197/music/');
assert.ok(page);
page.setDefaultTimeout(20000);
const net = await page.context().newCDPSession(page);
const result = { mode, material, release: shell('getprop', 'ro.build.version.release'), webview: browser.version(),
  outages: [], writes: [], errors: [], ok: false };
const save = () => writeFile(file, JSON.stringify(result, null, 2) + '\n');
page.on('pageerror', e => result.errors.push(e.name));

// Optional parallel copy of existing client diagnostics for a single QA
// run. Preserve the original handler. Never copy account or request data.
async function trace() {
  await page.evaluate(async repeatStart => {
    const { RoomClient } = await import('./room-client.js');
    const previous = RoomClient.prototype.reportDiagnostic;
    const rows = [];
    const tracks = new Map();
    let client;
    const token = value => typeof value === 'string' && /^[a-z0-9_.-]{1,64}$/i.test(value) ? value : undefined;
    function record(type, data) {
      if (rows.length < 1600 && /^(user-action|room-state|room-sync|http-result|sse-.+|media-.+|source-.+|playback-stall|drift-correction|clock-sample)$/.test(type)) {
        client = this;
        const state = this.getPlaybackState();
        const a = document.querySelector('#client-audio');
        const id = data.trackId || state.currentId;
        if (id && !tracks.has(id)) tracks.set(id, 'T' + (tracks.size + 1));
        const buffered = a?.buffered;
        let ahead = 0;
        for (let i = 0; i < buffered?.length; i++) {
          if (buffered.start(i) <= a.currentTime && a.currentTime <= buffered.end(i)) ahead = buffered.end(i) - a.currentTime;
        }
        rows.push({ at: Date.now(), type, action: token(data.action), code: token(data.code),
          track: tracks.get(id), revision: data.revision ?? state.revision, version: data.playbackVersion ?? state.playbackVersion,
          connected: data.connected ?? state.connected, intended: data.playing ?? state.playing,
          expected: data.expectedPosition, drift: data.drift, rate: data.playbackRate, trusted: state.clockTrusted,
          status: Number.isFinite(data.status) ? data.status : undefined,
          t: a?.currentTime, ahead: data.bufferedAhead ?? ahead, ready: a?.readyState, paused: a?.paused,
          seeking: a?.seeking, hidden: document.hidden });
      }
    }
    RoomClient.prototype.reportDiagnostic = function (type, data = {}) {
      try { record.call(this, type, data); } catch { /* Keep optional measurements isolated from playback. */ }
      return previous.call(this, type, data);
    };
    window.qaClock = () => client && ({ trusted: client.getPlaybackState().clockTrusted, expected: client.getExpectedPosition() });
    if (repeatStart) window.qaRepeatStart = () => client._emit();
    window.finishQaTrace = () => {
      RoomClient.prototype.reportDiagnostic = previous;
      delete window.qaClock;
      delete window.qaRepeatStart;
      return rows;
    };
  }, repeatStart);
}

async function tap(locator) {
  await locator.waitFor();
  await locator.evaluate(b => b.scrollIntoView({ block: 'center', behavior: 'instant' }));
  await wait(580);
  const point = await locator.evaluate(b => {
    const rect = b.getBoundingClientRect();
    const xy = [rect.x + rect.width / 2, rect.y + rect.height / 2];
    if (!b.contains(document.elementFromPoint(...xy))) throw Error('Covered QA tap');
    return xy.map(n => String(Math.round(n * devicePixelRatio)));
  });
  assert.ok(foreground());
  shell('input', 'tap', ...point);
}

async function chooseSong() {
  await page.locator('body.session-active').waitFor();
  await page.evaluate(async mode => (await import('./theme.js')).setAppearance(mode), material);
  await page.waitForFunction(mode => document.documentElement.hasAttribute('data-tongpin-glass') === (mode === 'glass'), material);
  await wait(1000);
  await page.locator('.ms-tabs [data-ms-tab=home]').click();
  const take = page.locator('.ms-home-page .listening-continue');
  if (await take.isVisible()) { await tap(take); await take.waitFor({ state: 'hidden' }); }
  await tap(page.locator('.listening-search:visible').first());
  const input = page.locator('#song-search');
  await input.fill('巡检');
  await input.press('Enter');
  const rows = page.locator('#search-results .search-result');
  await rows.nth(4).waitFor();
  await wait(1150);
  if (shell('dumpsys', 'input_method').includes('mInputShown=true')) { key(4); await wait(1000); }
  const eligible = rows.filter({ hasNot: page.locator('[data-action=solo-next][disabled]') });
  await tap(eligible.first().locator('[data-action=solo-play]'));
  await page.waitForFunction(() => {
    const a = document.querySelector('#client-audio');
    return a && !a.paused && a.currentTime > .25 && a.currentTime < 10 && a.readyState >= 3;
  });
  const open = page.locator('#search-dialog[open]');
  if (process.env.TONGPIN_QA_MANUAL_CLOSE === '1') {
    await wait(900);
    result.manualClose = await open.isVisible();
    if (result.manualClose) await tap(open.locator('[data-action=close-dialog]').first());
  }
  await open.waitFor({ state: 'detached' });
  if (mode !== 'natural') return;
  await tap(page.locator('.listening-search:visible').first());
  await input.fill('巡检');
  await input.press('Enter');
  await rows.nth(3).waitFor();
  await wait(950);
  if (shell('dumpsys', 'input_method').includes('mInputShown=true')) { key(4); await wait(1000); }
  const button = eligible.first().locator('[data-action=solo-next]');
  result.nextTitle = await eligible.first().locator('.song-name').textContent();
  await tap(button);
  await wait(850);
  await tap(page.locator('#search-dialog [data-action=close-dialog]').first());
}

async function setOffline(offline) {
  const response = await fetch('http://127.0.0.1:45201/audit-offline-server?unavailable=' + (offline ? 1 : 0), { method: 'POST' });
  assert.equal(response.status, 204);
  await net.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
    connectionType: offline ? 'none' : 'wifi' });
}
const probe = () => page.evaluate(async () => {
  try { return (await fetch('./api/audit-mobile-check?' + Date.now(), { cache: 'no-store' })).status; }
  catch { return 'unreachable'; }
});
const sample = () => page.evaluate(() => {
  const a = document.querySelector('#client-audio');
  const data = window.qaRecovery;
  return { at: Date.now(), hidden: document.hidden, online: navigator.onLine, t: a.currentTime, paused: a.paused,
    ...window.qaClock?.(),
    ready: a.readyState, seeking: a.seeking, same: a === data.element && a.currentSrc === data.source,
    buffered: a.buffered.length ? a.buffered.end(a.buffered.length - 1) - a.currentTime : 0,
    pauses: data.events.filter(e => e[0] === 'pause').length,
    control: document.querySelector('.ms-mini-play')?.getAttribute('aria-label') };
});
async function advancing(row) {
  let previous = await sample(), count = 0;
  if (drain) row.samples = [previous];
  for (let i = 0; i < 55; ++i) {
    await wait(130);
    const next = await sample();
    if (drain) row.samples.push(next);
    if (next.pauses > row.during.pauses + 5) break;
    count = !next.paused && !previous.paused && !next.seeking && next.ready >= 3
      && next.t > previous.t + .02 && next.t - previous.t < .8 ? count + 1 : 0;
    if (count >= 2) { row.resumeMs = Date.now() - row.resumeFrom; return next; }
    previous = next;
  }
  return sample();
}

try {
  await net.send('Network.enable');
  await setOffline(false);
  if (process.env.TONGPIN_QA_TRACE === '1') await trace();
  await chooseSong();
  await page.evaluate(() => {
    const a = document.querySelector('#client-audio');
    const qa = window.qaRecovery = { element: a, source: a.currentSrc, controller: new AbortController(),
      original: window.TongpinMediaCommand, events: [] };
    if (window.qaRepeatStart) a.addEventListener('play', () => {
      if (qa.repeated || a.currentSrc === qa.source) return;
      qa.repeated = true;
      qa.events.push(['repeat-state', Date.now(), Math.round(a.currentTime * 1000)]);
      window.qaRepeatStart();
    }, { signal: qa.controller.signal });
    document.addEventListener('visibilitychange', () => {
      qa.events.push([document.hidden ? 'hidden' : 'visible', Date.now(), Math.round(a.currentTime * 1000)]);
    }, { signal: qa.controller.signal });
    for (const type of ['pause', 'playing', 'waiting', 'seeking', 'seeked', 'loadstart', 'ended', 'error', 'offline', 'online']) {
      const target = ['offline', 'online'].includes(type) ? window : a;
      target.addEventListener(type, () => qa.events.push([type, Date.now(), Math.round(a.currentTime * 1000)]),
        { signal: qa.controller.signal });
    }
    window.TongpinMediaCommand = (action, ...args) => {
      qa.events.push(['android', Date.now(), action]);
      return qa.original(action, ...args);
    };
  });
  page.on('request', r => {
    if (r.method() !== 'POST' || new URL(r.url()).pathname !== '/music/api/room') return;
    const kind = r.postDataJSON()?.action;
    if (['pause', 'play', 'select', 'next', 'seek', 'ended'].includes(kind)) result.writes.push(kind);
  });
  const healthy = result.probe = await probe();
  assert.ok([204, 404].includes(healthy));
  result.first = await sample();
  key(3);
  await wait(1450);
  key(223);
  await wait(2100);
  result.asleep = await sample();
  assert.ok(!awake() && result.asleep.hidden && !result.asleep.paused && result.asleep.t > result.first.t + 1.5);
  for (const ms of modes[mode]) {
    const intentional = mode.startsWith('pause-');
    const explicit = intentional || mode === 'key' || mode === 'open';
    const row = { ms, before: await sample(), start: service() };
    result.outages.push(row);
    assert.ok(!awake() && row.before.online && row.before.hidden && !row.before.paused);
    await setOffline(true);
    row.down = await probe();
    assert.ok(row.down === 503 || row.down === 'unreachable');
    if (intentional) {
      const at = mode === 'pause-early' ? 1100 : 5700;
      await wait(at);
      row.atPause = service();
      command('pause');
      await wait(ms - at);
    } else await wait(ms);
    row.during = await sample();
    row.serviceDuring = service();
    row.available = row.resumeFrom = Date.now();
    await setOffline(false);
    row.up = await probe();
    assert.equal(row.up, healthy);
    if (drain && result.outages.length === 2) {
      result.drain = drain;
      // A separate, uncached range request must succeed at the new target.
      // It must not fill the original decoder's cache or change its position.
      row.range = await page.evaluate(async () => {
        const name = new URL(window.qaRecovery.source).pathname.split('/').pop();
        if (!/^tone-[01]\.wav$/.test(name)) return null;
        const start = 44 + 65 * 44100 * 2;
        const r = await fetch('./' + name + '?range-probe', {
          cache: 'no-store', headers: { Range: `bytes=${start}-${start + 1023}` }, signal: AbortSignal.timeout(2000)
        });
        return { status: r.status, length: (await r.arrayBuffer()).byteLength, at: Date.now() };
      });
      assert.ok(row.range?.status === 206 && row.range.length === 1024);
    }
    if (explicit) {
      row.held = [];
      for (let j = 0; j < 15; ++j) { await wait(500); row.held.push(await sample()); }
      row.beforeCommand = service();
      row.resumeFrom = Date.now();
      if (mode === 'open') wake();
      else command('play');
    }
    row.after = await advancing(row);
    row.serviceAfter = service();
    row.addedPauses = row.during.pauses - row.before.pauses;
    row.pass = row.during.hidden && !row.during.online && row.after.online && row.after.same && !!row.resumeMs
      && row.after.hidden === (mode !== 'open') && !row.after.paused && row.after.pauses === row.during.pauses
      && (ms < 3000 ? row.during.t > row.before.t + 1.5 && row.addedPauses === 0 : row.during.paused && row.addedPauses === 1)
      && (explicit ? !row.beforeCommand.active && row.held.every(s => s.paused && s.pauses === row.during.pauses)
        : row.start.active && row.serviceDuring.active)
      && row.serviceAfter.active;
    console.log(ms, row.addedPauses, row.resumeMs, row.pass);
    await save();
    // A listener can recover once even after losing the service. Preserve
    // that failure, but exercise another outage if the clock is still live.
    if (!row.resumeMs || !row.after.same || row.after.paused) break;
    await wait(900);
  }
  assert.ok(result.outages.length === modes[mode].length && result.outages.every(r => r.pass),
    'Unexpected output, paused clock, loss of active service or stale restart');
  if (drain) {
    const row = result.outages[1];
    assert.ok(row.before.buffered > .25 && row.before.buffered < 5 && row.during.ready < 3
      && row.during.buffered <= .3 && row.during.t > row.before.t + .2);
    assert.ok(Math.abs(row.after.t - row.after.expected) < 1 && row.after.t > 60);
  }
  if (mode === 'natural') {
    await page.waitForFunction(title => {
      const a = document.querySelector('#client-audio');
      return document.querySelector('.ms-mini')?.innerText.includes(title) && !a.paused
        && !a.seeking && a.currentTime > .2 && a.currentTime < 7 && a.readyState >= 3;
    }, result.nextTitle, { polling: 150, timeout: 26000 });
    result.next = await sample();
    result.nextService = service();
    if (repeatStart) {
      const events = await page.evaluate(() => window.qaRecovery.events.map(e => e[0]));
      const index = events.indexOf('repeat-state');
      assert.ok(events.includes('ended') && index > events.indexOf('ended') && events.indexOf('playing', index) > index);
    }
    assert.ok(!awake() && result.next.hidden && !result.next.same && result.nextService.active);
    assert.equal(result.next.t < result.asleep.t, true);
    assert.deepEqual(result.writes, ['ended']);
  } else assert.deepEqual(result.writes, []);
  const last = await sample();
  wake();
  // Observe long enough for the first foreground drift sample to settle.
  if (process.env.TONGPIN_QA_TRACE === '1') {
    result.foreground = [];
    for (let i = 0; i < observeSeconds * 4; ++i) { await wait(250); result.foreground.push(await sample()); }
  } else await wait(2150);
  result.end = await sample();
  assert.ok(foreground() && !result.end.paused && result.end.t > last.t + .5);
  assert.deepEqual(result.errors, []);
  const commands = await page.evaluate(() => window.qaRecovery.events.filter(e => e[0] === 'android').map(e => e[2]));
  assert.deepEqual(commands, mode.startsWith('pause-') ? ['pause', 'play'] : mode === 'key' ? ['play'] : []);
  if (mode !== 'natural' && process.env.TONGPIN_QA_STRICT === '1') {
    const events = await page.evaluate(() => window.qaRecovery.events.map(e => e[0]));
    const starts = events.flatMap((type, i) => type === 'offline' ? [i] : []);
    assert.equal(starts.length, result.outages.length);
    assert.ok(!events.includes('loadstart') && result.end.same && !result.end.hidden);
    for (const [index, start] of starts.entries()) {
      const row = result.outages[index];
      row.seeks = events.slice(start, starts[index + 1]).filter(type => type === 'seeking').length;
      assert.ok(row.seeks <= row.addedPauses, 'Redundant seek after reconnect or visibility change');
    }
    if (result.foreground) {
      assert.ok(result.foreground.every(s => s.same && !s.paused && !s.hidden));
      const first = result.foreground[0];
      assert.ok(result.end.t - first.t >= (result.end.at - first.at) / 1000 - .5, 'Foreground clock stopped');
    }
  }
  result.ok = true;
} finally {
  await setOffline(false).catch(() => {});
  if (process.env.TONGPIN_QA_TRACE === '1') {
    result.timeline = await page.evaluate(() => {
      const rows = window.finishQaTrace?.();
      delete window.finishQaTrace;
      return rows;
    }).catch(() => []);
  }
  result.events = await page.evaluate(() => {
    const qa = window.qaRecovery;
    if (!qa) return [];
    qa.controller.abort();
    window.TongpinMediaCommand = qa.original;
    delete window.qaRecovery;
    return qa.events;
  }).catch(() => []);
  await net.detach().catch(() => {});
  wake();
  await save();
  await browser.close();
}
