import test from 'node:test';
import assert from 'node:assert/strict';
import crypto, { createDecipheriv } from 'node:crypto';
import { syncBuiltinESMExports } from 'node:module';
import { createNetEaseLogin as createLogin, pollNetEaseLogin as pollLogin, NetEaseLoginError } from '../server/netease-login.js';

const createNetEaseLogin = options => createLogin({ onDiagnostic() {}, ...options });
const pollNetEaseLogin = (state, options) => pollLogin(state, { onDiagnostic() {}, ...options });

const key = '11111111-2222-3333-4444-555555555555';
const json = (body, cookies = []) => {
  const headers = new Headers({ 'content-type': 'application/json' });
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(JSON.stringify(body), { headers });
};
const session = cookies => ({ key, expiresAt: Date.now() + 120_000, cookies: cookies || {} });
const browserContext = { ydDeviceToken: 'actual-browser-sdk-token-for-test', userAgent: 'Browser/123.0 (actual request header)' };
const deviceCookie = 'YD-platform%2Fdevice%2Bvalue%3D';

// Exercise the real encrypted transport with a deterministic AES session key.
// Only the test runner patches crypto; production keeps its normal randomness.
function payloadReader(t) {
  const original = crypto.randomBytes;
  const stub = t.mock.method(crypto, 'randomBytes', size => size === 8 ? Buffer.from('0011223344556677', 'hex') : original(size));
  syncBuiltinESMExports();
  t.after(() => { stub.mock.restore(); syncBuiltinESMExports(); });
  const decrypt = (input, key) => {
    const decipher = createDecipheriv('aes-128-cbc', key, '0102030405060708');
    return Buffer.concat([decipher.update(input, 'base64'), decipher.final()]).toString('utf8');
  };
  return body => JSON.parse(decrypt(decrypt(body.get('params'), '0011223344556677'), '0CoJUm6Qyw8W8jud'));
}

async function modernLogin(options = {}) {
  return createNetEaseLogin({
    mode: 'device-bound',
    loginContext: browserContext,
    fetchImpl: async url => url.endsWith('/device-info/web/get')
      ? json({ code: 200 }, [`sDeviceId=${deviceCookie}; Domain=.music.163.com`, '__csrf=csrf-from-device; Domain=.163.com'])
      : json({ code: 200, unikey: key }),
    ...options,
  });
}

test('NetEase QR creation uses fixed official HTTPS endpoint and encrypted POST body', async () => {
  let calls = 0;
  const result = await createNetEaseLogin({ fetchImpl: async (url, options) => {
    calls++;
    assert.equal(url, 'https://music.163.com/weapi/login/qrcode/unikey');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers.Cookie, undefined);
    assert.match(options.body.get('params'), /^[A-Za-z0-9+/]+=*$/);
    assert.match(options.body.get('encSecKey'), /^[a-f0-9]{256}$/);
    assert.equal(options.body.has('type'), false, 'request payload is encrypted');
    return json({ code: 200, unikey: key }, ['NMTID=anonymous; Path=/; Domain=.music.163.com; HttpOnly']);
  } });
  assert.equal(calls, 1);
  assert.deepEqual(Object.keys(result.public).sort(), ['expiresAt', 'qrUrl']);
  assert.equal(result.public.qrUrl, `https://music.163.com/login?codekey=${key}`);
  assert.ok(result.public.expiresAt > Date.now());
  assert.equal(result.private.cookies.NMTID, 'anonymous');
  assert.equal(JSON.stringify(result.public).includes('NMTID'), false);
});

test('NetEase poll retains server cookie jar across waiting and scanned responses', async () => {
  const original = session({ NMTID: 'first', __csrf: 'csrf-private' });
  const waiting = await pollNetEaseLogin(original, { fetchImpl: async (url, options) => {
    assert.equal(url, 'https://music.163.com/weapi/login/qrcode/client/login');
    assert.match(options.headers.Cookie, /NMTID=first/);
    assert.match(options.headers.Cookie, /__csrf=csrf-private/);
    assert.equal(url.includes('csrf-private'), false);
    return json({ code: 801, message: '等待扫码' }, ['NMTID=second; Domain=music.163.com', 'FOREIGN=skip; Domain=example.com']);
  } });
  assert.equal(waiting.state, 'waiting');
  assert.equal(waiting.cookie, undefined);
  assert.equal(waiting.private.cookies.NMTID, 'second');
  assert.equal(waiting.private.cookies.FOREIGN, undefined);
  assert.equal(original.cookies.NMTID, 'first', 'caller-owned session is not mutated');
  const scanned = await pollNetEaseLogin(waiting.private, { fetchImpl: async () => json({ code: 802 }) });
  assert.equal(scanned.state, 'scanned');
  assert.equal(scanned.private.cookies.__csrf, 'csrf-private');
});

