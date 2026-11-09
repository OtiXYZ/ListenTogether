import test from 'node:test';
import assert from 'node:assert/strict';
import { requestQQJsonp, resolveQQPublicSource } from '../public/qq-public-source.js';

const mid = '0039VeB74OSLfg';
const mediaMid = '001DistinctMedia';
const track = { id: `qq:${mid}`, platform: 'qq', sourceId: mid, duration: 237 };
const filename = prefix => `${prefix}${mediaMid}.${prefix === 'F000' ? 'flac' : prefix === 'C400' ? 'm4a' : 'mp3'}`;
const metadata = () => ({ code: 0, req_0: { code: 0, data: { track_info: {
  mid, interval: 237, pay: { pay_play: 0 }, file: { media_mid: mediaMid, size_128mp3: 3794503, size_320mp3: 8000000, size_96aac: 2000000, size_flac: 10000000 },
} } } });
const response = (name, override = {}, detail = {}) => ({ code: 0, req_0: { code: 0, data: {
  sip: ['http://aqqmusic.tc.qq.com/'],
  midurlinfo: [{ songmid: mid, mid: mediaMid, result: 0, filename: name, purl: `${name}?vkey=public-fixture`, pneed: 0, pneedbuy: 0, ...override }],
  ...detail,
} } });

function fixture({ changeMetadata = () => {}, issue = name => response(name) } = {}) {
  const requests = [];
  const transport = async (payload, options) => {
    requests.push({ payload, options });
    if (payload.req_0.module === 'music.pf_song_detail_svr') {
      const result = metadata();
      changeMetadata(result);
      return result;
    }
    assert.equal(payload.req_0.module, 'vkey.GetVkeyServer');
    assert.equal(payload.req_0.method, 'CgiGetVkey');
    return issue(payload.req_0.param.filename[0]);
  };
  return { requests, transport };
}

test('device QQ resolver issues exact public M500 metadata and reports complete ordinary quality', async () => {
  const f = fixture();
  const source = await resolveQQPublicSource({ ...track, cookie: 'private-cookie', grant: 'private-grant', uin: 'personal-id' }, { transport: f.transport });
  assert.equal(source.kind, 'full');
  assert.equal(source.source, 'qq-public-jsonp');
  assert.equal(source.url, `https://aqqmusic.tc.qq.com/${filename('M500')}?vkey=public-fixture`);
  assert.deepEqual(source.quality, { level: 'standard', label: 'MP3 128 kbps', format: 'mp3', lossless: false, bitrate: 128000, bitDepth: null, sampleRate: null });
  assert.equal(source.requestedQuality, 'standard');
  assert.equal(source.qualityLimited, false);
  assert.equal(source.expiresAt, null);
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.requests[0].payload.req_0.param, { song_mid: mid, song_type: 0 });
  assert.deepEqual(f.requests[1].payload.req_0.param, { guid: '1000000000', songmid: [mid], songtype: [0], uin: '0', loginflag: 1, platform: '20', filename: [filename('M500')] });
  for (const { payload, options } of f.requests) {
    assert.deepEqual(payload.comm, { uin: 0, format: 'json', ct: 24, cv: 0, g_tk: 5381, g_tk_new_20200303: 5381 });
    assert.ok(options.signal instanceof AbortSignal);
    assert.ok(options.timeoutMs <= 5000);
    assert.equal(JSON.stringify(payload).includes('private'), false);
    assert.equal(JSON.stringify(payload).includes('personal-id'), false);
  }
});

