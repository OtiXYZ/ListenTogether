import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createKugouCloud, withKugouCloud } from '../server/kugou-cloud.js';
import { listFiles } from '../tools/kugou-cloud/files.mjs';
import { createHandler } from '../server/api.js';
import { LocalD1 } from '../server/local-db.js';
import { searchTracks } from '../server/music-search.js';

const id = 'A'.repeat(32), uploadHash = 'B'.repeat(32);
const track = { id: 'kugou:' + id, platform: 'kugou', sourceId: id, duration: 35 };
const row = { kv_id: 101, name: '测试者 - 提示音.wav', hash_std: id.toLowerCase(), hash: uploadHash,
  size: 10, timelen: 35_000, album_audio_id: 23, audio_id: 24 };
const secret = { userid: '1234', KUGOU_API_MID: '5678', token: 'test-secret' };
const request = (range, method = 'GET') => new Request('https://example.test/media',
  { method, headers: { cookie: 'browser-secret', ...(range && { range }) } });
const bytes = '0123456789';
const catalog = async () => Response.json({ status: 1, data: { lists: [], total: 0 } });

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'cloud-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'session.json');
  const write = shared => writeFile(path, JSON.stringify({ cookie: secret, shared }), { mode: 0o600 });
  await write(['101']);
  const f = { path, write, calls: [], transfers: [], time: 0, url: 'http://files.kugou.com/upload?key=private',
    rows: [row, { ...row, kv_id: 102, name: '测试者 - 私有.wav', hash_std: 'F'.repeat(32) }] };
  f.cloud = createKugouCloud(path, {
    now: () => f.time,
    query: async params => {
      f.calls.push(params);
      return params.file ? f.link ?? { status: 1, data: { url: [f.url], hash: uploadHash } } : f.rows;
    },
    fetchImpl: async (url, options) => {
      f.transfers.push({ url, options });
      if (f.response) return f.response();
      const partial = options.headers.range;
      return new Response(options.method === 'HEAD' ? null : partial ? bytes.slice(4, 8) : bytes, {
        status: partial ? 206 : 200, headers: {
          'content-type': 'audio/wav', 'content-length': partial ? '4' : '10', 'set-cookie': 'private',
          ...(partial && { 'content-range': 'bytes 4-7/10' }),
        },
      });
    },
  });
  return f;
}

test('cloud list accepts uploads only, bounds pagination and stops when selected IDs are accounted for', async () => {
  const calls = [];
  const read = async ({ page }) => {
    calls.push(page);
    return { status: 200, body: { data: { list_count: 1500, list: [{ kv_id: page }] } } };
  };
  assert.equal((await listFiles(read, {}, ['2'])).length, 2);
  assert.deepEqual(calls, [1, 2]);
  assert.equal((await listFiles(read, {})).length, 10);
  await assert.rejects(listFiles(async () => ({ status: 200, body: { status: 0, list: [row] } }), {}));
  await assert.rejects(listFiles(async () => ({ status: 200, body: { data: { songs: [row] } } }), {}));
});

test('selected uploads are searchable even without public results and never disclose other files', async t => {
  const f = await fixture(t);
  const found = await f.cloud.search('测试者 提示音', 10, { fetchImpl: catalog });
  assert.equal(found.tracks.length, 1);
  assert.equal(found.tracks[0].title, '提示音');
  assert.equal(found.tracks[0].id, track.id);
  assert.doesNotMatch(JSON.stringify(found), /test-secret|kv_id|私有|BBBBBB/);
  assert.deepEqual((await f.cloud.search('私有', 10, { fetchImpl: catalog })).tracks, []);
  assert.equal(await f.cloud.has({ ...track, duration: 39 }), false);
  assert.equal(await f.cloud.has({ ...track, platform: 'bodian' }), false);
  assert.equal(await f.cloud.has({ ...track, id: 'kugou:' + 'F'.repeat(32), sourceId: 'F'.repeat(32) }), false);
  assert.equal(f.calls.length, 1);
  assert.equal(f.transfers.length, 0);
  f.time += 61_000;
  f.rows = [];
  assert.equal(await f.cloud.has(track), false);
});

