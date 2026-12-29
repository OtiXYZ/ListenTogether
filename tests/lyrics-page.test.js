import test from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';
import { parseLrc, currentLyricIndex, LyricsPage } from '../public/lyrics-page.js';
import { appURL } from '../public/app-path.js';
import { FoliaLyrics } from '../public/folia-lyrics.js';

test('Folia ignores readiness from a stale frame or a previous selection of the same mode', t => {
  t.mock.method(globalThis, 'setTimeout', () => 1);
  t.mock.method(globalThis, 'clearTimeout', () => {});
  const location = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { origin: 'http://localhost' } });
  t.after(() => {
    if (location) Object.defineProperty(globalThis, 'location', location);
    else delete globalThis.location;
  });
  const messages = [];
  const states = [];
  const source = { postMessage: (message, origin) => messages.push({ message, origin }) };
  const player = Object.assign(Object.create(FoliaLyrics.prototype), {
    frame: { contentWindow: source, remove() {} },
    requestId: 0,
    onState: state => states.push(state),
  });
  const select = mode => player.show({ mode, track: { id: 'track-a' }, lines: [{ time: 2, text: '测试歌词' }] });
  const signal = (data, frame = source) => player.receive({ source: frame, origin: 'http://localhost', data });
  select('tempera');
  signal({ type: 'tongpin:folia-ready' }, {});
  assert.equal(messages.length, 0);
  signal({ type: 'tongpin:folia-ready' });
  select('nebbia');
  select('tempera');
  assert.deepEqual(messages.map(({ message }) => [message.mode, message.requestId]), [
    ['tempera', 1], ['nebbia', 2], ['tempera', 3],
  ]);
  const render = { type: 'tongpin:folia-rendered', mode: 'tempera', trackId: 'track-a' };
  signal({ ...render, requestId: 1 });
  assert.deepEqual(states, ['loading', 'loading', 'loading']);
  signal({ ...render, requestId: 3 });
  assert.equal(states.at(-1), 'rendered');
  player.tick({ seconds: 3, playing: true }, 100, () => ({ bass: 5 }));
  player.tick({ seconds: 3.001, playing: true }, 100);
  assert.equal(messages.at(-1).message.seconds, 3);
  player.tick({ seconds: 3.008, playing: true }, 108.33, () => ({ bass: 7 }));
  assert.equal(messages.at(-1).message.frameRate, 'off');
  player.tick({ seconds: 8, playing: false }, 115);
  assert.deepEqual(messages.slice(-3).map(({ message }) => [message.seconds, message.requestId]), [[3, 3], [3.008, 3], [8, 3]]);
  assert.deepEqual(messages.at(-3).message.bands, { bass: 5 });
  player.hide();
  assert.equal(player.frame, null);
});

test('Folia waits for its own lyrics and falls back to kinetic only after the lyric renderer fails', t => {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { hidden: false } });
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else delete globalThis.document;
  });

  const lines = [{ time: 0, text: '测试歌词' }];
  const render = t.mock.fn();
  const page = Object.assign(Object.create(LyricsPage.prototype), {
    dialog: { open: true, dataset: {}, style: { setProperty() {} } },
    effects: { style: 'folia' },
    mode: 'lyrics',
    lines,
    kinetic: { lines, render },
    motionCaption: { hidden: true },
    state: { track: { id: 'track-a', duration: 50 } },
    reducedMotion: { matches: false },
    beat: { stop() {} },
    folia: { tick() {}, failed: false },
    foliaBackdrop: { tick() {} },
  });

  const presentation = { playing: false, observed: true, elapsed: 5 };
  page.refreshEffects(presentation);
  assert.equal(page.motionCaption.textContent, '测试歌词');
  assert.equal(render.mock.callCount(), 0);

  page.dialog.dataset.foliaBackdrop = 'failed';
  page.refreshEffects(presentation);
  assert.equal(render.mock.callCount(), 0);

  page.folia.failed = true;
  page.refreshEffects(presentation);
  assert.equal(render.mock.callCount(), 1);
  assert.deepEqual(render.mock.calls[0].arguments, [5, 0, 50, 0, false]);
});

