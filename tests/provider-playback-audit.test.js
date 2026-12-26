import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resolveTrack } from '../server/music-providers.js';
import { createAppleRoomResolver } from '../server/apple-room-source.js';
import { resolveBilibiliTrack, streamBilibiliAudio } from '../server/bilibili.js';
import { resolveKugou } from '../server/kugou.js';
import { resolveKugouMember } from '../server/kugou-member.js';
import { createKugouCloud } from '../server/kugou-cloud.js';

const netease = { platform: 'netease', sourceId: '42', id: 'netease:42', duration: 180 };
const neteaseRow = { id: 42, code: 200, url: 'https://m10.music.126.net/fixture.mp3', type: 'mp3', br: 128000, fee: 0 };
const reply = (row, code = 200) => Response.json({ code, data: [row] });

test('NetEase cannot infer a full grant by coercing malformed flags or ignoring an upstream refusal', async () => {
  for (const changes of [{ fee: null }, { fee: false }, { fee: '' }, { fee: [0] }, { fee: 1, payed: true }]) {
    const result = await resolveTrack(netease, { quality: 'standard', fetchImpl: () => reply({ ...neteaseRow, ...changes }) });
    assert.equal(result.kind, 'unknown');
  }
  await assert.rejects(resolveTrack(netease, { quality: 'standard', fetchImpl: () => reply(neteaseRow, 403) }),
    { code: 'AUDIO_UNAVAILABLE' });
  await assert.rejects(resolveTrack(netease, { fetchImpl: url => new URL(url).pathname.endsWith('/detail')
    ? Response.json({ code: 200, songs: [{ id: [42], fee: 0, dt: 180000 }] })
    : reply({ id: 42, code: 404, fee: 0, payed: 0 }) }), { code: 'AUDIO_UNAVAILABLE' });
});

test('an optional NetEase quality probe cannot erase an authorized full recording or mask cancellation', async () => {
  for (const fallback of [() => new Response(null, { status: 503 }), () => reply({ ...neteaseRow, url: 'https://untrusted.invalid/a.mp3' })]) {
    let calls = 0;
    const result = await resolveTrack(netease, { fetchImpl: () => ++calls === 1 ? reply(neteaseRow) : fallback() });
    assert.equal(result.kind, 'full');
    assert.equal(result.url, neteaseRow.url);
    assert.equal(result.qualityLimited, true);
  }
  const controller = new AbortController();
  let calls = 0;
  await assert.rejects(resolveTrack(netease, { signal: controller.signal, fetchImpl: () => {
    if (++calls === 1) return reply(neteaseRow);
    controller.abort();
    throw Error('cancel');
  } }), { code: 'REQUEST_ABORTED' });
});

const mid = 'QQFixture00001';
const qq = { id: 'qq:' + mid, platform: 'qq', sourceId: mid, title: '示例', artist: '测试', duration: 180 };
function qqFixture(rows) {
  return (url, options) => {
    assert.equal(options.headers.Cookie, undefined);
    const request = JSON.parse(new URL(url).searchParams.get('data')).req_0;
    const [filename] = request.param.filename || [];
    const data = filename ? { sip: ['https://aqqmusic.tc.qq.com/'], midurlinfo: rows.map(overrides => ({
      songmid: mid, filename, purl: filename + '?fixture', result: 0, pneed: 0, pneedbuy: 0, ...overrides,
    })) } : { track_info: { mid, pay: { pay_play: 0 }, file: { media_mid: mid, size_128mp3: 1234 } } };
    return Response.json({ code: 0, req_0: { code: 0, data } });
  };
}

test('Apple room can explicitly request an anonymous QQ grant without sending a cookie', async () => {
  const room = createAppleRoomResolver({ now: Date.now, normalizeTrack: row => row,
    searchTracks: async () => ({ tracks: [qq] }) });
  const apple = { ...qq, platform: 'apple', sourceId: '7', id: 'apple:7' };
  const result = await room(apple, { preferred: 'qq', signal: new AbortController().signal,
    resolve: track => resolveTrack(track, { cookie: null, fetchImpl: qqFixture([{}]) }) });
  assert.equal(result.resolvedTrackId, qq.id);
  assert.equal(result.kind, 'full');
});

test('QQ examines each exact file independently and never upgrades unclear restrictions', async () => {
  const first = { purl: 'unrelated.mp3' };
  const result = await resolveTrack(qq, { fetchImpl: qqFixture([first, { is_preview: 1 }, {}]) });
  assert.equal(result.kind, 'full');
  for (const row of [{ pneed: 'unknown' }, { try_play: 'unknown' }, { pneedbuy: [] }]) {
    assert.equal((await resolveTrack(qq, { fetchImpl: qqFixture([row]) })).kind, 'unknown');
  }
});

