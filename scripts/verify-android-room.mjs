// Start a fresh serve-android-continuity.mjs with 180 s songs, then sign in
// with verify-android-session.mjs. Only the disposable loopback QA emulator.
// node scripts/verify-android-room.mjs <result.json> emulator-NNNN [night|classic]
// Set TONGPIN_QA_STARTUP_OUTAGE=1 on both scripts for one interrupted
// source refresh before the regular room heartbeat. Use a fresh server per run.
// Or use 325 s continuous AAC tones, with TONGPIN_QA_CONTINUOUS=1 and
// TONGPIN_QA_AUDIO=aac on the fixture. Pass an additional solo|room and
// 3660 here for the screen-off run. Only use the disposable debug emulator.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, joinPair, queue, start } from './qa/listening-fixture.mjs';

const [file, serial, material = 'night', endurance, seconds = '3660'] = process.argv.slice(2);
if (endurance) assert.ok(['solo', 'room'].includes(endurance) && Number.isInteger(+seconds) && +seconds >= 30);
assert.ok(file && /^emulator-\d+$/.test(serial) && ['night', 'classic'].includes(material));
const app = 'xyz.otisuki.tongpin.weakqa';
const shell = (...args) => execFileSync('adb', ['-s', serial, 'shell', ...args], { encoding: 'utf8' }).trim();
const key = n => shell('input', 'keyevent', String(n));
const awake = () => shell('dumpsys', 'power').includes('mWakefulness=Awake');
const foreground = () => shell('dumpsys', 'activity', 'activities').split('\n')
  .some(s => s.includes('ResumedActivity') && s.includes(app + '/'));
const service = () => shell('dumpsys', 'activity', 'services', app).split(' * ServiceRecord')
  .some(s => s.includes('.RoomMediaService') && s.includes('isForeground=true'));
assert.equal(shell('getprop', 'ro.kernel.qemu'), '1');
assert.ok(awake() && foreground());

const { chromium } = await import('playwright').catch(() => import(pathToFileURL(process.env.TONGPIN_PLAYWRIGHT ||
  join(homedir(), '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs'))));
const origin = 'https://127.0.0.1:4197';
const fixture = 'http://127.0.0.1:45201';
const site = origin + '/music/';
const mobile = await chromium.connectOverCDP('http://127.0.0.1:45200', { noDefaults: true });
const device = mobile.contexts().flatMap(c => c.pages()).find(p => p.url() === site);
assert.ok(device);
const net = await device.context().newCDPSession(device);
const chrome = await browserFor('chromium');
const host = await chrome.newPage({ ignoreHTTPSErrors: true, extraHTTPHeaders: { 'x-tongpin-qa-peer': 'desktop' } });
const result = { material, webview: mobile.version(), chrome: chrome.version(), stages: [], events: {}, writes: [],
  audio: process.env.TONGPIN_QA_AUDIO === 'aac' ? 'm4a' : 'wav', errors: [], checks: [], ok: false };
const save = () => writeFile(file, JSON.stringify(result, null, 2) + '\n');
let label = 'setup';
const check = (name, passed) => result.checks.push({ stage: label, name, passed: Boolean(passed) });

async function signIn() {
  const username = '对照听众' + randomBytes(3).toString('hex');
  const password = randomBytes(13).toString('hex');
  const registration = await host.request.post(site + 'api/register?space=solo', {
    headers: { origin }, data: { username, password, confirmPassword: password },
  });
  assert.equal(registration.status(), 200);
  await host.goto(site);
  const accept = host.locator('[data-usage=accept]');
  if (await accept.isVisible()) await accept.click();
  await host.locator('#username').fill(username);
  await host.locator('#account-password').fill(password);
  await host.locator('#login-form button[type=submit]').click();
  await host.locator('body.session-active').waitFor();
}