test('Cappella updates stickers and the current avatar without resetting the Folia request', t => {
  const send = t.mock.fn();
  const player = Object.assign(Object.create(FoliaLyrics.prototype), {
    send,
    track: { mode: 'cappella', requestId: 7 },
  });
  const left = [{ icon: 'disc' }];
  const options = {
    cappellaAvatars: { left, right: { label: '用户', initials: '用', color: '#112233' } },
    cappellaStickers: false,
  };
  player.setCappellaOptions(options);
  player.setCappellaOptions({ ...options, cappellaAvatars: { ...options.cappellaAvatars } });
  player.setCappellaOptions({ ...options, cappellaStickers: true });
  assert.deepEqual(send.mock.calls.map(call => call.arguments), [
    ['cappella-options', { ...options, requestId: 7 }],
    ['cappella-options', { ...options, cappellaStickers: true, requestId: 7 }],
  ]);
  assert.equal(player.track.requestId, 7);
  assert.equal(player.track.cappellaStickers, true);
});

test('LRC supports timestamps, repeat stamps, offsets and ignores metadata', () => {
  assert.deepEqual(parseLrc('[ar:同频]\n[offset:-500]\n[00:02.50][01:03.005]同一首歌\n[00:00.10]第一句'), [
    { time: 0, text: '第一句' }, { time: 2, text: '同一首歌' }, { time: 62.505, text: '同一首歌' },
  ]);
});
test('active line follows seeking forward and backward and waits through instrumental intro', () => {
  const lines = parseLrc('[00:05]第一句\n[00:10]第二句\n[00:20]第三句');
  assert.equal(currentLyricIndex(lines, 0), -1);
  assert.equal(currentLyricIndex(lines, 10), 1);
  assert.equal(currentLyricIndex(lines, 25), 2);
  assert.equal(currentLyricIndex(lines, 6), 0);
});
test('untimed text stays readable without offering a false seek position', () => {
  const lines = parseLrc('[ar:同频]\n没有时间的歌词\n也可以阅读');
  assert.deepEqual(lines, [{ time: null, text: '没有时间的歌词' }, { time: null, text: '也可以阅读' }]);
  assert.equal(currentLyricIndex(lines, 10), -1);
  assert.equal(currentLyricIndex([], 10), -1);
});

test('immersive artwork falls back to the scoped proxy and stops after the placeholder', () => {
  const page = Object.create(LyricsPage.prototype);
  page.playbackPath = path => `${path}&space=room&roomId=private-room`;
  const proxy = page.artworkProxy('bilibili:BV1abc123456');
  assert.equal(proxy, appURL('api/artwork?trackId=bilibili%3ABV1abc123456&space=room&roomId=private-room'));
  const image = {
    src: 'https://i0.hdslb.com/unavailable.jpg', dataset: { artworkProxy: proxy },
    classList: { contains: () => true },
  };
  page.recoverArtwork(image);
  assert.equal(image.src, proxy);
  assert.equal(image.hidden, false);
  page.recoverArtwork(image);
  assert.equal(image.src, appURL('assets/favicon.svg'));
  assert.equal(image.hidden, true);
  Object.freeze(image);
  page.recoverArtwork(image);
});

test('immersive artwork waits for the new image and ignores stale load and error events', () => {
  const page = Object.create(LyricsPage.prototype);
  const image = { complete: true, naturalWidth: 200, currentSrc: 'https://example.com/a.jpg', dataset: {} };
  page.requestArtwork(image, 'https://example.com/b.jpg');
  assert.equal(image.dataset.artworkPending, '');
  image.complete = false;
  page.showLoadedArtwork(image);
  page.recoverArtwork(image);
  assert.equal(image.src, 'https://example.com/b.jpg');
  assert.equal(image.dataset.artworkPending, '');
  image.currentSrc = image.src;
  image.complete = true;
  page.showLoadedArtwork(image);
  page.recoverArtwork(image);
  assert.equal(image.dataset.artworkPending, undefined);
  assert.equal(image.src, 'https://example.com/b.jpg');
});

test('immersive artwork with no proxy falls back to the placeholder', () => {
  const page = Object.create(LyricsPage.prototype);
  const image = {
    src: 'https://example.com/unavailable.jpg', dataset: {},
    classList: { contains: () => false },
  };
  page.recoverArtwork(image);
  assert.equal(image.src, appURL('assets/favicon.svg'));
  assert.equal(image.alt, '暂无专辑封面');
  assert.equal(image.dataset.artworkPlaceholder, '');
  page.requestArtwork(image, 'https://example.com/later.jpg');
  assert.equal(image.dataset.artworkPlaceholder, undefined);
  assert.equal(page.safeImage(''), '');
  assert.equal(page.safeImage('javascript:alert(1)'), '');
});

