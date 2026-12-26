import test from 'node:test';
import { createRequire } from 'node:module';
import { hasKugouSDK } from '../server/kugou-sdk-node.js';
import assert from 'node:assert/strict';
import { createHandler } from '../server/api.js';
import { LocalD1 } from '../server/local-db.js';
import { parseKugouCookie } from '../server/kugou-login.js';
import { resolveKugouMember } from '../server/kugou-member.js';
import { checkedKugouURL } from '../public/room-client.js';
import { kugouLibrary } from '../server/kugou-library.js';

const sourceId = 'AB'.repeat(16);
const id = 'kugou:' + sourceId;
const song = { platform: 'kugou', sourceId, id, albumId: '19', title: '合成录音', artist: '测试', duration: 180, kugouMixId: '123',
  kugouRestricted: true, kugouFileSize: 2880000 };
const account = { userid: '321', token: 'private-fixture', KUGOU_API_MID: '99999', KUGOU_API_DEV: 'D'.repeat(10) };
const url = 'https://sharefs.kugou.com/209912312359/' + 'a'.repeat(32) + '/v3/' + 'b'.repeat(32) + '/yp/full/test.mp3';
const grant = { status: 1, errcode: 0, hash: sourceId, req_hash: sourceId, album_audio_id: 123, fileSize: 2880000,
  timeLength: 180, extName: 'mp3', bitRate: 128, url: [url] };
const row = { name: '测试 - 合成录音', hash: sourceId, timelen: 180000, album_id: 19, size: 2880000, mixsongid: 123, fileid: 72, privilege: 10 };
const list = { listid: 12, name: '我喜欢', type: 0, userid: 321, is_pri: 1, count: 1 };
const noSecrets = data => assert.doesNotMatch(JSON.stringify(data), /private-fixture|sharefs|KUGOU_API|untrusted|fileid/);

async function fixture(t) {
  const DB = new LocalD1({ dbPath: ':memory:' });
  t.after(() => DB.close());
  t.mock.method(globalThis, 'fetch', () => assert.fail('No transport expected'));
  const calls = [];
  let linked = JSON.stringify(account), rows = [row];
  const service = {
    supports: platform => platform === 'kugou',
    cookie: (owner, platform) => platform === 'kugou' && owner.username === '甲' ? linked : undefined,
    status: () => ({ support: { kugou: true } }),
    start: (_, platform) => ({ platform, state: 'waiting' }),
  };
  const env = { DB, ALLOWED_USERNAMES: '甲,乙', MUSIC_ACCOUNTS: service };
  const handle = createHandler({ parseKugouCookie,
    searchTracks: async () => ({ tracks: [song], platforms: [{ platform: 'kugou', state: 'ok' }] }),
    resolveKugou: () => assert.fail('Never fall back to anonymous playback for a restricted recording'),
    async callKugou(method, params, options) {
      assert.deepEqual(options.account, account);
      calls.push([method, params]);
      switch (method) {
        case 'user_playlist': return { info: [{ ...list, count: rows.length, token: account.token }, { ...list, listid: 13, type: 1 }], total: 2 };
        case 'playlist_track_all_new': return { songs: rows, total: rows.length };
        case 'everyday_recommend': case 'user_history': return { list: [row] };
        case 'playlist_tracks_del': case 'playlist_tracks_add': return { status: 1 };
        case 'song_url': return grant;
        default: assert.fail(method);
      }
    },
  });
  async function request(path, cookie, body, expected = 200) {
    const response = await handle(new Request('https://listen.test/api/' + path, { method: body ? 'POST' : 'GET',
      headers: { ...(cookie && { cookie }), ...(body && { origin: 'https://listen.test', 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body) }), env);
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data.error));
    if (!path.startsWith('resolve')) noSecrets(data);
    return path === 'login' ? response.headers.get('set-cookie').split(';')[0] : data;
  }
  const a = await request('login', null, { username: '甲' });
  const b = await request('login', null, { username: '乙' });
  return { request, a, b, calls, setRows(value) { rows = value; }, disconnect() { linked = undefined; },
    library: (action, extra = {}, status) => request('kugou/library', a, { action, listId: '12', ...extra }, status) };
}