// Observe the existing live client, including the packaged WebView using
// its own app.js. Restore its method on the very first sample.
async function watch(page, key) {
  page.setDefaultTimeout(15000);
  page.on('pageerror', e => result.errors.push([key, e.name]));
  page.on('request', r => {
    if (new URL(r.url()).pathname !== '/music/api/room' || r.method() !== 'POST') return;
    const { action: kind, currentId, playbackVersion } = r.postDataJSON() || {};
    if (/^(play|pause|vote|seek|select|next|ended|enqueue|remove|clear)$/.test(kind)) {
      result.writes.push({ key, label, kind, at: Date.now(), ...(kind === 'ended' && endurance ? {
        track: Number(currentId?.match(/^netease:481(\d\d)$/)?.[1]) || null,
        version: playbackVersion,
      } : {}) });
    }
  });
  await page.evaluate(async theme => {
    const { RoomClient } = await import('./room-client.js');
    const inspect = RoomClient.prototype.getPlaybackState;
    RoomClient.prototype.getPlaybackState = function () {
      RoomClient.prototype.getPlaybackState = inspect;
      window.listeningQA = () => ({ store: this });
      return inspect.call(this);
    };
    (await import('./theme.js')).setTheme(theme === 'night' ? 'night' : 'blue');
  }, key === 'device' ? material : material === 'classic' ? 'night' : 'classic');
  await page.waitForFunction(() => window.listeningQA?.().store);
  await page.evaluate(() => {
    const audio = document.querySelector('#client-audio');
    const controller = new AbortController();
    const events = [];
    window.qaRoom = { controller, events };
    for (const type of ['seeking', 'waiting', 'playing', 'pause', 'ended', 'loadstart', 'error', 'offline', 'online']) {
      const subject = ['offline', 'online'].includes(type) ? window : audio;
      subject.addEventListener(type, () => {
        const state = window.listeningQA().store.getPlaybackState();
        events.push({ type, at: Date.now(), t: Math.round(audio.currentTime * 1000),
          version: state.playbackVersion, hidden: document.hidden, online: navigator.onLine });
      }, { signal: controller.signal });
    }
  });
}

async function cut(offline) {
  const res = await fetch(fixture + '/audit-offline-server?target=device&unavailable=' + Number(offline), { method: 'POST' });
  assert.equal(res.status, 204);
  await net.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1,
    connectionType: offline ? 'none' : 'wifi' });
}

const probe = p => p.evaluate(async () => {
  try { return (await fetch('./api/audit-mobile-check?' + Date.now(), { cache: 'no-store' })).status; }
  catch { return 0; }
});
const sample = p => p.evaluate(ext => {
  const { store } = window.listeningQA();
  const a = document.querySelector('#client-audio');
  const s = store.getState();
  const state = store.getPlaybackState();
  const ms = value => Math.round(value * 1000);
  const id = value => Number(value?.match(/^netease:481(\d\d)$/)?.[1]) || null;
  const current = id(s.currentId);
  const title = document.querySelector(s.playbackScope === 'solo' ? '.ms-mini-meta strong' : '.ms-current-title-text')?.textContent;
  const events = window.qaRoom.events;
  const count = name => events.filter(r => r.type === name).length;
  return { at: Date.now(), t: ms(a.currentTime), target: ms(store.getExpectedPosition()), current,
    queue: s.queue.map(id), version: state.playbackVersion, room: Boolean(state.joinedRoomId), members: state.members.length,
    votes: s.votes.length, threshold: s.threshold, scope: s.playbackScope, observed: ms(s.outputElapsed),
    localPause: state.localRoomPaused, handoff: s.soloNeedsTakeover,
    connected: state.connected, intended: state.playing, trusted: state.clockTrusted,
    hidden: document.hidden, online: navigator.onLine, ready: a.readyState, paused: a.paused, muted: a.muted, seeking: a.seeking,
    sourceOk: current > 0 && a.currentSrc.endsWith('/tone-' + (current % 2) + '.' + ext),
    titleOk: title === '巡检曲目 ' + current,
    buffered: a.buffered.length ? ms(a.buffered.end(a.buffered.length - 1) - a.currentTime) : 0,
    pauses: count('pause'), seeks: count('seeking'), loads: count('loadstart') };
}, result.audio);
const both = async () => {
  const at = Date.now();
  const [a, b] = await Promise.all([device, host].map(sample));
  return { at, cost: Date.now() - at, a, b };
};
const healthy = v => v.room && v.online && v.connected && v.intended && v.ready >= 3 && !v.paused && !v.muted
  && !v.seeking && v.sourceOk && v.titleOk;
