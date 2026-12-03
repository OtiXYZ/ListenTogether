import assert from 'node:assert/strict';
import test from 'node:test';
import { createHomeRecommendations, readSimilarTracks } from '../server/home-recommendations.js';
import { STARTER_TRACKS } from '../server/recommendations.js';
import { sameRecording } from '../public/song-versions.js';
import { discoveryFeedback } from '../public/discovery-feedback.js';
import { renderListeningHome } from '../public/listening-home.js';

const song = (id, artist, title = '歌曲' + id, more = {}) => ({
  id: 'netease:' + id, platform: 'netease', sourceId: String(id), title, artist, duration: 204, ...more,
});
const qq = track => ({ ...track, platform: 'qq', id: 'qq:Example' + track.sourceId, sourceId: 'Example' + track.sourceId });
const empty = { favorites: [], playlists: [], solo: [], history: [] };
const build = overrides => createHomeRecommendations({
  now: () => 0, discoverTracks: async () => [], similarTracks: async () => [],
  homeCharts: async () => [], normalizeTrack: track => track, ...overrides,
});

test('cold start uses both public charts, rotates across days and survives a missing provider', async () => {
  let now = 0;
  const calls = [];
  const chart = platform => Array.from({ length: 16 }, (_, i) => {
    const row = song((platform === 'qq' ? 100 : 0) + i, platform + i);
    return platform === 'qq' ? qq(row) : row;
  });
  const home = build({ now: () => now, homeCharts: async platform => { calls.push(platform); return chart(platform); } });
  const [one, same] = await Promise.all([home(empty), home(empty)]);
  assert.deepEqual(calls.sort(), ['netease', 'qq']);
  assert.deepEqual(one, same);
  for (const shelf of [one.tracks, one.forYou]) {
    assert.deepEqual(new Set(shelf.slice(0, 10).map(t => t.platform)), new Set(['qq', 'netease']));
    assert.equal(shelf.slice(0, 10).filter(t => t.discoveryReason === 'chart').length >= 5, true);
  }
  now += 86_400_000;
  assert.notDeepEqual((await home(empty)).tracks.slice(0, 5), one.tracks.slice(0, 5));
  assert.equal((await build({ homeCharts: async platform => {
    if (platform === 'qq') throw Error('offline');
    return chart(platform);
  } })(empty)).tracks.some(t => t.reasonDetail === '网易云热歌榜'), true);
  assert.equal((await build({})(empty)).tracks.length, STARTER_TRACKS.length);
});

test('two independent seed recordings outrank a single repeated result and keep the cheaper copy', async () => {
  const a = song(1, '甲'), b = song(2, '乙');
  const shared = song(3, '没听过的歌手', '桥', { vip: true });
  const free = { ...qq(shared), vip: false };
  const first = song(4, '独立新歌手'), recent = song(5, '刚听过');
  const digital = song(6, '从歌单后部导入的歌手');
  const live = song(7, shared.artist, '桥 (Live)');
  const seedCalls = [];
  const recentAlias = qq(recent);
  const favorites = [a, b, qq(a)];
  const playlist = { id: '私藏', name: '私藏', tracks: [...Array(70).fill(a), digital] };
  const home = build({ similarTracks: async track => {
    seedCalls.push(track.id);
    return track.artist === a.artist
      ? [first, first, first, recentAlias, digital, shared, live]
      : [song(8, '另一个歌手'), free];
  } });
  const profile = { favorites, history: [recent], solo: [], playlists: [playlist] };
  const { tracks, forYou } = await home(profile);
  assert.equal(seedCalls.length, 2);
  assert.equal(tracks[0].id, free.id);
  assert.equal(tracks[0].discoveryReason, 'shared-seeds');
  assert.ok(tracks[0].reasonDetail.includes(a.title) && tracks[0].reasonDetail.includes(b.title));
  assert.ok(tracks.some(t => t.id === live.id));
  assert.equal(tracks.some(t => [digital.id, recentAlias.id, shared.id].includes(t.id)), false);
  assert.equal(forYou[0].id, free.id);
  assert.ok(forYou.some(t => favorites.some(item => sameRecording(t, item))));
  assert.ok(forYou.filter(t => !favorites.some(item => sameRecording(t, item))).length >= 4);
  for (const shelf of [tracks, forYou]) {
    assert.equal(shelf.some((row, i) => shelf.slice(i + 1).some(other => sameRecording(other, row))), false);
  }
  const feedback = discoveryFeedback(null, '甲');
  feedback.hide(shared, 'for-you');
  assert.equal(feedback.lastHiddenShelf, 'for-you');
  for (const shelf of [tracks, forYou]) assert.equal(feedback.visible(shelf).some(t => t.id === free.id), false);
  feedback.undo();
  assert.equal(feedback.visible(forYou)[0].id, free.id);
});

test('overlapping personal playlists boost a candidate artist while repeated imports count only once', async () => {
  const a = song(10, '甲'), b = song(20, '乙'), ordinary = song(22, '其他歌手'), target = song(23, '有交集的歌手');
  const fromList = song(24, target.artist), own = { ...empty, favorites: [a, b] };
  const lists = [0, 1, 2].map(i => ({ id: '列表' + i, name: '列表', tracks: [a, fromList] }));
  const home = build({ similarTracks: async track => track.id === a.id ? [ordinary, target] : [] });
  const base = (await home(own)).tracks;
  assert.ok(base.findIndex(t => t.id === ordinary.id) < base.findIndex(t => t.id === target.id));
  const combined = (await home({ ...own, playlists: lists })).tracks;
  assert.ok(combined.findIndex(t => t.id === target.id) < combined.findIndex(t => t.id === ordinary.id));
  const single = (await home({ ...own, playlists: lists.slice(0, 1) })).tracks;
  const repeated = (await home({ ...own, playlists: [lists[0], lists[0], lists[0]] })).tracks;
  assert.deepEqual(repeated, single);
});

