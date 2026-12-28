import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandler } from '../server/api.js';
import { LocalD1 } from '../server/local-db.js';
import { CLIP_BYTES, identifyClip } from '../server/song-recognition.js';
import { captureClip, waveClip } from '../public/song-recognition.js';

// A synthetic, non-musical pulse train. No input devices, provider or test account required.
const samples = new Float32Array(128000);
for (let i = 0; i < samples.length; i += 3001) samples[i] = 0.25;
const clip = waveClip(samples);
const origin = 'https://listen.test';
const path = origin + '/api/song-recognition';

async function fixture(t, recognitionFetch) {
  const DB = new LocalD1({ dbPath: ':memory:' });
  t.after(() => DB.close());
  const env = { DB, ALLOWED_USERNAMES: '测甲,测乙' };
  let time = 1800000000000;
  const handle = createHandler({ recognitionFetch, now: () => time });
  const login = async username => {
    const response = await handle(new Request(origin + '/api/login', {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ username }),
    }), env);
    assert.equal(response.status, 200);
    return response.headers.get('set-cookie').split(';')[0];
  };
  const cookie = await login('测甲');
  const get = async (session = cookie) => handle(new Request(path, { headers: { cookie: session } }), env);
  const post = (consent, bytes = clip, headers = {}, signal) => handle(new Request(path, {
    method: 'POST', signal, body: bytes,
    headers: { cookie, origin, 'content-type': 'audio/wav', 'x-audd-consent': consent, ...headers },
  }), env);
  async function enable() {
    env.AUDD_API_TOKEN = 'mock-value';
    const data = await (await get()).json();
    assert.equal(data.enabled, true);
    assert.ok(data.consent);
    assert.doesNotMatch(JSON.stringify(data), /mock-value/);
    return data.consent;
  }
  return { get, post, enable, login, env, advance: ms => { time += ms; } };
}

test('authenticated opt-in, origin, current session, fixed WAV and size checked before forwarding', async t => {
  const calls = [];
  const f = await fixture(t, async (...args) => { calls.push(args); return Response.json({ status: 'success', result: null }); });
  assert.equal((await f.get('')).status, 401);
  assert.equal((await (await f.get()).json()).enabled, false);
  assert.equal((await f.post('')).status, 503);
  const consent = await f.enable();
  const other = await f.login('测乙');
  assert.equal((await f.post('', clip)).status, 403);
  assert.equal((await f.post(consent, clip, { cookie: other })).status, 403);
  assert.equal((await f.post(consent, clip, { origin: 'https://other.invalid' })).status, 403);
  assert.equal((await f.post(consent, clip, { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await f.post(consent, clip.slice(0, 44))).status, 400);
  assert.equal((await f.post(consent, new Uint8Array(CLIP_BYTES))).status, 400);
  assert.equal((await f.post(consent, new Uint8Array(CLIP_BYTES + 1))).status, 400);
  assert.equal((await f.post(consent, clip, { 'content-length': String(CLIP_BYTES + 1) })).status, 413);
  assert.equal(calls.length, 0);
  const response = await f.post(consent);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).match, null);
  assert.equal(calls.length, 1);
});

test('real adapter builds a fixed multipart request and returns only bounded text', async t => {
  let sent;
  const f = await fixture(t, async (url, options) => {
    sent = { url, options };
    return Response.json({ status: 'success', result: { title: ' 合成信号 ', artist: '实验组', song_link: 'private', preview: 'private' } });
  });
  const response = await f.post(await f.enable());
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(data.match, { title: '合成信号', artist: '实验组' });
  assert.doesNotMatch(JSON.stringify(data), /private|mock-value/);
  assert.match(response.headers.get('cache-control'), /no-store/);
  assert.equal(sent.url, 'https://api.audd.io/');
  const { body, method, redirect, credentials, headers, signal } = sent.options;
  assert.equal(method, 'POST');
  assert.equal(redirect, 'error');
  assert.equal(credentials, 'omit');
  assert.equal(headers, undefined);
  assert.equal(signal.aborted, false);
  assert.deepEqual([...body.keys()], ['api_token', 'file']);
  assert.equal(body.get('api_token'), 'mock-value');
  assert.equal(body.get('file').type, 'audio/wav');
  assert.equal(body.get('file').size, 256044);
  assert.deepEqual(await body.get('file').arrayBuffer(), clip);
});

