import assert from 'node:assert/strict';
import { test } from 'node:test';
import { androidTransportStatus, WebMediaSession, mediaArtworkURL } from '../public/media-session.js';

test('Android keeps a bounded buffering notification during recovery without inventing progress', () => {
  const pending = { playing: true, connected: false, awaitingSync: true };
  const read = (state = {}, status = 'disconnected', paused = true, options = {}) =>
    androidTransportStatus({ ...pending, ...state }, status, { paused }, { sameTrack: true, ...options });
  assert.equal(read({ recoveringSync: true }, 'playing', false), 'playing');
  assert.equal(read({ recoveringSync: true }, 'playing'), 'buffering');
  assert.equal(read(), 'buffering');
  assert.equal(read({ connected: true }, 'ready'), 'buffering');
  assert.equal(read({}, 'disconnected', true, { expired: true }), 'paused');
  assert.equal(read({ connected: true }, 'playing', false, { expired: true }), 'playing');
  assert.equal(read({ awaitingSync: false }), 'paused');
  assert.equal(read({}, 'disconnected', true, { sameTrack: false }), 'paused');
  for (const key of ['localSoloPaused', 'localRoomPaused', 'pausePending', 'scopeChanging', 'soloNeedsTakeover']) {
    assert.equal(read({ [key]: true }, 'playing', false, { preparing: true }), 'paused');
  }
  for (const status of ['error', 'blocked', 'paused', 'local-paused']) assert.equal(read({}, status), 'paused');
  assert.equal(read({ playing: false, connected: true }), 'paused');
  assert.equal(read({ playing: false, connected: true }, 'ready', true, { preparing: true }), 'buffering');
});

test('Android does not drop its media service between play and playing on the next song', () => {
  const state = { connected: true, playing: true };
  const read = (status, media, changes = {}, options = {}) =>
    androidTransportStatus({ ...state, ...changes }, status, media, { sameTrack: true, ...options });
  const ready = { paused: true, ended: false };
  const starting = { paused: false, ended: false };
  assert.equal(read('paused', { paused: true, ended: true }), 'buffering');
  assert.equal(read('paused', ready, { playing: false }, { preparing: true }), 'buffering');
  assert.equal(read('paused', starting), 'buffering');
  assert.equal(read('playing', starting), 'playing');
  // Re-emitting the store during a pending play() cannot override a stop.
  assert.equal(read('paused', ready), 'paused');
  assert.equal(read('paused', starting, {}, { expired: true }), 'paused');
  assert.equal(read('paused', starting, {}, { sameTrack: false }), 'paused');
  assert.equal(read('paused', starting, { connected: false, awaitingSync: true }), 'paused');
  assert.equal(read('paused', starting, { playing: false }), 'paused');
  for (const key of ['localSoloPaused', 'localRoomPaused', 'pausePending', 'scopeChanging', 'soloNeedsTakeover']) {
    assert.equal(read('paused', starting, { [key]: true }), 'paused');
  }
});

class FakeSession {
  constructor() { this.metadata = null; this.playbackState = 'none'; this.handlers = {}; this.positions = []; }
  setActionHandler(name, handler) { this.handlers[name] = handler; }
  setPositionState(state) { this.positions.push(state); }
}
class FakeMetadata { constructor(init) { Object.assign(this, init); } }

const track = { id: 'netease:1', title: '晴天', artist: '周杰伦', album: '叶惠美', cover: 'https://p1.music.126.net/cover.jpg' };

test('system artwork only accepts official HTTPS cover hosts', () => {
  assert.equal(mediaArtworkURL(track.cover), track.cover);
  assert.equal(mediaArtworkURL('https://music.126.net/cover.jpg'), 'https://music.126.net/cover.jpg');
  assert.equal(mediaArtworkURL('http://p1.music.126.net/cover.jpg'), '');
  assert.equal(mediaArtworkURL('https://evil.test/cover.jpg'), '');
  assert.equal(mediaArtworkURL('javascript:alert(1)'), '');
  assert.equal(mediaArtworkURL(''), '');
  assert.equal(mediaArtworkURL(`https://p1.music.126.net/${'a'.repeat(1000)}.jpg`), '');
});

test('media session publishes metadata, playback state and position', () => {
  const session = new FakeSession();
  const media = new WebMediaSession({ session, Metadata: FakeMetadata });
  media.update({ track, playing: false, connected: true, status: 'paused', position: 12, duration: 240, canSeek: true });
  assert.equal(session.metadata.title, '晴天');
  assert.equal(session.metadata.artist, '周杰伦');
  assert.deepEqual(session.metadata.artwork, [{ src: track.cover }]);
  assert.equal(session.playbackState, 'paused');
  assert.deepEqual(session.positions.at(-1), { duration: 240, position: 12, playbackRate: 1 });

  media.update({ track, playing: true, connected: true, status: 'playing', position: 30, duration: 240, canSeek: true });
  assert.equal(session.playbackState, 'playing');
  // Position updates are throttled; the first one after a track change still lands.
  assert.equal(session.positions.length, 1);
  media.update({ track: { ...track, id: 'netease:2' }, playing: true, connected: true, status: 'playing', position: 5, duration: 200, canSeek: true });
  assert.deepEqual(session.positions.at(-1), { duration: 200, position: 5, playbackRate: 1 });
});

test('media session actions drive playback only through injected callbacks', () => {
  const session = new FakeSession();
  const calls = [];
  const media = new WebMediaSession({
    session,
    Metadata: FakeMetadata,
    handlers: {
      onPlay: () => calls.push('play'),
      onPause: action => calls.push(action),
      onSeek: seconds => calls.push(['seek', seconds]),
      onSeekRelative: delta => calls.push(['relative', delta]),
      onPrevious: () => calls.push('previous'),
      onNext: () => calls.push('next'),
    },
  });
  session.handlers.play();
  session.handlers.pause();
  session.handlers.stop();
  session.handlers.seekto({ seekTime: 42.5 });
  session.handlers.seekforward({ seekOffset: 15 });
  session.handlers.seekbackward({});
  session.handlers.previoustrack();
  assert.deepEqual(calls, ['play', 'pause', 'stop', ['seek', 42.5], ['relative', 15], ['relative', -10], 'previous']);
  media.update({ track, connected: true, playing: true, status: 'playing', canSeek: true, duration: 240, canNext: false });
  assert.equal(session.handlers.nexttrack, null);
  media.update({ track, connected: true, playing: true, status: 'playing', canSeek: true, duration: 240, canNext: true, canPrevious: false });
  assert.equal(session.handlers.previoustrack, null);
  session.handlers.nexttrack();
  assert.equal(calls.at(-1), 'next');
  media.update({ track, connected: true, canPrevious: true });
  session.handlers.previoustrack();
  assert.equal(calls.at(-1), 'previous');
  media.clear();
  assert.equal(session.handlers.previoustrack, null);
});

test('clearing and unsupported environments stay safe', () => {
  const session = new FakeSession();
  const media = new WebMediaSession({ session, Metadata: FakeMetadata });
  media.update({ track, connected: true, playing: true, status: 'playing' });
  media.clear();
  assert.equal(session.metadata, null);
  assert.equal(session.playbackState, 'none');
  const unsupported = new WebMediaSession({ session: null, Metadata: null });
  assert.equal(unsupported.supported, false);
  assert.doesNotThrow(() => { unsupported.update({ track }); unsupported.clear(); });
});
