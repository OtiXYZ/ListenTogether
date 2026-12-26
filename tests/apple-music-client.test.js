import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createAppleMusic } from '../public/apple-music.js';
import { AudioPlayer } from '../public/audio-player.js';

function fixture() {
  const stored = new Map();
  const storage = {
    getItem: key => stored.get(key),
    setItem: (key, value) => stored.set(key, value),
    removeItem: key => stored.delete(key),
  };
  const states = { playing: 2, paused: 3, ended: 5, waiting: 8, completed: 10 };
  const music = Object.assign(new EventTarget(), {
    isAuthorized: false,
    storefrontCountryCode: 'HK',
    currentPlaybackDuration: 210,
    currentPlaybackTime: 0,
    emit(type, state) { this.dispatchEvent(Object.assign(new Event(type), { state })); },
    async authorize() {
      this.isAuthorized = true;
      this.emit('authorizationStatusDidChange');
      return 'private-user-token';
    },
    async unauthorize() {
      this.isAuthorized = false;
      this.emit('authorizationStatusDidChange');
    },
    async setQueue({ song, startPlaying, repeatMode }) {
      assert.equal(startPlaying, false);
      assert.equal(repeatMode, 0);
      this.currentPlaybackTime = 0;
      this.queue = { currentItem: { id: song } };
      return this.queue;
    },
    async seekToTime(value) { this.currentPlaybackTime = value; },
    play() {
      this.nowPlayingItem = this.queue.currentItem;
      this.isPlaying = true;
      this.emit('playbackStateDidChange', states.playing);
    },
    pause() {
      this.isPlaying = false;
      this.emit('playbackStateDidChange', states.paused);
    },
  });
  const kit = {
    PlaybackStates: states,
    PlayerRepeatMode: { none: 0 },
    PlaybackBitrate: { HIGH: 256 },
    async configure({ developerToken, bitrate }) {
      assert.equal(developerToken, 'developer');
      assert.equal(bitrate, 256);
      return music;
    },
  };
  const requests = [];
  const session = (connectionId, overrides = {}) => createAppleMusic({
    loadSDK: async () => kit,
    getToken: async (...args) => {
      requests.push(args);
      return { developerToken: 'developer', connectionId };
    },
    storage,
    ...overrides,
  });
  return { music, session, requests, stored, states, client: session('one') };
}

test('MusicKit configuration coalesces, restores only a matching session and never hands out Apple tokens', async () => {
  const { client, requests, stored, session, music } = fixture();
  const notifications = [];
  const unsubscribe = client.subscribe(state => notifications.push(state));
  await Promise.all([client.prepare(), client.prepare()]);
  assert.equal(client.isAuthorized, false);
  assert.throws(() => client.createMedia(123, 210), /登录/);
  assert.equal(await client.authorize(), undefined);
  assert.deepEqual(notifications, [{ isAuthorized: true, storefront: 'hk' }]);
  assert.deepEqual([...stored.values()], ['one']);
  assert.deepEqual(requests, [[]]);
  unsubscribe();
  music.storefrontCountryCode = 'jp';
  music.emit('storefrontCountryCodeDidChange');
  assert.equal(client.storefront, 'jp');
  assert.equal(notifications.length, 1);
  client.destroy();

  const other = session('other');
  await other.prepare();
  assert.equal(other.isAuthorized, false);
  assert.equal(other.storefront, 'cn');
  other.destroy();
  const restored = session('one');
  assert.ok(restored.hasSavedConnection);
  await restored.prepare();
  assert.equal(restored.isAuthorized, true);
  await restored.unauthorize();
  assert.equal(music.isAuthorized, false);
  assert.equal(restored.hasSavedConnection, false);
  assert.equal(stored.size, 0);
});

test('MusicKit failure can retry, and a late login never reopens a signed-out session', async () => {
  const { session, music, stored } = fixture();
  let count = 0;
  const client = session('one', { getToken: async () => {
    if (!count++) throw new Error('暂未配置');
    return { developerToken: 'developer', connectionId: 'one' };
  } });
  await assert.rejects(client.prepare(), /暂未配置/);
  await client.prepare();
  const login = Promise.withResolvers();
  music.authorize = () => login.promise;
  const pending = client.authorize();
  await client.unauthorize();
  music.isAuthorized = true;
  login.resolve('private-user-token');
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(client.isAuthorized, false);
  assert.equal(stored.size, 0);
});

