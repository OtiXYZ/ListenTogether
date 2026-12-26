import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import test from 'node:test';
import { gzipSync } from 'node:zlib';
import { searchBodianNode } from '../server/bodian-node.js';

const sdk = { skip: Number.parseInt(process.versions.node, 10) < 24 && 'Node < 24 uses the H5 adapter' };
const song = { id: 123, songName: '测试 (Live)', artists: [{ name: '甲' }, { name: '乙' }], album: '专辑', duration: 176 };
const page = rows => ({ code: 200, data: { resultList: rows, total: rows.length } });

// Only replace https.request. The installed SDK builds the request, consumes
// the Node response stream and handles its own HTTP and provider errors.
function transport({ status = 200, headers = {}, body, failure, stall } = {}) {
  const calls = [];
  function request(url, { method, signal }, onResponse) {
    const outgoing = new EventEmitter();
    const call = { url, method, signal, headers: {} };
    calls.push(call);
    outgoing.setHeader = (key, value) => { call.headers[key.toLowerCase()] = value; };
    outgoing.destroy = () => { call.destroyed = true; };
    outgoing.end = data => {
      call.body = data;
      if (stall) {
        signal.addEventListener('abort', () => outgoing.emit('error', signal.reason), { once: true });
        return;
      }
      if (failure) return outgoing.emit('error', failure);
      const incoming = Readable.from([Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))]);
      onResponse(Object.assign(incoming, { statusCode: status, headers }));
    };
    return outgoing;
  }
  return { request, calls };
}

test('Bodian SDK sends only an anonymous catalogue GET and normalizes compressed results', sdk, async () => {
  const query = '甲 & 乙 #测试';
  const rows = [{ ...song, url: 'https://untrusted.invalid/', vip: true, token: 'private' },
    { ...song, id: '123' }, { ...song, duration: '123', id: 124 }];
  const { calls, request } = transport({ body: gzipSync(JSON.stringify(page(rows))), headers: { 'content-encoding': 'gzip' } });
  const result = await searchBodianNode(query, 3, { request });
  assert.equal(calls.length, 1);
  const [{ url, method, headers, body, signal }] = calls;
  assert.equal(method, 'GET');
  assert.equal(url.origin + url.pathname, 'https://bd-api.kuwo.cn/api/search/music/list');
  assert.deepEqual(Object.fromEntries(url.searchParams), { keyword: query, correct: '1', pn: '0', rn: '3', uid: '-1', token: '' });
  assert.equal(body, undefined);
  assert.ok(signal instanceof AbortSignal);
  for (const key of ['cookie', 'authorization', 'uid', 'token']) assert.equal(headers[key], undefined);
  assert.deepEqual(result, { total: 3, tracks: [{
    id: 'bodian:123', platform: 'bodian', sourceId: '123', title: '测试 (Live)', artist: '甲 / 乙',
    album: '专辑', duration: 176, cover: '', sourceUrl: 'https://h5app.kuwo.cn/m/bodian/playMusic.html?uid=-1&musicId=123&opusId=',
  }] });
});

test('Bodian SDK distinguishes empty searches from redirects, transport errors and invalid responses', sdk, async () => {
  assert.deepEqual(await searchBodianNode('空', 2, transport({ body: page([]) })), { total: 0, tracks: [] });
  for (const response of [
    { status: 302, headers: { location: 'https://untrusted.invalid/' }, body: page([song]) },
    { status: 401, body: page([song]) }, { body: { code: 407, msg: 'private detail' } },
    { body: { code: 200, data: { resultList: {} } } }, { body: Buffer.from('<html>blocked</html>') },
    { failure: new Error('private detail') },
  ]) {
    const { request, calls } = transport(response);
    await assert.rejects(searchBodianNode('测试', 1, { request }), error => {
      assert.equal(error.code, 'SEARCH_PROVIDER_UNAVAILABLE');
      assert.doesNotMatch(error.message, /private detail|untrusted/);
      return true;
    });
    assert.equal(calls.length, 1);
  }
});

test('Bodian SDK forwards cancellation to an in-flight request and avoids starting pre-cancelled searches', sdk, async () => {
  const controller = new AbortController();
  const { request, calls } = transport({ stall: true });
  const options = { request, signal: controller.signal };
  const pending = searchBodianNode('测试', 1, options);
  controller.abort();
  await assert.rejects(pending, { code: 'REQUEST_ABORTED' });
  assert.equal(calls[0].signal.aborted, true);
  await assert.rejects(searchBodianNode('测试', 1, options), { code: 'REQUEST_ABORTED' });
  assert.equal(calls.length, 1);
});