test('NetEase authorization requires MUSIC_U and returns private account cookie after confirmation', async () => {
  const calls = [];
  const result = await pollNetEaseLogin(session({ NMTID: 'anonymous' }), { fetchImpl: async (url, options) => {
    calls.push(url);
    if (url.endsWith('/client/login')) return json({ code: 803 }, ['MUSIC_U=account-secret; Domain=.music.163.com; HttpOnly', '__csrf=csrf-value; Path=/']);
    assert.match(options.headers.Cookie, /MUSIC_U=account-secret/);
    return json({ code: 200, profile: { nickname: '测试用户\n', userId: 123, token: 'never-public' } });
  } });
  assert.equal(calls.length, 2);
  assert.equal(result.state, 'authorized');
  assert.match(result.cookie, /MUSIC_U=account-secret/);
  assert.deepEqual(result.profile, { nickname: '测试用户' });
  await assert.rejects(() => pollNetEaseLogin(session(), { fetchImpl: async () => json({ code: 803 }, ['NMTID=anonymous']) }), error => error.code === 'NETEASE_LOGIN_COOKIE_MISSING' && error.status === 422 && error.publicMessage === '平台已确认登录，但未返回可用登录凭据，请重新扫码。' && !error.message.includes('anonymous'));
});

test('NetEase authorization accepts parent-domain account cookies and keeps requests on the music host', async () => {
  for (const domain of ['163.com', '.163.com', 'music.163.com', '.music.163.com']) {
    const result = await pollNetEaseLogin(session(), { fetchImpl: async (url, options) => {
      assert.equal(new URL(url).origin, 'https://music.163.com');
      if (url.endsWith('/client/login')) return json({ code: 803 }, [`MUSIC_U=confirmed-parent-session; Domain=${domain}; Path=/; HttpOnly`, '__csrf=parent-csrf; Domain=.163.com']);
      assert.match(options.headers.Cookie, /MUSIC_U=confirmed-parent-session/);
      assert.match(options.headers.Cookie, /__csrf=parent-csrf/);
      return json({ code: 200, profile: { nickname: '已授权用户' } });
    } });
    assert.equal(result.state, 'authorized', domain);
    assert.deepEqual(result.profile, { nickname: '已授权用户' });
  }
});

test('NetEase authorization rejects unrelated domains and never trusts a JSON cookie field or success code alone', async () => {
  for (const domain of ['evil163.com', 'music.163.com.evil.test', '.com', 'example.com', 'interface.music.163.com']) {
    let calls = 0;
    await assert.rejects(() => pollNetEaseLogin(session(), { fetchImpl: async () => {
      calls++;
      return json({ code: 803, cookie: 'MUSIC_U=untrusted-body-value', profile: { nickname: 'unverified' } }, [`MUSIC_U=rejected-domain-value; Domain=${domain}`]);
    } }), error => error.code === 'NETEASE_LOGIN_COOKIE_MISSING' && error.status === 422 && !error.publicMessage.includes('rejected-domain-value') && !error.publicMessage.includes('untrusted-body-value'));
    assert.equal(calls, 1, 'no optional account lookup runs without a real accepted account cookie');
  }
});

test('NetEase cookie expiry and missing optional profile do not invent credentials or fail a confirmed login', async () => {
  let count = 0;
  const result = await pollNetEaseLogin(session({ old: 'remove' }), { fetchImpl: async () => {
    count++;
    return count === 1 ? json({ code: 803 }, ['old=; Max-Age=0', 'MUSIC_U=confirmed; HttpOnly']) : new Response('upstream-secret-message', { status: 503 });
  } });
  assert.equal(result.state, 'authorized');
  assert.equal(result.profile, undefined);
  assert.equal(result.cookie, 'MUSIC_U=confirmed');
});

test('NetEase expired and invalid attempts cannot make arbitrary network requests', async () => {
  const fetchImpl = () => { throw new Error('must not fetch'); };
  assert.deepEqual(await pollNetEaseLogin({ ...session(), expiresAt: Date.now() - 1 }, { fetchImpl }), { state: 'expired' });
  assert.deepEqual(await pollNetEaseLogin(session(), { fetchImpl: async () => json({ code: 800 }) }), { state: 'expired' });
  for (const invalid of [null, { ...session(), key: 'https://evil.test/' }, { ...session(), expiresAt: 'forever' }]) await assert.rejects(() => pollNetEaseLogin(invalid, { fetchImpl }), NetEaseLoginError);
});

