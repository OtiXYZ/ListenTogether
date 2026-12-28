import test from 'node:test';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { callKugou, hasKugouSDK } from '../server/kugou-sdk-node.js';
import assert from 'node:assert/strict';
import { createHandler } from '../server/api.js';
import { LocalD1 } from '../server/local-db.js';
import { ProviderError } from '../server/music-providers.js';
import { parseKugouCookie } from '../server/kugou-login.js';
import { resolveKugouMember } from '../server/kugou-member.js';
import { checkedKugouURL } from '../public/room-client.js';
import { kugouLibrary } from '../server/kugou-library.js';

const sourceId = 'AB'.repeat(16);
const id = 'kugou:' + sourceId;
const song = { platform: 'kugou', sourceId, id, albumId: '19', title: '合成录音', artist: '测试', duration: 180, kugouMixId: '123',
  kugouRestricted: true, kugouFileSize: 2880000 };
const account = { userid: '321', token: 'private-fixture', KUGOU_API_MID: '99999', KUGOU_API_DEV: 'D'.repeat(10) };
const playbackAccount = { ...account, dfid: 'private-fixture-device01' };
const url = 'https://sharefs.kugou.com/209912312359/' + 'a'.repeat(32) + '/v3/' + 'b'.repeat(32) + '/yp/full/test.mp3';
const grant = { status: 1, errcode: 0, hash: sourceId, req_hash: sourceId, album_audio_id: 123, fileSize: 2880000,
  timeLength: 180, extName: 'mp3', bitRate: 128, url: [url] };
const row = { name: '测试 - 合成录音', hash: sourceId, timelen: 180000, album_id: 19, size: 2880000, mixsongid: 123, fileid: 72, privilege: 10 };
const list = { listid: 12, name: '我喜欢', type: 0, userid: 321, is_pri: 1, count: 1 };
const noSecrets = data => assert.doesNotMatch(JSON.stringify(data), /private-fixture|sharefs|KUGOU_API|untrusted|fileid/);