test('device QQ resolver falls only to the same advertised C400 and makes at most three requests', async () => {
  const f = fixture({ issue: name => response(name, name.startsWith('M500') ? { result: 104003, purl: '' } : {}) });
  const source = await resolveQQPublicSource(track, { transport: f.transport });
  assert.equal(f.requests.length, 3);
  assert.deepEqual(f.requests.slice(1).map(call => call.payload.req_0.param.filename[0]), [filename('M500'), filename('C400')]);
  assert.equal(source.kind, 'full');
  assert.equal(source.quality.format, 'm4a');
  assert.equal(source.quality.bitrate, 96000);
  assert.equal(source.quality.lossless, false);
  assert.equal(source.qualityLimited, true);
  const denied = fixture({ issue: name => response(name, { result: 104003, purl: '' }) });
  await assert.rejects(resolveQQPublicSource(track, { transport: denied.transport }), { code: 'AUDIO_UNAVAILABLE' });
  assert.equal(denied.requests.length, 3);
});

test('device QQ lossless preferences request only advertised plain F000 and report the actual quality', async () => {
  for (const quality of ['auto', 'lossless', 'hires']) {
    const f = fixture();
    const source = await resolveQQPublicSource(track, { quality, transport: f.transport });
    assert.equal(f.requests.length, 2);
    assert.deepEqual(f.requests[1].payload.req_0.param.filename, [filename('F000')]);
    assert.equal(source.url, `https://aqqmusic.tc.qq.com/${filename('F000')}?vkey=public-fixture`);
    assert.equal(source.kind, 'full');
    assert.deepEqual(source.quality, { level: 'lossless', label: '无损 FLAC', format: 'flac', lossless: true, bitrate: null, bitDepth: null, sampleRate: null });
    assert.equal(source.requestedQuality, quality);
    assert.equal(source.qualityLimited, quality === 'hires');
    if (quality === 'hires') assert.match(source.fallbackReason, /无损 FLAC/);
    else assert.equal(source.fallbackReason, null);
  }
});

test('device QQ explicit high requests M800 without FLAC and keeps the normal fallback order', async () => {
  const high = fixture();
  const source = await resolveQQPublicSource(track, { quality: 'high', transport: high.transport });
  assert.equal(high.requests.length, 2);
  assert.deepEqual(high.requests[1].payload.req_0.param.filename, [filename('M800')]);
  assert.equal(source.quality.bitrate, 320000);
  assert.equal(source.quality.format, 'mp3');
  assert.equal(source.quality.lossless, false);
  assert.equal(source.requestedQuality, 'high');
  assert.equal(source.qualityLimited, false);
  assert.equal(source.fallbackReason, null);

  const fallback = fixture({ issue: name => response(name, name.startsWith('M800') ? { result: 104003, purl: '' } : {}) });
  const actual = await resolveQQPublicSource(track, { quality: 'high', transport: fallback.transport });
  assert.deepEqual(fallback.requests.slice(1).map(call => call.payload.req_0.param.filename[0]), [filename('M800'), filename('M500')]);
  assert.equal(actual.quality.bitrate, 128000);
  assert.equal(actual.qualityLimited, true);
  assert.match(actual.fallbackReason, /MP3 128 kbps/);
});

test('device QQ lossless refusal uses available 320 kbps before requesting lower-quality files', async () => {
  for (const quality of ['auto', 'lossless', 'hires']) {
    const f = fixture({ issue: name => response(name, name.startsWith('F000') ? { result: 104003, purl: '' } : {}) });
    const source = await resolveQQPublicSource(track, { quality, transport: f.transport });
    assert.deepEqual(f.requests.slice(1).map(call => call.payload.req_0.param.filename[0]), [filename('F000'), filename('M800')]);
    assert.equal(source.url, `https://aqqmusic.tc.qq.com/${filename('M800')}?vkey=public-fixture`);
    assert.deepEqual(source.quality, { level: 'exhigh', label: 'MP3 320 kbps', format: 'mp3', lossless: false, bitrate: 320000, bitDepth: null, sampleRate: null });
    assert.equal(source.requestedQuality, quality);
    assert.equal(source.qualityLimited, true);
    assert.match(source.fallbackReason, /MP3 320 kbps/);
  }
});

