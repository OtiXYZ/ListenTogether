import { ProviderError } from '../server/music-providers.js';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fixture, song } from './playlist-repair-fixture.js';
import { repairStatus } from '../server/playlist-repair.js';
import { repairDuplicates, trustedVersion } from '../public/playlist-repair-model.js';

test('copy from a bound import, preserve exact order and retry once, then undo', async t => {
  const f = fixture(t);
  const cookie = await f.login();
  const before = await f.read('original');
  const start = await f.repair(cookie, 'start');
  assert.equal(start.status, 200, JSON.stringify(start));
  const { scan } = start;
  const row = await f.repair(cookie, 'check', { scan, index: 0 });
  assert.equal(row.status, 'preview', JSON.stringify(row));
  assert.doesNotMatch(JSON.stringify(row), /never-requested|sourceUrl|cookie|expiresAt/);
  assert.equal(row.options[0].key, 'qq:1');
  const second = await f.repair(cookie, 'check', { scan, index: 1 });
  assert.deepEqual(second.options.map(item => item.key), ['metadata']);
  const data = { scan, actions: [[0, 'qq:1'], [1, 'metadata'], [2, 'remove']] };
  const result = await f.repair(cookie, 'save', data);
  assert.ok(result.playlist, JSON.stringify(result));
  const copy = result.playlist;
  assert.deepEqual(copy.tracks.map(item => item.id), ['qq:1', 'netease:2']);
  assert.ok(copy.tracks[1].cover);
  assert.doesNotMatch(JSON.stringify(copy), /never-requested|availability|quality|preview|cookie/);
  assert.equal((await f.repair(cookie, 'save', data)).playlist.id, copy.id);
  assert.deepEqual(await f.read('original'), before);
  assert.equal((await f.repair(cookie, 'undo', {}, copy)).removed, copy.id);
  assert.equal(await f.read(copy.id), null);
  assert.deepEqual(await f.read('original'), before);
});

test('explicit provider evidence only, reject ambiguous recordings and ISRC conflicts', () => {
  assert.equal(repairStatus(null, { code: 'KUGOU_LOGIN_EXPIRED' }), 'auth');
  assert.equal(repairStatus(null, { code: 'TRACK_REMOVED' }), 'removed');
  assert.equal(repairStatus(null, { code: 'AUDIO_UNAVAILABLE', status: 422 }), 'unverified');
  assert.equal(repairStatus(null, { status: 503 }), 'unverified');
  for (const extra of [{ album: '演唱会' }, { duration: 205 }, { artist: '同名歌手' }, { album: 'Demo' }, { album: 'Live' }]) {
    assert.equal(trustedVersion(song(1), song(1, 'qq', extra)), false);
  }
  assert.equal(repairDuplicates([song(1), song(1, 'netease', { album: 'Live' })]).size, 0);
  assert.equal(repairDuplicates([song(1, 'qq', { isrc: 'A' }), song(1, 'qq', { isrc: 'B' })]).size, 0);
  assert.equal(repairDuplicates([song(1, 'qq', { isrc: 'A' }), song(1, 'netease', { isrc: 'B' })]).size, 0);
});

test('2,000 mixed entries: lazy sparse checks, invalid action rejection and lossless preservation', async t => {
  let searches = 0;
  const tracks = Array.from({ length: 2000 }, (_, index) => song(index + 1, index % 2 ? 'qq' : 'netease'));
  tracks[1999] = { ...tracks[0] };
  tracks[27] = song(28, 'apple');
  const f = fixture(t, tracks, { searchTracks: async () => { searches++; throw new Error('offline'); } });
  const cookie = await f.login();
  const before = await f.read('original');
  const { scan } = await f.repair(cookie, 'start');
  assert.ok(scan);
  assert.equal(searches, 0);
  assert.equal((await f.repair(cookie, 'check', { scan, index: 27 })).status, 'unverified');
  assert.equal((await f.repair(cookie, 'check', { scan, index: 1999 })).status, 'preview');
  assert.equal(searches, 4);
  const save = actions => f.repair(cookie, 'save', { scan, actions });
  for (const actions of [[[0, 'remove']], [[2000, 'remove']], [[0, 'qq:1']], [[1999, 'remove'], [1999, 'remove']]]) {
    assert.equal((await save(actions)).status, 400);
  }
  const result = await save([[1999, 'remove']]);
  assert.deepEqual(result.playlist.tracks, tracks.slice(0, -1));
  assert.deepEqual(await f.read('original'), before);
});

test('expired grants, two logins, other owner and revoked session cannot apply a scan', async t => {
  const f = fixture(t);
  const cookie = await f.login();
  const { scan } = await f.repair(cookie, 'start');
  const row = await f.repair(cookie, 'check', { scan, index: 0 });
  assert.equal(row.options[0].key, 'qq:1');
  const data = { scan, actions: [[0, 'qq:1']] };
  assert.equal((await f.repair(await f.login('测试乙'), 'save', data)).status, 409);
  assert.equal((await f.repair(await f.login(), 'save', data)).status, 409);
  f.advance(121000);
  assert.equal((await f.repair(cookie, 'save', data)).error.code, 'repair-recheck');
  await f.DB.prepare('DELETE FROM sessions').run();
  assert.equal((await f.repair(cookie, 'save', data)).status, 401);
  assert.equal((await f.read('original')).data_json, f.json);
});

