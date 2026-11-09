import test from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv, createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createNetEasePCLogin as createPC, pollNetEasePCLogin as pollPC } from '../server/netease-pc-login.js';
import { NetEaseLoginError } from '../server/netease-login.js';

const key = '11111111-2222-3333-4444-555555555555';
const time = 1_800_000_000_000;
const options = (extra = {}) => ({ now: () => time, onDiagnostic() {}, ...extra });
const session = (cookies = {}) => ({ mode: 'pc-eapi-v1', key, cookies, expiresAt: time + 120_000 });
const json = (value, cookies = [], status = 200) => {
  const headers = new Headers({ 'content-type': 'application/json' });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(JSON.stringify(value), { headers, status });
};
function decodeRequest(body) {
  assert.deepEqual([...body.keys()], ['params']);
  assert.match(body.get('params'), /^[0-9A-F]+$/);
  const decipher = createDecipheriv('aes-128-ecb', 'e82ckenh8dichen8', null);
  const text = Buffer.concat([decipher.update(Buffer.from(body.get('params'), 'hex')), decipher.final()]).toString();
  const [path, encoded, digest] = text.split('-36cd479b6b5-');
  assert.equal(digest, createHash('md5').update(`nobody${path}use${encoded}md5forencrypt`).digest('hex'));
  return { path, data: JSON.parse(encoded) };
}

test('PC QR uses the paired type3 EAPI transport and only genuine caller UA/cookies', async () => {
  let count = 0;
  const result = await createPC(options({
    cookie: 'MUSIC_U=not-a-platform-cookie', domain: 'https://evil.invalid',
    loginContext: { userAgent: 'ActualBrowser/123', ydDeviceToken: 'must-not-send-sdk', secureCaptcha: 'must-not-send-proof' },
    fetchImpl: async (url, init) => {
      count++;
      assert.equal(url, 'https://interfacepc.music.163.com/eapi/login/qrcode/unikey');
      assert.equal(init.method, 'POST'); assert.equal(init.redirect, 'manual');
      assert.equal(init.headers['User-Agent'], 'ActualBrowser/123');
      assert.equal(init.headers.Cookie, undefined);
      assert.equal(init.headers['X-Real-IP'], undefined); assert.equal(init.headers['X-Forwarded-For'], undefined);
      assert.deepEqual(decodeRequest(init.body), { path: '/api/login/qrcode/unikey', data: { type: 3, e_r: false } });
      return json({ code: 200, unikey: key }, ['NMTID=platform-anonymous; Domain=.163.com']);
    },
  }));
  assert.equal(count, 1);
  assert.deepEqual(result.public, { qrUrl: `https://music.163.com/login?codekey=${key}`, expiresAt: time + 180_000 });
  assert.equal(result.private.mode, 'pc-eapi-v1');
  assert.equal(result.private.cookies.NMTID, 'platform-anonymous');
  assert.equal(JSON.stringify(result.public).includes('platform-anonymous'), false);
});

test('PC waiting/scanned retain cookie continuity and the original TTL without caller mutation', async () => {
  const original = session({ NMTID: 'first', __csrf: 'real-csrf' });
  const waiting = await pollPC(original, options({ fetchImpl: async (url, init) => {
    assert.equal(url, 'https://interfacepc.music.163.com/eapi/login/qrcode/client/login');
    assert.deepEqual(decodeRequest(init.body), { path: '/api/login/qrcode/client/login', data: { key, type: 3, e_r: false } });
    assert.match(init.headers.Cookie, /NMTID=first/);
    assert.match(init.headers.Cookie, /__csrf=real-csrf/);
    return json({ code: 801 }, ['NMTID=second; Domain=interfacepc.music.163.com', 'FOREIGN=drop; Domain=example.com']);
  } }));
  assert.equal(waiting.state, 'waiting'); assert.equal(waiting.cookie, undefined);
  assert.equal(waiting.private.expiresAt, original.expiresAt);
  assert.equal(waiting.private.cookies.NMTID, 'second'); assert.equal(original.cookies.NMTID, 'first');
  assert.equal(waiting.private.cookies.FOREIGN, undefined);
  const scanned = await pollPC(waiting.private, options({ fetchImpl: async () => json({ code: 802 }) }));
  assert.equal(scanned.state, 'scanned'); assert.equal(scanned.private.cookies.NMTID, 'second');
});