test('device QQ higher-quality refusal retains AAC playback within five requests including metadata', async () => {
  for (const quality of ['auto', 'lossless', 'hires', 'high']) {
    const prefixes = quality === 'high' ? ['M800', 'M500', 'C400'] : ['F000', 'M800', 'M500', 'C400'];
    const f = fixture({ issue: name => response(name, name.startsWith('C400') ? {} : { result: 104003, purl: '' }) });
    const source = await resolveQQPublicSource(track, { quality, transport: f.transport });
    assert.equal(f.requests.length, prefixes.length + 1);
    assert.deepEqual(f.requests.slice(1).map(call => call.payload.req_0.param.filename[0]), prefixes.map(filename));
    assert.equal(source.requestedQuality, quality);
    assert.equal(source.quality.format, 'm4a');
    assert.equal(source.quality.lossless, false);
    assert.equal(source.quality.bitrate, 96000);
    assert.equal(source.qualityLimited, true);
    assert.match(source.fallbackReason, /AAC 96 kbps/);
    const denied = fixture({ issue: name => response(name, { result: 104003, purl: '' }) });
    await assert.rejects(resolveQQPublicSource(track, { quality, transport: denied.transport }), { code: 'AUDIO_UNAVAILABLE' });
    assert.equal(denied.requests.length, prefixes.length + 1);
    assert.deepEqual(denied.requests.slice(1).map(call => call.payload.req_0.param.filename[0]), prefixes.map(filename));
  }
});

test('device QQ does not invent unadvertised lossless files or treat free FLAC as VIP identity', async () => {
  for (const size_flac of [0, undefined, false, Infinity, 'unknown']) {
    const f = fixture({ changeMetadata: data => { data.req_0.data.track_info.file.size_flac = size_flac; } });
    const source = await resolveQQPublicSource(track, { quality: 'lossless', transport: f.transport });
    assert.equal(f.requests.length, 2);
    assert.deepEqual(f.requests[1].payload.req_0.param.filename, [filename('M800')]);
    assert.equal(source.quality.lossless, false);
    assert.equal(source.qualityLimited, true);
  }
  const paid = fixture({ changeMetadata: data => { data.req_0.data.track_info.pay.pay_play = 1; } });
  await assert.rejects(resolveQQPublicSource(track, { quality: 'lossless', transport: paid.transport }), { code: 'AUDIO_UNAVAILABLE' });
  assert.equal(paid.requests.length, 1, 'FLAC preference cannot relax the existing public-free metadata gate');
  for (const quality of ['unknown', '', null, {}, 1]) {
    const f = fixture();
    await assert.rejects(resolveQQPublicSource(track, { quality, transport: f.transport }), { code: 'INVALID_AUDIO_QUALITY' });
    assert.equal(f.requests.length, 0);
  }
});

test('device QQ FLAC still needs exact identity, file, permission, no trial and an official URL', async () => {
  for (const override of [
    { songmid: '000WrongSource', mid }, { filename: `F000${mid}.flac` },
    { result: 104003 }, { result: undefined }, { pneed: 1 }, { pneedbuy: 1 },
    { freeTrialInfo: { start: 30000, end: 60000 } }, { try_play: 1 },
    { purl: 'different-song.flac?vkey=wrong' },
    { purl: `https://evil.test/${filename('F000')}` },
  ]) {
    const f = fixture({ issue: name => response(name, name.startsWith('F000') ? override : {}) });
    const source = await resolveQQPublicSource(track, { quality: 'lossless', transport: f.transport });
    assert.equal(source.quality.lossless, false);
    assert.equal(source.quality.bitrate, 320000);
    assert.equal(source.qualityLimited, true);
    assert.equal(f.requests.length, 3);
  }
});

