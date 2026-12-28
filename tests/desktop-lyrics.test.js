import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { desktopTimeline, desktopLine } from '../public/desktop-lyrics-clock.js';
import { LyricsPage } from '../public/lyrics-page.js';
import { allowsDesktopLyrics, validFrame, createDesktopLyrics } from '../server/desktop-lyrics.js';
import { createLocalServer } from '../server/local-server.js';

const both = { bilingual: true, highlight: true };
const data = {
  lrc: '[00:01]早安世界\n[00:05]晚安\n[00:10]下午',
  translation: '[00:01.10]Morning\n[00:05.20]Wrong stamp\n[00:10]下午',
  wordLyrics: { format: 'yrc', text: '[1000,4000](1000,500,0)早(1900,100,0)安(3100,1200,0)世界' },
};
const frame = { text: '晨光', translation: 'Light', highlight: 1, pinned: true, locked: false,
  pass: false, color: '#aaff00', size: 30 };

test('real word timestamps, translation alignment, seek both ways and toggles', () => {
  const timeline = desktopTimeline(data);
  const at = (seconds, settings = both) => desktopLine(timeline, seconds, 18, settings);
  assert.equal(at(0).highlight, 0);
  assert.equal(at(1.85).highlight, 1);
  assert.equal(at(1.95).highlight, 2);
  assert.deepEqual(at(3.4), { text: '早安世界', translation: 'Morning', highlight: 3 });
  assert.deepEqual(at(6), { text: '晚安', translation: '', highlight: 1 });
  assert.equal(at(10).translation, '');
  assert.equal(at(3.8).highlight, 4);
  assert.deepEqual(at(2, {}), { text: '早安世界', translation: '', highlight: 0 });
});

test('line-only clocks preserve grapheme clusters, offset and safe fallbacks', () => {
  const timeline = desktopTimeline({ lrc: '[offset:500]\n[00:01]🌦️风\n[00:03]晴' });
  assert.equal(desktopLine(timeline, 1, 5, both).highlight, 0);
  assert.equal(desktopLine(timeline, 2, 5, both).highlight, '🌦️'.length);
  assert.equal(desktopLine(timeline, 3, 5, both).highlight, '🌦️风'.length);
  assert.equal(desktopTimeline({ instrumental: true }).message, '纯音乐');
  assert.equal(desktopTimeline({ lrc: '普通文本' }).message, '歌词缺少时间轴');
  assert.equal(desktopTimeline({}).message, '暂无歌词');
  const page = Object.create(LyricsPage.prototype);
  page.state = { track: { id: 'test' } };
  page.offset = { ms: -600 };
  assert.equal(page.lyricTime(3), 3.6);
  page.offset.ms = 0;
  page.adjustLyricTime = (track, seconds) => track.id === 'test' ? seconds + .6 : seconds;
  assert.equal(desktopLine(timeline, page.lyricTime(3), 5, both).text, '晴');
});

test('strict loopback, explicit origin, no forwarded requests, bounded frame contents', () => {
  const address = { address: '127.0.0.1', port: 0 };
  const socket = { remoteAddress: address.address };
  const headers = { host: '127.0.0.1:0', origin: 'http://127.0.0.1:0', cookie: 'test',
    'content-type': 'application/json', 'sec-fetch-site': 'same-origin' };
  const request = { method: 'POST', socket, headers };
  assert.ok(allowsDesktopLyrics(request, address));
  for (const extra of [{ host: 'other.invalid' }, { origin: 'https://other.invalid' }, { 'sec-fetch-site': 'cross-site' },
    { 'x-forwarded-for': '127.0.0.1' }, { forwarded: 'for=127.0.0.1' }, { cookie: '' }]) {
    assert.equal(allowsDesktopLyrics({ ...request, headers: { ...headers, ...extra } }, address), false);
  }
  assert.equal(allowsDesktopLyrics(request, { ...address, address: '0.0.0.0' }), false);
  assert.equal(allowsDesktopLyrics({ ...request, socket: { remoteAddress: '192.0.2.1' } }, address), false);
  assert.ok(validFrame(frame));
  for (const changes of [{ text: '字'.repeat(1025) }, { size: 9999 }, { highlight: -1 }, { color: 'url()' }, { path: '/tmp' }, { pass: 'true' }]) {
    assert.equal(validFrame({ ...frame, ...changes }), false);
  }
});

