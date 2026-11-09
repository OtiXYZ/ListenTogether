import test from 'node:test';
import assert from 'node:assert/strict';
import { createQQLogin as createLogin, pollQQLogin as pollLogin } from '../server/qq-login.js';
const createQQLogin = options => createLogin({ onDiagnostic() {}, ...options });
const pollQQLogin = (state, options) => pollLogin(state, { onDiagnostic() {}, ...options });

const time = 1800000000000;
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13]);
const json = (body, headers = {}) => new Response(JSON.stringify(body), { headers });
function response(body, cookies = [], extras = {}) {
  const headers = new Headers(extras.headers);
  for (const cookie of cookies) headers.append('set-cookie', cookie);
  return new Response(body, { ...extras, headers });
}

function fixture({ status = '66', musicCookie = true, musicCode = 0, callbackState, redirect, malformedCallback, qrBody = png, qrCookie = true, qrType = '', scopes = ['1010'] } = {}) {
  const calls = [];
  let state;
  const fetchImpl = async (input, options = {}) => {
    const url = new URL(input);
    calls.push({ url, options });
    if (url.hostname === 'graph.qq.com' && url.pathname === '/oauth2.0/authorize') {
      if (options.method === 'POST') {
        const form = new URLSearchParams(options.body);
        assert.equal(form.get('client_id'), '100497308');
        assert.equal(form.get('state'), state);
        assert.equal(form.get('openapi'), '1010');
        assert.equal(form.get('scope'), 'get_user_info');
        assert.match(options.headers.Cookie, /p_skey=graph-secret/);
        const callback = new URL('https://y.qq.com/portal/wx_redirect.html');
        callback.search = new URLSearchParams({ login_type: '1', code: 'one-time-code', state: callbackState ?? state });
        return response(null, [], { status: 302, headers: { location: callback.href } });
      }
      state = url.searchParams.get('state');
      assert.equal(url.searchParams.get('scope'), 'get_user_info');
      return response(null, [], { status: 302, headers: { location: `/oauth2.0/show?${url.searchParams}` } });
    }
    if (url.hostname === 'graph.qq.com' && url.pathname === '/oauth2.0/show') {
      return response(scopes.map(id => `<input name="api_choose" value="${id}" checked type="checkbox"/>`).join(''));
    }
    if (url.hostname === 'xui.ptlogin2.qq.com') {
      assert.equal(url.searchParams.get('appid'), '716027609');
      assert.equal(url.searchParams.get('pt_3rd_aid'), '100497308');
      return response('ptui_version:encodeURIComponent("26100915")', [
        'pt_login_sig=login-signature; Domain=.ptlogin2.qq.com; Path=/; Secure; HttpOnly',
        'only_xui=xui-secret; Path=/; Secure',
        'invalid=forbidden; Domain=evil.test; Path=/',
      ]);
    }
    if (url.pathname === '/ptqrshow') {
      assert.match(options.headers.Cookie, /pt_login_sig=login-signature/);
      assert.doesNotMatch(options.headers.Cookie, /only_xui|invalid/);
      return response(qrBody, qrCookie ? ['qrsig=qr-signature; Domain=.ptlogin2.qq.com; Path=/; Secure; HttpOnly'] : [], { headers: qrType ? { 'content-type': qrType } : {} });
    }
    if (url.pathname === '/ptqrlogin') {
      assert.match(options.headers.Cookie, /qrsig=qr-signature/);
      assert.equal(url.searchParams.get('login_sig'), 'login-signature');
      const callback = redirect ?? 'https://ptlogin2.graph.qq.com/check_sig?ticket=private-ticket';
      return response(malformedCallback ?? `ptuiCB('${status}','0','${status === '0' ? callback : ''}','0','message','叶舟');`);
    }
    if (url.pathname === '/check_sig') {
      assert.doesNotMatch(options.headers.Cookie || '', /qr-signature/);
      return response(null, ['p_skey=graph-secret; Domain=graph.qq.com; Path=/; Secure', 'uin=o123456789; Domain=.qq.com; Path=/; Secure'], { status: 302, headers: { location: 'https://graph.qq.com/oauth2.0/login_jump' } });
    }
    if (url.pathname === '/oauth2.0/login_jump') return response('qclogin_success');
    if (url.hostname === 'u.y.qq.com') {
      const body = JSON.parse(options.body);
      assert.deepEqual(body.req, { module: 'QQConnectLogin.LoginServer', method: 'QQLogin', param: { code: 'one-time-code' } });
      assert.equal(options.method, 'POST');
      assert.equal(options.headers['Content-Type'], 'application/x-www-form-urlencoded', 'matches the official callback sending raw JSON with this content type');
      assert.match(options.headers.Cookie, /uin=o123456789/);
      assert.doesNotMatch(options.headers.Cookie, /graph-secret|qr-signature|login-signature/);
      return json({ code: 0, req: { code: musicCode, data: {} } }, musicCookie ? { 'set-cookie': 'qqmusic_key=music-session-secret; Domain=.qq.com; Path=/; Secure; HttpOnly' } : {});
    }
    throw new Error(`Unexpected official route ${url.hostname}${url.pathname}`);
  };
  return { calls, options: { fetchImpl, now: () => time } };
}