test('device QQ 320 kbps fallback retains exact recording, file, permission and CDN checks', async () => {
  for (const override of [
    { songmid: '000WrongSource', mid }, { filename: `M800${mid}.mp3` },
    { result: 104003 }, { result: undefined }, { pneed: 1 }, { pneedbuy: 1 },
    { freeTrialInfo: { start: 30000, end: 60000 } }, { try_play: 1 },
    { purl: 'different-song.mp3?vkey=wrong' },
    { purl: `https://evil.test/${filename('M800')}` },
  ]) {
    const f = fixture({ issue: name => response(name, name.startsWith('F000') ? { result: 104003, purl: '' } : name.startsWith('M800') ? override : {}) });
    const source = await resolveQQPublicSource(track, { quality: 'auto', transport: f.transport });
    assert.deepEqual(f.requests.slice(1).map(call => call.payload.req_0.param.filename[0]), [filename('F000'), filename('M800'), filename('M500')]);
    assert.equal(source.quality.bitrate, 128000);
    assert.equal(source.quality.lossless, false);
    assert.equal(source.qualityLimited, true);
    assert.match(source.fallbackReason, /MP3 128 kbps/);
  }
  for (const size_320mp3 of [0, undefined, false, Infinity, 'unknown']) {
    const f = fixture({
      changeMetadata: data => { data.req_0.data.track_info.file.size_320mp3 = size_320mp3; },
      issue: name => response(name, name.startsWith('F000') ? { result: 104003, purl: '' } : {}),
    });
    const source = await resolveQQPublicSource(track, { quality: 'lossless', transport: f.transport });
    assert.deepEqual(f.requests.slice(1).map(call => call.payload.req_0.param.filename[0]), [filename('F000'), filename('M500')]);
    assert.equal(source.quality.bitrate, 128000);
  }
});

test('device QQ resolver does not request absent, unadvertised, encrypted or higher-quality files', async () => {
  const f = fixture({ changeMetadata: data => { data.req_0.data.track_info.file.size_128mp3 = 0; } });
  const source = await resolveQQPublicSource(track, { transport: f.transport });
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.requests[1].payload.req_0.param.filename, [filename('C400')]);
  assert.equal(source.quality.lossless, false);
  const absent = fixture({ changeMetadata: data => { Object.assign(data.req_0.data.track_info.file, { size_128mp3: 0, size_96aac: false }); } });
  await assert.rejects(resolveQQPublicSource(track, { transport: absent.transport }), { code: 'AUDIO_UNAVAILABLE' });
  assert.equal(absent.requests.length, 1);
});

test('device QQ resolver requires exact public-free metadata before asking for any vkey', async () => {
  for (const changeMetadata of [
    data => { data.code = 1; },
    data => { data.req_0.code = 1; },
    data => { data.req_0.data.track_info.mid = '000WrongSource'; },
    data => { data.req_0.data.track_info.file.media_mid = '../invalid'; },
    data => { data.req_0.data.track_info.pay.pay_play = 1; },
    data => { data.req_0.data.track_info.pay.pay_play = '0'; },
    data => { delete data.req_0.data.track_info.pay; },
  ]) {
    const f = fixture({ changeMetadata });
    await assert.rejects(resolveQQPublicSource(track, { transport: f.transport }), { code: 'AUDIO_UNAVAILABLE' });
    assert.equal(f.requests.length, 1);
  }
  for (const invalid of [{ ...track, platform: 'netease' }, { ...track, id: 'qq:000WrongSource' }, { ...track, sourceId: '../bad' }, null]) {
    const f = fixture();
    await assert.rejects(resolveQQPublicSource(invalid, { transport: f.transport }), { code: 'INVALID_TRACK' });
    assert.equal(f.requests.length, 0);
  }
});