const bvid = 'BV1AA1111111';
const cdn = 'https://example.bilivideo.com/audio.m4s';
function bili({ id = bvid, cid = 10, duration = 180, primary = cdn, backups = [], cancel } = {}) {
  return resolveBilibiliTrack(bvid, { quality: 'auto', signal: cancel?.signal, fetchImpl: url => {
    if (cancel && url === cdn) { cancel.abort(); throw Error('cancel'); }
    const path = new URL(url).pathname;
    if (path === '/x/web-interface/view') return Response.json({ code: 0, data: {
      bvid: id, title: '视频', pages: [{ page: 1, cid: 10, duration: 180 }],
    } });
    assert.equal(path, '/x/player/playurl');
    return Response.json({ code: 0, data: { cid, dash: { duration,
      audio: [{ codecs: 'mp4a.40.2', bandwidth: 128000, baseUrl: primary, backupUrl: backups,
        ...(cancel && { SegmentBase: { Initialization: '0-35' } }) }] } } });
  } });
}

test('Bilibili rejects mismatched video, part and overlong timelines; an expired URL can use a valid same-stream backup', async () => {
  await assert.rejects(bili({ id: 'BV2BB2222222' }), { code: 'BILIBILI_VIDEO_UNAVAILABLE' });
  await assert.rejects(bili({ cid: 20 }), { code: 'AUDIO_UNAVAILABLE' });
  await assert.rejects(bili({ duration: 184 }), { code: 'AUDIO_UNAVAILABLE' });
  await assert.rejects(bili({ cancel: new AbortController() }), { code: 'REQUEST_ABORTED' });
  const result = await bili({ duration: 183, primary: cdn + '?deadline=1', backups: ['https://untrusted.invalid/a.m4s', cdn] });
  assert.equal(result.url, cdn);
  assert.equal(result.expiresAt, null);
});

test('Bilibili seeks only forward partial responses at the requested offset and with consistent lengths', async () => {
  const stream = (range, contentRange, length) => streamBilibiliAudio({ url: cdn },
    new Request('https://example.invalid/media', { headers: { range } }),
    async () => new Response('abc', { status: 206, headers: {
      'content-type': 'audio/mp4', 'content-range': contentRange, 'content-length': length,
    } }));
  for (const [part, length] of [['bytes 0-2/100', 3], ['bytes 3-5/100', 2], ['bytes 3-5/5', 3], ['bytes 3-6/100', 4]]) {
    await assert.rejects(stream('bytes=3-5', part, length), { code: 'BILIBILI_AUDIO_UNAVAILABLE' });
  }
  assert.equal((await stream('bytes=-3', 'bytes 97-99/100', 3)).status, 206);
  assert.equal((await stream('bytes=3-', 'bytes 3-5/100', 3)).status, 206);
});

const hash = 'A'.repeat(32);
const kugou = { platform: 'kugou', id: 'kugou:' + hash, sourceId: hash, duration: 180, kugouFileSize: 2880000, kugouMixId: '12' };
const grant = { hash, req_hash: hash, status: 1, errcode: 0, pay_type: 0, fail_process: 0, privilege: 0, '128privilege': 0,
  album_audio_id: 12, timeLength: 180, fileSize: 2880000, extName: 'mp3',
  url: 'https://sharefs.kugou.com/209912312359/' + 'a'.repeat(32) + '/v3/' + 'b'.repeat(32) + '/yp/full/test.mp3' };

test('Kugou public and account grants consistently reject nested partial recordings and conflicting mix IDs', async () => {
  for (const flags of [{ trans_param: { hash_offset: { end_ms: 30000 } } }, { is_encrypted: 1 }, { mixsongid: 13 }]) {
    const data = { ...grant, ...flags };
    await assert.rejects(resolveKugou(kugou, { fetchImpl: () => Response.json(data) }), { code: 'AUDIO_UNAVAILABLE' });
    await assert.rejects(resolveKugouMember(kugou, { account: {}, quality: 'standard', callKugou: async () => data }),
      { code: 'AUDIO_UNAVAILABLE' });
  }
});

test('Kugou cloud rejects an outer preview or nested failure before any file request', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'tongpin-provider-audit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'fixture.json');
  await writeFile(path, JSON.stringify({ shared: ['1'], cookie: { userid: '1', token: 'fixture', KUGOU_API_MID: 'fixture' } }), { mode: 0o600 });
  const data = { hash, url: 'https://files.kugou.com/mock' };
  for (const result of [{ status: 1, is_preview: 1, data }, { status: 1, data: { ...data, status: 0 } },
    { status: 1, data: { ...data, is_free_part: 1 } }]) {
    const cloud = createKugouCloud(path, { query: async ({ file }) => file ? result : [{ kv_id: 1, hash, name: '测试', duration: 180 }] });
    assert.equal(await cloud.prepare(kugou), false);
  }
});