test('QQ creates an actual PNG QR result and keeps all signatures in server private state', async () => {
  const f = fixture();
  const result = await createQQLogin(f.options);
  assert.match(result.public.qrImage, /^data:image\/png;base64,/);
  assert.equal(result.public.expiresAt, time + 120000);
  assert.equal(result.public.pollIntervalMs, 2000);
  assert.equal(result.private.qrsig, 'qr-signature');
  assert.equal(result.private.openapi, '1010');
  const publicJSON = JSON.stringify(result.public);
  for (const secret of ['qr-signature', 'login-signature', 'xui-secret', 'cookieJar', 'qrsig']) assert.equal(publicJSON.includes(secret), false);
  assert.equal(result.private.cookieJar.some(cookie => cookie.name === 'invalid'), false);
});

test('QQ requests only basic profile and never consents to additional official page scopes', async () => {
  const f = fixture({ status: '0', scopes: ['1010', '1030'] });
  const login = await createQQLogin(f.options);
  const result = await pollQQLogin(login.private, f.options);
  assert.equal(result.state, 'authorized');
});

test('QQ refuses a consent page without the requested basic-profile permission', async () => {
  const f = fixture({ scopes: ['1030'] });
  await assert.rejects(() => createQQLogin(f.options), error => error.code === 'QQ_MUSIC_AUTHORIZATION_REQUIRED');
  assert.equal(f.calls.some(call => call.url.pathname === '/ptqrshow'), false);
});

test('QQ maps anonymous official waiting and scanned callbacks without claiming authorization', async () => {
  for (const [status, state] of [['66', 'waiting'], ['67', 'scanned'], ['65', 'expired'], ['68', 'expired']]) {
    const f = fixture({ status });
    const login = await createQQLogin(f.options);
    const result = await pollQQLogin(login.private, f.options);
    assert.equal(result.state, state);
    assert.equal(result.cookie, undefined);
    assert.equal(f.calls.some(call => call.url.hostname === 'u.y.qq.com'), false);
    assert.equal(JSON.stringify(login.private).includes('music-session-secret'), false);
  }
});

test('QQ local expiry avoids all network calls', async () => {
  const f = fixture();
  const login = await createQQLogin(f.options);
  const before = f.calls.length;
  const result = await pollQQLogin(login.private, { ...f.options, now: () => time + 120001 });
  assert.deepEqual(result, { state: 'expired' });
  assert.equal(f.calls.length, before);
});

test('QQ exchanges ptlogin and OAuth code for a real music cookie before authorized', async () => {
  const f = fixture({ status: '0' });
  const login = await createQQLogin(f.options);
  const result = await pollQQLogin(login.private, f.options);
  assert.equal(result.state, 'authorized');
  assert.match(result.cookie, /qqmusic_key=music-session-secret/);
  assert.match(result.cookie, /uin=o123456789/);
  assert.doesNotMatch(result.cookie, /graph-secret|qr-signature|login-signature|xui-secret/);
  assert.deepEqual(result.profile, { nickname: '叶舟' });
  assert.equal(result.private, undefined);
  assert.equal(f.calls.some(call => call.url.hostname === 'y.qq.com'), false, 'code is exchanged server-side without loading callback in user browser');
  const authorize = f.calls.find(call => call.url.hostname === 'graph.qq.com' && call.options.method === 'POST');
  assert.notEqual(new URLSearchParams(authorize.options.body).get('g_tk'), '5381');
});

test('QQ ordinary login cannot be mistaken for successful QQ Music authorization', async () => {
  for (const settings of [{ musicCookie: false }, { musicCode: 1000 }]) {
    const f = fixture({ status: '0', ...settings });
    const login = await createQQLogin(f.options);
    await assert.rejects(() => pollQQLogin(login.private, f.options), error => error.code === 'QQ_MUSIC_AUTHORIZATION_REQUIRED' && error.status === 422);
  }
});