test('NetEase login rejects redirects, invalid/oversized JSON and propagates cancellation without leaking upstream data', async () => {
  const failure = async fetchImpl => assert.rejects(() => createNetEaseLogin({ fetchImpl }), error => error instanceof NetEaseLoginError && !error.message.includes('secret'));
  await failure(async () => new Response(null, { status: 302, headers: { location: 'https://evil.test/?secret=value' } }));
  await failure(async () => new Response('secret not-json'));
  await failure(async () => json({ code: 500, message: 'secret' }));
  await failure(async () => new Response(' '.repeat(256 * 1024 + 1)));
  await failure(async () => new Response('{}', { headers: { 'content-length': String(256 * 1024 + 1) } }));
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => createNetEaseLogin({ signal: controller.signal, fetchImpl: async (_url, options) => { options.signal.throwIfAborted(); } }), error => error.code === 'REQUEST_ABORTED');
});

test('NetEase HTTP diagnostics contain only fixed path and response metadata before body parsing', async () => {
  const diagnostics = [];
  const secret = 'sensitive-cookie-and-qr-value';
  let calls = 0;
  await assert.rejects(() => pollNetEaseLogin(session(), {
    onDiagnostic: event => diagnostics.push(event),
    fetchImpl: async (_url, options) => {
      calls++;
      assert.equal(options.redirect, 'manual');
      return new Response(`body-${secret}`, { status: 302, headers: {
        location: `https://user:${secret}@music.163.com/confirm?codekey=${secret}`,
        'content-type': `text/html; private=${secret}`,
        'content-length': '37',
        'set-cookie': `MUSIC_U=${secret}; Domain=.163.com; HttpOnly`,
      } });
    },
  }), error => error.code === 'NETEASE_LOGIN_HTTP_ERROR' && error.status === 422 && !error.publicMessage.includes(secret));
  assert.equal(calls, 1, 'redirect is not followed');
  assert.deepEqual(diagnostics, [{
    event: 'http-error', path: '/weapi/login/qrcode/client/login', status: 302,
    contentType: 'text/html', contentLength: 37, locationOrigin: 'https://music.163.com',
    cookies: [{ name: 'MUSIC_U', domain: '163.com', length: secret.length }],
  }]);
  assert.equal(JSON.stringify(diagnostics).includes(secret), false);

  for (const [upstream, expected] of [[403, 422], [429, 429], [503, 502]]) {
    await assert.rejects(() => createNetEaseLogin({ fetchImpl: async () => new Response(`private-${secret}`, { status: upstream }) }), error => error.code === 'NETEASE_LOGIN_HTTP_ERROR' && error.status === expected);
  }
});

test('NetEase unexpected poll statuses log numeric code, type, safe field names, and cookie metadata only', async () => {
  const diagnostics = [];
  const secret = 'upstream-private-value-123';
  for (const code of [500, '803', { value: secret }]) {
    await assert.rejects(() => pollNetEaseLogin(session(), {
      onDiagnostic: event => diagnostics.push(event),
      fetchImpl: async () => json({ code, message: secret, token: secret, [`https://invalid/${secret}`]: secret, ['x'.repeat(70)]: secret }, [`MUSIC_U=${secret}; Domain=.music.163.com`]),
    }), error => error.code === 'NETEASE_LOGIN_STATUS_UNEXPECTED' && error.status === 422 && !error.publicMessage.includes(secret));
  }
  assert.deepEqual(diagnostics.map(event => [event.event, event.code, event.codeType]), [
    ['status-unexpected', 500, 'number'], ['status-unexpected', 803, 'string'], ['status-unexpected', null, 'object'],
  ]);
  for (const event of diagnostics) {
    assert.deepEqual(event.fields, ['code', 'message', 'token']);
    assert.deepEqual(event.cookies, [{ name: 'MUSIC_U', domain: 'music.163.com', length: secret.length }]);
  }
  assert.equal(JSON.stringify(diagnostics).includes(secret), false);
});

test('NetEase transport and stream failures report only safe exception names and timeout state', async () => {
  const diagnostics = [];
  const secret = 'never-log-exception-message-or-stack';
  const failure = () => Object.assign(new TypeError(`https://music.163.com/?key=${secret}`), { stack: secret });
  await assert.rejects(() => createNetEaseLogin({
    onDiagnostic: event => diagnostics.push(event),
    fetchImpl: async () => { throw failure(); },
  }), error => error.code === 'NETEASE_LOGIN_TRANSPORT_ERROR');
  await assert.rejects(() => createNetEaseLogin({
    onDiagnostic: event => diagnostics.push(event),
    fetchImpl: async () => new Response(new ReadableStream({ start(controller) { controller.error(failure()); } })),
  }), error => error.code === 'NETEASE_LOGIN_READ_ERROR');
  assert.deepEqual(diagnostics, [
    { event: 'request-error', path: '/weapi/login/qrcode/unikey', stage: 'fetch', errorName: 'TypeError', timeoutAborted: false },
    { event: 'request-error', path: '/weapi/login/qrcode/unikey', stage: 'read', errorName: 'TypeError', timeoutAborted: false },
  ]);
  assert.equal(JSON.stringify(diagnostics).includes(secret), false);
});

