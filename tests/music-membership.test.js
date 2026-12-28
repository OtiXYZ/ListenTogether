import test from 'node:test';
import assert from 'node:assert/strict';
import { checkMusicMembership } from '../server/music-providers.js';

const qqCookie = 'uin=o42; qqmusic_key=qq-fixture';
const neteaseCookie = 'MUSIC_U=netease-fixture; __csrf=csrf-fixture';
const qqResponse = data => ({ code: 0, req_0: { code: 0, data } });

test('QQ membership queries the logged-in account through the fixed Web endpoint', async () => {
  const calls = [];
  const result = await checkMusicMembership('qq', qqCookie, {
    fetchImpl: async (...args) => {
      calls.push(args);
      return Response.json(qqResponse({ identity: { vip: 1, HugeVip: 0 }, svip: 1 }));
    },
  });
  assert.equal(result, true);
  assert.equal(calls.length, 1);
  const [href, init] = calls[0];
  const url = new URL(href);
  assert.equal(url.origin + url.pathname, 'https://u.y.qq.com/cgi-bin/musicu.fcg');
  assert.equal(init.headers.Cookie, qqCookie);
  assert.equal(init.redirect, 'manual');
  assert.equal(init.method, 'GET');
  assert.ok(!href.includes('qq-fixture'));
  const body = JSON.parse(url.searchParams.get('data'));
  assert.equal(body.comm.uin, 42);
  assert.deepEqual(body.req_0, { module: 'VipLogin.VipLoginInter', method: 'vip_login_base', param: {} });
});

test('QQ distinguishes inactive music membership from ambiguous or failed responses', async () => {
  const inactive = { identity: { vip: 0, HugeVip: 0, AdVipFlag: 1 }, svip: 0 };
  for (const [body, expected] of [
    [qqResponse(inactive), false],
    [qqResponse({ identity: { vip: 0, HugeVip: 1 }, svip: 0 }), true],
    [qqResponse({ identity: { vip: 0, HugeVip: 0 }, svip: 1 }), true],
    [qqResponse({ identity: { vip: '1', HugeVip: 0 }, svip: 0 }), null],
    [qqResponse({ identity: { AdVipFlag: 1 }, svip: 0 }), null],
    [qqResponse({ identity: { vip: 0 }, svip: 0 }), null],
    [{ ...qqResponse({ identity: { vip: 1 } }), code: 1000 }, null],
    [{ code: 0, req_0: { code: 1000, data: { identity: { vip: 1 } } } }, null],
  ]) {
    assert.equal(await checkMusicMembership('qq', qqCookie, { fetchImpl: async () => Response.json(body) }), expected);
  }
});

test('membership checks skip missing login and fail closed for cancellation, redirects and large responses', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return new Response(); };
  assert.equal(await checkMusicMembership('qq', 'uin=o42', { fetchImpl }), null);
  assert.equal(await checkMusicMembership('netease', 'no_music_login=1', { fetchImpl }), null);
  assert.equal(await checkMusicMembership('qq', 'uin=o42\nqqmusic_key=fixture', { fetchImpl }), null);
  assert.equal(await checkMusicMembership('qq', qqCookie, { signal: AbortSignal.abort(), fetchImpl }), null);
  assert.equal(calls, 0);

  const controller = new AbortController();
  assert.equal(await checkMusicMembership('qq', qqCookie, {
    signal: controller.signal,
    fetchImpl: async () => {
      controller.abort();
      return Response.json(qqResponse({ identity: { vip: 1 } }));
    },
  }), null);
  assert.equal(await checkMusicMembership('qq', qqCookie, {
    fetchImpl: async () => Response.redirect('https://untrusted.example/'),
  }), null);
  assert.equal(await checkMusicMembership('qq', qqCookie, {
    fetchImpl: async () => Response.json(qqResponse({ identity: { vip: 1 }, extra: 'x'.repeat(64 * 1024) })),
  }), null);
});

test('NetEase verifies an active music membership using the encrypted current-account route', async () => {
  const calls = [];
  const expiry = Date.now() + 60_000;
  const result = await checkMusicMembership('netease', neteaseCookie, {
    fetchImpl: async (...args) => {
      calls.push(args);
      return Response.json({
        code: 200,
        data: { associator: { vipCode: 100, expireTime: expiry } },
      });
    },
  });
  assert.equal(result, true);
  assert.equal(calls.length, 1);
  const [url, init] = calls[0];
  assert.equal(url, 'https://music.163.com/weapi/music-vip-membership/front/vip/info');
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'manual');
  assert.equal(init.headers.Cookie, neteaseCookie);
  assert.deepEqual([...init.body.keys()], ['params', 'encSecKey']);
  assert.ok(!init.body.toString().includes('csrf-fixture'));
});

test('NetEase requires a recognized music membership product and a valid expiry', async () => {
  const future = Date.now() + 60_000;
  const past = Date.now() - 60_000;
  const expired = { associator: { vipCode: 100, expireTime: past }, redplus: { vipCode: 300, expireTime: past } };
  for (const [data, expected] of [
    [{ redplus: { vipCode: 300, expireTime: future } }, true],
    [expired, false],
    [{ associator: expired.associator }, null],
    [{ associator: { vipCode: 100, expireTime: future, rights: false } }, null],
    [{ associator: { vipCode: 100, expireTime: Math.floor(future / 1000) } }, null],
    [{ associator: { vipCode: 100, expireTime: String(future) } }, null],
    [{ associator: { vipCode: 300, expireTime: future } }, null],
    [{ redplus: { vipCode: 300, expireTime: future * 1000 } }, null],
    [{ musicPackage: { vipCode: 230, expireTime: future }, vipType: 11, redVipLevel: 7 }, null],
  ]) {
    assert.equal(await checkMusicMembership('netease', neteaseCookie, { fetchImpl: async () => Response.json({ code: 200, data }) }), expected);
  }
  assert.equal(await checkMusicMembership('netease', neteaseCookie, {
    fetchImpl: async () => Response.json({ code: 301, data: { associator: { vipCode: 100, expireTime: future } } }),
  }), null);
});

test('Kugou membership rejects malformed or aborted credentials without a provider request', async () => {
  assert.equal(await checkMusicMembership('kugou', 'not-json'), null);
  assert.equal(await checkMusicMembership('kugou', '{}'), null);
  assert.equal(await checkMusicMembership('kugou', '{"userid":"1"}', { signal: AbortSignal.abort() }), null);
});