test('Kugou personal snapshots, favorites and history stay isolated and reimport in place', async t => {
  const f = await fixture(t);
  const { a,b,request } = f;
  assert.equal((await request('music-accounts/kugou/login', a, {})).platform, 'kugou');
  assert.equal((await request('kugou/library', b)).connected, false);
  await request('kugou/library', b, { action: 'add', listId: '12', trackId: id }, 403);
  const info = await request('kugou/library', a);
  assert.deepEqual(info.lists.map(l => [l.id, l.private, l.editable]), [['12',true,true],['13',true,false]]);
  assert.equal(info.lists[0].favorite, true);
  const first = (await f.library('import')).playlist;
  assert.ok(first.personal && first.sourceId.startsWith('account-'));
  assert.equal(first.tracks[0].catalogOnly, false);
  assert.equal(first.tracks[0].kugouRestricted, true);
  assert.equal((await f.library('import')).playlist.id, first.id);
  assert.equal((await f.library('favorites')).added, 1);
  assert.equal((await f.library('favorites')).added, 0);
  for (const listId of ['history','daily']) assert.equal((await f.library('view', {listId})).tracks[0].id, id);
  assert.equal((await request('bootstrap', a)).favorites.length, 1);
  assert.equal((await request('bootstrap', b)).playlists.length, 0);
  f.disconnect();
  assert.equal((await request('bootstrap', a)).playlists[0].tracks[0].catalogOnly, true);
  assert.equal((await request('bootstrap', a)).favorites[0].catalogOnly, true);
  await f.library('import', {}, 403);
});

test('Kugou edits require an owned list, a known favorite or a unique server-side file id', async t => {
  const f = await fixture(t);
  await f.library('remove', { listId: '14', trackId: id }, 400);
  await f.library('remove', { listId: '13', trackId: id }, 403);
  await f.library('add', { trackId: id }, 400);
  assert.ok(!f.calls.some(([method]) => method.startsWith('playlist_tracks_')));
  await f.library('favorites');
  await f.library('remove', { trackId: id, fileids: '0,9999' });
  assert.deepEqual(f.calls.at(-1), ['playlist_tracks_del', { listid: 12, fileids: '72' }]);
  f.setRows([]);
  await f.library('add', { trackId: id, data: 'forged' });
  assert.deepEqual(f.calls.at(-1), ['playlist_tracks_add', { listid: 12, data: '测试 - 合成录音|' + sourceId + '|19|123' }]);
  f.setRows([row, { ...row, fileid: 75 }]);
  await f.library('remove', { trackId: id }, 400);
  assert.equal(f.calls.filter(([method]) => method.startsWith('playlist_tracks_')).length, 2);
});

test('Kugou account playback is independent per listener, refetches for quality and stops on disconnect', async t => {
  const f = await fixture(t);
  const search = 'search?q=test&platform=all';
  assert.equal((await f.request(search, f.b)).tracks[0].catalogOnly, true);
  assert.equal((await f.request(search, f.a)).tracks[0].catalogOnly, false);
  const data = await f.request('room', f.a, { action: 'enqueue', trackId: id });
  assert.equal(data.room.current.id, id);
  const path = 'resolve?trackId=' + id + '&quality=';
  await f.request(path + 'standard', f.b, null, 422);
  const result = await f.request(path + 'standard', f.a);
  assert.equal(checkedKugouURL(result, id), url);
  assert.equal(result.accountSource, true);
  assert.equal((await f.request(path + 'high', f.a)).qualityLimited, true);
  assert.deepEqual(f.calls.map(([,params]) => params.quality), ['128','320']);
  f.disconnect();
  await f.request(path + 'standard', f.a, null, 422);
  assert.equal(f.calls.length, 2);
});