test('device QQ resolver prioritizes songmid and accepts mid fallback only if songmid is absent', async () => {
  const absent = fixture({ issue: name => response(name, { songmid: undefined, mid }) });
  assert.equal((await resolveQQPublicSource(track, { transport: absent.transport })).kind, 'full');
  for (const override of [
    { songmid: '000WrongSource', mid },
    { songmid: undefined, mid: undefined },
    { songmid: undefined, mid: mediaMid },
    { songmid: null, mid },
    { songmid: '', mid },
    { songmid: 123, mid },
  ]) {
    const f = fixture({ issue: name => response(name, override) });
    await assert.rejects(resolveQQPublicSource(track, { transport: f.transport }), { code: 'AUDIO_UNAVAILABLE' });
  }
});

test('device QQ resolver refuses trial, paid, malformed and wrong-file sources instead of substituting testfile', async () => {
  for (const override of [
    { result: 104003 }, { result: undefined }, { result: '0' }, { purl: '' },
    { freeTrialInfo: { start: 30000, end: 60000 } }, { preview: {} },
    { is_preview: 1 }, { isPreview: true }, { try_play: '1' },
    { pneed: 1 }, { pneedbuy: '1' }, { pneed: 'unknown' },
    { filename: `M500${mid}.mp3` },
    { purl: 'different-song.mp3?vkey=wrong' },
    { purl: `https://evil.test/${filename('M500')}` },
    { purl: `https://user:pass@aqqmusic.tc.qq.com/${filename('M500')}` },
    { purl: `https://aqqmusic.tc.qq.com:444/${filename('M500')}` },
    { purl: `javascript:play(${filename('M500')})` },
  ]) {
    const f = fixture({ issue: name => response(name, override, { testfilewifi: 'known-playable-other-song.m4a' }) });
    await assert.rejects(resolveQQPublicSource(track, { transport: f.transport }), { code: 'AUDIO_UNAVAILABLE' });
    assert.equal(f.requests.length, 3);
  }
  for (const detail of [{ sip: [] }, { sip: ['https://evil.test/'] }, { midurlinfo: [null] }]) {
    const f = fixture({ issue: name => response(name, {}, detail) });
    await assert.rejects(resolveQQPublicSource(track, { transport: f.transport }), { code: 'AUDIO_UNAVAILABLE' });
  }
});

test('device QQ resolver cancellation and overall deadline stop a transport that ignores its signal', async () => {
  const before = new AbortController();
  before.abort();
  const untouched = fixture();
  await assert.rejects(resolveQQPublicSource(track, { signal: before.signal, transport: untouched.transport }), { name: 'AbortError' });
  assert.equal(untouched.requests.length, 0);

  let complete;
  let transportSignal;
  let calls = 0;
  const controller = new AbortController();
  const pending = resolveQQPublicSource(track, { signal: controller.signal, transport: (_payload, options) => {
    calls++;
    transportSignal = options.signal;
    return new Promise(resolve => { complete = resolve; });
  } });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(transportSignal.aborted, true);
  complete(metadata());
  await Promise.resolve();
  assert.equal(calls, 1, 'a late metadata callback cannot start any vkey');

  const started = Date.now();
  await assert.rejects(resolveQQPublicSource(track, { timeoutMs: 15, transport: () => new Promise(() => {}) }), { code: 'PROVIDER_UNREACHABLE' });
  assert.ok(Date.now() - started < 1000);
});

test('device QQ cancellation during a pending FLAC cannot apply a late source or request another candidate', async () => {
  const controller = new AbortController();
  let complete;
  let count = 0;
  const pending = resolveQQPublicSource(track, { quality: 'lossless', signal: controller.signal, transport: payload => {
    count++;
    if (payload.req_0.module === 'music.pf_song_detail_svr') return metadata();
    assert.deepEqual(payload.req_0.param.filename, [filename('F000')]);
    return new Promise(resolve => { complete = resolve; });
  } });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(typeof complete, 'function');
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  complete(response(filename('F000')));
  await Promise.resolve();
  assert.equal(count, 2);
});