test('completed solo tastes seed discovery while general room history only removes heard recordings', async () => {
  const solo = song(1, '自己听的歌手'), room = song(2, '房间歌手'), next = song(3, '相似的新歌手');
  const seeds = [];
  const home = build({ similarTracks: async track => { seeds.push(track.id); return [room, next]; } });
  const results = await home({ ...empty, history: [solo, room], solo: [solo] });
  assert.deepEqual(seeds, [solo.id]);
  assert.equal(results.tracks[0].id, next.id);
  assert.equal(results.tracks.some(row => row.id === room.id), false);
  assert.equal(results.forYou.some(row => row.id === room.id), false);
});

test('a QQ seed uses public neighbours only for a matching original, never a live or a namesake', async () => {
  const original = song(1888, '原唱', '回来'), seed = qq(original);
  const live = song(1889, original.artist, original.title, { album: 'Live', duration: original.duration });
  const namesake = song(1890, '翻唱', original.title);
  const calls = [];
  const fetchImpl = async url => {
    calls.push(new URL(url).searchParams.get('songid'));
    return Response.json({ code: 200, songs: [{ id: 2001, name: '新作', artists: [{ name: '另一位歌手' }], duration: 180000 }] });
  };
  const ctx = rows => ({ searchTracks: async (query, options) => {
    assert.equal(options.platform, 'netease');
    assert.ok(query.includes(original.title));
    return { tracks: rows };
  }, fetchImpl, signal: AbortSignal.timeout(1000) });
  assert.deepEqual(await readSimilarTracks(seed, ctx([live, namesake])), []);
  const [found] = await readSimilarTracks(seed, ctx([live, namesake, original]));
  assert.deepEqual(calls, ['1888']);
  assert.equal(found.artist, '另一位歌手');
});

test('both homepage shelves show the actual reason, escape remote names and provide per-song feedback', () => {
  const track = { ...song(12, '甲'), discoveryReason: 'similar-track', reasonDetail: '<朋友>', alsoReason: '也是你收藏过的歌手' };
  const html = renderListeningHome({ tracks: [track], discoveries: { tracks: [track] },
    image: () => '', icon: () => '', badge: () => '', scope: 'mobile' });
  assert.equal((html.match(/和《&lt;朋友&gt;》相似 · 也是你收藏过的歌手/g) || []).length, 2);
  assert.equal((html.match(/data-ms-action="suppress-discovery"/g) || []).length, 2);
});

test('for-you recalls deliberate solo replays and learned next tracks, while discovery stays new', async () => {
  const seed = song(200, '甲'), follow = song(201, '乙'), unrelated = song(202, '丙');
  const solo = [seed, unrelated, song(203, '戊'), follow, seed, song(204, '丁'), follow, seed, song(205, '己')];
  const newTrack = song(230, '新歌手');
  const home = build({ similarTracks: async () => [newTrack] });
  const result = await home({ ...empty, solo, history: solo });
  assert.equal(result.forYou[0].id, follow.id);
  assert.equal(result.forYou[0].discoveryReason, 'solo-transition');
  assert.ok(result.forYou.slice(0, 10).some(track => track.id === newTrack.id));
  assert.ok(result.forYou.slice(0, 10).filter(track => solo.some(s => s.id === track.id)).length >= 5);
  assert.ok(result.tracks.every(track => !solo.some(s => s.id === track.id)));
});

test('matching consecutive album listens continue from the correct position; isolated listens make no album call', async () => {
  const album = [1, 2, 3, 4].map(id => song(id, '夜行', '作品' + id, { album: '第一张', albumId: '778' }));
  const albumCalls = [];
  const radios = [];
  const home = build({ readMusicPage: async (params, { trackLimit }) => {
    albumCalls.push(params.seed.id);
    assert.equal(params.view, 'album'); assert.equal(params.id, '778'); assert.equal(trackLimit, 100);
    return { tracks: album };
  }, similarTracks: async track => { radios.push(track.id); return []; } });
  const solo = [album[1], album[0], song(20, '另一个人')];
  const picks = await home({ ...empty, history: solo, solo });
  assert.equal(picks.forYou[0].id, album[2].id);
  assert.equal(picks.forYou[0].discoveryReason, 'album-next');
  assert.equal(radios.length, 1);
  await home({ ...empty, history: [album[3]], solo: [album[3]] });
  assert.deepEqual(albumCalls, [album[1].id]);
});

test('a cheaper intermediate release cannot join two incompatible duration variants', async () => {
  const a = song(300, '现场组', '重名录音', { duration: 100, vip: true });
  const b = { ...qq(song(301, '现场组', '重名录音')), duration: 102, vip: false };
  const c = song(302, '现场组', '重名录音', { duration: 104 });
  const seed = song(400, '收藏歌手');
  const { tracks } = await build({ similarTracks: async () => [a, b, c] })({ ...empty, favorites: [seed] });
  assert.deepEqual(new Set(tracks.filter(track => track.title === a.title).map(track => track.id)), new Set([b.id, c.id]));
});