function lyricPageFixture() {
  const rows = [
    { time: 10.25, text: '第一行' },
    { time: 24, text: '第二行' },
    { time: null, text: '没有时间的歌词' },
  ];
  const buttons = rows.map((row, index) => {
    const classes = new Set();
    const attributes = new Map();
    const timestamp = { hidden: true };
    return {
      dataset: { line: String(index) }, disabled: row.time === null,
      classList: { add: name => classes.add(name), remove: name => classes.delete(name), contains: name => classes.has(name) },
      setAttribute: (name, value) => attributes.set(name, value),
      removeAttribute: name => attributes.delete(name),
      getAttribute: name => attributes.get(name),
      querySelector: selector => selector === '.lp-line-time' ? timestamp : null,
      timestamp,
    };
  });
  const calls = [];
  const follow = { hidden: true };
  const page = Object.create(LyricsPage.prototype);
  Object.assign(page, {
    state: {
      track: { id: 'track-a', duration: 100 }, connected: true, elapsed: 7,
      status: { kind: 'full', state: 'playing', currentId: 'track-a' },
      localAudio: { trackId: 'track-a', readyState: 4, currentTime: 7, paused: false },
    },
    lines: rows, pendingLyric: null, browsing: false, preview: false,
    callbacks: { onSeek: seconds => calls.push(seconds) },
    dialog: {
      open: false,
      querySelectorAll: selector => selector === '.lp-line.is-pending' ? buttons.filter(b => b.classList.contains('is-pending')) : buttons,
      close() { this.open = false; },
    },
    $: selector => selector === '.lp-follow' ? follow : buttons[Number(selector.match(/data-line="(\d+)"/)?.[1])],
    scrollCurrent() {},
    renderProgress() {},
  });
  const click = index => page.handleClick({ target: { closest: selector => selector === '[data-line]' ? buttons[index] : null } });
  return { page, buttons, calls, click, follow };
}


test('focused lyric actions move focus to the pane before their buttons disappear', () => {
  const { page } = lyricPageFixture();
  const ownerDocument = page.dialog.ownerDocument = { activeElement: null };
  const calls = [];
  const pane = { focus: options => calls.push(['focus', options]) };
  page.$ = selector => selector === '.lp-lyric-pane' ? pane : null;
  page.follow = () => calls.push(['follow']);
  page.loadLyrics = (track, force) => calls.push(['retry', track.id, force]);

  for (const action of ['follow', 'retry']) {
    const button = { dataset: { lp: action } };
    const click = () => page.handleClick({ target: { closest: selector => selector === '[data-lp]' ? button : null } });
    ownerDocument.activeElement = button;
    click();
    ownerDocument.activeElement = pane;
    click();
  }
  assert.deepEqual(calls, [
    ['focus', { preventScroll: true }], ['follow'], ['follow'],
    ['focus', { preventScroll: true }], ['retry', 'track-a', true], ['retry', 'track-a', true],
  ]);
});

test('first lyric activation previews time without seeking; second activation seeks exactly once', () => {
  const { page, buttons, calls, click } = lyricPageFixture();
  click(0);
  assert.deepEqual(calls, []);
  assert.equal(page.state.elapsed, 7);
  assert.equal(buttons[0].timestamp.hidden, false);
  assert.match(buttons[0].getAttribute('aria-label'), /0:10/);
  assert.equal(page.browsing, true);
  page.state.elapsed = 9;
  click(0);
  assert.deepEqual(calls, [10.25]);
  assert.equal(page.pendingLyric, null);
  assert.equal(buttons[0].timestamp.hidden, true);
  assert.equal(page.browsing, false);
});

test('choosing another lyric replaces the preview and requires its own confirmation', () => {
  const { buttons, calls, click } = lyricPageFixture();
  click(0);
  click(1);
  assert.deepEqual(calls, []);
  assert.equal(buttons[0].timestamp.hidden, true);
  assert.equal(buttons[1].timestamp.hidden, false);
  click(1);
  assert.deepEqual(calls, [24]);
});