test('a revoked Apple session cannot silently reconnect to the next MusicKit account', async () => {
  const { music, client, stored } = fixture();
  await client.authorize();
  const media = client.createMedia('123', 210);
  await media.play();
  await music.unauthorize();
  assert.equal(media.src, '');
  assert.equal(music.volume, 0);
  assert.equal(client.isAuthorized, false);
  assert.equal(stored.size, 0);
  await music.authorize();
  await client.prepare();
  assert.equal(client.isAuthorized, false);
  assert.throws(() => client.createMedia('123', 210), /登录/);
  await client.authorize();
  assert.equal(client.isAuthorized, true);
  client.destroy();
});

test('logout detaches locally even if MusicKit rejects pause and never finishes revoking', { timeout: 3000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { music, client, stored } = fixture();
  await client.authorize();
  const media = client.createMedia('123', 210);
  await media.play();
  music.pause = () => { throw new Error('revoked'); };
  music.unauthorize = () => new Promise(() => {});
  const logout = assert.rejects(client.unauthorize(), /已断开本机连接/);
  assert.equal(media.src, '');
  assert.equal(music.volume, 0);
  assert.equal(stored.size, 0);
  t.mock.timers.tick(15000);
  await logout;
  await client.prepare();
  assert.equal(client.isAuthorized, false);
  client.destroy();
});

test('a late Apple login cannot replace a connection changed in another tab', async t => {
  const events = new EventTarget();
  for (const name of ['addEventListener', 'removeEventListener']) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
    globalThis[name] = events[name].bind(events);
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor);
      else delete globalThis[name];
    });
  }
  const { music, client, stored } = fixture();
  await client.prepare();
  const popup = Promise.withResolvers();
  music.authorize = () => popup.promise;
  const login = client.authorize();
  const key = 'tongpin.apple-music.connection.v1';
  stored.set(key, 'other');
  events.dispatchEvent(Object.assign(new Event('storage'), { key, newValue: 'other' }));
  music.isAuthorized = true;
  popup.resolve();
  await assert.rejects(login, { name: 'AbortError' });
  assert.equal(client.isAuthorized, false);
  assert.equal(stored.get(key), 'other');
  client.destroy();
});

test('Apple decoder follows seek, volume, pause, replay, media end and logout without sending the token', async () => {
  const { music, client, states } = fixture();
  await client.authorize();
  const media = client.createMedia('123', 210);
  const events = [];
  for (const name of ['loadedmetadata', 'playing', 'timeupdate', 'seeking', 'seeked', 'pause', 'ended']) {
    media.addEventListener(name, () => events.push(name));
  }
  media.volume = .4;
  media.currentTime = 38;
  await media.play();
  assert.equal(media.currentSrc, 'apple:123');
  assert.equal(media.currentTime, 38);
  assert.equal(music.volume, .4);
  media.muted = true;
  assert.equal(music.volume, 0);
  media.muted = false;
  media.playbackRate = 1.03;
  assert.equal(music.playbackRate, 1.03);
  music.currentPlaybackTime = 39;
  music.emit('playbackTimeDidChange');
  assert.equal(media.currentTime, 39);
  media.pause();
  assert.equal(music.isPlaying, false);
  await media.play();
  music.emit('playbackStateDidChange', states.ended);
  music.emit('playbackStateDidChange', states.completed);
  assert.equal(media.currentTime, 210);
  assert.deepEqual(events, ['loadedmetadata', 'seeking', 'seeked', 'playing', 'timeupdate', 'pause', 'playing', 'ended']);
  media.currentTime = 0;
  await media.play();
  assert.equal(media.ended, false);
  await client.unauthorize();
  assert.equal(media.src, '');
  assert.equal(music.isPlaying, false);
  assert.equal(music.volume, 0);
});