async function fixture(t, audioGrant = grant, deviceError) {
  const DB = new LocalD1({ dbPath: ':memory:' });
  t.after(() => DB.close());
  t.mock.method(globalThis, 'fetch', () => assert.fail('No transport expected'));
  const calls = [];
  let linked = JSON.stringify(account), rows = [row], failure;
  const service = {
    supports: platform => platform === 'kugou',
    cookie: (owner, platform) => platform === 'kugou' && owner.username === '甲' ? linked : undefined,
    async kugouPlaybackDevice(owner, cookie) {
      assert.equal(cookie, linked);
      assert.equal(owner.username, '甲');
      if (deviceError) throw deviceError;
      return playbackAccount.dfid;
    },
    expireKugou(owner, cookie) {
      if (owner.username !== '甲' || !linked || cookie !== linked) return false;
      linked = undefined;
      return true;
    },
    status: () => ({ support: { kugou: true } }),
    start: (_, platform) => ({ platform, state: 'waiting' }),
  };
  const env = { DB, ALLOWED_USERNAMES: '甲,乙', MUSIC_ACCOUNTS: service };
  const handle = createHandler({ parseKugouCookie,
    searchTracks: async () => ({ tracks: [song], platforms: [{ platform: 'kugou', state: 'ok' }] }),
    resolveKugou: () => assert.fail('Never fall back to anonymous playback for a restricted recording'),
    async callKugou(method, params, options) {
      assert.deepEqual(options.account, method === 'song_url' ? playbackAccount : account);
      calls.push([method, params]);
      if (failure) throw failure;
      switch (method) {
        case 'user_playlist': return { info: [{ ...list, count: rows.length, token: account.token }, { ...list, listid: 13, type: 1 }], total: 2 };
        case 'playlist_track_all_new': return { songs: rows, total: rows.length };
        case 'everyday_recommend': case 'user_history': return { list: [row] };
        case 'playlist_tracks_del': case 'playlist_tracks_add': return { status: 1 };
        case 'song_url': return audioGrant;
        default: assert.fail(method);
      }
    },
  });
  async function request(path, cookie, body, expected = 200, method = body ? 'POST' : 'GET') {
    const response = await handle(new Request('https://listen.test/api/' + path, { method,
      headers: { ...(cookie && { cookie }), ...(body && { origin: 'https://listen.test', 'content-type': 'application/json' }) },
      body: body && JSON.stringify(body) }), env);
    const data = await response.json();
    assert.equal(response.status, expected, JSON.stringify(data.error));
    if (!path.startsWith('resolve')) noSecrets(data);
    return path === 'login' ? response.headers.get('set-cookie').split(';')[0] : data;
  }
  const a = await request('login', null, { username: '甲' });
  const b = await request('login', null, { username: '乙' });
  return { request, a, b, calls, DB, setRows(value) { rows = value; }, disconnect() { linked = undefined; },
    failWith(error) { failure = error; },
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

test('Kugou drops an already resolved grant if the account disconnects during the final session check', async t => {
  const f = await fixture(t);
  await f.request('search?q=test&platform=all', f.a);
  await f.request('room', f.a, { action: 'enqueue', trackId: id });
  const prepare = f.DB.prepare.bind(f.DB);
  const atStart = f.calls.length;
  let disconnected = false;
  t.mock.method(f.DB, 'prepare', (sql, ...args) => {
    if (!disconnected && f.calls.slice(atStart).some(([method]) => method === 'song_url') && /FROM sessions WHERE sid_hash/i.test(sql)) {
      f.disconnect();
      disconnected = true;
    }
    return prepare(sql, ...args);
  });
  const error = await f.request('resolve?trackId=' + id + '&quality=high&refresh=1', f.a, null, 409);
  assert.equal(disconnected, true);
  assert.equal(error.error.code, 'RESOLVE_AUTH_CHANGED');
  noSecrets(error);
});

test('Kugou private reads drop only expired credentials and preserve saved songs and the Tongpin session', async t => {
  for (const operation of ['lists', 'refresh', 'resolve']) {
    const f = await fixture(t);
    const { playlist } = await f.library('import');
    const path = 'playlists/' + playlist.id;
    if (operation === 'refresh') await f.request(path, f.a, { refreshOnOpen: true }, 200, 'PATCH');
    if (operation === 'resolve') await f.request('room', f.a, { action: 'enqueue', trackId: id });
    f.failWith(new ProviderError('KUGOU_UNAVAILABLE', '请稍后再试。', 502));
    await f.request('kugou/library', f.a, null, 502);
    assert.equal((await f.request('bootstrap', f.a)).playlists[0].tracks[0].catalogOnly, false);
    f.failWith(new ProviderError('KUGOU_LOGIN_EXPIRED', '酷狗登录已失效，请重新扫码。', 410));
    if (operation === 'refresh') {
      const result = await f.request(path + '/refresh', f.a, {});
      assert.equal(result.refreshFailed, true);
      assert.equal(result.playlist.tracks[0].catalogOnly, true);
    } else {
      const endpoint = operation === 'resolve' ? 'resolve?trackId=' + id + '&quality=high' : 'kugou/library';
      const result = await f.request(endpoint, f.a, null, 410);
      assert.equal(result.error.code, 'KUGOU_LOGIN_EXPIRED');
      noSecrets(result);
    }
    assert.equal((await f.request('kugou/library', f.a)).connected, false);
    const [saved] = (await f.request('bootstrap', f.a)).playlists;
    assert.equal(saved.id, playlist.id);
    assert.equal(saved.tracks[0].id, id);
    assert.equal(saved.tracks[0].catalogOnly, true);
  }
});

test('Kugou grants require complete, unencrypted metadata for the exact recording and a known CDN', async () => {
  const resolve = data => resolveKugouMember(song, { account, quality: 'standard', callKugou: async () => ({ ...grant, ...data }) });
  for (const bad of [{status: 2},{status: 3},{is_free_part:1},{free_part:{start:0}},{en_url:'secret'},{preview:1},{timeLength:30},
    {fileSize:12},{hash:'F'.repeat(32),req_hash:null},{album_audio_id:999},{url:['https://untrusted.invalid/a.mp3']}]) {
    await assert.rejects(resolve(bad), { code: 'AUDIO_UNAVAILABLE' });
  }
  const lossless = await resolveKugouMember(song, { account, quality: 'lossless', callKugou: async () => ({
    ...grant, hash:'E'.repeat(32), extName:'flac', url:[url.replace('.mp3','.flac')], fileSize:21000000, bitRate:936 }) });
  assert.equal(checkedKugouURL(lossless,id), url.replace('.mp3','.flac'));
  assert.equal(lossless.quality.lossless, true);
  assert.throws(() => checkedKugouURL({ ...lossless, accountSource: false }, id));
});

test('Kugou alternate quality requires coherent recording identifiers, duration and a full CDN path', async () => {
  const data = { ...grant, hash: 'CD'.repeat(16), req_hash: undefined, std_hash: sourceId.toLowerCase(), fileSize: 7200000,
    bitRate: 320000, timeLength: 180000, fail_process: [], url: [], backupUrl: ['https://untrusted.invalid/a.mp3', url] };
  const resolve = (fields = {}, envelope = {}) => resolveKugouMember(song, {
    account, quality: 'high', callKugou: async () => ({ status: 1, ...envelope, data: { ...data, ...fields } }),
  });
  const high = await resolve();
  assert.equal(checkedKugouURL(high, id), url);
  assert.equal(high.quality.bitrate, 320000);
  assert.equal(high.qualityLimited, false);
  for (const fields of [{ album_audio_id: null }, { std_hash: null }, { std_hash: 'FA'.repeat(16), req_hash: sourceId },
    { backupUrl: url.replace('/full/', '/preview/') }, { fail_process: [1] },
    { en_filesize: 7000000 }, { en_extname: 'kgm' }, { trans_param: { hash_offset: { end_ms: 60000 } } }]) {
    await assert.rejects(resolve(fields), { code: 'AUDIO_UNAVAILABLE' });
  }
  await assert.rejects(resolve({ error_code: 1, errcode: 0 }), { code: 'KUGOU_UNAVAILABLE', status: 502 });
  await assert.rejects(resolve({}, { error_code: 0, errcode: 20030 }), { code: 'KUGOU_PLAY_LIMIT_REACHED', status: 409 });
  await assert.rejects(resolve({}, { trans_param: { hash_offset: { end_ms: 60000 } } }), { code: 'AUDIO_UNAVAILABLE' });
});

test('Kugou only tries a lower quality after a recording-level refusal', async () => {
  const tried = [];
  const result = await resolveKugouMember(song, {
    account, quality: 'lossless', callKugou: async (_, { quality }) => {
      tried.push(quality);
      if (quality === 'flac') return { status: 2 };
      if (quality === '320') return { status: 1, data: { status: '3' } };
      return grant;
    },
  });
  assert.deepEqual(tried, ['flac', '320', '128']);
  assert.equal(result.qualityLimited, true);
  for (const [data, code, status] of [
    [{ status: 2, errcode: '20028' }, 'KUGOU_VERIFICATION_REQUIRED', 409],
    [{ status: 1, data: { error_code: 34139 } }, 'KUGOU_VERIFICATION_REQUIRED', 409],
    [{ ...grant, ssaCode: account.token }, 'KUGOU_VERIFICATION_REQUIRED', 409],
    [{ status: 2, errcode: 20030 }, 'KUGOU_PLAY_LIMIT_REACHED', 409],
    [{ status: 0, error_code: '20018' }, 'KUGOU_LOGIN_EXPIRED', 410],
    [{ status: 5 }, 'KUGOU_UNAVAILABLE', 502],
    [{ status: 0 }, 'KUGOU_UNAVAILABLE', 502],
    [null, 'KUGOU_UNAVAILABLE', 502],
  ]) {
    const calls = [];
    await assert.rejects(resolveKugouMember(song, { account, quality: 'lossless', callKugou: async (_, { quality }) => {
      calls.push(quality);
      return data;
    } }), { code, status });
    assert.deepEqual(calls, ['flac']);
  }
});

test('Kugou verification, play limits and service errors retain the account and leave the queue alone', async t => {
  const f = await fixture(t);
  const { pageId } = await f.library('view');
  const before = (await f.request('bootstrap', f.a)).room;
  for (const [code, status] of [['KUGOU_VERIFICATION_REQUIRED', 409], ['KUGOU_PLAY_LIMIT_REACHED', 409], ['KUGOU_UNAVAILABLE', 502]]) {
    f.failWith(new ProviderError(code, '请稍后再试。', status));
    const { error } = await f.request('room', f.a, { action: 'enqueue', trackId: id, pageId }, status);
    assert.equal(error.code, code);
    f.failWith(null);
    assert.equal((await f.request('kugou/library', f.a)).connected, true);
    const after = (await f.request('bootstrap', f.a)).room;
    assert.deepEqual([after.current, after.queue, after.playbackVersion], [before.current, before.queue, before.playbackVersion]);
  }
  assert.equal(f.calls.filter(([method]) => method === 'song_url').length, 3);
});

test('Kugou worker reports controlled messages and never retries verification, quota, or transport failures', async t => {
  const calls = [];
  let message;
  const fork = t.mock.method(childProcess, 'fork', () => {
    const child = new EventEmitter();
    child.send = ({ params }) => {
      calls.push(params.quality);
      child.emit('message', message);
    };
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => { fork.mock.restore(); syncBuiltinESMExports(); });
  for (const dfid of [undefined, 'short', 'wrong value', 12345678, 'A'.repeat(129)]) {
    await assert.rejects(callKugou('song_url', {}, { account: { ...account, dfid } }), { code: 'KUGOU_DEVICE_UNAVAILABLE', status: 502 });
  }
  await assert.rejects(callKugou('song_url', { dfid: 'spoofed-device' }, { account: playbackAccount }), { code: 'KUGOU_UNAVAILABLE' });
  assert.equal(fork.mock.callCount(), 0);
  for (const [reply, code, status, pattern] of [
    [{ code: 'KUGOU_VERIFICATION_REQUIRED' }, 'KUGOU_VERIFICATION_REQUIRED', 409, /酷狗音乐 App.*安全验证.*稍后再试/],
    [{ code: 'KUGOU_PLAY_LIMIT_REACHED' }, 'KUGOU_PLAY_LIMIT_REACHED', 409, /次数.*上限/],
    [null, 'KUGOU_UNAVAILABLE', 502, /稍后重试/],
    [{ code: account.token }, 'KUGOU_UNAVAILABLE', 502, /稍后重试/],
  ]) {
    calls.length = 0;
    message = reply && { ...reply, message: account.token, result: grant };
    await assert.rejects(resolveKugouMember(song, { account: playbackAccount, quality: 'lossless', callKugou }), error => {
      assert.equal(error.code, code);
      assert.equal(error.status, status);
      assert.match(error.publicMessage, pattern);
      assert.doesNotMatch(error.publicMessage, /登录|扫码/);
      noSecrets(error);
      return true;
    });
    assert.deepEqual(calls, ['flac']);
  }
  calls.length = 0;
  message = { code: 'AUDIO_UNAVAILABLE' };
  await assert.rejects(resolveKugouMember(song, { account: playbackAccount, quality: 'high', callKugou }), { code: 'AUDIO_UNAVAILABLE', status: 422 });
  assert.deepEqual(calls, ['320', '128']);
});

test('Kugou login expiry stops member quality retries without a Tongpin authentication error', async t => {
  let calls = 0;
  const fork = t.mock.method(childProcess, 'fork', () => {
    const child = new EventEmitter();
    child.send = () => {
      calls++;
      child.emit('message', { code: 'KUGOU_LOGIN_EXPIRED', secret: 'private-fixture' });
    };
    return child;
  });
  syncBuiltinESMExports();
  t.after(() => { fork.mock.restore(); syncBuiltinESMExports(); });
  await assert.rejects(resolveKugouMember(song, { account: playbackAccount, quality: 'lossless', callKugou }), error => {
    assert.equal(error.status, 410);
    assert.equal(error.code, 'KUGOU_LOGIN_EXPIRED');
    assert.match(error.publicMessage, /重新扫码/);
    noSecrets(error);
    return true;
  });
  assert.equal(calls, 1);
  await assert.rejects(callKugou('user_playlist', {}, { account }), { code: 'KUGOU_LOGIN_EXPIRED', status: 410 });
  await assert.rejects(callKugou('search_hot', {}), { code: 'KUGOU_UNAVAILABLE', status: 502 });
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

test('Kugou daily recommendations preserve nested album, author, duration, and restrictions', async () => {
  const cover = 'https://imge.kugou.com/stdmusic/{size}/20261103/123.jpg';
  const base = { audio_name: '合成录音', album_audio_id: 123, privilege: 0 };
  const audio = { hash: sourceId, filesize_128: 2880000, timelength_128: 180000, privilege_128: 0, pay_type: 0 };
  const raw = { base, audio_info: audio, authors: [{ base: { author_id: 89, author_name: '测试' } }],
    album_info: { album_name: '合成专辑', album_id: 19, sizable_cover: cover }, ticket_info: { token: account.token } };
  const result = await kugouLibrary({ action: 'import', listId: 'daily' }, {
    account, callKugou: async () => ({ song_list: [
      raw, { ...raw, audio_info: { ...audio, hash: 'AA'.repeat(16), privilege_128: 10 } },
      { ...raw, audio_info: { ...audio, hash: 'BB'.repeat(16), trans_param: { hash_offset: { end_ms: 60000 } } } },
      { ...raw, audio_info: { ...audio, hash: 'CC'.repeat(16), pay_type: 1 } },
      { ...raw, base: { ...base, is_publish: 0 }, audio_info: { ...audio, hash: 'DD'.repeat(16) } },
    ] }),
  });
  assert.equal(result.partial, false);
  const [first, rights, preview, paid, unpublished] = result.tracks;
  assert.equal(first.id, id);
  assert.deepEqual([first.title, first.artist, first.album, first.albumId], ['合成录音', '测试', '合成专辑', '19']);
  assert.deepEqual(first.artists, [{ id: '89', name: '测试' }]);
  assert.deepEqual([first.duration, first.kugouMixId, first.kugouFileSize], [180, '123', 2880000]);
  assert.equal(first.cover, cover.replace('{size}', '400'));
  assert.equal(first.catalogOnly, false);
  for (const item of [rights, preview, paid]) assert.ok(item.kugouRestricted && item.catalogOnly);
  assert.ok(unpublished.catalogOnly && !unpublished.kugouMixId);
  noSecrets(result);
});

test('Kugou follows short pages, rejects mixed revisions, and makes incomplete reads read-only', async () => {
  const second = { ...row, fileid: 73, hash: 'DC'.repeat(16) };
  const pages = [{ songs: [row], begin_idx: 0, list_info: { listid: 12, list_ver: 9 }, has_more: '1' },
    { songs: [second], begin_idx: 1, list_info: { listid: 12, list_ver: 9 }, has_more: '0' }];
  const read = (responses, action = 'view') => kugouLibrary({ action, listId: '12', trackId: id }, {
    account, recheck: () => assert.fail('write attempted'),
    callKugou: async (method, { page }) => {
      if (method === 'user_playlist') return { list: [{ ...list, count: undefined }] };
      assert.equal(method, 'playlist_track_all_new');
      return responses[page - 1];
    },
  });
  for (const input of [pages, pages.map(page => ({ ...page, has_more: undefined, count: 2 }))]) {
    const result = await read(input);
    assert.equal(result.partial, false);
    assert.deepEqual(result.tracks.map(t => t.id), [id, 'kugou:' + second.hash]);
  }
  for (const diff of [{ list_info: { list_ver: 10 } }, { list_info: { listid: 13 } }, { begin_idx: 10 }]) {
    await assert.rejects(read([pages[0], { ...pages[1], ...diff }], 'remove'), { code: 'KUGOU_LIBRARY_UNAVAILABLE' });
  }
  const repeated = [pages[0], { ...pages[1], songs: [row] }];
  assert.equal((await read(repeated)).partial, true);
  await assert.rejects(read(repeated, 'remove'), { code: 'KUGOU_LIBRARY_INVALID' });
  const truncated = [{ ...pages[0], count: 2, has_more: 0 }];
  assert.equal((await read(truncated)).partial, true);
  await assert.rejects(read(truncated, 'remove'), { code: 'KUGOU_LIBRARY_INVALID' });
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
    if (config.url === '/v5/url') {
      assert.equal(config.headers.dfid, playbackAccount.dfid);
      assert.equal(config.params.dfid, playbackAccount.dfid);
    }
    const data = config.url === '/v5/url' ? grant : { status: 1, data: [row], bp: 'cursor', total: 42 };
    return { status: 200, headers: {}, config, data };
  };
  for (const [method, params] of Object.entries({
    user_playlist: {}, user_history: {}, everyday_recommend: {}, playlist_track_all_new: {listid:12},
    playlist_tracks_add: {listid:12, data:'测试|' + sourceId + '|19|123'},
    playlist_tracks_del: {listid:12, fileids:'72'}, song_url: {hash:sourceId,quality:'128',album_audio_id:'123'},
  })) {
    const { result } = await run({ method, params, account: method === 'song_url' ? playbackAccount : account });
    assert.ok(result);
    if (method === 'user_history') { assert.equal(result.bp, 'cursor'); assert.equal(result.total,42); }
  }
  assert.deepEqual(paths, ['/v7/get_all_list','/playhistory/v1/get_songs','/everyday_song_recommend','/v4/get_list_all_file_v3',
    '/cloudlist.service/v6/add_song','/v4/delete_songs','/v5/url']);
  for (const body of [{ status: 0, error_code: 20017 }, { status: 1, error_code: 0, errcode: '20018' }, { status: 0, errcode: 20008 }]) {
    axios.defaults.adapter = async config => ({ status: 200, headers: {}, config, data: { ...body, token: account.token } });
    assert.deepEqual(await run({ method: 'user_playlist', params: {}, account }),
      body.errcode === 20008 ? null : { code: 'KUGOU_LOGIN_EXPIRED' });
    assert.equal(await run({ method: 'search_hot', params: {} }), null);
  }
  const playback = { method: 'song_url', params: { hash: sourceId, quality: '128', album_audio_id: '123' }, account: playbackAccount };
  for (const [body, headers, code] of [
    [{ status: 2, errcode: 20028 }, {}, 'KUGOU_VERIFICATION_REQUIRED'],
    [{ status: 0, error_code: '34139' }, {}, 'KUGOU_VERIFICATION_REQUIRED'],
    [{ status: 2, errcode: 20028 }, { 'ssa-code': account.token }, 'KUGOU_VERIFICATION_REQUIRED'],
    [{ ...grant, ssaCode: account.token }, {}, 'KUGOU_VERIFICATION_REQUIRED'],
    [{ status: 0 }, { 'SSA-CODE': account.token }, 'KUGOU_VERIFICATION_REQUIRED'],
    [{ status: 1, data: { errcode: '20030' } }, {}, 'KUGOU_PLAY_LIMIT_REACHED'],
    [{ status: 2, errcode: 20030 }, {}, 'KUGOU_PLAY_LIMIT_REACHED'],
    [{ status: 2, fail_process: [1] }, {}, 'AUDIO_UNAVAILABLE'],
    [{ status: '3' }, {}, 'AUDIO_UNAVAILABLE'],
    [{ status: 5 }, {}, null],
  ]) {
    axios.defaults.adapter = async config => ({ status: 200, headers, config, data: { ...body, token: account.token } });
    assert.deepEqual(await run(playback), code ? { code } : null);
  }
  axios.defaults.adapter = async () => { throw new Error(account.token); };
  assert.equal(await run(playback), null);
});

test('Kugou private pages can start solo playback without importing, skip metadata rows and stay bound to the session and scope', async t => {
  const f = await fixture(t);
  const otherHash = 'FE'.repeat(16);
  f.setRows([{ ...row, hash: 'F'.repeat(32), fileid: 1 }, row,
    { ...row, fileid: 2, hash: 'C'.repeat(32), size: 0 },
    { ...row, fileid: 3, hash: otherHash, mixsongid: 4 }]);
  const { room } = await f.request('bootstrap?space=solo', f.a);
  const view = await f.request('kugou/library?space=solo', f.a, { action: 'view', listId: '12' });
  assert.ok(view.pageId);
  assert.deepEqual(view.tracks.map(item => item.playable), [true, true, false, true]);
  assert.doesNotMatch(JSON.stringify(view), /kugouBinding|kugouMixId|kugouFileSize|album_audio_id/);
  assert.equal(f.calls.some(([method]) => method === 'song_url'), false);
  const start = { action: 'play-catalog', pageId: view.pageId, trackId: id, currentId: room.current?.id ?? null, playbackVersion: room.playbackVersion };
  await f.request('room?space=solo', f.b, start, 409);
  await f.request('room', f.a, { action: 'enqueue', pageId: view.pageId, trackId: id }, 409);
  await f.request('room?space=solo', f.a, { ...start, trackId: view.tracks[2].id }, 400);
  assert.equal(f.calls.some(([method]) => method === 'song_url'), false);
  const result = await f.request('room?space=solo', f.a, start);
  assert.equal(result.room.current.id, id);
  assert.deepEqual(result.room.queue.map(item => item.id), ['kugou:' + otherHash]);
  assert.equal(f.calls.filter(([method]) => method === 'song_url').length, 1);
  assert.deepEqual((await f.request('bootstrap?space=solo', f.a)).playlists, []);
  assert.doesNotMatch(JSON.stringify(result.room), /kugouBinding|pageId|listId|我喜欢/);
});

test('a room receives only the requested private Kugou song and never inherits the private playlist or its grant', async t => {
  const f = await fixture(t);
  f.setRows([row, { ...row, hash: '12'.repeat(16), name: '私密歌手 - 其他歌曲', fileid: 99 }]);
  const view = await f.library('view');
  const stale = await f.library('view', { listId: 'history' });
  const latest = await f.library('view');
  for (const pageId of [view.pageId, stale.pageId]) {
    await f.request('room', f.a, { action: 'enqueue', trackId: id, pageId }, 409);
  }
  const data = await f.request('room', f.a, { action: 'enqueue', trackId: id, pageId: latest.pageId });
  assert.equal(data.room.current.id, id);
  assert.deepEqual(data.room.queue, []);
  assert.doesNotMatch(JSON.stringify((await f.request('bootstrap', f.b)).room), /私密歌手|其他歌曲|pageId|我喜欢/);
  await f.request('resolve?trackId=' + id, f.b, null, 422);
  const daily = await f.library('view', { listId: 'daily' });
  f.disconnect();
  const error = await f.request('room', f.a, { action: 'enqueue', trackId: id, pageId: daily.pageId }, 409);
  assert.equal(error.error.code, 'RESOLVE_AUTH_CHANGED');
});

test('Kugou room requests use the authorized library row even with an older import of the same hash', async t => {
  for (const size of [0, row.size]) {
    const f = await fixture(t);
    f.setRows([{ ...row, size, name: '旧歌手 - 旧版资料' }]);
    const { playlist } = await f.library('import');
    assert.equal(playlist.tracks[0].catalogOnly, size === 0);
    const { pageId, tracks } = await f.library('view', { listId: 'daily' });
    assert.ok(tracks[0].playable);
    const { room } = await f.request('room', f.a, { action: 'enqueue', pageId, trackId: id });
    assert.deepEqual([room.current.id, room.current.title, room.current.artist], [id, tracks[0].title, tracks[0].artist]);
    assert.equal(f.calls.filter(([method]) => method === 'song_url').length, 1);
    assert.equal((await f.request('bootstrap', f.a)).playlists[0].tracks[0].title, '旧版资料');
  }
});

test('Kugou private page requests cannot substitute a song from another source', async t => {
  const f = await fixture(t);
  await f.library('import');
  f.setRows([{ ...row, hash: '12'.repeat(16) }]);
  const { pageId } = await f.library('view');
  const { error } = await f.request('room', f.a, { action: 'enqueue', pageId, trackId: id }, 400);
  assert.equal(error.code, 'invalid-track');
  assert.equal(f.calls.some(([method]) => method === 'song_url'), false);
  assert.equal((await f.request('bootstrap', f.a)).room.current, null);
});

test('failed Kugou playback from the library leaves both the solo queue and the original playlist unchanged', async t => {
  const f = await fixture(t);
  const { room } = await f.request('bootstrap?space=solo', f.a);
  const page = await f.request('kugou/library?space=solo', f.a, { action: 'view', listId: 'daily' });
  f.failWith(new ProviderError('AUDIO_UNAVAILABLE', '无完整权限', 422));
  await f.request('room?space=solo', f.a, { action: 'play-catalog', pageId: page.pageId, trackId: id,
    currentId: room.current?.id ?? null, playbackVersion: room.playbackVersion }, 422);
  const after = (await f.request('bootstrap?space=solo', f.a)).room;
  assert.deepEqual([after.current, after.queue, after.playbackVersion], [room.current, room.queue, room.playbackVersion]);
  assert.deepEqual(f.calls.map(([method]) => method), ['everyday_recommend', 'song_url']);
});

test('mobile Kugou metadata without mix ID works for an exact hash and only emits HTTPS for known full paths', async t => {
  const urlFor = host => url.replace('https://sharefs.', 'http://' + host + '.');
  const raw = { ...grant, errcode: undefined, album_audio_id: undefined, req_hash: undefined, std_hash: sourceId.toLowerCase(),
    url: [urlFor('fsandroid')], backupUrl: [urlFor('fsmobile.tx')] };
  const f = await fixture(t, raw);
  await f.request('search?q=test&platform=kugou', f.a);
  const { room } = await f.request('room', f.a, { action: 'enqueue', trackId: id });
  assert.equal(room.current.id, id);
  const response = await f.request('resolve?trackId=' + id + '&quality=standard', f.a);
  assert.equal(checkedKugouURL(response, id), urlFor('fsandroid').replace('http:', 'https:'));
  assert.doesNotMatch(JSON.stringify(response), /private-fixture|dfid|http:|backupUrl|std_hash/);
  const resolve = changes => resolveKugouMember(song, { account: playbackAccount, quality: 'standard',
    callKugou: async () => ({ ...raw, backupUrl: undefined, ...changes }) });
  const backup = await resolve({ url: [], backupUrl: raw.backupUrl });
  assert.equal(checkedKugouURL(backup, id), urlFor('fsmobile.tx').replace('http:', 'https:'));
  for (const extra of [{ accountSource: false }, { url: raw.url[0] }]) {
    assert.throws(() => checkedKugouURL({ ...response, ...extra }, id), { code: 'INVALID_AUDIO_URL' });
  }
  for (const changes of [{ hash: 'F'.repeat(32) }, { std_hash: 'F'.repeat(32) }, { fileSize: 1 }, { is_trial: 1 },
    { url: [urlFor('sharefs')] }, { url: [urlFor('fsandroid').replace('/full/', '/preview/')] },
    { url: [urlFor('fsmobile.tx') + '?token=bad'] }, { url: [urlFor('fsandroid.evil')] },
    { url: [urlFor('user@fsandroid')] }, { url: [urlFor('fsandroid').replace('.com/', '.com:8080/')] }]) {
    await assert.rejects(resolve(changes), { code: 'AUDIO_UNAVAILABLE' });
  }
});

test('device verification and enrollment interruptions retain their client messages before enqueue', async t => {
  for (const [code, status] of [['KUGOU_DEVICE_UNAVAILABLE', 502], ['KUGOU_VERIFICATION_REQUIRED', 409]]) {
    const error = Object.assign(new Error('private-fixture'), { name: 'MusicAccountError', publicMessage: '请稍后再试。', code, status });
    const f = await fixture(t, grant, error);
    await f.request('search?q=test&platform=kugou', f.a);
    const result = await f.request('room', f.a, { action: 'enqueue', trackId: id }, status);
    assert.equal(result.error.code, code);
    assert.equal(result.error.message, error.publicMessage);
    assert.equal(f.calls.length, 0);
  }
});

test('Kugou auto marks a lower grant and checks 320 when the lossless request yielded only 128', async () => {
  const attempts = [];
  const result = await resolveKugouMember(song, { account, quality: 'auto', callKugou: async (_, { quality }) => {
    attempts.push(quality);
    return quality === '320' ? { ...grant, hash: 'CD'.repeat(16), fileSize: 7200000, bitRate: 320 } : grant;
  } });
  assert.deepEqual(attempts, ['flac', '320']);
  assert.equal(result.quality.bitrate, 320000);
  assert.equal(result.qualityLimited, true);
  assert.match(result.fallbackReason, /酷狗/);
  const lower = await resolveKugouMember(song, { account, quality: 'lossless', callKugou: async (_, { quality }) =>
    quality === 'flac' ? grant : { status: 2 } });
  assert.equal(lower.quality.bitrate, 128000);
  assert.equal(lower.kind, 'full');
});

test('a private Kugou membership grant cannot enter the room direct URL cache', async t => {
  const f = await fixture(t);
  const { room } = await f.request('spaces', f.a, { action: 'create', name: '回归' }, 201);
  await f.request('spaces', f.b, { action: 'join', expectedRoomId: room.id });
  const scope = 'space=room&roomId=' + room.id;
  await f.request('search?q=test&platform=all&' + scope, f.a);
  const result = await f.request('room?' + scope, f.a, { action: 'enqueue', trackId: id });
  assert.equal(result.room.current.id, id);
  const path = 'resolve?trackId=' + id + '&quality=standard&' + scope;
  const mine = await f.request(path, f.a);
  assert.equal(mine.accountSource, true);
  assert.equal(mine.roomDirect, undefined);
  const count = f.calls.length;
  const denied = await f.request(path, f.b, null, 422);
  noSecrets(denied);
  assert.equal(f.calls.length, count);
});