test('PC authorization requires actual platform MUSIC_U and account lookup stays fixed/private', async () => {
  const diagnostics = [];
  let calls = 0;
  const result = await pollPC(session(), options({
    onDiagnostic: value => diagnostics.push(value),
    fetchImpl: async (url, init) => {
      calls++;
      if (url.endsWith('/client/login')) return json({ code: 803 }, ['MUSIC_U=confirmed-private; Domain=.163.com; HttpOnly']);
      assert.equal(url, 'https://interfacepc.music.163.com/eapi/nuser/account/get');
      assert.deepEqual(decodeRequest(init.body), { path: '/api/nuser/account/get', data: { e_r: false } });
      assert.match(init.headers.Cookie, /MUSIC_U=confirmed-private/);
      return json({ code: 200, account: { id: 123 }, profile: { userId: 123, nickname: '用户\n', token: 'do-not-return' } });
    },
  }));
  assert.equal(calls, 2); assert.equal(result.state, 'authorized');
  assert.equal(result.cookie, 'MUSIC_U=confirmed-private');
  assert.deepEqual(result.profile, { nickname: '用户' });
  assert.equal(result.private.profileVerified, true);
  assert.deepEqual(diagnostics, [{ event: 'account-result', transport: 'pc-eapi', profileVerified: true }]);
  assert.equal(JSON.stringify(diagnostics).includes('confirmed-private'), false);
  assert.equal(JSON.stringify(result).includes('do-not-return'), false);
});

test('PC accepts parent/own-domain cookies but never sibling/unrelated cookies or a JSON credential', async () => {
  for (const domain of ['interfacepc.music.163.com', '.music.163.com', 'music.163.com', '.163.com']) {
    const result = await pollPC(session(), options({ fetchImpl: async url => url.endsWith('/client/login')
      ? json({ code: 803 }, [`MUSIC_U=valid; Domain=${domain}`]) : json({ code: 200 }) }));
    assert.equal(result.state, 'authorized'); assert.equal(result.private.profileVerified, false);
  }
  for (const domain of ['interface.music.163.com', 'evil163.com', 'music.163.com.evil.invalid', '.com']) {
    let calls = 0;
    await assert.rejects(() => pollPC(session(), options({ fetchImpl: async () => {
      calls++; return json({ code: 803, cookie: 'MUSIC_U=body-private' }, [`MUSIC_U=header-private; Domain=${domain}`]);
    } })), error => error.code === 'NETEASE_LOGIN_COOKIE_MISSING' && !error.message.includes('private'));
    assert.equal(calls, 1);
  }
  await assert.rejects(() => pollPC(session(), options({ fetchImpl: async () => json({ code: 803 }, ['NMTID=anonymous-only']) })), error => error.code === 'NETEASE_LOGIN_COOKIE_MISSING');
});

test('PC optional account failures or missing identity do not erase a real completed authorization', async () => {
  for (const account of [() => json({ code: 200 }), () => json({ code: 200, profile: { nickname: '已确认' } }), () => json({}, [], 503)]) {
    const result = await pollPC(session({ old: 'remove' }), options({ fetchImpl: async url => url.endsWith('/client/login')
      ? json({ code: 803 }, ['old=; Max-Age=0', 'MUSIC_U=confirmed; HttpOnly']) : account() }));
    assert.equal(result.state, 'authorized'); assert.equal(result.cookie, 'MUSIC_U=confirmed');
    assert.equal(result.private.profileVerified, false);
  }
  for (const code of [301, 401]) await assert.rejects(() => pollPC(session(), options({ fetchImpl: async url => url.endsWith('/client/login')
    ? json({ code: 803 }, ['MUSIC_U=confirmed']) : json({ code, message: 'upstream-private' }) })), error => error.code === 'NETEASE_LOGIN_ACCOUNT_REJECTED' && !error.message.includes('upstream-private'));
});