test('device QQ cancellation or overall deadline during 320 kbps fallback stops later candidates', async () => {
  for (const action of ['abort', 'timeout']) {
    const controller = new AbortController();
    const requests = [];
    let complete;
    let transportSignal;
    let ready;
    const waiting = new Promise(resolve => { ready = resolve; });
    const pending = resolveQQPublicSource(track, {
      quality: 'auto', signal: controller.signal, ...(action === 'timeout' ? { timeoutMs: 15 } : {}),
      transport: (payload, options) => {
        requests.push(payload);
        if (payload.req_0.module === 'music.pf_song_detail_svr') return metadata();
        const [name] = payload.req_0.param.filename;
        if (name.startsWith('F000')) return response(name, { result: 104003, purl: '' });
        assert.equal(name, filename('M800'));
        transportSignal = options.signal;
        return new Promise(resolve => { complete = resolve; ready(); });
      },
    });
    await waiting;
    if (action === 'abort') controller.abort();
    await assert.rejects(pending, action === 'abort' ? { name: 'AbortError' } : { code: 'PROVIDER_UNREACHABLE' });
    assert.equal(transportSignal.aborted, true);
    complete(response(filename('M800'), action === 'abort' ? {} : { result: 104003, purl: '' }));
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(requests.length, 3, 'a late 320 kbps response cannot revive an expired intent or start lower-quality candidates');
  }
});

function domFixture() {
  const scripts = [];
  const globals = {};
  Object.defineProperty(globals, 'localStorage', { get() { throw new Error('must not read storage'); } });
  const documentObject = {
    get cookie() { throw new Error('must not read cookies'); },
    set cookie(_value) { throw new Error('must not write cookies'); },
    createElement(tag) {
      assert.equal(tag, 'script');
      return { remove() { this.removed = true; } };
    },
    head: { append(script) { scripts.push(script); } },
  };
  return { scripts, globals, documentObject, options: { documentObject, globalObject: globals } };
}

test('official JSONP uses a random callback, exact endpoint and anonymous allowlist, then cleans all DOM/globals', async () => {
  const f = domFixture();
  const payload = fixture();
  await resolveQQPublicSource(track, { transport: payload.transport });
  const input = { ...payload.requests[0].payload, cookie: 'private-cookie', comm: { uin: 12345, grant: 'private-grant' } };
  const pending = requestQQJsonp(input, f.options);
  const script = f.scripts[0];
  const url = new URL(script.src);
  assert.equal(url.origin + url.pathname, 'https://u.y.qq.com/cgi-bin/musicu.fcg');
  assert.deepEqual([...url.searchParams.keys()].sort(), ['callback', 'data', 'format']);
  assert.equal(url.searchParams.get('format'), 'jsonp');
  assert.equal(script.referrerPolicy, 'no-referrer');
  assert.equal(script.async, true);
  assert.equal(script.crossOrigin, undefined);
  const sent = JSON.parse(url.searchParams.get('data'));
  assert.equal(sent.comm.uin, 0);
  assert.equal(JSON.stringify(sent).includes('private'), false);
  const callback = url.searchParams.get('callback');
  assert.match(callback, /^__ltQQPublic_[a-f0-9]{32}$/);
  const lateCallback = f.globals[callback];
  f.globals[callback](metadata());
  assert.deepEqual(await pending, metadata());
  assert.equal(script.removed, true);
  assert.equal(script.onload, null);
  assert.equal(script.onerror, null);
  assert.equal(Object.hasOwn(f.globals, callback), false);
  assert.doesNotThrow(() => lateCallback({ must: 'be ignored' }));

  const another = requestQQJsonp(input, f.options);
  const secondCallback = new URL(f.scripts[1].src).searchParams.get('callback');
  assert.notEqual(secondCallback, callback);
  f.globals[secondCallback](metadata());
  await another;
});