test('a changed track or lost connection cannot reuse a previous lyric confirmation', () => {
  const { page, calls, click } = lyricPageFixture();
  const newTrack = id => ({
    ...page.state, track: { ...page.state.track, id }, connected: true,
    status: { ...page.state.status, currentId: id }, localAudio: { ...page.state.localAudio, trackId: id },
  });
  click(0);
  page.update({ ...page.state, connected: false });
  assert.equal(page.pendingLyric, null);
  click(0);
  assert.deepEqual(calls, []);
  page.update(newTrack('track-b'));
  click(0);
  page.update(newTrack('track-c'));
  click(0);
  assert.deepEqual(calls, []);
  click(0);
  assert.deepEqual(calls, [10.25]);
});

test('close, follow, and clicking outside a lyric cancel its pending timestamp', () => {
  const { page, buttons, calls, click } = lyricPageFixture();
  click(0);
  page.close();
  assert.equal(page.pendingLyric, null);
  assert.equal(buttons[0].timestamp.hidden, true);
  click(0);
  page.follow();
  assert.equal(page.pendingLyric, null);
  click(0);
  page.handleClick({ target: { closest: () => null } });
  assert.equal(page.pendingLyric, null);
  assert.deepEqual(calls, []);
});

test('untimed or invalid lyric positions never trigger a shared seek', () => {
  const { page, calls, click } = lyricPageFixture();
  click(2);
  page.selectLyric(2);
  page.selectLyric(-1);
  page.selectLyric(Number.NaN);
  page.selectLyric(20);
  assert.equal(page.pendingLyric, null);
  assert.deepEqual(calls, []);
});

test('design preview also requires two activations and never calls the room seek callback', () => {
  const { page, calls, click } = lyricPageFixture();
  page.preview = true;
  click(1);
  assert.equal(page.state.elapsed, 7);
  click(1);
  assert.equal(page.state.elapsed, 24);
  assert.deepEqual(calls, []);
});

test('square cover restores the old controls in portrait and keeps the same buttons across rotation', t => {
  const { window } = new JSDOM(`<dialog open>
    <div class="lp-art-wrap"></div><div class="lp-lyric-pane"></div>
    <div class="lp-track"><button class="lp-switch" data-lp="switch-view"></button></div>
    <div class="lp-transport">
      <button data-lp="queue"></button><button data-lp="previous"></button>
      <button data-lp="play"></button><button data-lp="next"></button><button data-lp="more"></button>
    </div><div class="lp-tools"></div></dialog>`);
  t.after(() => window.close());
  const dialog = window.document.querySelector('dialog');
  const page = Object.assign(Object.create(LyricsPage.prototype), {
    dialog, $: selector => dialog.querySelector(selector), moreDialog: { open: false },
    mode: 'cover', theme: 'resonance', narrow: { matches: true }, portrait: { matches: true },
    effects: { style: 'classic', portraitLayout: 'square' },
  });
  const buttons = () => [...page.$('.lp-transport').children].map(button => button.dataset.lp);
  const more = page.$('[data-lp="more"]');
  more.focus();
  page.syncPanes();
  assert.deepEqual(buttons(), ['switch-view', 'previous', 'play', 'next', 'queue']);
  assert.equal(page.$('.lp-tools button'), more);
  assert.equal(window.document.activeElement, more);
  page.portrait.matches = false;
  page.syncPanes();
  assert.deepEqual(buttons(), ['queue', 'previous', 'play', 'next', 'more']);
  assert.equal(page.$('.lp-transport').lastElementChild, more);
  assert.equal(window.document.activeElement, more);
  page.portrait.matches = true;
  page.syncPanes();
  assert.equal(dialog.querySelectorAll('[data-lp]').length, 6);
  assert.equal(page.$('.lp-tools button'), more);
});

test('landscape tablets keep artwork beside motion lyrics and restore one pane on rotation', t => {
  const { window } = new JSDOM('<dialog><div class="lp-art-wrap"></div><div class="lp-lyric-pane"></div></dialog>');
  t.after(() => window.close());
  const dialog = window.document.querySelector('dialog');
  const page = Object.assign(Object.create(LyricsPage.prototype), {
    dialog, $: selector => dialog.querySelector(selector), mode: 'lyrics',
    narrow: { matches: false }, wideWeb: null, tabletLandscape: { matches: true },
    effects: { style: 'folia', foliaMode: 'pendolo', blurControls: true },
  });
  const cover = page.$('.lp-art-wrap'), lyrics = page.$('.lp-lyric-pane');
  page.syncPanes();
  assert.equal(dialog.hasAttribute('data-single-pane'), false);
  assert.equal(dialog.hasAttribute('data-blur-controls'), false);
  assert.equal(cover.inert, false);
  assert.equal(lyrics.inert, false);
  page.tabletLandscape.matches = false;
  page.syncPanes();
  assert.equal(dialog.hasAttribute('data-single-pane'), true);
  assert.equal(cover.inert, true);
  page.tabletLandscape.matches = true;
  page.mode = 'cover';
  page.syncPanes();
  assert.equal(cover.inert, false);
  assert.equal(lyrics.inert, true);
});

