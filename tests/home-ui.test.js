import assert from 'node:assert/strict';
import test from 'node:test';
import { renderHomeMusicPage, renderListeningHome } from '../public/listening-home.js';
import { MobileShell } from '../public/mobile-shell.js';

const icon = name => `<svg data-icon="${name}"></svg>`;
const image = () => '<span class="image"></span>';
const badge = () => '';
const track = { id: 'netease:19', title: '今日歌曲', artist: '示例歌手', platform: 'netease' };

function home(feeds) {
  return renderListeningHome({ tracks: [track], continuation: null, discoveries: {}, feeds,
    image, icon, badge, currentId: null, queue: [], connected: true, scope: 'mobile', inRoom: true });
}

for (const [name, qq, netease, cards] of [
  ['no platform login', false, false, ['chart']],
  ['only QQ logged in', true, false, ['qq', 'chart']],
  ['only NetEase logged in', false, true, ['netease', 'netease', 'chart']],
  ['both platforms logged in', true, true, ['qq', 'netease', 'netease', 'chart']],
]) {
  test(`homepage shows the correct cards with ${name}`, () => {
    const html = home({
      // A QQ recommendation key is independent of playback login and vice versa.
      'qq-daily': { connected: qq, authorized: !qq, status: qq ? 'authorization-required' : 'ready' },
      // An upstream error must not hide a connected platform.
      'netease-radar': { connected: netease, authorized: netease, status: 'ready', tracks: [track] },
      'netease-daily': { connected: netease, authorized: netease, status: 'unavailable' },
    });
    assert.equal(html.includes('网易云 · 私人雷达'), netease);
    assert.deepEqual([...html.matchAll(/data-platform-card="([^"]+)"/g)].map(([, card]) => card), cards);
    assert.match(html, new RegExp(`data-card-count="${cards.length}"`));
  });
}

test('room home song actions enqueue into the room and daily auth state stays truthful', () => {
  const html = home({ 'qq-daily': { connected: true, authorized: false, status: 'authorization-required' } });
  assert.match(html, /data-ms-action="add" data-ms-id="netease:19"/);
  assert.doesNotMatch(html, /data-ms-action="solo-play"/);
  const feed = renderHomeMusicPage({ activeFeed: 'qq-daily', feeds: { 'qq-daily': { status: 'authorization-required' } },
    image, icon, badge, currentId: null, queue: [], connected: true, inRoom: true });
  assert.match(feed, /配置 QQ 音乐每日推荐授权/);
});

test('homepage song menus are available in both layouts with distinct shelf identities', () => {
  for (const coverLayout of [false, true]) {
    const html = renderListeningHome({ tracks: [track], discoveries: { tracks: [track] }, image, icon, badge,
      scope: 'mobile', connected: true, saveTrack: true, coverLayout });
    assert.deepEqual([...html.matchAll(/data-tp-track-menu="([^"]+)"/g)].map(match => match[1]),
      ['for-you:netease:19', 'discovery:netease:19']);
    assert.match(html, /data-ms-action="solo-play"/);
    assert.match(html, /data-ms-action="save-track"[^>]*>[\s\S]*?存到歌单/);
    assert.doesNotMatch(html, /listening-track-meta/);
  }
});

test('entering a room keeps discovered songs visible and switches their actions to room requests', () => {
  const shell = Object.assign(Object.create(MobileShell.prototype), {
    state: { currentId: null, queue: [], connected: true, playbackScope: 'solo' },
    recommendations: [],
    discoveries: { tracks: [track] },
    callbacks: {},
    header: () => '',
    trackImage: image,
  });
  assert.match(shell.renderHome(), /data-ms-action="solo-play" data-ms-id="netease:19"/);
  shell.state.playbackScope = 'room';
  const html = shell.renderHome();
  assert.match(html, /data-listening-track="netease:19"/);
  assert.match(html, /data-ms-action="add" data-ms-id="netease:19"/);
  assert.doesNotMatch(html, /暂时没有新歌推荐|data-ms-action="solo-play"/);
});

for (const inRoom of [false, true]) for (const kind of ['daily', 'radar']) {
  test(`${kind} feed song actions use ${inRoom ? 'room' : 'personal'} playback`, () => {
    const html = renderHomeMusicPage({ activeFeed: 'netease-' + kind,
      feeds: { ['netease-' + kind]: { status: 'ready', connected: true, tracks: [track] } },
      image, icon, badge, currentId: null, queue: [], connected: true, inRoom });
    assert.match(html, new RegExp(`data-ms-action="${inRoom ? 'add' : 'solo-play'}" data-ms-id="netease:19"`));
    assert.match(html, new RegExp(`data-ms-action="${inRoom ? 'add' : 'solo-add'}" data-ms-id="netease:19"`));
    assert.match(html, new RegExp('data-tp-track-menu="netease-' + kind + ':netease:19"'));
    if (inRoom) assert.doesNotMatch(html, /data-ms-action="solo-play"|data-ms-action="play-next"/);
  });
}

test('neither homepage layout offers remote playback', () => {
  for (const coverLayout of [false, true]) {
    const html = renderListeningHome({ tracks: [track], image, icon, badge,
      currentId: null, queue: [], connected: true, scope: 'mobile', coverLayout });
    assert.doesNotMatch(html, /data-ms-action="play"|在这台重播|在这台继续听/);
    assert.match(html, /data-ms-action="solo-play"/);
  }
});