test('QQ OAuth state mismatch is refused before exchanging a code', async () => {
  const f = fixture({ status: '0', callbackState: 'other-session' });
  const login = await createQQLogin(f.options);
  await assert.rejects(() => pollQQLogin(login.private, f.options), error => error.code === 'QQ_LOGIN_STATE_MISMATCH');
  assert.equal(f.calls.some(call => call.url.hostname === 'u.y.qq.com'), false);
});

test('QQ refuses cross-host check_sig redirects without sending any cookies there', async () => {
  const f = fixture({ status: '0', redirect: 'https://evil.test/check_sig?ticket=secret' });
  const login = await createQQLogin(f.options);
  await assert.rejects(() => pollQQLogin(login.private, f.options), error => error.code === 'QQ_LOGIN_UNSAFE_REDIRECT');
  assert.equal(f.calls.some(call => call.url.hostname === 'evil.test'), false);
});

test('QQ refuses unsafe upstream HTTP redirects before following them', async () => {
  let calls = 0;
  await assert.rejects(() => createQQLogin({ fetchImpl: async () => {
    calls++;
    return new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/private' } });
  } }), error => error.code === 'QQ_LOGIN_UNSAFE_REDIRECT');
  assert.equal(calls, 1);
});

test('QQ refuses QR results without qrsig or without an actual PNG signature', async () => {
  for (const settings of [{ qrCookie: false }, { qrBody: '<html>challenge</html>' }, { qrType: 'text/html' }]) {
    const f = fixture(settings);
    await assert.rejects(() => createQQLogin(f.options), error => error.code === 'QQ_LOGIN_UNAVAILABLE');
  }
});

test('QQ parses callbacks as data without executing Javascript or accepting extra code', async () => {
  for (const malformedCallback of ["ptuiCB('66','0','','0','wait','');process.exit(1)", "anything('66','0','','0','wait','')", "ptuiCB('66', malicious(),'','','','')"]) {
    const f = fixture({ malformedCallback });
    const login = await createQQLogin(f.options);
    await assert.rejects(() => pollQQLogin(login.private, f.options), error => error.code === 'QQ_LOGIN_UNAVAILABLE');
  }
});

test('QQ rejects missing server-side sessions and propagates explicit cancellation', async () => {
  await assert.rejects(() => pollQQLogin({}), error => error.code === 'QQ_LOGIN_SESSION_INVALID');
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(() => createQQLogin({ signal: controller.signal, fetchImpl: async (_, options) => {
    options.signal.throwIfAborted();
    throw new Error('not reachable');
  } }), error => error.code === 'REQUEST_ABORTED' && error.status === 499);
});

test('QQ stage diagnostics expose only fixed routes, business codes and credential-presence booleans', async () => {
  const f = fixture({ status: '0' });
  const events = [];
  const options = { ...f.options, onDiagnostic: event => events.push(event) };
  const login = await createQQLogin(options);
  assert.equal((await pollQQLogin(login.private, options)).state, 'authorized');
  assert.deepEqual([...new Set(events.map(event => event.stage))], ['oauth-page', 'ptlogin-page', 'qr-image', 'ptqrlogin', 'check-sig', 'oauth-exchange', 'music-exchange']);
  assert.deepEqual(events.find(event => event.event === 'music-result'), { event: 'music-result', stage: 'music-exchange', code: 0, reqCode: 0, musicKeyPresent: true, qmKeyPresent: false, validUin: true });
  assert.deepEqual(events.find(event => event.event === 'authorization-result'), { event: 'authorization-result', stage: 'oauth-exchange', callbackPresent: true, stateMatched: true });
  const serialized = JSON.stringify(events);
  for (const secret of ['qr-signature', 'login-signature', 'graph-secret', 'private-ticket', 'one-time-code', 'music-session-secret', 'xui-secret', '叶舟', '123456789', login.private.state]) assert.equal(serialized.includes(secret), false);
  assert.equal(serialized.includes('https://'), false, 'no complete request or callback URL is logged');
});

test('QQ default diagnostics do not print unchanged waiting callbacks every poll', async t => {
  const output = [];
  t.mock.method(console, 'warn', (...args) => output.push(args));
  const f = fixture();
  const login = await createLogin(f.options);
  let polled = await pollLogin(login.private, f.options);
  polled = await pollLogin(polled.private, f.options);
  await pollLogin(polled.private, f.options);
  const records = output.map(args => JSON.parse(args[1]));
  assert.deepEqual(records.map(record => [record.event, record.stage, record.state]), [
    ['state-change', 'qr-image', 'qr-ready'], ['state-change', 'ptqrlogin', 'waiting'],
  ]);
  assert.equal(records[1].ptCode, 66);
});