const same = ({ a, b }) => a.current === b.current && a.version === b.version && JSON.stringify(a.queue) === JSON.stringify(b.queue);
const active = row => healthy(row.a) && healthy(row.b) && same(row);
const events = async p => p.evaluate(() => window.qaRoom?.events || []);


function drift(rows) {
  const values = [];
  for (let i = 1; i < rows.length; i++) {
    const current = rows[i], previous = rows[i - 1];
    if (current.cost > 80 || previous.cost > 80 || !active(current) || !active(previous)) continue;
    if (current.a.version !== previous.a.version) continue;
    const elapsed = current.at - previous.at;
    if (elapsed > 500 || !['a', 'b'].every(k => Math.abs(current[k].t - previous[k].t - elapsed) < 80)) continue;
    values.push(Math.abs(current.a.t - current.b.t));
  }
  values.sort((a, b) => a - b);
  return { n: values.length, p95: values[Math.ceil(values.length * .95) - 1], max: values.at(-1) };
}

async function measure(stage, ms = 0) {
  label = stage;
  const report = { stage, ms, before: await both(), offline: [], after: [] };
  result.stages.push(report);
  if (ms) {
    if (stage === 'vote') {
      wake();
      await wait(1500);
      await device.locator('.ms-room-hero .ms-vote').click();
      await wait(400);
      const firstVote = await sample(host);
      check('first vote kept the current song', firstVote.current === 1 && firstVote.votes === 1 && firstVote.threshold === 2);
      await lock();
      report.before = await both();
    }
    await cut(true);
    report.downAt = Date.now();
    const probeResults = report.downCodes = await Promise.all([device, host].map(probe));
    check('only device unreachable', [0, 503].includes(probeResults[0]) && probeResults[1] === 204);
    let changed = false;
    while (Date.now() - report.downAt < ms) {
      const elapsed = Date.now() - report.downAt;
      if (!changed && elapsed >= 5750 && ['seek', 'vote'].includes(stage)) {
        changed = true;
        report.command = Date.now();
        if (stage === 'seek') await host.evaluate(() => window.listeningQA().store.seek(74));
        else await host.locator('.ms-room-hero .ms-vote').click();
      }
      report.offline.push(await both());
      await wait(Math.min(200, Math.max(0, ms - (Date.now() - report.downAt))));
    }
    report.service = service();
    report.available = Date.now();
    await cut(false);
    report.upCodes = await Promise.all([device, host].map(probe));
    check('both reachable', report.upCodes.every(code => code === 204));
    const last = report.offline.at(-1);
    check('screen off, stable peer', !awake() && last.a.hidden && report.offline.every(r => healthy(r.b) || r.at >= report.command));
    check('outage state', !last.a.online && last.a.paused === (ms > 5000));
    check('background service held', report.service);
  }
  const start = report.available || Date.now();
  let count = 0, previous;
  while (Date.now() - start < 10000) {
    const s = await both();
    report.after.push(s);
    count = previous && active(previous) && active(s) && s.a.t - previous.a.t >= 25
      && s.a.t - previous.a.t < 500 && previous.a.version === s.a.version ? count + 1 : 0;
    if (count >= 2 && !report.resumeMs) report.resumeMs = Date.now() - start;
    previous = s;
    await wait(150);
  }
  const end = report.after.at(-1);
  report.delta = drift(report.after);
  check('moving same-version clocks', Boolean(report.resumeMs) && report.delta.n >= 12);
  const advanced = stage === 'vote' || stage === 'visible';
  check('end state, title and tone', active(end) && end.a.current === (advanced ? 2 : 1));
  check('room retained', [end.a, end.b].every(v => v.scope === 'room' && v.members === 2 && v.votes === 0
    && v.threshold === 2 && !v.handoff && !v.localPause));
  check('expected playback version', end.a.version === report.before.a.version + Number(stage === 'seek' || stage === 'vote'));
  check('queue order', end.a.queue.join(',') === (advanced ? '3,4' : '2,3,4'));
  if (ms && stage !== 'vote') {
    check('peer not interrupted', report.before.b.pauses === end.b.pauses && report.before.b.loads === end.b.loads);
    check('only necessary device pauses and seeks', end.a.loads === report.before.a.loads
      && end.a.pauses - report.before.a.pauses === Number(ms > 5000)
      && end.a.seeks - report.before.a.seeks <= Number(ms > 5000));
    if (stage === 'seek') check('new seek', end.a.t > 80000 && end.a.version > report.before.a.version);
  }
  if (stage === 'vote') check('both changed source once', end.b.loads - report.before.b.loads === 1
    && end.a.loads - report.before.a.loads === 1);
  console.log(stage, report.resumeMs, report.delta, result.checks.filter(c => !c.passed).map(c => c.name));
  await save();
}

