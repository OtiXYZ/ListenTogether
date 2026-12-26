import assert from 'node:assert/strict';
import test from 'node:test';
import { createHandler } from '../server/api.js';
import { LocalD1 } from '../server/local-db.js';
import { ProviderError } from '../server/music-providers.js';

const sourceId = '0123456789ABCDEF'.repeat(2);
const id = 'kugou:' + sourceId;
const song = {
  id, sourceId, platform: 'kugou', title: '测试录音', artist: '甲', album: '测试专辑', duration: 250,
  kugouFileSize: 3994897, kugouMixId: '123',
};
const forged = {
  ...song, title: '伪造标题', kugouMixId: '999', kugouFileSize: 987654,
  catalogOnly: false, catalogOrigin: 'kugou', url: 'https://untrusted.invalid/private.mp3',
};
const searchPath = '/api/search?q=测试&platform=kugou';
const resolvePath = '/api/resolve?trackId=' + id;
const noLinks = value => assert.doesNotMatch(JSON.stringify(value), /sharefs\.kugou\.com|untrusted\.invalid|伪造标题/);

function fixture(t, row = song) {
  const DB = new LocalD1({ dbPath: ':memory:' });
  t.after(() => DB.close());
  const env = { DB, ALLOWED_USERNAMES: '甲,乙' };
  const network = t.mock.method(globalThis, 'fetch', async () => { throw new Error('unexpected network request'); });
  t.after(() => assert.equal(network.mock.callCount(), 0));
  const grants = [];
  let allowed = true;
  const makeHandler = () => createHandler({
    async searchTracks(_, { platform }) {
      const tracks = platform === 'kugou'
        ? [{ ...row, sourceUrl: forged.url, url: forged.url, catalogOrigin: 'kugou', catalogOnly: false }]
        : [];
      return { tracks, platforms: [{ platform, state: 'ok', total: tracks.length }] };
    },
    async resolveTrack() { throw new Error('unexpected fallback resolver'); },
    async resolveKugou(track, { signal }) {
      // Distinct, synthetic capabilities for each grant. No media is fetched.
      const segment = 'abcdef'[grants.length % 6].repeat(32);
      const url = `https://sharefs.kugou.com/209912312359/${segment}/v3/${'f'.repeat(32)}/yp/full/test.mp3`;
      grants.push({ track, signal, url });
      if (!allowed) throw new ProviderError('AUDIO_UNAVAILABLE', '无完整播放权限。', 422);
      return { kind: 'full', trackId: track.id, source: 'kugou', url, quality: { label: '酷狗音乐' }, expiresAt: Date.now() + 90_000 };
    },
  });
  let handle = makeHandler();
  async function request(path, cookie, data) {
    const response = await handle(new Request('https://listen.test' + path, {
      method: data ? 'POST' : 'GET',
      headers: { ...(cookie && { cookie }), ...(data && { origin: 'https://listen.test', 'content-type': 'application/json' }) },
      body: data && JSON.stringify(data),
    }), env);
    return { response, status: response.status, data: await response.json() };
  }
  async function login(username = '甲') {
    const result = await request('/api/login', null, { username });
    assert.equal(result.status, 200);
    return result.response.headers.get('set-cookie').split(';')[0];
  }
  const enqueue = cookie => request('/api/room', cookie, { ...forged, action: 'enqueue', trackId: id, track: forged });
  const persisted = () => ['room', 'user_playlists', 'user_library'].map(table => DB.database.prepare(`SELECT * FROM ${table}`).all());
  return { request, login, enqueue, grants, persisted, revoke() { allowed = false; }, restart() { handle = makeHandler(); } };
}

function unavailable(result) {
  assert.equal(result.status, 422);
  assert.equal(result.data.error.code, 'AUDIO_UNAVAILABLE');
  noLinks(result.data);
}