test('Apple playback rejects previews and wrong recordings, handles a mid-song DRM fallback', async () => {
  for (const kind of ['previewOnly', 'short', 'wrong', 'drm', 'failed']) {
    const { client, music } = fixture();
    await client.authorize();
    if (kind === 'previewOnly') music.previewOnly = true;
    if (kind === 'short') music.currentPlaybackDuration = 30;
    if (kind === 'wrong') music.setQueue = async () => ({ currentItem: { id: '999' } });
    if (kind === 'failed') music.play = async () => { throw new Error('private-user-token'); };
    const media = client.createMedia('123', 210);
    const error = once(media, 'error');
    if (kind === 'drm') {
      await media.play();
      music.emit('drmUnsupported');
    } else await assert.rejects(media.play(), { name: 'AbortError' });
    await error;
    assert.equal(media.error.appleCode, 'APPLE_PLAYBACK_UNAVAILABLE');
    assert.doesNotMatch(media.error.message, /private/);
    assert.ok(!music.volume && !music.isPlaying);
    client.destroy();
  }
});

test('Apple waits for duration before audible output and honors a user gesture after browser blocking', async () => {
  const { music, client } = fixture();
  await client.authorize();
  const media = client.createMedia('123', 210);
  const play = music.play;
  music.play = () => { throw new DOMException('browser block', 'NotAllowedError'); };
  await assert.rejects(media.play(), { name: 'NotAllowedError' });
  music.play = () => music.dispatchEvent(Object.assign(new Event('mediaPlaybackError'), {
    error: { code: 'USER_INTERACTION_REQUIRED' },
  }));
  await assert.rejects(media.play(), { name: 'NotAllowedError' });
  assert.equal(media.error, null);
  music.play = play;
  music.currentPlaybackDuration = NaN;
  const pending = media.play();
  assert.equal(music.isPlaying, true);
  assert.equal(music.volume, 0);
  music.currentPlaybackDuration = 210;
  music.emit('playbackDurationDidChange');
  await pending;
  assert.equal(music.volume, 1);
  client.destroy();
});

test('Apple keeps a resumed song muted until its duration and identity have been checked again', async () => {
  const { music, client } = fixture();
  await client.authorize();
  const media = client.createMedia('123', 210);
  await media.play();
  media.pause();
  music.currentPlaybackDuration = NaN;
  music.queue.currentItem = {};
  const pending = media.play();
  assert.equal(music.volume, 0);
  music.currentPlaybackDuration = 210;
  music.emit('playbackDurationDidChange');
  assert.equal(music.volume, 0);
  music.nowPlayingItem = music.queue.currentItem = { id: '123' };
  music.emit('playbackTimeDidChange');
  await pending;
  assert.equal(music.volume, 1);
  client.destroy();
});

test('Apple stops if playback silently switches to a preview, a different recording or a revoked account', async () => {
  for (const change of [
    { previewOnly: true }, { currentPlaybackDuration: 30 }, { nowPlayingItem: { id: '999' } }, { isAuthorized: false },
  ]) {
    const { music, client } = fixture();
    await client.authorize();
    const media = client.createMedia('123', 210);
    await media.play();
    Object.assign(music, change);
    music.emit('playbackTimeDidChange');
    assert.equal(music.volume, 0);
    assert.equal(music.isPlaying, false);
    assert.equal(media.error?.appleCode, 'APPLE_PLAYBACK_UNAVAILABLE');
    client.destroy();
  }
});

test('stuck MusicKit queue and seek commands time out and allow a later song to start', { timeout: 3000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const method of ['setQueue', 'seekToTime']) {
    const { music, client } = fixture();
    await client.authorize();
    const original = music[method];
    const entered = Promise.withResolvers();
    music[method] = () => {
      entered.resolve();
      return new Promise(() => {});
    };
    const media = client.createMedia('123', 210);
    media.currentTime = 65;
    const failed = assert.rejects(media.play(), { name: 'AbortError' });
    await entered.promise;
    t.mock.timers.tick(15000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(media.error?.appleCode, 'APPLE_PLAYBACK_UNAVAILABLE');
    await failed;
    music[method] = original;
    const next = client.createMedia('456', 210);
    await next.play();
    assert.equal(music.nowPlayingItem.id, '456');
    assert.equal(music.volume, 1);
    client.destroy();
  }
});

