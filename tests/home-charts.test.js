import assert from 'node:assert/strict';
import test from 'node:test';
import { createHomeCharts } from '../server/home-charts.js';

test('public hot charts preserve provider rankings even when the metadata is shuffled', async () => {
  const requests = [];
  const load = createHomeCharts({ fetch: async (url, options) => {
    const endpoint = new URL(url);
    requests.push(endpoint.hostname);
    const headers = new Headers(options.headers);
    assert.equal(headers.has('cookie'), false);
    assert.equal(headers.has('authorization'), false);

    if (endpoint.hostname === 'u.y.qq.com') {
      assert.equal(JSON.parse(options.body).chart.param.topid, 26);
      return Response.json({ code: 0, chart: { code: 0, data: {
        data: { topId: 26, song: [{ rank: 2, songId: 2 }, { rank: 1, songId: 1 }] },
        songInfoList: [{ id: 2, mid: 'QQTrackTwo002', title: '第二首' }, { id: 1, mid: 'QQTrackOne001', title: '第一首' }],
      } } });
    }

    assert.equal(endpoint.searchParams.get('id'), '3778678');
    return Response.json({ code: 200, playlist: {
      id: 3778678,
      trackIds: [{ id: 10 }, { id: 20 }],
      tracks: [{ id: 20, name: '第二首' }, { id: 10, name: '第一首' }],
    } });
  } });

  const [qq, netease] = await Promise.all([load('qq'), load('netease'), load('qq')]);
  assert.deepEqual(qq.map(track => track.id), ['qq:QQTrackOne001', 'qq:QQTrackTwo002']);
  assert.deepEqual(netease.map(track => track.id), ['netease:10', 'netease:20']);
  await load('netease');
  assert.deepEqual(requests, ['u.y.qq.com', 'music.163.com']);
});

test('a different provider chart is rejected and a later attempt can recover', async () => {
  let attempts = 0;
  const load = createHomeCharts({ fetch: async () => Response.json({ code: 200, playlist: {
    id: ++attempts === 1 ? 99 : 3778678,
    tracks: [{ id: 10, name: '第一首' }],
  } }) });

  await assert.rejects(() => load('netease'), { code: 'HOME_CHART_UNAVAILABLE' });
  assert.equal((await load('netease'))[0].id, 'netease:10');
});