test('NetEase invalid response and missing credentials remain distinct without widening authorization', async () => {
  const diagnostics = [];
  await assert.rejects(() => createNetEaseLogin({
    onDiagnostic: event => diagnostics.push(event),
    fetchImpl: async () => new Response('null', { headers: { 'content-type': 'application/json' } }),
  }), error => error.code === 'NETEASE_LOGIN_INVALID_RESPONSE');
  await assert.rejects(() => pollNetEaseLogin(session(), {
    onDiagnostic: event => diagnostics.push(event),
    fetchImpl: async () => json({ code: 803, cookie: 'MUSIC_U=not-trusted' }, ['NMTID=anonymous-only; Domain=.163.com']),
  }), error => error.code === 'NETEASE_LOGIN_COOKIE_MISSING' && error.status === 422);
  assert.equal(diagnostics[0].event, 'response-invalid');
  assert.equal(diagnostics[1].event, 'credential-missing');
  assert.deepEqual(diagnostics[1].cookies, [{ name: 'NMTID', domain: '163.com', length: 'anonymous-only'.length }]);
  assert.equal(JSON.stringify(diagnostics).includes('not-trusted'), false);
  assert.equal(JSON.stringify(diagnostics).includes('anonymous-only'), false);
});

test('NetEase 8821 preserves the pending login and exposes only a valid official verification page', async () => {
  const diagnostics = [];
  const original = session({ NMTID: 'before-verification' });
  let calls = 0;
  const result = await pollNetEaseLogin(original, {
    onDiagnostic: event => diagnostics.push(event),
    fetchImpl: async url => {
      calls++;
      assert.equal(url, 'https://music.163.com/weapi/login/qrcode/client/login');
      return json({ code: 8821, captchaId: 'private-captcha-value', message: 'untrusted upstream message', redirectUrl: `http://music.163.com/st/verify/${key}?captchaId=private-captcha-value&key=${key}#private-fragment` }, ['NMTID=after-verification; Domain=.163.com']);
    },
  });
  assert.equal(calls, 1, 'no account lookup or verification-page request is made');
  assert.equal(result.state, 'verification_required');
  assert.equal(result.cookie, undefined);
  assert.equal(result.profile, undefined);
  assert.equal(result.private.key, original.key);
  assert.equal(result.private.expiresAt, original.expiresAt);
  assert.equal(result.private.cookies.NMTID, 'after-verification');
  assert.equal(original.cookies.NMTID, 'before-verification');
  assert.equal(new URL(result.verificationUrl).protocol, 'https:');
  assert.equal(new URL(result.verificationUrl).searchParams.get('key'), key, 'required link parameters stay in the official user-facing link');
  assert.equal(result.message.includes('untrusted upstream'), false);
  assert.deepEqual(diagnostics, [{ event: 'verification-required', code: 8821, redirectOrigin: 'https://music.163.com', redirectPath: '/st/verify/[redacted]', queryFields: ['captchaId', 'key'] }]);
  for (const secret of [key, 'private-captcha-value', 'private-fragment', 'after-verification', 'untrusted upstream message']) assert.equal(JSON.stringify(diagnostics).includes(secret), false);
});

test('NetEase verification URLs allow only the fixed official hosts and upgrade their HTTP links', async () => {
  for (const input of ['https://music.163.com/st/verify', 'https://st.music.163.com/verify', 'https://c.dun.163.com/verify', 'http://ac.dun.163.com/verify', 'http://music.163.com:80/st/verify', 'https://c.dun.163.com:443/verify']) {
    const result = await pollNetEaseLogin(session(), { fetchImpl: async () => json({ code: 8821, redirectUrl: input }) });
    const url = new URL(result.verificationUrl);
    assert.equal(url.protocol, 'https:');
    assert.equal(url.port, '');
    assert.equal(url.username, '');
    assert.equal(result.state, 'verification_required');
  }
  const invalid = [undefined, null, {}, 123, '', '/st/verify', '//music.163.com/st/verify', 'javascript:alert(1)', 'data:text/html,test', 'file:///tmp/test', 'https://evil.test/verify', 'https://music.163.com.evil.test/verify', 'https://evil163.com/verify', 'https://music.163.com@evil.test/verify', 'https://user:private@music.163.com/verify', 'https://music.163.com:8080/verify', 'http://c.dun.163.com:8080/verify'];
  for (const redirectUrl of invalid) {
    const diagnostics = [];
    const result = await pollNetEaseLogin(session(), { onDiagnostic: event => diagnostics.push(event), fetchImpl: async () => json({ code: 8821, redirectUrl }) });
    assert.equal(result.state, 'verification_required');
    assert.equal(result.verificationUrl, undefined);
    assert.equal(result.message, '网易云限制了本次登录，当前没有可用的官方验证入口。');
    assert.deepEqual(diagnostics, [{ event: 'verification-required', code: 8821, redirectOrigin: null, redirectPath: null, queryFields: [] }]);
  }
});