test('one button alternates the cover and lyrics without seeking or replacing the control', t => {
  const { page, calls, click } = lyricPageFixture();
  const previousFrame = globalThis.requestAnimationFrame;
  globalThis.requestAnimationFrame = callback => callback();
  t.after(() => {
    if (previousFrame) globalThis.requestAnimationFrame = previousFrame;
    else delete globalThis.requestAnimationFrame;
  });
  page.mode = 'cover';
  page.narrow = { matches: true };
  page.reducedMotion = { matches: false };
  page.viewAnimations = [];
  page.effects = { style: 'classic' };
  page.dialog.open = true;
  page.dialog.dataset = { mode: 'cover' };
  page.dialog.toggleAttribute = (name, on) => { page.dialog[name] = on; };
  page.dialog.hasAttribute = name => page.dialog[name] === true;
  const cover = {}, lyrics = {};
  const find = page.$;
  const controls = new Map([
    ['.lp-art-wrap', cover], ['.lp-lyric-pane', lyrics],
  ]);
  page.$ = selector => controls.get(selector) ?? find(selector);
  page.refreshEffects = () => {};
  let scrolls = 0;
  page.scrollCurrent = () => { scrolls++; };
  const button = { dataset: { lp: 'switch-view' }, setAttribute(key, value) { this[key] = value; } };
  const toggle = () => page.handleClick({ target: { closest: selector => selector === '[data-lp]' ? button : null } });
  click(0);
  toggle();
  assert.equal(page.dialog.dataset.mode, 'lyrics');
  assert.equal(page.dialog['data-single-pane'], true);
  assert.equal(cover.inert, true);
  assert.equal(lyrics.inert, false);
  assert.equal(button['aria-label'], '切换到封面');
  assert.equal(page.pendingLyric, null);
  toggle();
  assert.equal(page.dialog.dataset.mode, 'cover');
  assert.equal(cover.inert, false);
  assert.equal(lyrics.inert, true);
  assert.equal(button['aria-label'], '切换到歌词');
  assert.equal(scrolls, 1);
  assert.deepEqual(calls, []);
});

function renderedLyricFixture(t) {
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } });
  t.after(() => {
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument);
    else delete globalThis.document;
  });
  const fixture = lyricPageFixture();
  const { page, buttons } = fixture;
  const nodes = new Map();
  const node = selector => {
    if (!nodes.has(selector)) {
      const attributes = new Map();
      nodes.set(selector, {
        textContent: '', innerHTML: '', value: 0, disabled: false, hidden: false, dataset: {},
        style: { setProperty() {} },
        setAttribute: (key, value) => attributes.set(key, value),
        getAttribute: key => attributes.get(key),
        toggleAttribute: (key, enabled) => enabled ? attributes.set(key, '') : attributes.delete(key),
      });
    }
    return nodes.get(selector);
  };
  for (const button of buttons) button.classList.toggle = (name, on) => on ? button.classList.add(name) : button.classList.remove(name);
  page.$ = selector => {
    const index = selector.match(/data-line="(\d+)"/)?.[1];
    return index === undefined ? node(selector) : buttons[Number(index)];
  };
  page.dialog.open = true;
  page.dialog.dataset = {};
  page.moreDialog = { querySelector: node };
  page.playbackPath = path => path;
  page.applyArtwork = () => {};
  page.loadLyrics = () => {};
  delete page.renderProgress;
  page.lines = page.lines.filter(line => Number.isFinite(line.time));
  page.lines[0].time = 0;
  const queryLines = page.dialog.querySelectorAll;
  page.dialog.querySelectorAll = selector => queryLines(selector).filter(button => Number(button.dataset.line) < page.lines.length);
  const scrolls = [];
  page.scrollCurrent = smooth => scrolls.push(smooth);
  const state = (elapsed, status = 'playing', overrides = {}) => ({
    track: { id: 'track-a', title: '示例歌曲', artist: '歌手', album: '专辑', duration: 100 },
    connected: true, playing: true, elapsed,
    status: { state: status, kind: 'full', currentId: 'track-a', ...(status === 'error' ? { message: '平台没有可用音源。' } : {}) },
    localAudio: { trackId: 'track-a', readyState: 4, currentTime: elapsed, paused: status === 'paused', error: false },
    ...overrides,
  });
  return { ...fixture, node, state, scrolls };
}