test('QQ request failures record their stage and HTTP or safe exception metadata without upstream values', async () => {
  const events = [];
  const secret = 'private-upstream-exception-token';
  await assert.rejects(() => createQQLogin({ onDiagnostic: event => events.push(event), fetchImpl: async () => new Response(`private-body-${secret}`, { status: 503, headers: { 'content-type': `text/html; token=${secret}`, 'content-length': '70' } }) }), error => error.code === 'QQ_LOGIN_UNAVAILABLE');
  assert.deepEqual(events.find(event => event.event === 'http-error'), { event: 'http-error', stage: 'oauth-page', host: 'graph.qq.com', path: '/oauth2.0/authorize', status: 503, contentType: 'text/html', contentLength: 70 });
  await assert.rejects(() => createQQLogin({ onDiagnostic: event => events.push(event), fetchImpl: async () => { throw Object.assign(new TypeError(secret), { code: secret, stack: secret }); } }), error => error.code === 'QQ_LOGIN_UNAVAILABLE');
  const transport = events.find(event => event.event === 'request-error');
  assert.equal(transport.stage, 'oauth-page');
  assert.equal(transport.phase, 'fetch');
  assert.equal(transport.errorName, 'TypeError');
  assert.equal(transport.errorCode, 'QQ_LOGIN_UNAVAILABLE');
  assert.equal(JSON.stringify(events).includes(secret), false);
});

test('QQ music rejection logs actual numeric API codes but never the OAuth one-time code', async () => {
  const f = fixture({ status: '0' });
  const login = await createQQLogin(f.options);
  const oauthCode = '92345678901234567890123456789012';
  const events = [];
  await assert.rejects(() => pollQQLogin(login.private, { ...f.options, onDiagnostic: event => events.push(event), fetchImpl: async (input, options) => {
    const url = new URL(input);
    if (url.hostname === 'graph.qq.com' && options.method === 'POST') {
      const callback = new URL('https://y.qq.com/portal/wx_redirect.html');
      callback.search = new URLSearchParams({ login_type: '1', code: oauthCode, state: login.private.state });
      return json({ callback: callback.href });
    }
    if (url.hostname === 'u.y.qq.com') {
      assert.equal(JSON.parse(options.body).req.param.code, oauthCode);
      return json({ code: 0, req: { code: 1000, data: { private: oauthCode } } });
    }
    return f.options.fetchImpl(input, options);
  } }), error => error.code === 'QQ_MUSIC_AUTHORIZATION_REQUIRED');
  assert.deepEqual(events.find(event => event.event === 'music-rejected'), { event: 'music-rejected', stage: 'music-exchange', code: 0, reqCode: 1000, musicKeyPresent: false, qmKeyPresent: false, validUin: true });
  assert.equal(JSON.stringify(events).includes(oauthCode), false);
  assert.equal(JSON.stringify(events).includes(login.private.state), false);
  assert.equal(JSON.stringify(events).includes('graph-secret'), false);
});

test('QQ missing manual OAuth confirmation and state mismatch have a precise safe failure stage', async () => {
  for (const missingCallback of [true, false]) {
    const f = fixture({ status: '0', ...(missingCallback ? {} : { callbackState: 'private-mismatched-state' }) });
    const login = await createQQLogin(f.options);
    const events = [];
    await assert.rejects(() => pollQQLogin(login.private, { ...f.options, onDiagnostic: event => events.push(event), fetchImpl: async (input, options) => {
      const url = new URL(input);
      if (missingCallback && url.hostname === 'graph.qq.com' && options.method === 'POST') return response('<form>private-consent-page</form>');
      return f.options.fetchImpl(input, options);
    } }), error => error.code === (missingCallback ? 'QQ_MUSIC_AUTHORIZATION_REQUIRED' : 'QQ_LOGIN_STATE_MISMATCH'));
    assert.deepEqual(events.find(event => event.event === 'authorization-result'), { event: 'authorization-result', stage: 'oauth-exchange', callbackPresent: !missingCallback, stateMatched: false });
    assert.equal(events.find(event => event.event === 'stage-error').stage, 'oauth-exchange');
    assert.equal(JSON.stringify(events).includes('private-consent-page'), false);
    assert.equal(JSON.stringify(events).includes('private-mismatched-state'), false);
    assert.equal(events.some(event => event.stage === 'music-exchange'), false);
  }
});