test('NetEase verification-required never grants an account and a later 803 still requires real credentials', async () => {
  const pending = await pollNetEaseLogin(session(), { fetchImpl: async () => json({ code: 8821, redirectUrl: 'https://music.163.com/st/verify', cookie: 'MUSIC_U=untrusted-body-cookie' }) });
  assert.equal(pending.state, 'verification_required');
  assert.equal(pending.cookie, undefined);
  await assert.rejects(() => pollNetEaseLogin(pending.private, { fetchImpl: async () => json({ code: 803, profile: { nickname: 'not-proof' } }) }), error => error.code === 'NETEASE_LOGIN_COOKIE_MISSING' && error.status === 422);
  const authorized = await pollNetEaseLogin(pending.private, { fetchImpl: async url => url.endsWith('/client/login') ? json({ code: 803 }, ['MUSIC_U=confirmed-after-verification; Domain=.163.com']) : json({ code: 200, profile: { nickname: '已完成官方验证' } }) });
  assert.equal(authorized.state, 'authorized');
  assert.match(authorized.cookie, /MUSIC_U=confirmed-after-verification/);
});

test('basic QR remains the default with a real SDK context and creates no device binding or identity cookies', async t => {
  const read = payloadReader(t);
  let requests = 0;
  const created = await createNetEaseLogin({ loginContext: browserContext, fetchImpl: async (url, options) => {
    requests++;
    assert.equal(url, 'https://music.163.com/weapi/login/qrcode/unikey');
    assert.equal(options.headers['User-Agent'], browserContext.userAgent);
    assert.equal(options.headers.Cookie, undefined);
    assert.equal(options.headers['x-login-chain-id'], undefined);
    assert.equal(options.headers['x-loginmethod'], undefined);
    assert.equal(options.headers['X-Forwarded-For'], undefined);
    assert.equal(options.headers['x-real-ip'], undefined);
    assert.deepEqual(read(options.body), { type: 1, csrf_token: '' });
    return json({ code: 200, unikey: key }, ['NMTID=issued-anonymous-session; Domain=.music.163.com']);
  } });
  assert.equal(requests, 1, 'basic QR never calls the device registration endpoint');
  assert.equal(created.public.qrUrl, `https://music.163.com/login?codekey=${key}`);
  assert.equal(created.private.mode, 'basic');
  assert.equal(created.private.userAgent, browserContext.userAgent);
  assert.equal(created.private.chainId, undefined);
  assert.deepEqual({ ...created.private.cookies }, { NMTID: 'issued-anonymous-session' });
  assert.equal(JSON.stringify(created).includes(browserContext.ydDeviceToken), false);
});

