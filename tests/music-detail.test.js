import test from 'node:test';
import assert from 'node:assert/strict';
import { listenerPage, detailMarkup, detailSections } from '../public/music-detail.js';

const state = {
  user: { username: 'me' }, playbackScope: 'room',
  members: [{ id: 'friend', name: '同桌' }],
  currentId: 'now', queue: ['next', 'mine'],
  requestedBy: { now: 'friend', next: 'friend', mine: 'me' },
  history: ['mine', 'now'], liked: ['private'],
  playlists: [{ id: 'collection', platform: 'custom' }, { id: 'device', platform: 'local' }],
  listenedSeconds: 125,
};
const resolve = id => ({ id, title: id, artist: '歌手', platform: 'netease' });
const render = (page, playbackScope = 'solo') => detailMarkup(page, { playbackScope }, {
  escape: value => String(value ?? '').replaceAll('<', '&lt;').replaceAll('"', '&quot;'),
  image: () => '',
});

test('the personal page resolves library IDs and excludes device-only collections', () => {
  const self = listenerPage(state, 'me', resolve);
  assert.deepEqual(detailSections(self).map(([key,, rows]) => [key, rows.map(row => row.id)]), [
    ['history', ['mine', 'now']], ['favorites', ['private']], ['playlists', ['collection']],
  ]);
  assert.match(render(self), /data-music-page="report"/);
});

test('a room member page only resolves their current and pending requests', () => {
  const seen = [];
  const page = listenerPage(state, 'friend', id => {
    seen.push(id);
    return resolve(id);
  });
  assert.deepEqual(seen, ['now', 'next']);
  assert.equal(page.title, '同桌');
  assert.doesNotMatch(render(page, 'room'), /data-music-page="report"|private|mine|collection/);
  assert.throws(() => listenerPage({ ...state, members: [] }, 'friend', resolve));
  assert.throws(() => listenerPage({ ...state, playbackScope:'solo' }, 'friend', resolve));
});

test('a random room uses the full request pool rather than only the preview queue', () => {
  const roomPlayback = { mode:'random', pool:[{ id:'next' }, { id:'now' }, { id:'extra' }] };
  const requestedBy = { ...state.requestedBy, extra:'friend' };
  const page = listenerPage({ ...state, roomPlayback, requestedBy }, 'friend', resolve);
  assert.deepEqual(page.tracks.map(t => t.id), ['now', 'next', 'extra']);
});

test('the album links to each credited artist once and offers the right playback action', () => {
  const artists = [{ id:'101', name:'歌手甲' }, { id:'102', name:'歌手乙' }];
  const tracks = ['one', 'two'].map(id => ({ ...resolve(id), artists }));
  const page = { view:'album', title:'<test>', tracks };
  const solo = render(page);
  assert.match(solo, /&lt;test>/);
  assert.equal(solo.match(/data-music-page="artist"/g).length, 2);
  assert.match(solo, /播放整张专辑/);
  const room = render(page, 'room');
  assert.equal(room.match(/data-music-page="queue"/g).length, 2);
  assert.doesNotMatch(room, /data-music-page="play"/);
});

test('an artist with only albums opens the available section', () => {
  const page = { view:'artist', title:'歌手', tracks:[], albums:[{ id:'37', title:'首张专辑' }] };
  assert.deepEqual(detailSections(page).map(([key]) => key), ['albums']);
  assert.match(render(page), /data-music-page="album" data-id="37"/);
});

test('mixed artist catalogs keep the album and song source even when another catalog opened the page', () => {
  const page = { view:'artist', title:'甲', platform:'netease',
    albums:[{id:'003abcdeAAAA11',title:'来自 QQ 的专辑',platform:'qq'}],
    tracks:[{...resolve('qq:AB1234567890'),platform:'qq',album:'来自 QQ 的专辑',albumId:'003abcdeAAAA11'}] };
  for(const section of ['tracks','albums']) {
    const html=detailMarkup(page,{playbackScope:'solo'}, { escape:String, image:()=>'', section });
    assert.match(html,/data-music-page="album" data-id="003abcdeAAAA11" data-platform="qq"/);
  }
});