test('official JSONP strips authorization fields from vkey payload and refuses other methods/files', async () => {
  const f = domFixture();
  const payloads = fixture();
  await resolveQQPublicSource(track, { transport: payloads.transport });
  const input = payloads.requests[1].payload;
  input.comm.uin = 12345;
  input.req_0.param.uin = '12345';
  input.req_0.param.grant = 'private-grant';
  const pending = requestQQJsonp(input, f.options);
  const url = new URL(f.scripts[0].src);
  const sent = JSON.parse(url.searchParams.get('data'));
  assert.equal(sent.comm.uin, 0);
  assert.equal(sent.req_0.param.uin, '0');
  assert.equal(JSON.stringify(sent).includes('private'), false);
  f.globals[url.searchParams.get('callback')](response(filename('M500')));
  await pending;
  for (const invalid of [
    { req_0: { module: 'music.vkey.GetEVkey', method: 'CgiGetEVkey', param: {} } },
    { req_0: { ...input.req_0, param: { ...input.req_0.param, filename: [`F0M0${mediaMid}.mflac`] } } },
    { req_0: { ...input.req_0, param: { ...input.req_0.param, filename: [`RS01${mediaMid}.flac`] } } },
    { req_0: { ...input.req_0, param: { ...input.req_0.param, songmid: ['../invalid'] } } },
  ]) await assert.rejects(requestQQJsonp(invalid, f.options), { code: 'INVALID_PUBLIC_SOURCE_REQUEST' });
  assert.equal(f.scripts.length, 1);
});

test('official JSONP permits plain F000 and M800 through the same anonymous official transport', async () => {
  for (const [quality, prefix] of [['lossless', 'F000'], ['high', 'M800']]) {
    const payloads = fixture();
    await resolveQQPublicSource(track, { quality, transport: payloads.transport });
    const f = domFixture();
    const pending = requestQQJsonp(payloads.requests[1].payload, f.options);
    const url = new URL(f.scripts[0].src);
    const sent = JSON.parse(url.searchParams.get('data'));
    assert.equal(url.origin + url.pathname, 'https://u.y.qq.com/cgi-bin/musicu.fcg');
    assert.deepEqual(sent.req_0.param.filename, [filename(prefix)]);
    assert.equal(sent.comm.uin, 0);
    assert.equal(sent.req_0.param.uin, '0');
    const callback = url.searchParams.get('callback');
    f.globals[callback](response(filename(prefix)));
    assert.deepEqual(await pending, response(filename(prefix)));
    assert.equal(f.scripts[0].removed, true);
    assert.equal(Object.hasOwn(f.globals, callback), false);
  }
});

test('official JSONP cleans callback, timer and script on cancellation, network error, missing callback and timeout', async () => {
  const payloads = fixture();
  await resolveQQPublicSource(track, { transport: payloads.transport });
  const payload = payloads.requests[0].payload;
  for (const action of ['abort', 'error', 'load', 'timeout']) {
    const f = domFixture();
    const controller = new AbortController();
    const pending = requestQQJsonp(payload, { ...f.options, signal: controller.signal, timeoutMs: 15 });
    const script = f.scripts[0];
    const callback = new URL(script.src).searchParams.get('callback');
    const lateCallback = f.globals[callback];
    if (action === 'abort') controller.abort();
    if (action === 'error') script.onerror();
    if (action === 'load') script.onload();
    await assert.rejects(pending, action === 'abort' ? { name: 'AbortError' } : { code: action === 'load' ? 'PROVIDER_INVALID_RESPONSE' : 'PROVIDER_UNREACHABLE' });
    assert.equal(script.removed, true);
    assert.equal(Object.hasOwn(f.globals, callback), false);
    assert.equal(script.onload, null);
    assert.equal(script.onerror, null);
    assert.doesNotThrow(() => lateCallback(metadata()));
  }
  const f = domFixture();
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(requestQQJsonp(payload, { ...f.options, signal: controller.signal }), { name: 'AbortError' });
  assert.equal(f.scripts.length, 0);
});