test('replacing an unresponsive MusicKit queue keeps the ordering deadline and rejects late changes', { timeout: 3000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { music, client } = fixture();
  await client.authorize();
  const original = music.setQueue;
  const stalled = Promise.withResolvers();
  music.setQueue = async function (options) {
    if (options.song === '123') await stalled.promise;
    return original.call(this, options);
  };
  const old = client.createMedia('123', 210);
  const abandoned = assert.rejects(old.play(), { name: 'AbortError' });
  await Promise.resolve();
  const replacement = client.createMedia('456', 210);
  const play = replacement.play();
  t.mock.timers.tick(15000);
  await Promise.all([abandoned, play]);
  assert.equal(old.error, null);
  assert.equal(music.nowPlayingItem.id, '456');
  assert.equal(music.volume, 1);
  stalled.resolve();
  await new Promise(resolve => setImmediate(resolve));
  music.emit('nowPlayingItemDidChange');
  assert.equal(music.volume, 0);
  assert.equal(replacement.error?.appleCode, 'APPLE_PLAYBACK_UNAVAILABLE');
  client.destroy();
});

test('Apple serializes outstanding queue writes and detaches cancelled tracks before switching songs', async () => {
  const { music, client } = fixture();
  await client.authorize();
  const original = music.setQueue;
  const deferred = Promise.withResolvers();
  const ids = [];
  music.setQueue = async function (options) {
    ids.push(options.song);
    if (options.song === '123') await deferred.promise;
    return original.call(this, options);
  };
  const old = client.createMedia('123', 210);
  const obsolete = assert.rejects(old.play(), { name: 'AbortError' });
  await Promise.resolve();
  const replacement = client.createMedia('456', 210);
  const play = replacement.play();
  await Promise.resolve();
  assert.deepEqual(ids, ['123']);
  deferred.resolve();
  await Promise.all([play, obsolete]);
  assert.deepEqual(ids, ['123', '456']);
  assert.equal(music.nowPlayingItem.id, '456');
  old.pause();
  old.volume = 0;
  assert.ok(music.isPlaying && music.volume);
  replacement.removeAttribute('src');
  replacement.load();
  music.emit('mediaPlaybackError');
  assert.equal(old.error, null);
  assert.equal(replacement.error, null);
  assert.equal(music.isPlaying, false);
});

test('AudioPlayer syncs MusicKit to the room, then switches only its own decoder after DRM failure', async t => {
  const { client, music } = fixture();
  await client.authorize();
  const state = {
    current: { id: 'apple:123', sourceId: '123', platform: 'apple', duration: 210 },
    currentId: 'apple:123', joinedRoomId: 'room', playbackScope: 'room', playbackVersion: 4,
    playing: true, connected: true, volume: .8, position: 36, clockTrusted: true,
  };
  let publish;
  const requests = [];
  const room = {
    getState: () => state,
    subscribe(handler) { publish = handler; },
    getExpectedPosition: () => state.position,
    async resolveTrack(id, { source }) {
      requests.push({ id, source });
      return { kind: 'full', url: 'https://test.invalid/alt', resolvedPlatform: 'qq', sourceReason: 'QQ 音乐' };
    },
  };
  const audio = Object.assign(new EventTarget(), {
    paused: true, currentTime: 0, duration: 210, playbackRate: 1, readyState: 0,
    play() { this.paused = false; },
    pause() { this.paused = true; },
    load() { this.readyState = this.src ? 4 : 0; },
    removeAttribute() { this.src = ''; },
  });
  const player = new AudioPlayer(room, { appleMusic: client, audio, syncInterval: 0 });
  t.after(() => { player.destroy(); client.destroy(); });
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await flush();
  assert.equal(player.getStatus().resolvedPlatform, 'apple');
  assert.equal(music.currentPlaybackTime, 36);
  assert.equal(music.isPlaying, true);
  assert.deepEqual(requests, []);
  state.playing = false;
  state.playbackVersion++;
  publish(state);
  assert.equal(music.isPlaying, false);
  state.playing = true;
  state.position = 92;
  state.playbackVersion++;
  publish(state);
  await flush();
  assert.equal(music.currentPlaybackTime, 92);
  music.emit('drmUnsupported');
  await flush();
  assert.equal(music.isPlaying, false);
  assert.deepEqual(requests, [{ id: 'apple:123', source: 'auto' }]);
  assert.equal(player.getStatus().currentId, 'apple:123');
  assert.equal(player.getStatus().resolvedPlatform, 'qq');
  assert.equal(audio.currentTime, 92);
  assert.equal(audio.paused, false);
  assert.equal(state.playbackVersion, 6);
  await player.chooseAppleRoomSource('auto');
  await flush();
  assert.equal(player.getStatus().resolvedPlatform, 'apple');
  assert.equal(music.isPlaying, true);
  const pending = Promise.withResolvers();
  room.resolveTrack = async (id, options) => {
    if (options.source === 'netease') return pending.promise;
    return { kind: 'full', url: 'https://test.invalid/qq', resolvedPlatform: 'qq' };
  };
  const old = player.chooseAppleRoomSource('netease');
  await player.chooseAppleRoomSource('qq');
  pending.resolve({ kind: 'full', url: 'https://test.invalid/old', resolvedPlatform: 'netease' });
  await old;
  assert.equal(music.isPlaying, false);
  assert.equal(player.getStatus().sourceChoice, 'qq');
  assert.equal(player.audio.src, 'https://test.invalid/qq');
  assert.equal(state.playbackVersion, 6);
  state.currentId = 'apple:456';
  state.current = { ...state.current, id: state.currentId, sourceId: '456' };
  state.position = 0;
  state.playbackVersion++;
  publish(state);
  await flush();
  assert.equal(player.getStatus().sourceChoice, 'auto');
  assert.equal(player.getStatus().resolvedPlatform, 'apple');
  assert.equal(audio.paused, true);
  assert.equal(music.nowPlayingItem.id, '456');
});

