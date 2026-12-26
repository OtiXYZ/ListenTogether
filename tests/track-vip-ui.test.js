import assert from 'node:assert/strict';
import test from 'node:test';
import { renderHomeMusicPage, renderListeningHome } from '../public/listening-home.js';
import { MobileShell } from '../public/mobile-shell.js';
import { MusicPagePanel } from '../public/music-page-ui.js';
import { RoomPlaylistsPanel } from '../public/room-playlists-ui.js';
import { RoomRecapsPanel } from '../public/room-recaps-ui.js';

const vip = { id: 'qq:vip000000001', title: '会员曲', artist: '测试歌手', platform: 'qq', vip: true };
const tracks = [vip, { ...vip, id: 'qq:free00000001', vip: false }, { ...vip, id: 'qq:unknown00001', vip: undefined },
  { ...vip, platform: 'netease', id: 'netease:3' }];
const controls = { icon: () => '', image: () => '', badge: () => '' };

function badges(html, qq = 1, netease = 1) {
  assert.equal((html.match(/class="vip-badge vip-badge-qq"/g) || []).length, qq);
  assert.equal((html.match(/class="vip-badge vip-badge-netease"/g) || []).length, netease);
}

test('home, discovery, continuation, daily songs and charts label only explicitly identified VIP tracks', () => {
  for (const coverLayout of [false, true]) {
    const html = renderListeningHome({ ...controls, tracks, discoveries: { tracks }, coverLayout,
      continuation: { track: vip, elapsed: 1 } });
    badges(html, coverLayout ? 2 : 3, 2);
    assert.match(html, /aria-label="播放：会员曲 · VIP"/);
  }
  for (const activeFeed of ['qq-daily', 'chart']) {
    const key = activeFeed === 'chart' ? 'qq-chart' : activeFeed;
    badges(renderHomeMusicPage({ ...controls, activeFeed, chartPlatform: 'qq',
      feeds: { [key]: { status: 'ready', tracks: tracks.slice(0, 3) } } }), 1, 0);
  }
});

test('music pages, room history, suggested songs and recaps preserve the platform of each VIP badge', () => {
  const body = { querySelectorAll: () => [] };
  for (const view of ['album', 'artist', 'chart', 'radio']) {
    MusicPagePanel.prototype.render.call({ escape: String, stack: [], back: () => '', image: () => '',
      client: { getState: () => ({}) }, dialog: { querySelector: () => body }, page: { view, tracks, albums: [] } });
    badges(body.innerHTML);
  }
  const shell = Object.assign(Object.create(MobileShell.prototype), {
    state: { playbackScope: 'room', joinedRoom: {}, recentPlayed: tracks }, callbacks: { onAddRoomHistory() {} },
    roomSuggestions: { result: { suggestionId: 'test', tracks } },
  });
  badges(shell.renderRoomHistory());
  badges(shell.renderRoomSuggestions());
  RoomRecapsPanel.prototype.render.call({ escape: String, sessions: body, entries: tracks.map((track, index) => ({
    sessionId: 1, sequence: index, ordinal: index + 1, track, sessionStartedAt: 0, startedAt: 0,
  })) });
  badges(body.innerHTML);
});

test('room playlist and add-song search both show matching VIP badges', t => {
  const list = { dataset: {}, contains: () => false, querySelector: () => null };
  const results = { dataset: {} };
  const elements = { '[data-room-playlist-contents]': list, '[data-room-playlist-results]': results };
  globalThis.document = { activeElement: {} };
  t.after(() => { delete globalThis.document; });
  RoomPlaylistsPanel.prototype.render.call({
    client: {}, state: { connected: true, recentPlayed: [] }, selected: 'list',
    playlist: { id: 'list', name: '房间歌单', tracks }, rows: tracks, escape: String,
    dialog: { querySelector: selector => elements[selector] || {} },
  });
  badges(list.innerHTML);
  badges(results.innerHTML);
});