test('basic QR accepts fresh SDK and one-time human proof without a chain and still requires actual authorization cookies', async t => {
  const read = payloadReader(t);
  const created = await createNetEaseLogin({ loginContext: browserContext, fetchImpl: async () => json({ code: 200, unikey: key }, ['NMTID=issued-basic-jar; Domain=.music.163.com']) });
  const captchaId = '0123456789abcdef0123456789abcdef';
  const diagnostics = [];
  const checkedPayloads = [];
  let stage = 'challenge';
  const fetchImpl = async (url, options) => {
    assert.equal(new URL(url).origin, 'https://music.163.com');
    assert.equal(options.headers['User-Agent'], browserContext.userAgent, 'the original request UA is retained');
    assert.equal(options.headers['x-login-chain-id'], undefined);
    assert.equal(options.headers['x-loginmethod'], undefined);
    assert.doesNotMatch(options.headers.Cookie || '', /sDeviceId|unknown-|WNMCID|_ntes_nuid/);
    const payload = read(options.body);
    if (url.endsWith('/account/get')) {
      assert.match(options.headers.Cookie, /MUSIC_U=actual-basic-account-session/);
      assert.equal(payload.ydDeviceToken, undefined);
      assert.equal(payload.secureCaptcha, undefined);
      return json({ code: 200, profile: { nickname: '真人确认' } });
    }
    assert.equal(url, 'https://music.163.com/weapi/login/qrcode/client/login');
    assert.equal(payload.key, key);
    assert.equal(payload.type, 1);
    assert.equal(payload.noCheckToken, undefined);
    assert.match(options.headers.Cookie, /NMTID=issued-basic-jar/);
    checkedPayloads.push(payload);
    if (stage === 'challenge') return json({ code: 8821, captchaId, cookie: 'MUSIC_U=not-a-cookie' });
    if (stage === 'proof') return json({ code: 801 });
    if (stage === 'missing-cookie') return json({ code: 803, cookie: 'MUSIC_U=not-trusted-json' });
    return json({ code: 803 }, ['MUSIC_U=actual-basic-account-session; Domain=.163.com']);
  };
  const context = (ydDeviceToken, secureCaptcha) => ({ ydDeviceToken, userAgent: 'must-not-replace-original-UA', ...(secureCaptcha ? { secureCaptcha } : {}) });
  const pending = await pollNetEaseLogin(created.private, { fetchImpl, onDiagnostic: event => diagnostics.push(event), loginContext: context('fresh-basic-device-token-one') });
  assert.equal(pending.state, 'verification_required');
  assert.equal(pending.captchaId, captchaId);
  assert.equal(pending.cookie, undefined);
  assert.equal(pending.private.mode, 'basic');
  assert.equal(pending.private.expiresAt, created.private.expiresAt);
  const proof = 'human-official-onVerify-result';
  stage = 'proof';
  const waiting = await pollNetEaseLogin(pending.private, { fetchImpl, loginContext: context('fresh-basic-device-token-two', proof) });
  assert.equal(waiting.state, 'waiting');
  assert.equal(waiting.cookie, undefined);
  assert.equal(checkedPayloads[0].secureCaptcha, undefined);
  assert.equal(checkedPayloads[1].secureCaptcha, proof);
  assert.equal(waiting.private.chainId, undefined);
  assert.equal(waiting.private.expiresAt, created.private.expiresAt);
  assert.equal(JSON.stringify(waiting.private).includes(proof), false);
  assert.equal(JSON.stringify(waiting.private).includes('fresh-basic-device-token-two'), false);
  stage = 'missing-cookie';
  await assert.rejects(() => pollNetEaseLogin(waiting.private, { fetchImpl, loginContext: context('fresh-basic-device-token-three') }), error => error.code === 'NETEASE_LOGIN_COOKIE_MISSING');
  assert.equal(checkedPayloads[2].secureCaptcha, undefined, 'the previous proof is not silently replayed');
  stage = 'authorized';
  const authorized = await pollNetEaseLogin(waiting.private, { fetchImpl, loginContext: context('fresh-basic-device-token-four') });
  assert.equal(authorized.state, 'authorized');
  assert.match(authorized.cookie, /MUSIC_U=actual-basic-account-session/);
  assert.equal(authorized.private.mode, 'basic');
  assert.equal(authorized.private.expiresAt, created.private.expiresAt);
  for (const secret of [proof, key, 'fresh-basic-device-token-one', 'fresh-basic-device-token-two']) assert.equal(JSON.stringify(diagnostics).includes(secret), false);
});

test('basic and device-bound modes cannot silently downgrade a malformed saved binding', async () => {
  let requests = 0;
  const fetchImpl = async () => { requests++; throw new Error('must not request'); };
  await assert.rejects(() => createNetEaseLogin({ mode: 'unexpected', loginContext: browserContext, fetchImpl }), error => error.code === 'NETEASE_DEVICE_CONTEXT_UNAVAILABLE');
  await assert.rejects(() => createNetEaseLogin({ mode: 'device-bound', fetchImpl }), error => error.code === 'NETEASE_DEVICE_CONTEXT_UNAVAILABLE');
  for (const saved of [{ ...session(), mode: 'unexpected' }, { ...session(), mode: 'basic', chainId: 'injected-chain' }, { ...session(), mode: 'basic', userAgent: browserContext.userAgent }]) {
    await assert.rejects(() => pollNetEaseLogin(saved, { fetchImpl }), error => error.code === 'NETEASE_DEVICE_CONTEXT_UNAVAILABLE');
  }
  assert.equal(requests, 0);
});

test('modern NetEase login initializes only a platform-issued device cookie and preserves its escaping in the QR chain', async t => {
  const read = payloadReader(t);
  const calls = [];
  const created = await modernLogin({ fetchImpl: async (url, options) => {
    assert.equal(new URL(url).origin, 'https://music.163.com');
    assert.equal(options.redirect, 'manual');
    assert.equal(options.headers['User-Agent'], browserContext.userAgent);
    assert.equal(options.headers['X-Forwarded-For'], undefined);
    assert.equal(options.headers['x-real-ip'], undefined);
    assert.equal(options.headers['x-login-chain-id'], undefined);
    const payload = read(options.body);
    calls.push({ path: new URL(url).pathname, payload });
    if (url.endsWith('/device-info/web/get')) {
      assert.equal(options.headers.Cookie, undefined);
      return json({ code: 200, sDeviceId: 'ignore-json-identity' }, [`sDeviceId=${deviceCookie}; Domain=.music.163.com`, '__csrf=real-csrf; Domain=.163.com']);
    }
    assert.match(options.headers.Cookie, /sDeviceId=YD-platform%2Fdevice%2Bvalue%3D/);
    return json({ code: 200, unikey: key });
  } });
  assert.deepEqual(calls, [
    { path: '/weapi/middle/device-info/web/get', payload: { ydDeviceType: 'WebOnline', ydDeviceToken: browserContext.ydDeviceToken, csrf_token: '' } },
    { path: '/weapi/login/qrcode/unikey', payload: { type: 1, csrf_token: 'real-csrf' } },
  ]);
  assert.equal(created.private.cookies.sDeviceId, deviceCookie);
  assert.match(created.private.chainId, /^v1_YD-platform%2Fdevice%2Bvalue%3D_web_login_\d+$/);
  assert.equal(created.private.userAgent, browserContext.userAgent);
  assert.equal(created.public.qrUrl, `https://music.163.com/login?codekey=${key}&chainId=${created.private.chainId}`);
  assert.equal(created.public.qrUrl.includes('%252F'), false, 'the platform cookie is not percent-escaped a second time');
  assert.equal(JSON.stringify(created.private).includes(browserContext.ydDeviceToken), false);
  assert.equal(created.private.secureCaptcha, undefined);
});