test('an unconnected solo listener never resolves a substitute, and a room retries another decoder only locally', async t => {
  const state = {
    current: { id: 'apple:98', platform: 'apple', sourceId: '98', duration: 180 },
    currentId: 'apple:98', scopeVersion: 1, playbackVersion: 5, playbackScope: 'solo',
    volume: .5, playing: true, connected: true,
  };
  const sources = [];
  let publish;
  const room = {
    getState: () => state, getExpectedPosition: () => 44,
    subscribe(handler) { publish = handler; },
    async resolveTrack(id, { source }) {
      sources.push(source);
      const resolvedPlatform = source === 'netease' ? 'netease' : 'qq';
      return { kind: 'full', resolvedPlatform, url: 'https://test.invalid/' + resolvedPlatform };
    },
  };
  const audio = Object.assign(new EventTarget(), {
    currentTime: 0, readyState: 0, paused: true, duration: 180, playbackRate: 1,
    removeAttribute() { this.src = ''; },
    load() { this.readyState = this.src ? 4 : 0; this.error = null; },
    pause() { this.paused = true; },
    play() { this.paused = false; },
  });
  const player = new AudioPlayer(room, { audio, syncInterval: 0 });
  t.after(() => player.destroy());
  const flush = () => new Promise(resolve => setImmediate(resolve));
  await flush();
  assert.equal(player.getStatus().code, 'APPLE_MUSIC_LOGIN_REQUIRED');
  assert.deepEqual(sources, []);
  assert.equal(await player.chooseAppleRoomSource('qq'), false);
  Object.assign(state, { scopeVersion: 2, playbackScope: 'room', joinedRoomId: 'test' });
  publish(state);
  await flush();
  assert.equal(player.getStatus().resolvedPlatform, 'qq');
  audio.error = { code: 3 };
  audio.dispatchEvent(new Event('error'));
  await flush();
  assert.deepEqual(sources, ['auto', 'netease']);
  assert.equal(player.getStatus().resolvedPlatform, 'netease');
  assert.equal(player.getStatus().sourceChoice, 'auto');
  assert.equal(audio.currentTime, 44);
  assert.equal(state.playbackVersion, 5);
  Object.assign(state, { scopeVersion: 3, playbackScope: 'solo', joinedRoomId: null });
  publish(state);
  await flush();
  assert.equal(audio.paused, true);
  assert.equal(player.getStatus().code, 'APPLE_MUSIC_LOGIN_REQUIRED');
});