test('Kugou grants require complete, unencrypted metadata for the exact recording and a known CDN', async () => {
  const resolve = data => resolveKugouMember(song, { account, quality: 'standard', callKugou: async () => ({ ...grant, ...data }) });
  for (const bad of [{status: 0},{is_free_part:1},{free_part:{start:0}},{en_url:'secret'},{preview:1},{timeLength:30},
    {fileSize:12},{hash:'F'.repeat(32),req_hash:null},{album_audio_id:999},{url:['https://untrusted.invalid/a.mp3']}]) {
    await assert.rejects(resolve(bad), { code: 'AUDIO_UNAVAILABLE' });
  }
  const lossless = await resolveKugouMember(song, { account, quality: 'lossless', callKugou: async () => ({
    ...grant, hash:'E'.repeat(32), extName:'flac', url:[url.replace('.mp3','.flac')], fileSize:21000000, bitRate:936 }) });
  assert.equal(checkedKugouURL(lossless,id), url.replace('.mp3','.flac'));
  assert.equal(lossless.quality.lossless, true);
  assert.throws(() => checkedKugouURL({ ...lossless, accountSource: false }, id));
});

test('Kugou rejects a stale account before a write, with no mutation attempted', async () => {
  const methods = [];
  await assert.rejects(kugouLibrary({ action:'remove', listId:'12', trackId:id }, {
    account, recheck: async () => { throw new Error('stale'); },
    callKugou: async method => { methods.push(method); return method === 'user_playlist' ? [list] : [row]; },
  }), /stale/);
  assert.deepEqual(methods,['user_playlist','playlist_track_all_new']);
});

test('Kugou ambiguous ownership, incomplete results and duplicate file identifiers never modify a playlist', async () => {
  for (const [item, rows] of [
    [{ ...list, create_userid: 99 }, [row]],
    [{ ...list, is_edit: 'false' }, [row]],
    [{ ...list, count: 2 }, [row]],
    [{ ...list, count: 2 }, [row, { ...row, hash: 'EE'.repeat(16) }]],
  ]) {
    await assert.rejects(kugouLibrary({ action:'remove', listId:'12', trackId:id }, {
      account, recheck: async () => assert.fail('write attempted'),
      callKugou: async method => method === 'user_playlist' ? [item] : rows,
    }), e => [400,403].includes(e.status));
  }
});

test('Kugou history follows the continuation and handles nested audio metadata', async () => {
  const result = await kugouLibrary({ action:'view', listId:'history' }, {
    account,
    callKugou: async (_, {bp}) => !bp ? { total: 2, bp:'next', list:[row] }
      : { list:[{ name: '测试 - 合成录音二', timelen: 120000, audio_info: {hash: 'EF'.repeat(16)} }] },
  });
  assert.deepEqual(result.tracks.map(t => t.title), ['合成录音','合成录音二']);
  assert.equal(result.partial, false);
});

test('Installed Kugou SDK uses only the expected endpoints for account operations with a simulated transport', {skip: !hasKugouSDK()}, async t => {
  const require = createRequire(new URL('../tools/kugou-cloud/sdk.cjs', import.meta.url));
  const axios = require('axios'), {run} = require('./sdk.cjs');
  const defaults = { ...axios.defaults }, paths = [];
  t.after(() => {
    Object.assign(axios.defaults,defaults);
    axios.interceptors.request.clear();
    axios.interceptors.response.clear();
  });
  axios.defaults.adapter = async config => {
    paths.push(config.url);
    assert.equal(config.baseURL, 'https://gateway.kugou.com');
    assert.equal(config.maxRedirects, 0);
    assert.equal(config.proxy, false);
    const data = config.url === '/v5/url' ? grant : { status: 1, data: [row], bp: 'cursor', total: 42 };
    return { status: 200, headers: {}, config, data };
  };
  for (const [method, params] of Object.entries({
    user_playlist: {}, user_history: {}, everyday_recommend: {}, playlist_track_all_new: {listid:12},
    playlist_tracks_add: {listid:12, data:'测试|' + sourceId + '|19|123'},
    playlist_tracks_del: {listid:12, fileids:'72'}, song_url: {hash:sourceId,quality:'128',album_audio_id:'123'},
  })) {
    const { result } = await run({ method, params, account });
    assert.ok(result);
    if (method === 'user_history') { assert.equal(result.bp, 'cursor'); assert.equal(result.total,42); }
  }
  assert.deepEqual(paths, ['/v7/get_all_list','/playhistory/v1/get_songs','/everyday_song_recommend','/v4/get_list_all_file_v3',
    '/cloudlist.service/v6/add_song','/v4/delete_songs','/v5/url']);
});