test('player list stays available across solo takeover and room playback while more actions respect their scope', t => {
  const { page, node, state } = renderedLyricFixture(t);
  page.callbacks.onQueue = () => {};
  page.callbacks.onSleepTimer = () => {};
  page.callbacks.onVersions = () => {};
  page.callbacks.onQuality = () => {};
  page.update(state(7, 'playing', { solo: true }));
  assert.equal(node('[data-lp-more="sleep"]').hidden, false);
  assert.equal(node('[data-lp-more="versions"]').hidden, false);
  assert.equal(node('[data-lp-more="versions"]').disabled, false);

  page.update(state(8, 'paused', { solo: true, soloNeedsTakeover: true }));
  assert.equal(node('[data-lp="queue"]').disabled, false);
  assert.equal(node('[data-lp-more="versions"]').disabled, true);

  page.update(state(9, 'playing', { solo: false }));
  assert.equal(node('[data-lp="queue"]').disabled, false);
  assert.equal(node('[data-lp-more="sleep"]').hidden, true);
  assert.equal(node('[data-lp-more="versions"]').hidden, true);
  assert.equal(node('[data-lp-more="quality"]').hidden, false);
});

test('immersive artwork refreshes when the URL or playback scope changes on the same track', t => {
  const { page, node, state } = renderedLyricFixture(t);
  const artwork = [];
  const lyrics = [];
  page.applyArtwork = (cover, proxy) => artwork.push([cover, proxy]);
  page.loadLyrics = track => lyrics.push(track.id);
  const withCover = cover => {
    const next = state(0);
    return { ...next, track: { ...next.track, cover } };
  };

  page.update(withCover('https://example.com/blue.png'));
  page.update(withCover('https://example.com/pink.png'));
  page.playbackPath = path => `${path}&space=room&roomId=room-a`;
  page.update(withCover('https://example.com/pink.png'));
  page.update(withCover('https://example.com/pink.png'));

  assert.deepEqual(artwork, [
    ['https://example.com/blue.png', appURL('api/artwork?trackId=track-a')],
    ['https://example.com/pink.png', appURL('api/artwork?trackId=track-a')],
    ['https://example.com/pink.png', appURL('api/artwork?trackId=track-a&space=room&roomId=room-a')],
  ]);
  assert.deepEqual(lyrics, ['track-a']);
  assert.equal(node('.lp-art').src, 'https://example.com/pink.png');
});

test('a failed local player freezes lyric progress while the supplied room clock keeps advancing', t => {
  const f = renderedLyricFixture(t);
  f.page.update(f.state(15, 'playing', { localAudio: { trackId: 'track-a', readyState: 4, currentTime: 12, paused: false, error: false } }));
  assert.equal(f.node('.lp-progress').value, 12);
  assert.equal(f.page.active, 0);
  const followed = f.scrolls.length;
  for (const elapsed of [35, 70]) {
    f.page.update(f.state(elapsed, 'error', { localAudio: { trackId: 'track-a', readyState: 0, currentTime: 0, paused: true, error: false } }));
    assert.equal(f.page.state.elapsed, elapsed, 'the room snapshot is retained unchanged');
    assert.equal(f.page.state.playing, true, 'local failure cannot pause the room');
    assert.equal(f.node('.lp-progress').value, 12);
    assert.equal(f.page.active, 0);
    assert.equal(f.scrolls.length, followed);
  }
  assert.equal(f.page.dialog.dataset.playing, 'false');
  assert.equal(f.node('.lp-kicker').textContent, '本机未播放');
  assert.equal(f.node('.lp-audio-note').textContent, '平台没有可用音源。');
  assert.deepEqual(f.calls, []);
});