test('PC verification remains pending without a fabricated Web captcha submission', async () => {
  const original = session({ NMTID: 'first' });
  for (const candidate of [undefined, 'https://music.163.com/st/verify?k=private', 'https://qa-yyy.igame.163.com/anquanhuanjingfengxian', 'https://user:pass@music.163.com/verify', 'http://music.163.com/verify', 'https://music.163.com:444/verify', 'javascript:alert(1)']) {
    let count = 0;
    const diagnostics = [];
    const result = await pollPC(original, options({ onDiagnostic: event => diagnostics.push(event), fetchImpl: async () => { count++; return json({ code: 8821, captchaId: 'a'.repeat(32), redirectUrl: candidate }, ['NMTID=next']); } }));
    assert.equal(count, 1); assert.equal(result.state, 'verification_required');
    assert.equal(result.cookie, undefined); assert.equal(result.captchaId, undefined);
    const official = candidate?.startsWith('https://music.163.com/st/');
    assert.equal(result.verificationUrl, official ? candidate : undefined);
    assert.deepEqual(diagnostics, [{ event: 'verification-required', transport: 'pc-eapi', code: 8821,
      continuation: official ? 'official' : candidate ? 'unsupported' : 'missing', hasCaptchaId: true }]);
    assert.equal(result.private.cookies.NMTID, 'next'); assert.equal(result.private.expiresAt, original.expiresAt);
  }
});

test('PC expiry, malformed/cross-provider sessions and unsafe UA cannot make requests', async () => {
  const fetchImpl = () => { throw Error('must not request'); };
  assert.deepEqual(await pollPC({ ...session(), expiresAt: time }, options({ fetchImpl })), { state: 'expired' });
  for (const value of [null, { ...session(), mode: 'basic' }, { ...session(), key: 'https://evil.invalid' }, { ...session(), cookies: { X: 'a\r\nCookie:bad' } }, { ...session(), expiresAt: 'infinity' }]) await assert.rejects(() => pollPC(value, options({ fetchImpl })), NetEaseLoginError);
  await assert.rejects(() => createPC(options({ fetchImpl, userAgent: 'bad\r\nHeader: value' })), error => error.code === 'NETEASE_LOGIN_INVALID');
  assert.deepEqual(await pollPC(session(), options({ fetchImpl: async () => json({ code: 800 }) })), { state: 'expired' });
  let now = time;
  const result = await pollPC({ ...session(), expiresAt: time + 1 }, options({ now: () => now, fetchImpl: async () => { now += 2; return json({ code: 803 }, ['MUSIC_U=late']); } }));
  assert.deepEqual(result, { state: 'expired' });
});

test('PC rejects unknown/string statuses and does not log upstream secrets', async () => {
  const diagnostics = [];
  for (const code of [900, '803', { token: 'private' }]) await assert.rejects(() => pollPC(session(), options({
    onDiagnostic: value => diagnostics.push(value),
    fetchImpl: async () => json({ code, message: 'upstream-private', url: 'https://private.invalid' }, ['MUSIC_U=private-cookie']),
  })), error => error.code === 'NETEASE_LOGIN_STATUS_UNEXPECTED' && !error.message.includes('private'));
  assert.deepEqual(diagnostics.map(value => [value.code, value.codeType]), [[900, 'number'], [null, 'string'], [null, 'object']]);
  assert.equal(JSON.stringify(diagnostics).includes('private'), false);
});