async function lock() {
  key(3);
  await wait(1450);
  key(223);
  await wait(2300);
  check('locked', !awake() && service());
}
function wake() {
  if (!awake()) { key(224); shell('wm', 'dismiss-keyguard'); }
  if (!foreground()) shell('am', 'start', '-W', '-n', app + '/xyz.otisuki.tongpin.MainActivity');
}
try {
  await net.send('Network.enable');
  await cut(false);
  await signIn();
  await Promise.all([watch(host, 'host'), watch(device, 'device')]);
  if (process.env.TONGPIN_QA_STARTUP_OUTAGE === '1') {
    assert.ok(!endurance);
    const { verifyStartupOutage } = await import('./qa/android-startup-outage.mjs');
    await verifyStartupOutage({ host, device, result, fixture, both, active, check, save, events,
      setPhase: phase => { label = phase; } });
  } else if (endurance) {
    const { verifyScreenOff } = await import('./qa/android-endurance.mjs');
    await verifyScreenOff({ seconds: +seconds, scope: endurance, file, result, save, device, host,
      sample, events, awake, service, foreground, lock, wake, check, setPhase: phase => { label = phase; } });
  } else {
    await verifyOutages();
  }
  check('runtime', !result.errors.length);
  result.ok = result.checks.every(r => r.passed);
  if (!result.ok) process.exitCode = 1;
} finally {
  await cut(false).catch(() => {});
  wake();
  for (const [key, p] of [['device', device], ['host', host]]) {
    result.events[key] = await events(p).catch(() => []);
    await p.evaluate(() => {
      window.qaRoom?.controller.abort();
      delete window.qaRoom;
      delete window.listeningQA;
    }).catch(() => {});
  }
  await save();
  await net.detach();
  await chrome.close();
  await mobile.close();
}

async function verifyOutages() {
  await joinPair(host, device);
  await queue(host, 4, 'netease');
  await start(host);
  await Promise.all([device, host].map(p => p.waitForFunction(() => {
    const a = document.querySelector('#client-audio');
    return a && a.currentTime > .5 && !a.paused && a.readyState >= 3;
  })));
  await measure('initial');
  await lock();
  await measure('brief', 2100);
  await measure('long', 8200);
  await measure('seek', 8200);
  await measure('vote', 8200);
  wake();
  await wait(1600);
  await measure('visible');
  check('foreground', awake() && foreground() && !result.stages.at(-1).after.at(-1).a.hidden);
  check('no unsolicited controls', result.writes.filter(r => r.label !== 'setup')
    .map(r => r.key + '/' + r.kind).join(',') === 'host/seek,device/vote,host/vote');
}