test('reject concurrent edits to the source or the copy on save and undo', async t => {
  const f = fixture(t);
  const cookie = await f.login();
  const { scan } = await f.repair(cookie, 'start');
  const body = { scan, actions: [[2, 'remove']] };
  const copy = (await f.repair(cookie, 'save', body)).playlist;
  for (const id of [copy.id, 'original']) {
    await f.DB.prepare('UPDATE user_playlists SET updated_at = updated_at + 1 WHERE id = ?').bind(id).run();
  }
  assert.equal((await f.repair(cookie, 'save', body)).status, 409);
  assert.equal((await f.repair(cookie, 'undo', {}, copy)).status, 409);
  assert.equal((await f.read(copy.id)).updated_at, copy.updatedAt + 1);
  assert.equal((await f.read('original')).data_json, f.json);
});

test('refuse a second in-flight lookup and discard late results on an account change', async t => {
  const ready = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const f = fixture(t, undefined, { searchTracks: async () => {
    ready.resolve();
    await resume.promise;
    return { tracks: [] };
  } });
  let account = null;
  f.env.MUSIC_ACCOUNTS = { cookie: () => account, supports: () => false };
  const cookie = await f.login();
  const { scan } = await f.repair(cookie, 'start');
  const first = f.repair(cookie, 'check', { scan, index: 0 });
  await ready.promise;
  assert.equal((await f.repair(cookie, 'check', { scan, index: 1 })).status, 429);
  account = 'simulated-change';
  resume.resolve();
  assert.equal((await first).status, 409);
  assert.equal((await f.repair(cookie, 'save', { scan, actions: [[2, 'remove']] })).status, 409);
  assert.equal((await f.read('original')).data_json, f.json);
});

test('unknown failures stay pending, a short issued grant sets the hard deadline', async t => {
  const f = fixture(t, undefined, {
    resolveTrack: async track => {
      if (track.platform === 'netease') throw Object.assign(new Error('offline'), { status: 503 });
      return { kind: 'full', expiresAt: 1800000001500, quality: { label: '模拟' } };
    },
  });
  const cookie = await f.login();
  const { scan } = await f.repair(cookie, 'start');
  const report = await f.repair(cookie, 'check', { scan, index: 0 });
  assert.equal(report.status, 'unverified');
  assert.equal(report.options[0].ttl, 1500);
  f.advance(1500);
  assert.equal((await f.repair(cookie, 'save', { scan, actions: [[0, 'qq:1']] })).error.code, 'repair-recheck');
});

test('only an issued higher tier earns an upgrade, same-platform candidate and reordered duplicate removal', async t => {
  const tracks = [song(1), song(4, 'qq'), song(1, 'qq'), song(5), song(6)];
  const f = fixture(t, tracks, {
    searchTracks: async (_, { platform }) => ({ tracks: platform === 'all' ? [
      song(77, 'netease', { title: tracks[0].title }),
      song(78, 'qq', { title: tracks[0].title, album: '演唱会' }),
    ] : [] }),
    resolveTrack: async track => {
      if (track.sourceId === '5') throw new ProviderError('TRACK_REMOVED', 'removed', 404);
      if (track.sourceId === '6') throw new ProviderError('KUGOU_LOGIN_EXPIRED', 'expired', 410);
      return { kind: 'full', quality: track.sourceId === '77' ? { lossless: true, label: '模拟无损' } : { bitrate: 128000, label: '128k' } };
    },
  });
  const cookie = await f.login();
  const { scan } = await f.repair(cookie, 'start');
  const check = index => f.repair(cookie, 'check', { scan, index });
  const first = await check(0);
  assert.equal(first.status, 'available');
  assert.deepEqual(first.options.map(row => [row.key, row.better]), [['netease:77', true]]);
  assert.equal((await check(3)).status, 'removed');
  assert.equal((await check(4)).status, 'auth');
  const result = await f.repair(cookie, 'save', { scan, actions: [[2, 'remove'], [0, 'netease:77']] });
  assert.deepEqual(result.playlist.tracks.map(row => row.id), ['netease:77', 'qq:4', 'netease:5', 'netease:6']);
  assert.equal((await f.read('original')).data_json, f.json);
});

test('undo closes the scan so delayed save retries cannot restore a removed copy', async t => {
  const f = fixture(t);
  const cookie = await f.login();
  const { scan } = await f.repair(cookie, 'start');
  const changes = { scan, actions: [[2, 'remove']] };
  const { playlist } = await f.repair(cookie, 'save', changes);
  assert.equal((await f.repair(cookie, 'undo', {}, playlist)).removed, playlist.id);
  assert.equal((await f.repair(cookie, 'save', changes)).status, 409);
  assert.equal((await f.read('original')).data_json, f.json);
});

test('cancel an in-flight page lookup, reject any late option, resume with the same scan', async t => {
  const started = Promise.withResolvers();
  let blocked = true;
  const f = fixture(t, undefined, {
    searchTracks: async (_, { signal }) => {
      if (blocked) {
        started.resolve();
        await new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }));
      }
      return { tracks: [song(1, 'qq')] };
    },
  });
  const cookie = await f.login();
  const { scan } = await f.repair(cookie, 'start');
  const controller = new AbortController();
  const path = '/api/playlists/original/repair';
  const response = f.handle(new Request('https://listen.test' + path, {
    method: 'POST', headers: { origin: 'https://listen.test', cookie, 'content-type': 'application/json' },
    body: JSON.stringify({ action: 'check', scan, index: 0, owner: '测试甲', updatedAt: JSON.parse(f.json).updatedAt }),
    signal: controller.signal,
  }), f.env);
  await started.promise;
  controller.abort();
  assert.equal((await response).status, 499);
  assert.equal((await f.repair(cookie, 'save', { scan, actions: [[0, 'qq:1']] })).status, 400);
  blocked = false;
  const resumed = await f.repair(cookie, 'check', { scan, index: 0 });
  assert.equal(resumed.options[0].key, 'qq:1');
  assert.equal((await f.read('original')).data_json, f.json);
});