test('PC rejects redirects, invalid JSON, oversized bodies and foreign key results without following them', async () => {
  const cases = [
    () => new Response(null, { status: 302, headers: { location: 'https://evil.invalid/private' } }),
    () => new Response('private-not-json'), () => new Response('[]'),
    () => new Response(' '.repeat(256 * 1024 + 1)),
    () => new Response('{}', { headers: { 'content-length': String(256 * 1024 + 1) } }),
    () => json({ code: 200, unikey: 'https://evil.invalid' }),
    () => json({ code: 200, unikey: 123456789012345678 }),
  ];
  for (const response of cases) {
    let calls = 0;
    await assert.rejects(() => createPC(options({ fetchImpl: async (_url, init) => { calls++; assert.equal(init.redirect, 'manual'); return response(); } })), error => error instanceof NetEaseLoginError && !error.message.includes('private'));
    assert.equal(calls, 1);
  }
});

test('PC polling preserves upstream HTTP rate limits without exposing the response body', async () => {
  let calls = 0;
  await assert.rejects(() => pollPC(session(), options({ fetchImpl: async () => {
    calls++;
    return json({ message: 'upstream-private' }, [], 429);
  } })), error => error instanceof NetEaseLoginError && error.code === 'NETEASE_LOGIN_HTTP_ERROR'
    && error.status === 429 && !error.message.includes('upstream-private'));
  assert.equal(calls, 1);
});

test('PC pre-abort and in-flight cancellation cannot publish a QR or authorization', async () => {
  const before = new AbortController(); before.abort();
  let calls = 0;
  await assert.rejects(() => createPC(options({ signal: before.signal, fetchImpl: async () => { calls++; return json({ code: 200, unikey: key }); } })), error => error.code === 'REQUEST_ABORTED');
  assert.equal(calls, 0);
  const controller = new AbortController();
  const promise = pollPC(session(), options({ signal: controller.signal, fetchImpl: async () => { await delay(20); return json({ code: 803 }, ['MUSIC_U=late']); } }));
  controller.abort();
  await assert.rejects(promise, error => error.code === 'REQUEST_ABORTED');
});

test('PC deadlines bound a transport that ignores abort and a never-ending JSON stream', async () => {
  await assert.rejects(() => createPC(options({ timeoutMs: 3, fetchImpl: async () => { await delay(20); return json({ code: 200, unikey: key }); } })), error => error.code === 'NETEASE_LOGIN_TIMEOUT' && error.status === 504);
  const controller = new AbortController();
  let cancelled = false;
  const response = new Response(new ReadableStream({
    start(stream) { stream.enqueue(new TextEncoder().encode('{"code":200')); },
    cancel() { cancelled = true; },
  }));
  const promise = createPC(options({ signal: controller.signal, fetchImpl: async () => response }));
  await delay(1); controller.abort();
  await assert.rejects(promise, error => error.code === 'REQUEST_ABORTED');
  assert.equal(cancelled, true);
});

test('browser import requires exact MUSIC_U and verified official account identity', async () => {
 const {verifyNetEasePCCookie}=await import('../server/netease-pc-login.js');
 let calls=0;
 const fetchImpl=async(url,options)=>{calls++;assert.equal(new URL(url).origin,'https://interfacepc.music.163.com');assert.equal(new URL(url).pathname,'/eapi/nuser/account/get');assert.equal(options.headers.Cookie,'MUSIC_U=browser-private-test');return Response.json({code:200,account:{id:123},profile:{nickname:'Official user'}});};
 assert.deepEqual(await verifyNetEasePCCookie('MUSIC_U=browser-private-test',{fetchImpl}),{nickname:'Official user'});assert.equal(calls,1);
 for(const cookie of ['not-a-cookie','MUSIC_U=secret; uin=1','MUSIC_U=secret\nother=x'])await assert.rejects(verifyNetEasePCCookie(cookie,{fetchImpl}),e=>e.code==='NETEASE_BROWSER_COOKIE_INVALID');assert.equal(calls,1);
 for(const body of [{code:301},{code:200,profile:null},{code:200,account:{id:0}}])await assert.rejects(verifyNetEasePCCookie('MUSIC_U=browser-private-test',{fetchImpl:async()=>Response.json(body)}),e=>e.code==='NETEASE_BROWSER_ACCOUNT_INVALID');
});