test('failed/error responses are sanitized, quota is atomic and resets by minute', async t => {
  let attempts = 0;
  const f = await fixture(t, async () => {
    attempts++;
    return Response.json({ status: 'error', error: { error_message: 'private' } });
  });
  const consent = await f.enable();
  const results = await Promise.all(Array.from({ length: 6 }, () => f.post(consent)));
  assert.deepEqual(results.map(r => r.status).sort(), [429, 429, 429, 502, 502, 502]);
  for (const r of results) assert.doesNotMatch(await r.text(), /private|mock-value/);
  f.advance(60000);
  assert.equal((await f.post(consent)).status, 502);
  assert.equal(attempts, 4);
});

test('four-second preview goes to the same adapter, other durations remain rejected', async t => {
  const sizes = [];
  const f = await fixture(t, async (_, { body }) => {
    sizes.push(body.get('file').size);
    return Response.json({ status: 'success', result: { title: '测试信号' } });
  });
  const consent = await f.enable();
  const preview = waveClip(samples.slice(0, 64000));
  assert.equal((await (await f.post(consent, preview)).json()).match.title, '测试信号');
  assert.throws(() => waveClip(samples.slice(0, 63999)));
  assert.equal((await f.post(consent, clip.slice(0, 128044))).status, 400);
  assert.deepEqual(sizes, [128044]);
});

test('upstream data is bounded and malformed matches are not mistaken for no match', async () => {
  for (const response of [new Response('x'.repeat(32769)), Response.json({ status: 'success', result: {} }),
    new Response(null, { status: 307 }), new Response('invalid')]) {
    await assert.rejects(identifyClip(clip, 'mock-value', new AbortController().signal, async () => response));
  }
});

test('a disconnected caller aborts the pending provider and never receives a match', async t => {
  const controller = new AbortController();
  const f = await fixture(t, async (_, { signal }) => {
    controller.abort();
    assert.equal(signal.aborted, true);
    throw new Error('cancelled');
  });
  const result = await f.post(await f.enable(), clip, {}, controller.signal);
  assert.equal(result.status, 499);
});

test('permission denial and late grants after abort release all capture resources', async t => {
  const calls = [];
  let grant;
  const stream = { getTracks: () => [{ stop: () => calls.push('released') }] };
  class Context {
    sampleRate = 16000;
    audioWorklet = { addModule: async () => {} };
    async resume() {}
    async close() { this.state = 'closed'; calls.push('closed'); }
  }
  class Recorder {
    port = { close() {} };
    disconnect() {}
  }
  const previous = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  const mediaDevices = { getUserMedia: async options => {
    assert.equal(options.video, false);
    throw new DOMException('denied', 'NotAllowedError');
  } };
  Object.defineProperty(navigator, 'mediaDevices', { value: mediaDevices, configurable: true });
  globalThis.AudioContext = Context;
  globalThis.AudioWorkletNode = Recorder;
  t.after(() => {
    if (previous) Object.defineProperty(navigator, 'mediaDevices', previous);
    else delete navigator.mediaDevices;
    delete globalThis.AudioContext;
    delete globalThis.AudioWorkletNode;
  });
  const permission = Promise.withResolvers();
  const controller = new AbortController();
  const unexpected = () => assert.fail('No recording should begin');
  await assert.rejects(captureClip(controller.signal, unexpected), { name: 'NotAllowedError' });
  mediaDevices.getUserMedia = () => new Promise(resolve => { grant = resolve; permission.resolve(); });
  const pending = captureClip(controller.signal, unexpected);
  await permission.promise;
  controller.abort();
  grant(stream);
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual(calls, ['closed', 'closed', 'released']);
});

test('a shared site quota is enforced across accounts and deleted on a new UTC day', async t => {
  let forwards = 0;
  const f = await fixture(t, async () => {
    forwards++;
    return Response.json({ status: 'success', result: null });
  });
  const consent = await f.enable();
  const db = f.env.DB.database;
  db.prepare('INSERT INTO song_recognition_quota VALUES (?, ?, ?, ?)').run(20833, 'site', 30000000, 15);
  assert.equal((await f.post(consent)).status, 429);
  f.advance(60000);
  db.prepare('UPDATE song_recognition_quota SET attempts = 200').run();
  assert.equal((await f.post(consent)).status, 429);
  assert.equal(forwards, 0);
  db.prepare('UPDATE song_recognition_quota SET day = day - 1').run();
  assert.equal((await f.post(consent)).status, 200);
  assert.equal(db.prepare('SELECT count(*) AS n FROM song_recognition_quota').get().n, 1);
});