test('preparation displays its own state and disables lyric and transport seeks before playback', t => {
  const f = renderedLyricFixture(t);
  const preparationLabel = '正在准备下一首 · 已就绪 1/2';
  f.page.update(f.state(0, 'paused', { preparationLabel, playing: false }));
  assert.equal(f.node('.lp-kicker').textContent, preparationLabel);
  assert.equal(f.node('[data-lp="play"]').disabled, true);
  assert.equal(f.node('.lp-progress').disabled, true);
  assert.equal(f.page.dialog.dataset.playing, 'false');
  f.click(0);
  f.click(0);
  f.page.seek(30);
  assert.deepEqual(f.calls, []);
  f.page.update(f.state(0, 'playing'));
  assert.equal(f.node('[data-lp="play"]').disabled, false);
  assert.equal(f.node('.lp-progress').disabled, false);
  assert.equal(f.page.dialog.dataset.playing, 'true');
});

test('initial refusal, buffering, browser blocking, and ready metadata cannot simulate local playback', t => {
  const f = renderedLyricFixture(t);
  for (const status of ['error', 'loading', 'blocked', 'disconnected', 'ready']) {
    f.page.update(f.state(50, status));
    assert.equal(f.node('.lp-progress').value, 0, status);
    assert.equal(f.page.active, -1, status);
    assert.equal(f.buttons.some(button => button.classList.contains('is-current')), false);
    assert.equal(f.page.dialog.dataset.playing, 'false');
    assert.match(f.node('.lp-audio-note').textContent, status === 'error' ? /平台没有可用音源/ : /本机未播放，歌词跟随已暂停/);
  }
  f.page.update(f.state(60, 'playing', { status: { state: 'playing', kind: 'client-check', currentId: 'track-a' } }));
  assert.equal(f.node('.lp-progress').value, 0, 'an unvalidated public candidate is not a local timeline');
  assert.equal(f.scrolls.length, 0);
  assert.deepEqual(f.calls, []);
});

test('observed native recovery follows its time, resets on a new song, and respects manual browsing', t => {
  const f = renderedLyricFixture(t);
  f.page.update(f.state(10));
  f.page.update(f.state(50, 'blocked'));
  f.page.update(f.state(60, 'paused', { localAudio: { trackId: 'track-a', readyState: 0, currentTime: 60, paused: true, error: false } }));
  assert.equal(f.node('.lp-progress').value, 10, 'paused without media metadata is not an observed seek');
  f.page.update(f.state(70, 'paused', { localAudio: { trackId: 'track-a', readyState: 4, currentTime: 32, paused: true, error: false } }));
  assert.equal(f.node('.lp-progress').value, 32);
  assert.equal(f.page.active, 1);
  assert.equal(f.page.dialog.dataset.playing, 'false');
  assert.doesNotMatch(f.node('.lp-audio-note').textContent, /跟随已暂停/);
  const scrolls = f.scrolls.length;
  f.page.browsing = true;
  f.page.update(f.state(80, 'playing', { localAudio: { trackId: 'track-a', readyState: 4, currentTime: 36, paused: false, error: false } }));
  assert.equal(f.node('.lp-progress').value, 36);
  assert.equal(f.page.dialog.dataset.playing, 'true');
  assert.equal(f.scrolls.length, scrolls, 'recovering playback does not steal a manual browse');
  f.page.update(f.state(90, 'error', { track: { id: 'track-b', title: '另一首', duration: 100 } }));
  assert.equal(f.node('.lp-progress').value, 0, 'the previous song cannot supply the failed new song cursor');
  assert.equal(f.page.active, -1);
  assert.deepEqual(f.calls, []);
});

test('manual lyric browsing ends during buffering and recenters after local playback returns', t => {
  const f = renderedLyricFixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  f.page.update(f.state(10));
  f.page.browseLyrics();
  f.page.update(f.state(50, 'loading'));
  const scrollCount = f.scrolls.length;
  t.mock.timers.tick(6000);
  assert.equal(f.page.browsing, false);
  assert.equal(f.node('.lp-follow').hidden, true);
  assert.equal(f.node('.lp-progress').value, 10, 'a buffering room snapshot cannot advance the local timeline');
  assert.equal(f.scrolls.length, scrollCount, 'buffering does not scroll to a stale lyric');

  f.page.update(f.state(52, 'playing', { localAudio: { trackId: 'track-a', readyState: 4, currentTime: 12, paused: false } }));
  assert.equal(f.node('.lp-progress').value, 12);
  assert.equal(f.page.active, 0, 'the resumed audio may still be within the same lyric');
  assert.deepEqual(f.scrolls.slice(scrollCount), [false]);

  f.page.update(f.state(53, 'playing', { localAudio: { trackId: 'track-a', readyState: 4, currentTime: 26, paused: false } }));
  assert.equal(f.page.active, 1);
  assert.deepEqual(f.scrolls.slice(scrollCount), [false, true]);
  assert.deepEqual(f.calls, []);
});