test('pairing is exclusive, cookie-bound, expires on exit and closes on request', async t => {
  let child;
  const bridge = createDesktopLyrics(() => {
    child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
    queueMicrotask(() => child.emit('spawn'));
    return child;
  });
  t.after(bridge.close);
  const send = (token, data = frame, cookie = 'a', login = true) => bridge.handle(
    { headers: { 'x-desktop-lyrics': token, cookie } }, async () => JSON.stringify(token === 'open' ? {} : data), async () => login);
  assert.equal((await send('open', {}, 'a', false)).status, 401);
  const { token } = await (await send('open')).json();
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal((await send('open')).status, 409);
  assert.equal((await send('wrong')).status, 403);
  assert.equal((await send(token, frame, 'b')).status, 403);
  assert.equal((await send(token, {})).status, 400);
  child.stdout.write('lock\n');
  assert.deepEqual(await (await send(token)).json(), { locked: true });
  assert.deepEqual(JSON.parse(child.stdin.read().toString()), { ...frame, locked: true });
  child.emit('exit');
  assert.equal((await send(token)).status, 403);
  const next = (await (await send('open')).json()).token;
  assert.notEqual(token, next);
  assert.equal((await send(token)).status, 403);
  assert.ok((await send(next, { close: true })).ok);
  assert.ok(child.stdin.writableEnded);
  assert.equal((await send(next)).status, 403);
});

test('local server rejects unauthenticated launch before spawning', async t => {
  const app = createLocalServer({ dbPath: ':memory:', desktopLyrics: true, env: {
    ALLOWED_USERNAMES: '测试用户', CLIENT_DIAGNOSTICS: { write() {} },
  } });
  t.after(() => app.close());
  const address = await app.listen(0, '127.0.0.1');
  const origin = 'http://127.0.0.1:' + address.port;
  const post = (extra = {}) => fetch(origin + '/api/desktop-lyrics', {
    method: 'POST', body: '{}', headers: {
      'content-type': 'application/json', 'sec-fetch-site': 'same-origin', 'x-desktop-lyrics': 'open',
      origin, cookie: 'invalid=test', ...extra,
    },
  });
  assert.equal((await post({ origin: 'https://other.invalid' })).status, 403);
  assert.equal((await post()).status, 401);
});

test('a stale solo fetch cannot replace the next track or survive a room change', async t => {
  globalThis.location = new URL('http://127.0.0.1/');
  globalThis.window = new EventTarget();
  t.after(() => { delete globalThis.window; delete globalThis.location; });
  const { DesktopLyrics } = await import('../public/desktop-lyrics.js');
  const requests = [];
  const page = {
    state: { solo: true, track: { id: 'one' }, user: {}, connected: true },
    cache: new Map(),
    fetchLyrics(id, signal) {
      const pending = Promise.withResolvers();
      requests.push({ id, signal, ...pending });
      return pending.promise;
    },
    playbackPresentation: () => ({ elapsed: 2, observed: true }),
    lyricTime: seconds => seconds,
  };
  const view = new DesktopLyrics(page);
  const frames = [];
  view.session = { mode: 'pip', render: frame => frames.push(frame) };
  view.update();
  page.state.track = { id: 'two' };
  view.update();
  assert.equal(requests[0].signal.aborted, true);
  requests[1].resolve(data);
  requests[0].resolve({ lrc: '[00:00]旧' });
  await Promise.resolve();
  assert.equal(frames.at(-1).text, '早安世界');
  assert.deepEqual([...page.cache.keys()], ['two']);
  page.onDesktopData({ lrc: '[00:00]本机文件' });
  assert.equal(frames.at(-1).text, '本机文件');
  page.state.solo = false;
  view.update();
  assert.equal(view.session, null);
  assert.equal(view.timeline, null);
  for (const override of [{ connected: false }, { soloNeedsTakeover: true }, { scopeChanging: true }, { user: null }]) {
    page.state = { track: { id: 'two' }, user: {}, solo: true, connected: true, ...override };
    assert.equal(Boolean(view.eligible()), false);
  }
});

test('a silent browser loses its pairing and the helper receives EOF', { timeout: 13000 }, async t => {
  const child = Object.assign(new EventEmitter(), { stdin: new PassThrough(), stdout: new PassThrough() });
  const bridge = createDesktopLyrics(() => {
    queueMicrotask(() => child.emit('spawn'));
    return child;
  });
  t.after(bridge.close);
  const send = token => bridge.handle({ headers: { 'x-desktop-lyrics': token, cookie: 'solo' } },
    async () => '{}', async () => true);
  assert.equal((await bridge.handle({ headers: { 'x-desktop-lyrics': 'open', cookie: 'solo' } },
    async () => '{"unexpected":true}', async () => true)).status, 400);
  const { token } = await (await send('open')).json();
  await new Promise(resolve => child.stdin.once('finish', resolve));
  assert.equal((await send(token)).status, 403);
});