test('Kugou candidates are session-scoped metadata and only a verified result may enter the room', async t => {
  const f = fixture(t);
  const owner = await f.login(), another = await f.login();
  assert.equal((await f.enqueue(owner)).status, 403);
  const found = await f.request(searchPath, owner);
  assert.equal(found.status, 200);
  noLinks(found.data);
  const [candidate] = found.data.tracks;
  assert.equal(candidate.id, id);
  assert.equal(candidate.catalogOrigin, 'kugou');
  assert.equal(candidate.catalogOnly, false);
  assert.equal((await f.enqueue(another)).status, 403);
  assert.equal(f.grants.length, 0);
  const admitted = await f.enqueue(owner);
  assert.equal(admitted.status, 200);
  assert.equal(f.grants.length, 1);
  const { track } = f.grants[0];
  assert.equal(track.kugouFileSize, song.kugouFileSize);
  assert.equal(track.kugouMixId, song.kugouMixId);
  assert.equal(admitted.data.room.current.id, id);
  assert.equal(admitted.data.room.current.title, song.title);
  noLinks([track, admitted.data, f.persisted()]);
});

test('Kugou client-supplied candidate flags and sizes cannot promote a metadata-only row', async t => {
  const f = fixture(t, { ...song, kugouFileSize: undefined, kugouMixId: undefined });
  const owner = await f.login();
  const found = await f.request(searchPath, owner);
  assert.equal(found.data.tracks[0].catalogOnly, true);
  unavailable(await f.enqueue(owner));
  unavailable(await f.request(resolvePath, owner));
  assert.equal(f.grants.length, 0);
  assert.equal((await f.request('/api/room', owner)).data.room.current, null);
});

test('Kugou permission refusal blocks enqueue, version promotion and direct resolution', async t => {
  const f = fixture(t);
  const owner = await f.login();
  await f.request(searchPath, owner);
  f.revoke();
  unavailable(await f.enqueue(owner));
  assert.ok(f.grants.length > 0);
  const versions = await f.request('/api/versions?trackId=' + id, owner);
  assert.equal(versions.status, 200);
  assert.equal(versions.data.tracks[0].availability, 'unavailable');
  noLinks(versions.data);
  unavailable(await f.enqueue(owner));
  unavailable(await f.request(resolvePath, owner));
  const { room } = (await f.request('/api/room', owner)).data;
  assert.equal(room.current, null);
  assert.deepEqual(room.queue, []);
});

test('Kugou resolves independently per listener and never persists a temporary URL in rooms or playlists', async t => {
  const f = fixture(t);
  const owner = await f.login(), guest = await f.login('乙');
  await f.request(searchPath, owner);
  assert.equal((await f.enqueue(owner)).status, 200);
  const first = await f.request(resolvePath, owner);
  const second = await f.request(resolvePath, guest);
  for (const result of [first, second]) {
    assert.equal(result.status, 200);
    assert.equal(result.data.kind, 'full');
    assert.equal(result.data.source, 'kugou');
    assert.equal(result.data.trackId, id);
    assert.equal(result.data.mediaPath, undefined);
    assert.ok(f.grants.some(grant => grant.url === result.data.url), 'only return a URL issued by the resolver');
  }
  assert.notEqual(first.data.url, second.data.url);
  const created = await f.request('/api/playlists', owner, { name: '测试歌单', requestId: '1'.repeat(32) });
  assert.equal(created.status, 201);
  const saved = await f.request('/api/playlists/' + created.data.playlist.id + '/tracks', owner, { trackId: id, track: forged });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.playlist.tracks[0].id, id);
  noLinks([saved.data, (await f.request('/api/room', guest)).data, f.persisted()]);
  f.restart();
  f.revoke();
  const playlist = (await f.request('/api/playlists', owner)).data.playlists[0];
  assert.equal(playlist.tracks[0].id, id);
  noLinks(playlist);
  unavailable(await f.request(resolvePath, guest));
  unavailable(await f.enqueue(owner));
});