test('modern NetEase login rejects absent or malformed device identity instead of fabricating a fallback', async () => {
  for (const value of ['', 'has&query=separator', 'has#fragment', 'has?query', '%', '%2', '%GG', 'x'.repeat(129)]) {
    let calls = 0;
    await assert.rejects(() => modernLogin({ fetchImpl: async () => {
      calls++;
      return json({ code: 200, sDeviceId: 'json-is-not-a-cookie' }, value ? [`sDeviceId=${value}; Domain=.music.163.com`] : []);
    } }), error => error.code === 'NETEASE_DEVICE_CONTEXT_UNAVAILABLE' && error.status === 422);
    assert.equal(calls, 1, 'no QR key is requested without the issued device cookie');
  }
  for (const domain of ['evil.test', 'music.163.com.evil.test']) {
    await assert.rejects(() => modernLogin({ fetchImpl: async () => json({ code: 200 }, [`sDeviceId=looks-valid; Domain=${domain}`]) }), error => error.code === 'NETEASE_DEVICE_CONTEXT_UNAVAILABLE');
  }
  await assert.rejects(() => modernLogin({ fetchImpl: async () => json({ code: 500 }, [`sDeviceId=${deviceCookie}; Domain=.163.com`]) }), error => error.code === 'NETEASE_DEVICE_CONTEXT_UNAVAILABLE');
});

test('modern NetEase login validates opaque context bounds before any request', async () => {
  let requests = 0;
  const fetchImpl = async () => { requests++; throw new Error('must not request'); };
  const invalid = [null, {}, { ...browserContext, ydDeviceToken: true }, { ...browserContext, ydDeviceToken: 'short' }, { ...browserContext, ydDeviceToken: 'x'.repeat(8193) }, { ...browserContext, ydDeviceToken: 'control-token-\r\n' }, { ...browserContext, ydDeviceToken: '中文'.repeat(20) }, { ...browserContext, userAgent: '' }, { ...browserContext, userAgent: 'x'.repeat(513) }, { ...browserContext, userAgent: 'injected\r\nheader' }, { ...browserContext, secureCaptcha: '' }, { ...browserContext, secureCaptcha: 'x'.repeat(2049) }, { ...browserContext, secureCaptcha: '\nproof' }];
  for (const loginContext of invalid) await assert.rejects(() => createNetEaseLogin({ loginContext, fetchImpl }), error => error.code === 'NETEASE_DEVICE_CONTEXT_UNAVAILABLE');
  assert.equal(requests, 0);
});

test('modern NetEase polling binds fresh SDK and optional human proof to the existing flow without logging or persisting them', async t => {
  const read = payloadReader(t);
  const created = await modernLogin();
  const diagnostics = [];
  const proof = 'human-completed-captcha-proof';
  const captchaId = '0123456789abcdef0123456789abcdef';
  const freshToken = 'fresh-sdk-token-for-this-poll';
  const first = await pollNetEaseLogin(created.private, {
    loginContext: { ydDeviceToken: freshToken, userAgent: 'different-ua-must-not-replace-original', secureCaptcha: proof },
    onDiagnostic: event => diagnostics.push(event),
    fetchImpl: async (url, options) => {
      assert.equal(url, 'https://music.163.com/weapi/login/qrcode/client/login');
      assert.equal(options.headers['User-Agent'], browserContext.userAgent);
      assert.equal(options.headers['x-loginmethod'], 'QrCode');
      assert.equal(options.headers['x-login-chain-id'], created.private.chainId);
      assert.deepEqual(read(options.body), { key, type: 1, ydDeviceToken: freshToken, secureCaptcha: proof, csrf_token: 'csrf-from-device' });
      assert.match(options.headers.Cookie, /sDeviceId=YD-platform%2Fdevice%2Bvalue%3D/);
      return json({ code: 8821, captchaId }, ['NMTID=poll-cookie; Domain=.163.com']);
    },
  });
  assert.equal(first.state, 'verification_required');
  assert.equal(first.captchaId, captchaId);
  assert.equal(first.cookie, undefined);
  assert.equal(first.private.chainId, created.private.chainId);
  assert.equal(first.private.userAgent, browserContext.userAgent);
  assert.equal(first.private.expiresAt, created.private.expiresAt);
  assert.equal(first.private.cookies.NMTID, 'poll-cookie');
  for (const value of [freshToken, proof]) assert.equal(JSON.stringify(first.private).includes(value), false);
  for (const value of [freshToken, proof, browserContext.userAgent, created.private.chainId, deviceCookie, captchaId]) assert.equal(JSON.stringify(diagnostics).includes(value), false);
  const waiting = await pollNetEaseLogin(first.private, {
    loginContext: { ydDeviceToken: 'new-sdk-token-on-next-poll' },
    fetchImpl: async (_url, options) => {
      const body = read(options.body);
      assert.equal(body.ydDeviceToken, 'new-sdk-token-on-next-poll');
      assert.equal(body.secureCaptcha, undefined, 'human proof is not silently reused on the next poll');
      assert.equal(body.noCheckToken, undefined);
      return json({ code: 801 });
    },
  });
  assert.equal(waiting.state, 'waiting');
  assert.equal(waiting.private.expiresAt, created.private.expiresAt);
});

