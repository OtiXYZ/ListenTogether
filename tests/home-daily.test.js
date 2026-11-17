import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHomeDaily } from '../server/home-daily.js';

test('QQ daily keeps the official order and uses the user key only at the recommendation gateway', async () => {
  const mids = ['0039MnYb0qxYhV', '003aAYrm3GE0Ac'];
  const key = 'qmk-example-user-key';
  let requests = 0;
  const load = createHomeDaily({ fetchImpl: async (url, request) => {
    requests++;
    const hostname = new URL(url).hostname;
    const payload = JSON.parse(request.body);
    if (hostname === 'a.y.qq.com') {
      assert.equal(request.headers.Authorization, `Bearer ${key}`);
      assert.deepEqual(payload.params, {});
      return Response.json({ songlist: [mids[1], mids[0], mids[1]].map(songMid => ({ songMid })) });
    }
    assert.equal(hostname, 'u.y.qq.com');
    assert.equal(request.headers.Authorization, undefined);
    assert.equal(payload.req_0.param.song_mid, mids[1]);
    return Response.json(Object.fromEntries([mids[1], mids[0]].map((mid, index) => [
      `req_${index}`, { code: 0, data: { track_info: { mid, title: '示例', interval: 200 } } },
    ])));
  } });
  assert.equal((await load('qq', 'session-a', null)).status, 'authorization-required');
  const own = await load('qq', 'session-a', key);
  assert.equal(own.status, 'ready');
  assert.deepEqual(own.tracks.map(track => track.sourceId), [mids[1], mids[0]]);
  await load('qq', 'session-a', key);
  assert.equal(requests, 2, 'repeat view uses the cache');
  await load('qq', 'session-b', key);
  assert.equal(requests, 4, 'a different session cannot see the previous cached response');
});

test('NetEase reads only the session authorization and hides expired authentication', async () => {
  const ownCookie = 'MUSIC_U=example-session; __csrf=example-csrf';
  let signedIn = true;
  const load = createHomeDaily({ fetchImpl: async (url, request) => {
    assert.equal(new URL(url).hostname, 'music.163.com');
    assert.equal(request.headers.Cookie, ownCookie);
    assert.equal(request.headers.Authorization, undefined);
    assert.ok(request.body.has('params'));
    return signedIn ? Response.json({ code: 200, data: { dailySongs: [{ id: 19, name: '今日歌曲', dt: 201_000 }] } }) : Response.json({ code: 301 });
  } });
  const ready = await load('netease', 'session-a', ownCookie);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.tracks[0].id, 'netease:19');
  assert.equal(ready.tracks[0].duration, 201);
  signedIn = false;
  assert.deepEqual(await load('netease', 'session-b', ownCookie), { status: 'authorization-required', tracks: [] });
});