test('QQ accepts only the exact check_sig hosts and upgrades their HTTP callbacks before requesting them', async () => {
  for (const host of ['ptlogin2.graph.qq.com', 'ssl.ptlogin2.qq.com', 'ssl.ptlogin2.graph.qq.com']) for (const scheme of ['http', 'https']) {
    const f = fixture({ status: '0', redirect: `${scheme}://${host}/check_sig?ticket=private-upgrade-ticket#private-hash` });
    const events = [];
    const requests = [];
    const login = await createQQLogin(f.options);
    const result = await pollQQLogin(login.private, { ...f.options, onDiagnostic: event => events.push(event), fetchImpl: async (input, options) => {
      const url = new URL(input);
      requests.push(url);
      assert.equal(url.protocol, 'https:', 'no cleartext HTTP request is ever sent');
      if (url.hostname === 'ssl.ptlogin2.qq.com' && url.pathname === '/check_sig') return response(null, [], { status: 302, headers: { location: 'https://ptlogin2.graph.qq.com/check_sig?ticket=private-upgrade-ticket' } });
      return f.options.fetchImpl(input, options);
    } });
    assert.equal(result.state, 'authorized');
    assert.equal(requests.some(url => url.hostname === host && url.pathname === '/check_sig'), true);
    assert.deepEqual(events.find(event => event.event === 'check-sig-target'), { event: 'check-sig-target', stage: 'check-sig', scheme, host, pathMatched: true });
    for (const secret of ['private-upgrade-ticket', 'private-hash', 'graph-secret', login.private.state]) assert.equal(JSON.stringify(events).includes(secret), false);
  }
});

test('QQ initial check_sig validation rejects unsafe targets as a terminal 422 with redacted metadata', async () => {
  const cases = [
    ['http://evil.test/check_sig?ticket=private-target-value', 'http', '[other]', true],
    ['https://ptlogin2.graph.qq.com.evil.test/check_sig', 'https', '[other]', true],
    ['http://private-user:private-target-value@ptlogin2.graph.qq.com/check_sig', 'http', 'ptlogin2.graph.qq.com', true],
    ['http://ptlogin2.graph.qq.com:8080/check_sig', 'http', 'ptlogin2.graph.qq.com', true],
    ['https://ssl.ptlogin2.qq.com:8443/check_sig', 'https', 'ssl.ptlogin2.qq.com', true],
    ['https://ptlogin2.graph.qq.com/private-target-value', 'https', 'ptlogin2.graph.qq.com', false],
    ['javascript:private-target-value', '[other]', '[other]', false],
    ['http://ptlogin2.music.qq.com/check_sig?ticket=private-target-value', 'http', 'ptlogin2.music.qq.com', true],
    ['https://new.ssl.ptlogin2.graph.qq.com/check_sig?ticket=private-target-value', 'https', 'new.ssl.ptlogin2.graph.qq.com', true],
    ['https://ssl.ptlogin2.graph.qq.com/not_check_sig', 'https', 'ssl.ptlogin2.graph.qq.com', false],
    ['https://ssl.ptlogin2.graph.qq.com:8443/check_sig', 'https', 'ssl.ptlogin2.graph.qq.com', true],
    [`https://${'a'.repeat(64)}.qq.com/check_sig`, 'https', '[other]', true],
  ];
  for (const [redirect, scheme, host, pathMatched] of cases) {
    const f = fixture({ status: '0', redirect });
    const login = await createQQLogin(f.options);
    const events = [];
    const before = f.calls.length;
    await assert.rejects(() => pollQQLogin(login.private, { ...f.options, onDiagnostic: event => events.push(event) }), error => error.code === 'QQ_LOGIN_UNSAFE_REDIRECT' && error.status === 422);
    assert.equal(f.calls.length, before + 1, 'only the existing ptqrlogin request ran; the target was never requested');
    assert.deepEqual(events.find(event => event.event === 'check-sig-target'), { event: 'check-sig-target', stage: 'check-sig', scheme, host, pathMatched });
    for (const secret of ['private-target-value', 'private-user', redirect, login.private.state]) assert.equal(JSON.stringify(events).includes(secret), false);
  }
});

test('QQ HTTP compatibility does not weaken generic redirect handling', async () => {
  let calls = 0;
  await assert.rejects(() => createQQLogin({ fetchImpl: async () => {
    calls++;
    return response(null, [], { status: 302, headers: { location: 'http://ptlogin2.graph.qq.com/check_sig?ticket=private-value' } });
  } }), error => error.code === 'QQ_LOGIN_UNSAFE_REDIRECT' && error.status === 502);
  assert.equal(calls, 1);
});