test('modern flow requires its saved UA and chain plus a fresh SDK token; 803 alone still cannot authorize', async () => {
  const created = await modernLogin();
  let requests = 0;
  const fetchImpl = async () => { requests++; return json({ code: 803 }); };
  await assert.rejects(() => pollNetEaseLogin(created.private, { fetchImpl }), error => error.code === 'NETEASE_DEVICE_CONTEXT_UNAVAILABLE');
  await assert.rejects(() => pollNetEaseLogin({ ...created.private, chainId: undefined }, { loginContext: browserContext, fetchImpl }), error => error.code === 'NETEASE_DEVICE_CONTEXT_UNAVAILABLE');
  await assert.rejects(() => pollNetEaseLogin({ ...created.private, userAgent: undefined }, { loginContext: browserContext, fetchImpl }), error => error.code === 'NETEASE_DEVICE_CONTEXT_UNAVAILABLE');
  await assert.rejects(() => pollNetEaseLogin({ ...created.private, chainId: 'injected\r\nheader' }, { loginContext: browserContext, fetchImpl }), error => error.code === 'NETEASE_DEVICE_CONTEXT_UNAVAILABLE');
  assert.equal(requests, 0);
  await assert.rejects(() => pollNetEaseLogin(created.private, { loginContext: browserContext, fetchImpl }), error => error.code === 'NETEASE_LOGIN_COOKIE_MISSING' && error.status === 422);
  assert.equal(requests, 1);
  const authorized = await pollNetEaseLogin(created.private, { loginContext: browserContext, fetchImpl: async (url, options) => {
    assert.equal(options.headers['User-Agent'], browserContext.userAgent);
    return url.endsWith('/client/login') ? json({ code: 803 }, ['MUSIC_U=real-confirmed-session; Domain=.163.com']) : json({ code: 200, profile: { nickname: '已连接' } });
  } });
  assert.equal(authorized.state, 'authorized');
  assert.match(authorized.cookie, /MUSIC_U=real-confirmed-session/);
});

test('NetEase exposes only a strictly validated public captcha site key', async () => {
  for (const captchaId of ['a'.repeat(32), '0123456789ABCDEF0123456789ABCDEF', '', 'a'.repeat(31), 'g'.repeat(32), 'x<script>', {}, null]) {
    const result = await pollNetEaseLogin(session(), { fetchImpl: async () => json({ code: 8821, captchaId }) });
    assert.equal(result.captchaId, typeof captchaId === 'string' && /^[a-fA-F0-9]{32}$/.test(captchaId) ? captchaId : undefined);
    assert.equal(result.state, 'verification_required');
    assert.equal(result.cookie, undefined);
  }
});

test('web authorization does not ignore an explicit account rejection or revocation after phone approval', async () => {
  for (const reply of [
    () => json({ code: 301 }),
    () => json({ code: 401 }),
    () => new Response('', { status: 401 }),
    () => json({ code: 200 }, ['MUSIC_U=deleted; Max-Age=0; Domain=.163.com']),
  ]) {
    await assert.rejects(pollNetEaseLogin(session(), { fetchImpl: async url => url.endsWith('/client/login')
      ? json({ code: 803 }, ['MUSIC_U=fixture-new-session; Domain=.163.com']) : reply() }),
    { code: 'NETEASE_LOGIN_ACCOUNT_REJECTED', status: 422 });
  }
  const authorized = await pollNetEaseLogin(session(), { fetchImpl: async url => url.endsWith('/client/login')
    ? json({ code: 803 }, ['MUSIC_U=fixture-new-session; Domain=.163.com']) : new Response('', { status: 503 }) });
  assert.equal(authorized.state, 'authorized', 'an unavailable display name alone does not revoke the session');
});