test('browsing timeout preserves a deliberately selected lyric until a second activation', t => {
  const f = renderedLyricFixture(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  f.page.update(f.state(10));
  f.click(1);
  f.page.browseLyrics();
  t.mock.timers.tick(6000);
  assert.equal(f.page.browsing, true);
  assert.equal(f.page.pendingLyric.index, 1);
  assert.equal(f.buttons[1].timestamp.hidden, false);
  assert.deepEqual(f.calls, []);
  f.click(1);
  assert.deepEqual(f.calls, [24]);
});

test('a frozen lyric view cannot select a false target or send a seek until local playback is available', t => {
  const f = renderedLyricFixture(t);
  f.page.update(f.state(70, 'error'));
  assert.equal(f.buttons[1].disabled, true);
  f.page.selectLyric(1);
  f.click(1);
  assert.deepEqual(f.calls, []);
  assert.equal(f.page.pendingLyric, null);
  assert.equal(f.buttons[1].timestamp.hidden, true);
  assert.equal(f.node('.lp-progress').value, 0);

  f.page.update(f.state(8, 'playing'));
  f.click(1);
  assert.equal(f.buttons[1].timestamp.hidden, false);
  assert.match(f.buttons[1].getAttribute('aria-label'), /0:24/);
  assert.equal(f.node('.lp-progress').value, 8);
  f.page.update(f.state(80, 'playing', { soloNeedsTakeover: true }));
  assert.equal(f.page.pendingLyric, null);
  assert.equal(f.page.browsing, false);
  assert.equal(f.buttons[1].timestamp.hidden, true);
  f.click(1);
  assert.deepEqual(f.calls, []);

  f.page.update(f.state(9, 'paused'));
  f.click(1);
  assert.deepEqual(f.calls, []);
  f.click(1);
  assert.deepEqual(f.calls, [24]);
  assert.equal(f.node('.lp-progress').value, 9, 'selecting a lyric does not advance the local cursor');
});

test('a pending media seek keeps the current lyric on the preceding observed audio cursor', t => {
  const f = renderedLyricFixture(t);
  const audio = { seeking: false };
  f.page.getAudio = () => audio;
  f.page.update(f.state(9, 'paused'));
  audio.seeking = true;
  f.page.update(f.state(24, 'paused'));
  assert.equal(f.node('.lp-progress').value, 9);
  assert.equal(f.page.active, 0);
  assert.equal(f.buttons[1].disabled, true);
  audio.seeking = false;
  f.page.update(f.state(24, 'paused'));
  assert.equal(f.node('.lp-progress').value, 24);
  assert.equal(f.page.active, 1);
  assert.equal(f.buttons[1].disabled, false);
});

test('local songs use the full player, reload edited LRC and never request artwork by local ID', t => {
  const {page, node, state} = renderedLyricFixture(t);
  const track = {id:'local:example', platform:'local', title:'样本', artist:'歌手', cover:'blob:cover', duration:42};
  page.artworkProxy = () => assert.fail('local artwork has no proxy');
  page.callbacks.onLocalAction = () => {};
  page.callbacks.onQuality = () => {};
  const loaded = [];
  page.loadLyrics = () => loaded.push(page.state.localLyrics.lrc);
  const local = lrc => state(1,'playing',{track,solo:true,localLyrics:{lrc}});
  page.update(local(''));
  assert.equal(node('.lp-art').src,'blob:cover');
  assert.equal(node('[data-lp-more="quality"]').hidden,true);
  assert.equal(node('[data-lp-more="find-lrc"]').hidden,false);
  page.update(local('[00:00]测试'));
  page.update(local('[00:00]测试'));
  assert.equal(node('[data-lp-more="find-lrc"]').hidden,true);
  assert.deepEqual(loaded,['','[00:00]测试']);
});