test('cloud library verifies the file again, never sends an account or session cookie to the CDN', async t => {
  const f = await fixture(t);
  assert.ok((await Promise.all(Array.from({ length: 20 }, () => f.cloud.has(track)))).every(Boolean));
  assert.equal(await withKugouCloud(null, f.cloud).prepare(track), '酷狗云盘');
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[1].file.hash, uploadHash);
  const head = await f.cloud.stream(track, request(null, 'HEAD'));
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  const partial = await f.cloud.stream(track, request('bytes=4-7'));
  assert.equal(partial.status, 206);
  assert.equal(partial.headers.get('content-range'), 'bytes 4-7/10');
  assert.equal(partial.headers.has('set-cookie'), false);
  assert.equal(await partial.text(), '4567');
  assert.equal(f.transfers[1].url, 'https://files.kugou.com/upload?key=private');
  assert.deepEqual(f.transfers[1].options.headers, { 'accept-encoding': 'identity', range: 'bytes=4-7' });
  assert.equal(f.transfers[1].options.redirect, 'manual');
  assert.equal(f.calls.length, 2);
  assert.equal((await f.cloud.stream(track, request('bytes=2-5'))).status, 502);
  assert.equal((await f.cloud.stream(track, request('bytes=2-3,6-7'))).status, 416);
  await f.write([]);
  assert.equal((await f.cloud.stream(track, request())).status, 404);
  assert.equal(f.transfers.length, 3);
});

test('cloud refuses stale upload keys, previews, off-domain URLs, redirects, incomplete or non-audio responses', async t => {
  const f = await fixture(t);
  for (f.link of [{ status: 0 }, { preview: true, url: f.url }, { hash: id, url: f.url },
    { url: 'https://files.kugou.com.attacker.invalid/' }, { url: 'https://user@files.kugou.com/x' }, { url: 'https://127.0.0.1/file' }]) {
    assert.equal(await f.cloud.prepare(track), false);
  }
  assert.equal(f.transfers.length, 0);
  f.link = null;
  for (f.response of [() => Response.redirect('https://elsewhere.invalid/'),
    () => new Response('bad', { headers: { 'content-type': 'audio/wav', 'content-length': 3 } }),
    () => new Response(bytes, { headers: { 'content-type': 'text/html', 'content-length': 10 } })]) {
    assert.equal((await f.cloud.stream(track, request())).status, 502);
  }
});

test('missing, symlinked or broadly readable cloud state does not grant access, local files still work', async t => {
  const f = await fixture(t);
  const link = f.path + '.link';
  await symlink(f.path, link);
  const forbidden = createKugouCloud(link, { query: async () => { f.calls.push('symlink'); return [row]; } });
  assert.equal(await forbidden.has(track), false);
  if (process.platform !== 'win32') {
    await chmod(f.path, 0o644);
    assert.equal(await f.cloud.has(track), false);
  }
  await rm(f.path);
  assert.equal(await f.cloud.has(track), false);
  const merged = withKugouCloud({ has: async () => true, stream: async () => new Response('local') }, f.cloud);
  assert.equal(await merged.prepare(track), '授权曲库');
  assert.equal(await (await merged.stream(track, request())).text(), 'local');
  assert.deepEqual(f.calls, []);
});

test('search → room → resolve → authorized range → revocation works without exposing private URLs', async t => {
  const f = await fixture(t);
  const DB = new LocalD1({ dbPath: ':memory:' });
  t.after(() => DB.close());
  const env = { DB, ALLOWED_USERNAMES: '测试', CATALOG_LIBRARY: withKugouCloud(null, f.cloud) };
  const handler = createHandler({ searchTracks: (input, options) => searchTracks(input, {
    ...options, fetchImpl: catalog, catalogProviders: { kugou: f.cloud.search },
  }) });
  const origin = 'https://example.test';
  let cookie;
  const call = (path, data, headers) => handler(new Request(origin + path, {
    method: data ? 'POST' : 'GET',
    headers: { ...headers, ...(cookie && { cookie }), ...(data && { origin, 'content-type': 'application/json' }) },
    body: data && JSON.stringify(data),
  }), env);
  cookie = (await call('/api/login', { username: '测试' })).headers.get('set-cookie').split(';')[0];
  const results = await (await call('/api/search?q=提示音&platform=kugou')).json();
  assert.equal(results.tracks[0].catalogOnly, false);
  assert.equal(results.tracks[0].catalogOrigin, 'kugou-cloud');
  assert.equal((await call('/api/room', { action: 'enqueue', trackId: track.id })).status, 200);
  const playback = await (await call('/api/resolve?trackId=' + track.id)).json();
  assert.equal(playback.quality.label, '酷狗云盘');
  assert.doesNotMatch(JSON.stringify(playback), /private|test-secret|kugou\.com|upload/);
  assert.equal(await (await call(playback.mediaPath, undefined, { range: 'bytes=4-7' })).text(), '4567');
  await f.write([]);
  assert.equal((await call(playback.mediaPath)).status, 404);
  assert.equal((await call('/api/resolve?trackId=' + track.id)).status, 422);
});
