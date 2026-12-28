import test from 'node:test';
import assert from 'node:assert/strict';
import { PlatformAuth, PlatformAuthSession, officialLoginURL, officialVerificationURL, requestNetEaseBrowserBridge } from '../public/platform-auth.js';

const accounts = () => ({ accounts: { netease: { connected: false }, qq: { connected: false } }, support: { netease: true, qq: true } });
const flow = (id = 'flow1', expiresAt = 50_000) => ({ flowId: id, qrUrl: 'https://music.163.com/login?codekey=official-key', expiresAt, state: 'waiting' });
const fakeTimers = () => {
  const timers = new Map();
  const delays = [];
  let next = 0;
  return { timers, delays, setTimer: (callback, delay) => { const id = ++next; timers.set(id, callback); delays.push(delay); return id; }, clearTimer: id => timers.delete(id) };
};

test('only official platform HTTPS login URLs are exposed as same-device links', () => {
  assert.equal(officialLoginURL('netease', 'https://music.163.com/login?codekey=abc'), 'https://music.163.com/login?codekey=abc');
  assert.equal(officialLoginURL('qq', 'https://ssl.ptlogin2.qq.com/qr?key=abc'), 'https://ssl.ptlogin2.qq.com/qr?key=abc');
  for (const url of ['http://music.163.com/login', 'https://music.163.com.evil.example/login', 'https://user:secret@music.163.com/login', 'https://music.163.com:8443/login', 'javascript:alert(1)']) assert.equal(officialLoginURL('netease', url), null);
  assert.equal(officialLoginURL('qq', 'https://music.163.com/login'), null);
});

test('unsupported platforms cannot generate a pretend login flow', async () => {
  const calls = [];
  const manager = new PlatformAuthSession({ request: async path => { calls.push(path); return { ...accounts(), support: { netease: false, qq: false } }; } });
  await manager.open();
  await manager.start('netease');
  assert.equal(manager.getState().flows.netease.state, 'unavailable');
  assert.deepEqual(calls, ['/api/music-accounts']);
  await manager.destroy();
});

test('explicit reconnect keeps connected accounts through QQ cancellation and NetEase verification', async () => {
  const connected = { connected: true, nickname: '现有账号' };
  const calls = [];
  const manager = new PlatformAuthSession({
    ...fakeTimers(), clock: () => 1000,
    request: async path => {
      calls.push(path);
      if (path === '/api/music-accounts') return { ...accounts(), accounts: { netease: connected, qq: connected } };
      if (path.endsWith('/qq/login')) return { ...flow('qq-flow'), qrUrl: 'https://ssl.ptlogin2.qq.com/qr?key=fixture' };
      if (path.endsWith('/login')) return flow();
      if (path.endsWith('/poll')) return { state: 'verification_required' };
      return { ok: true };
    },
  });
  await manager.open();
  await manager.start('netease');
  await manager.start('qq');
  assert.deepEqual(calls, ['/api/music-accounts']);
  await manager.start('qq', { reconnect: true });
  assert.equal(manager.getState().flows.qq.state, 'waiting');
  assert.deepEqual(manager.getState().accounts.qq, connected);
  await manager.cancel('qq');
  assert.deepEqual(manager.getState().accounts.qq, connected);
  assert.ok(calls.includes('/api/music-accounts/qq/cancel'));
  await manager.start('netease', { reconnect: true });
  await manager.poll('netease');
  assert.equal(manager.getState().flows.netease.state, 'verification_required');
  assert.deepEqual(manager.getState().accounts.netease, connected);
  await manager.cancel('netease');
  assert.deepEqual(manager.getState().accounts.netease, connected);
  assert.ok(calls.includes('/api/music-accounts/netease/cancel'));
  await manager.destroy();
});

test('waiting and scanned do not claim authorization; only authorized connects the account', async () => {
  const timers = fakeTimers();
  const states = ['waiting', 'scanned', 'authorized'];
  const connected = [];
  const manager = new PlatformAuthSession({
    ...timers, clock: () => 1000,
    request: async path => path === '/api/music-accounts' ? accounts() : path.endsWith('/login') ? flow() : { state: states.shift(), nickname: 'Music Friend', cookie: 'never-client-state' },
    onConnected: platform => connected.push(platform),
  });
  await manager.open();
  await manager.start('netease');
  assert.equal(manager.getState().flows.netease.state, 'waiting');
  await manager.poll('netease');
  assert.equal(manager.getState().accounts.netease.connected, false);
  await manager.poll('netease');
  assert.equal(manager.getState().flows.netease.state, 'scanned');
  assert.deepEqual(connected, []);
  await manager.poll('netease');
  assert.deepEqual(connected, ['netease']);
  assert.deepEqual(manager.getState().accounts.netease, { connected: true, nickname: 'Music Friend' });
  assert.equal(manager.getState().flows.netease.flowId, null);
  assert.doesNotMatch(JSON.stringify(manager.getState()), /never-client-state/);
  assert.equal(timers.timers.size, 0);
  await manager.destroy();
});

test('closing stops polling and cancels a login creation that returns late', async () => {
  const timers = fakeTimers();
  const calls = [];
  let finishStart;
  let markStarted;
  const started = new Promise(resolve => { markStarted = resolve; });
  const manager = new PlatformAuthSession({ ...timers, clock: () => 1000, request: async (path, options) => {
    calls.push({ path, options });
    if (path === '/api/music-accounts') return accounts();
    if (path.endsWith('/login')) { markStarted(); return new Promise(resolve => { finishStart = resolve; }); }
    return { ok: true };
  } });
  await manager.open();
  const creating = manager.start('netease');
  await started;
  await manager.close();
  finishStart(flow('late-flow'));
  await creating;
  assert.equal(manager.getState().flows.netease.flowId, null);
  assert.equal(timers.timers.size, 0);
  assert.ok(calls.some(call => call.path.endsWith('/cancel') && call.options.body.flowId === 'late-flow'));
  await manager.destroy();
});

test('returning to the player during QQ confirmation preserves the poll and a stale status cannot undo success', async () => {
  const polling = deferredBridge();
  const authorized = deferredBridge();
  const staleStatus = deferredBridge();
  const calls = [];
  const connected = [];
  let reads = 0;
  let pollSignal;
  const manager = new PlatformAuthSession({
    ...fakeTimers(), clock: () => 1000, onConnected: platform => connected.push(platform),
    request: async (path, options) => {
      calls.push(path);
      if (path === '/api/music-accounts') return ++reads === 1 ? accounts() : staleStatus.promise;
      if (path.endsWith('/qq/login')) return { ...flow('qq-flow'), qrUrl: 'https://ssl.ptlogin2.qq.com/qr?key=fixture' };
      if (path.endsWith('/qq/poll')) {
        pollSignal = options.signal;
        polling.resolve();
        return authorized.promise;
      }
      return { ok: true };
    },
  });
  try {
    await manager.open();
    await manager.start('qq');
    const pending = manager.poll('qq');
    await polling.promise;
    await manager.close({ preserveQQPoll: true });
    assert.equal(pollSignal.aborted, false);
    assert.equal(calls.includes('/api/music-accounts/qq/cancel'), false);
    const reopening = manager.open();
    authorized.resolve({ state: 'authorized', nickname: 'QQ Fixture' });
    await pending;
    staleStatus.resolve(accounts());
    await reopening;
    assert.deepEqual(connected, ['qq']);
    assert.deepEqual(manager.getState().accounts.qq, { connected: true, nickname: 'QQ Fixture' });
  } finally { await manager.destroy(); }
});

test('an old in-flight poll cannot authorize a reopened flow or block its new polling', async () => {
  const timers = fakeTimers();
  let finishOldPoll;
  let markOldPoll;
  const oldPollBegan = new Promise(resolve => { markOldPoll = resolve; });
  let created = 0;
  let newPolls = 0;
  const connected = [];
  const manager = new PlatformAuthSession({ ...timers, clock: () => 1000, onConnected: platform => connected.push(platform), request: async (path, options) => {
    if (path === '/api/music-accounts') return accounts();
    if (path.endsWith('/login')) return flow(`flow${++created}`);
    if (path.endsWith('/poll') && options.body.flowId === 'flow1') { markOldPoll(); return new Promise(resolve => { finishOldPoll = resolve; }); }
    if (path.endsWith('/poll')) { ++newPolls; return { state: 'waiting' }; }
    return { ok: true };
  } });
  await manager.open();
  await manager.start('netease');
  const oldPoll = manager.poll('netease');
  await oldPollBegan;
  await manager.close();
  await manager.open();
  await manager.start('netease');
  await manager.poll('netease');
  assert.equal(newPolls, 1);
  finishOldPoll({ state: 'authorized', nickname: 'Old session' });
  await oldPoll;
  assert.deepEqual(connected, []);
  assert.equal(manager.getState().flows.netease.flowId, 'flow2');
  assert.equal(manager.getState().accounts.netease.connected, false);
  await manager.destroy();
});

test('an expired QR stops polling and can be regenerated', async () => {
  const timers = fakeTimers();
  let now = 1000;
  let created = 0;
  let polls = 0;
  const manager = new PlatformAuthSession({ ...timers, clock: () => now, request: async path => {
    if (path === '/api/music-accounts') return accounts();
    if (path.endsWith('/login')) return flow(`flow${++created}`, now + 1000);
    if (path.endsWith('/poll')) { ++polls; return { state: 'waiting' }; }
    return { ok: true };
  } });
  await manager.open();
  await manager.start('netease');
  now = 2100;
  await manager.poll('netease');
  assert.equal(manager.getState().flows.netease.state, 'expired');
  assert.equal(manager.getState().flows.netease.qrUrl, null);
  assert.equal(polls, 0);
  await manager.start('netease');
  assert.equal(manager.getState().flows.netease.state, 'waiting');
  assert.equal(manager.getState().flows.netease.flowId, 'flow2');
  await manager.destroy();
});

test('disconnect is an explicit JSON mutation and invokes the source-refresh callback', async () => {
  const calls = [];
  const disconnected = [];
  const manager = new PlatformAuthSession({ request: async (path, options) => {
    calls.push({ path, options });
    return path === '/api/music-accounts' ? { ...accounts(), accounts: { netease: { connected: true, nickname: 'Friend' }, qq: { connected: false } } } : { ok: true };
  }, onDisconnected: platform => disconnected.push(platform) });
  await manager.open();
  await manager.disconnect('netease');
  assert.deepEqual(disconnected, ['netease']);
  assert.equal(manager.getState().accounts.netease.connected, false);
  const deletion = calls.find(call => call.options?.method === 'DELETE');
  assert.deepEqual(deletion, { path: '/api/music-accounts/netease', options: { method: 'DELETE', body: {} } });
  await manager.destroy();
});

test('closing during disconnect still refreshes the source, but destroyed sessions cannot callback', async () => {
  for (const destroy of [false, true]) {
    let finishDelete;
    let deleting;
    const began = new Promise(resolve => { deleting = resolve; });
    const disconnected = [];
    const manager = new PlatformAuthSession({ request: async (path, options) => {
      if (path === '/api/music-accounts') return { ...accounts(), accounts: { netease: { connected: true } } };
      if (options?.method === 'DELETE') { deleting(); return new Promise(resolve => { finishDelete = resolve; }); }
      return { ok: true };
    }, onDisconnected: platform => disconnected.push(platform) });
    await manager.open();
    const pending = manager.disconnect('netease');
    await began;
    if (destroy) await manager.destroy(); else await manager.close();
    finishDelete({ ok: true });
    await pending;
    assert.deepEqual(disconnected, destroy ? [] : ['netease']);
    await manager.destroy();
  }
});

test('terminal login-poll rejections clear the QR, cancel the flow and never schedule another poll', async () => {
  for (const status of [400, 403, 404, 409, 422]) {
    const timers = fakeTimers();
    let polls = 0;
    const canceled = [];
    const message = '请在官方 App 中重新扫码确认。';
    const manager = new PlatformAuthSession({ ...timers, clock: () => 1000, request: async (path, options) => {
      if (path === '/api/music-accounts') return accounts();
      if (path.endsWith('/login')) return flow();
      if (path.endsWith('/poll')) { ++polls; throw Object.assign(new Error(message), { status }); }
      if (path.endsWith('/cancel')) canceled.push(options.body.flowId);
      return { ok: true };
    } });
    await manager.open();
    await manager.start('netease');
    await manager.poll('netease');
    const rejected = manager.getState().flows.netease;
    assert.equal(rejected.state, status === 404 ? 'expired' : 'error', String(status));
    assert.equal(rejected.error, message);
    assert.equal(rejected.qrUrl, null);
    assert.equal(rejected.qrImage, null);
    assert.equal(rejected.flowId, null);
    assert.deepEqual(canceled, ['flow1']);
    assert.equal(timers.timers.size, 0);
    await manager.poll('netease');
    assert.equal(polls, 1);
    await manager.destroy();
  }
});

test('failure to schedule a created QR cancels its server flow instead of leaving it behind', async () => {
  const canceled = [];
  const manager = new PlatformAuthSession({ clock: () => 1000,
    setTimer: () => { throw new Error('Timer is unavailable'); }, clearTimer: () => {},
    request: async (path, options) => {
      if (path === '/api/music-accounts') return accounts();
      if (path.endsWith('/login')) return flow('allocated-flow');
      if (path.endsWith('/cancel')) canceled.push(options.body.flowId);
      return { ok: true };
    },
  });
  await manager.open();
  await manager.start('netease');
  assert.equal(manager.getState().flows.netease.state, 'error');
  assert.equal(manager.getState().flows.netease.flowId, null);
  assert.deepEqual(canceled, ['allocated-flow']);
  await manager.destroy();
});

test('unchanged waiting or scanned polls do not broadcast; transitions and recovered errors do', async () => {
  const timers = fakeTimers();
  const replies = [{ state: 'waiting' }, { state: 'waiting' }, { state: 'scanned' }, { state: 'scanned' }, new Error('Offline'), { state: 'scanned' }];
  let broadcasts = 0;
  const manager = new PlatformAuthSession({ ...timers, clock: () => 1000, request: async path => {
    if (path === '/api/music-accounts') return accounts();
    if (path.endsWith('/login')) return flow();
    if (path.endsWith('/poll')) { const reply = replies.shift(); if (reply instanceof Error) throw reply; return reply; }
    return { ok: true };
  } });
  manager.subscribe(() => ++broadcasts);
  await manager.open();
  await manager.start('netease');
  broadcasts = 0;
  await manager.poll('netease');
  await manager.poll('netease');
  assert.equal(broadcasts, 0);
  assert.equal(timers.timers.size, 1, 'poll scheduling continues without rerendering');
  await manager.poll('netease');
  assert.equal(broadcasts, 1);
  await manager.poll('netease');
  assert.equal(broadcasts, 1);
  await manager.poll('netease');
  assert.equal(broadcasts, 2);
  assert.ok(manager.getState().flows.netease.error);
  await manager.poll('netease');
  assert.equal(broadcasts, 3, 'a recovered poll clears the visible error');
  assert.equal(manager.getState().flows.netease.error, '');
  await manager.destroy();
});

test('credential failure codes are terminal even if an older backend returns HTTP 502', async () => {
  for (const code of ['NETEASE_LOGIN_COOKIE_MISSING', 'NETEASE_LOGIN_ACCOUNT_REJECTED', 'QQ_MUSIC_AUTHORIZATION_REQUIRED']) {
    const timers = fakeTimers();
    const canceled = [];
    let polls = 0;
    const message = '平台未返回完整登录凭据，请重新扫码。';
    const manager = new PlatformAuthSession({ ...timers, clock: () => 1000, request: async (path, options) => {
      if (path === '/api/music-accounts') return accounts();
      if (path.endsWith('/login')) return flow();
      if (path.endsWith('/poll')) { ++polls; throw Object.assign(new Error(message), { status: 502, code }); }
      if (path.endsWith('/cancel')) canceled.push(options.body.flowId);
      return { ok: true };
    } });
    await manager.open();
    await manager.start('netease');
    await manager.poll('netease');
    assert.equal(manager.getState().flows.netease.state, 'error');
    assert.equal(manager.getState().flows.netease.error, message);
    assert.equal(manager.getState().flows.netease.qrUrl, null);
    assert.equal(timers.timers.size, 0);
    assert.deepEqual(canceled, ['flow1']);
    await manager.poll('netease');
    assert.equal(polls, 1);
    await manager.destroy();
  }
});

test('temporary poll failures keep their public message and stop after three consecutive failures', async () => {
  const timers = fakeTimers();
  const canceled = [];
  let polls = 0;
  const message = '网易云登录服务暂时不可用，请稍后重试。';
  const manager = new PlatformAuthSession({ ...timers, clock: () => 1000, request: async (path, options) => {
    if (path === '/api/music-accounts') return accounts();
    if (path.endsWith('/login')) return flow();
    if (path.endsWith('/poll')) { ++polls; throw Object.assign(new Error(message), { status: 503, code: 'NETEASE_LOGIN_UNAVAILABLE' }); }
    if (path.endsWith('/cancel')) canceled.push(options.body.flowId);
    return { ok: true };
  } });
  await manager.open();
  await manager.start('netease');
  await manager.poll('netease');
  assert.equal(manager.getState().flows.netease.error, `${message}（稍后自动重试）`);
  assert.equal(timers.delays.at(-1), 2000);
  await manager.poll('netease');
  assert.equal(timers.delays.at(-1), 4000);
  await manager.poll('netease');
  assert.equal(manager.getState().flows.netease.state, 'error');
  assert.match(manager.getState().flows.netease.error, /网易云登录服务暂时不可用.*重新获取二维码/);
  assert.equal(timers.timers.size, 0);
  assert.deepEqual(canceled, ['flow1']);
  await manager.poll('netease');
  assert.equal(polls, 3);
  await manager.destroy();
});

test('network interruptions keep the same QR available until it expires', async () => {
  const timers = fakeTimers();
  let now = 1000;
  let polls = 0;
  const manager = new PlatformAuthSession({ ...timers, clock: () => now, request: async (path, options) => {
    if (path === '/api/music-accounts') return accounts();
    if (path.endsWith('/login')) return flow();
    if (path.endsWith('/poll')) {
      assert.equal(options.body.flowId, 'flow1');
      ++polls;
      if (polls === 5) throw Object.assign(new Error('状态服务暂时不可用'), { status: 503 });
      throw Object.assign(new Error('Load failed'), { code: 'NETWORK_ERROR' });
    }
    assert.fail(`Unexpected request: ${path}`);
  } });
  await manager.open();
  await manager.start('netease');
  for (let i = 0; i < 4; i++) await manager.poll('netease');
  assert.equal(manager.getState().flows.netease.state, 'waiting');
  assert.match(manager.getState().flows.netease.error, /暂时查不到扫码状态.*自动重试/);
  assert.equal(timers.delays.at(-1), 8000);
  await manager.poll('netease');
  assert.equal(manager.getState().flows.netease.state, 'waiting');
  assert.equal(timers.delays.at(-1), 2000);
  now = 50_000;
  await manager.poll('netease');
  assert.equal(manager.getState().flows.netease.state, 'expired');
  assert.equal(polls, 5);
  await manager.destroy();
});

test('returning to the page resumes the same QR without overlapping a status request', async () => {
  const timers = fakeTimers();
  let complete;
  let polls = 0;
  const manager = new PlatformAuthSession({ ...timers, clock: () => 1000, request: async (path, options) => {
    if (path === '/api/music-accounts') return accounts();
    if (path.endsWith('/login')) return flow();
    if (path.endsWith('/poll')) {
      assert.equal(options.body.flowId, 'flow1');
      ++polls;
      return new Promise(resolve => { complete = resolve; });
    }
    return { ok: true };
  } });
  await manager.open();
  await manager.start('netease');
  manager.setPollingPaused(true);
  assert.equal(timers.timers.size, 0);
  manager.setPollingPaused(false);
  assert.equal(timers.delays.at(-1), 0);
  const [timer, resume] = [...timers.timers.entries()][0];
  timers.clearTimer(timer);
  resume();
  await new Promise(resolve => setImmediate(resolve));
  manager.setPollingPaused(false);
  assert.equal(polls, 1);
  complete({ state: 'scanned' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(manager.getState().flows.netease.state, 'scanned');
  await manager.destroy();
  assert.equal(timers.timers.size, 0);
});

test('successful scanned replies reset temporary failure counts and clear the old error', async () => {
  const timers = fakeTimers();
  const replies = [new Error('网络暂不可用'), new Error('网络暂不可用'), { state: 'scanned' }, new Error('网络暂不可用')];
  const manager = new PlatformAuthSession({ ...timers, clock: () => 1000, request: async path => {
    if (path === '/api/music-accounts') return accounts();
    if (path.endsWith('/login')) return flow();
    if (path.endsWith('/poll')) { const reply = replies.shift(); if (reply instanceof Error) throw reply; return reply; }
    return { ok: true };
  } });
  await manager.open();
  await manager.start('netease');
  await manager.poll('netease');
  await manager.poll('netease');
  assert.equal(timers.delays.at(-1), 4000);
  await manager.poll('netease');
  assert.equal(manager.getState().flows.netease.state, 'scanned');
  assert.equal(manager.getState().flows.netease.error, '');
  await manager.poll('netease');
  assert.equal(manager.getState().flows.netease.state, 'scanned');
  assert.equal(timers.delays.at(-1), 2000, 'recovery reset the consecutive-error backoff');
  await manager.destroy();
});

test('rate limiting may back off within the QR TTL, and expiry removes stale retry text', async () => {
  for (const serverExpiry of [false, true]) {
    const timers = fakeTimers();
    let now = 1000;
    let expired = false;
    let polls = 0;
    const manager = new PlatformAuthSession({ ...timers, clock: () => now, request: async path => {
      if (path === '/api/music-accounts') return accounts();
      if (path.endsWith('/login')) return flow();
      if (path.endsWith('/poll')) {
        ++polls;
        if (expired) return { state: 'expired' };
        throw Object.assign(new Error('请求较频繁，请稍后再试。'), { status: 429 });
      }
      return { ok: true };
    } });
    await manager.open();
    await manager.start('netease');
    for (let index = 0; index < 5; ++index) await manager.poll('netease');
    assert.equal(manager.getState().flows.netease.state, 'waiting');
    assert.equal(timers.delays.at(-1), 8000);
    assert.equal(timers.timers.size, 1);
    if (serverExpiry) expired = true; else now = 50_001;
    await manager.poll('netease');
    assert.equal(manager.getState().flows.netease.state, 'expired');
    assert.equal(manager.getState().flows.netease.error, '');
    assert.equal(timers.timers.size, 0);
    assert.equal(polls, serverExpiry ? 6 : 5);
    await manager.destroy();
  }
});

test('manual verification links accept only the explicit official NetEase HTTPS hosts', () => {
  for (const host of ['music.163.com', 'st.music.163.com', 'c.dun.163.com', 'ac.dun.163.com']) {
    const url = `https://${host}/verify?captchaId=example`;
    assert.equal(officialVerificationURL('netease', url), url);
  }
  for (const url of ['https://music.163.com.evil.example/verify', 'https://example.com/verify', 'http://music.163.com/verify', 'https://user:secret@st.music.163.com/verify', 'https://c.dun.163.com:8443/verify', 'javascript:alert(1)', 'https://y.music.163.com/verify']) {
    assert.equal(officialVerificationURL('netease', url), null, url);
  }
  assert.equal(officialVerificationURL('qq', 'https://music.163.com/verify'), null);
});

test('verification-required retains the same flow, stops automatic polling and authorizes only after manual querying', async () => {
  const timers = fakeTimers();
  const connected = [];
  const canceled = [];
  let polls = 0;
  const url = 'https://st.music.163.com/verify?captchaId=example';
  const manager = new PlatformAuthSession({ ...timers, clock: () => 1000, onConnected: platform => connected.push(platform), request: async (path, options) => {
    if (path === '/api/music-accounts') return accounts();
    if (path.endsWith('/login')) return flow();
    if (path.endsWith('/poll')) return ++polls === 1
      ? { state: 'verification_required', verificationUrl: url, message: '网易云要求先在官方页面完成安全验证。' }
      : { state: 'authorized', nickname: 'Confirmed Music Friend' };
    if (path.endsWith('/cancel')) canceled.push(options.body.flowId);
    return { ok: true };
  } });
  await manager.open();
  await manager.start('netease');
  await manager.poll('netease');
  const pending = manager.getState().flows.netease;
  assert.equal(pending.state, 'verification_required');
  assert.equal(pending.flowId, 'flow1');
  assert.equal(pending.expiresAt, 50_000);
  assert.equal(pending.verificationUrl, url);
  assert.equal(manager.getState().accounts.netease.connected, false);
  assert.deepEqual(connected, []);
  assert.deepEqual(canceled, []);
  assert.equal(manager.runtime.netease.timer, null, 'there is no automatic poll timer');
  assert.equal(timers.timers.size, 1, 'only a local TTL expiration timer remains');
  manager.schedule('netease', manager.runtime.netease.serial);
  assert.equal(manager.runtime.netease.timer, null, 'the normal scheduler cannot resume a verification flow');
  const html = PlatformAuth.prototype.card('netease', manager.getState());
  assert.match(html, /需要网易云安全验证/);
  assert.match(html, /打开网易云安全验证/);
  assert.match(html, /查询登录状态/);
  assert.doesNotMatch(html, /已完成验证/);
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  assert.doesNotMatch(html, /<iframe|<embed|<object|<canvas/);
  await manager.poll('netease');
  assert.equal(polls, 2);
  assert.equal(manager.getState().accounts.netease.connected, true);
  assert.equal(manager.getState().flows.netease.verificationUrl, null);
  assert.deepEqual(connected, ['netease']);
  assert.equal(timers.timers.size, 0);
  await manager.destroy();
});

test('verification without a valid official URL gives no fabricated link, and manual temporary failures stay manual', async () => {
  const timers = fakeTimers();
  let polls = 0;
  const manager = new PlatformAuthSession({ ...timers, clock: () => 1000, request: async path => {
    if (path === '/api/music-accounts') return accounts();
    if (path.endsWith('/login')) return flow();
    if (path.endsWith('/poll')) {
      ++polls;
      if (polls > 1) throw Object.assign(new Error('验证结果暂时无法查询。'), { status: 503 });
      return { state: 'verification_required', verificationUrl: 'https://evil.example/fake-verification', message: '请在官方页面自行完成安全验证。' };
    }
    return { ok: true };
  } });
  await manager.open();
  await manager.start('netease');
  await manager.poll('netease');
  assert.equal(manager.getState().flows.netease.verificationUrl, null);
  const html = PlatformAuth.prototype.card('netease', manager.getState());
  assert.match(html, /本次登录受限/);
  assert.match(html, /没有提供可用的官方验证入口/);
  assert.doesNotMatch(html, /href=|evil\.example|已完成验证|data-pa-action="continue"|自行.*完成/);
  const originalFlowId = manager.getState().flows.netease.flowId;
  await manager.poll('netease');
  await manager.poll('netease');
  await manager.poll('netease');
  assert.equal(manager.getState().flows.netease.state, 'verification_required');
  assert.equal(manager.getState().flows.netease.flowId, originalFlowId);
  assert.match(manager.getState().flows.netease.error, /验证结果暂时无法查询.*手动继续查询/);
  assert.doesNotMatch(manager.getState().flows.netease.error, /自动重试/);
  assert.equal(manager.runtime.netease.timer, null);
  assert.equal(timers.timers.size, 1);
  await manager.destroy();
});

test('verification expiry, cancel and close clear all verification URLs and messages without automatic network polls', async () => {
  for (const ending of ['expiry', 'cancel', 'close']) {
    const timers = fakeTimers();
    const canceled = [];
    let now = 1000;
    let polls = 0;
    const manager = new PlatformAuthSession({ ...timers, clock: () => now, request: async (path, options) => {
      if (path === '/api/music-accounts') return accounts();
      if (path.endsWith('/login')) return flow();
      if (path.endsWith('/poll')) { ++polls; return { state: 'verification_required', verificationUrl: 'https://c.dun.163.com/verify?captchaId=example', message: '请在官方页面完成安全验证。' }; }
      if (path.endsWith('/cancel')) canceled.push(options.body.flowId);
      return { ok: true };
    } });
    await manager.open();
    await manager.start('netease');
    await manager.poll('netease');
    if (ending === 'expiry') {
      const id = manager.runtime.netease.expiryTimer;
      const expire = timers.timers.get(id);
      timers.timers.delete(id);
      now = 50_001;
      expire();
    } else if (ending === 'cancel') await manager.cancel('netease');
    else await manager.close();
    const finished = manager.getState().flows.netease;
    assert.equal(finished.state, ending === 'expiry' ? 'expired' : 'idle');
    assert.equal(finished.verificationUrl, null);
    assert.equal(finished.verificationMessage, '');
    assert.equal(finished.qrUrl, null);
    assert.equal(finished.qrImage, null);
    assert.equal(finished.error, '');
    assert.equal(timers.timers.size, 0);
    await manager.poll('netease');
    assert.equal(polls, 1);
    if (ending !== 'expiry') assert.deepEqual(canceled, ['flow1']);
    await manager.destroy();
  }
});

test('production-injected NetEase context is fresh on login and every poll; challenge validates only on explicit activation', async () => {
  const timers = fakeTimers();
  const requests = [];
  let tokens = 0;
  let challenges = 0;
  const captchaId = '0123456789abcdef0123456789abcdef';
  const manager = new PlatformAuthSession({ ...timers, clock: () => 1000,
    deviceToken: async () => `official-test-context-${++tokens}`,
    challenge: async options => { ++challenges; assert.equal(options.captchaId, captchaId); return 'human-onVerify-test-validate'; },
    request: async (path, options) => {
      requests.push({ path, options });
      if (path === '/api/music-accounts') return accounts();
      if (path.endsWith('/login')) return flow();
      if (path.endsWith('/poll')) return options.body.secureCaptcha
        ? { state: 'authorized', nickname: 'Friend' }
        : { state: 'verification_required', captchaId, message: '请完成官方安全验证。' };
      return { ok: true };
    },
  });
  await manager.open();
  await manager.start('netease');
  await manager.poll('netease');
  assert.equal(challenges, 0, 'receiving a platform challenge never opens it automatically');
  const html = PlatformAuth.prototype.card('netease', manager.getState());
  assert.match(html, /开始安全验证/);
  assert.doesNotMatch(html, /已完成验证|data-pa-action="continue"/);
  await manager.beginChallenge('netease');
  assert.equal(challenges, 1);
  assert.equal(manager.getState().accounts.netease.connected, true);
  const mutations = requests.filter(entry => /\/(login|poll)$/.test(entry.path));
  assert.deepEqual(mutations.map(entry => entry.options.body.ydDeviceToken), ['official-test-context-1', 'official-test-context-2', 'official-test-context-3']);
  assert.equal(mutations.at(-1).options.body.flowId, 'flow1');
  assert.equal(mutations.at(-1).options.body.secureCaptcha, 'human-onVerify-test-validate');
  assert.doesNotMatch(JSON.stringify(manager.getState()), /official-test-context|human-onVerify-test-validate/);
  await manager.destroy();
});

test('explicit PC capability starts and polls without loading the NetEase device SDK', async () => {
  const timers = fakeTimers();
  const requests = [];
  const states = ['waiting', 'scanned', 'authorized'];
  const connected = [];
  const manager = new PlatformAuthSession({ ...timers, clock: () => 1000,
    deviceToken: async () => { assert.fail('PC login must not load the device SDK'); },
    onConnected: platform => connected.push(platform),
    request: async (path, options) => {
      requests.push({ path, options });
      if (path === '/api/music-accounts') return { ...accounts(), requiresBrowserContext: { netease: false, qq: false, privateToken: 'not-public-state' } };
      if (path.endsWith('/login')) return flow('pc-flow');
      if (path.endsWith('/poll')) return { state: states.shift() };
      return { ok: true };
    },
  });
  await manager.open();
  assert.deepEqual(manager.getState().requiresBrowserContext, { netease: false, qq: false, bilibili: false });
  await manager.start('netease');
  await manager.poll('netease');
  await manager.poll('netease');
  assert.equal(manager.getState().flows.netease.state, 'scanned');
  assert.equal(manager.getState().accounts.netease.connected, false);
  assert.deepEqual(connected, []);
  await manager.poll('netease');
  assert.deepEqual(connected, ['netease']);
  const mutations = requests.filter(entry => /\/(login|poll)$/.test(entry.path));
  assert.deepEqual(mutations.map(entry => entry.options.body), [{}, { flowId: 'pc-flow' }, { flowId: 'pc-flow' }, { flowId: 'pc-flow' }]);
  assert.doesNotMatch(JSON.stringify(manager.getState()), /ydDeviceToken|not-public-state/);
  await manager.destroy();
});

test('missing or non-boolean context capability preserves the legacy NetEase SDK requirement', async () => {
  for (const value of [undefined, true, null, 0, 'false']) {
    const timers = fakeTimers();
    const bodies = [];
    let tokens = 0;
    const manager = new PlatformAuthSession({ ...timers, clock: () => 1000,
      deviceToken: async () => `legacy-device-token-${++tokens}`,
      request: async (path, options) => {
        if (path === '/api/music-accounts') return { ...accounts(), ...(value === undefined ? {} : { requiresBrowserContext: { netease: value } }) };
        if (options?.body) bodies.push(options.body);
        if (path.endsWith('/login')) return flow();
        return { state: 'waiting' };
      },
    });
    await manager.open();
    assert.equal(manager.getState().requiresBrowserContext.netease, true);
    await manager.start('netease');
    await manager.poll('netease');
    assert.equal(tokens, 2);
    assert.deepEqual(bodies.map(body => body.ydDeviceToken), ['legacy-device-token-1', 'legacy-device-token-2']);
    await manager.destroy();
  }
});

test('reopening clears an old PC capability until the fresh server status is known', async () => {
  const timers = fakeTimers();
  let loads = 0;
  let finishStatus;
  let tokens = 0;
  const posts = [];
  const manager = new PlatformAuthSession({ ...timers, clock: () => 1000,
    deviceToken: async () => `fresh-device-token-${++tokens}`,
    request: async (path, options) => {
      if (path === '/api/music-accounts') return ++loads === 1
        ? { ...accounts(), requiresBrowserContext: { netease: false, qq: false } }
        : new Promise(resolve => { finishStatus = resolve; });
      posts.push({ path, options });
      return path.endsWith('/login') ? flow() : { state: 'waiting' };
    },
  });
  await manager.open();
  assert.equal(manager.getState().requiresBrowserContext.netease, false);
  await manager.close();
  const reopening = manager.open();
  assert.equal(manager.getState().requiresBrowserContext.netease, true);
  await manager.start('netease');
  assert.equal(posts.length, 0, 'a new login waits for the fresh status');
  finishStatus(accounts());
  await reopening;
  await manager.start('netease');
  assert.equal(tokens, 1);
  assert.equal(posts[0].options.body.ydDeviceToken, 'fresh-device-token-1');
  await manager.destroy();
});

test('a stale PC status cannot disable the SDK in a reopened legacy flow', async () => {
  const timers = fakeTimers();
  let loads = 0;
  let finishOldStatus;
  let tokens = 0;
  const manager = new PlatformAuthSession({ ...timers, clock: () => 1000,
    deviceToken: async () => `current-device-token-${++tokens}`,
    request: async path => {
      if (path === '/api/music-accounts') return ++loads === 1 ? new Promise(resolve => { finishOldStatus = resolve; }) : accounts();
      return path.endsWith('/login') ? flow() : { ok: true };
    },
  });
  const old = manager.open();
  await manager.close();
  await manager.open();
  finishOldStatus({ ...accounts(), requiresBrowserContext: { netease: false, qq: false } });
  await old;
  assert.equal(manager.getState().requiresBrowserContext.netease, true);
  await manager.start('netease');
  assert.equal(tokens, 1);
  await manager.destroy();
});

test('PC verification remains manual and cannot treat the QR or a Web captcha as authorization', async () => {
  const timers = fakeTimers();
  const bodies = [];
  let challenges = 0;
  const connected = [];
  const manager = new PlatformAuthSession({ ...timers, clock: () => 1000,
    deviceToken: async () => { assert.fail('PC verification must not load the device SDK'); },
    challenge: async () => { ++challenges; return 'must-not-submit-web-proof'; },
    onConnected: platform => connected.push(platform),
    request: async (path, options) => {
      if (path === '/api/music-accounts') return { ...accounts(), requiresBrowserContext: { netease: false, qq: false } };
      if (path.endsWith('/login')) return flow('pc-restricted');
      if (path.endsWith('/poll')) {
        bodies.push(options.body);
        return { state: 'verification_required', captchaId: '0123456789abcdef0123456789abcdef' };
      }
      return { ok: true };
    },
  });
  await manager.open();
  await manager.start('netease');
  await manager.poll('netease');
  const pending = manager.getState().flows.netease;
  assert.equal(pending.state, 'verification_required');
  assert.equal(pending.verificationUrl, null, 'a scan URL is not a security verification URL');
  assert.equal(pending.captchaId, null, 'the PC route cannot consume Web-SDK challenge proofs');
  assert.equal(manager.runtime.netease.timer, null);
  assert.doesNotMatch(PlatformAuth.prototype.card('netease', manager.getState()), /开始安全验证|已完成验证|data-pa-action="continue"/);
  await manager.beginChallenge('netease');
  await manager.poll('netease', { secureCaptcha: 'must-not-submit-web-proof' });
  assert.equal(challenges, 0);
  assert.deepEqual(bodies, [{ flowId: 'pc-restricted' }]);
  assert.deepEqual(connected, []);
  assert.equal(manager.getState().accounts.netease.connected, false);
  assert.equal(manager.getState().flows.netease.state, 'verification_required');
  await manager.destroy();
});

test('PC official verification allows only a fresh manual query and still waits for server authorization', async () => {
  const timers = fakeTimers();
  let polls = 0;
  const manager = new PlatformAuthSession({ ...timers, clock: () => 1000,
    deviceToken: async () => { assert.fail('PC verification does not use device context'); },
    request: async path => {
      if (path === '/api/music-accounts') return { ...accounts(), requiresBrowserContext: { netease: false, qq: false } };
      if (path.endsWith('/login')) return flow();
      if (path.endsWith('/poll')) return ++polls < 3
        ? { state: 'verification_required', verificationUrl: 'https://st.music.163.com/security/verify' }
        : { state: 'authorized' };
      return { ok: true };
    },
  });
  await manager.open();
  await manager.start('netease');
  await manager.poll('netease');
  const html = PlatformAuth.prototype.card('netease', manager.getState());
  assert.match(html, /打开网易云安全验证/);
  assert.match(html, /查询登录状态/);
  assert.doesNotMatch(html, /开始安全验证|已完成验证/);
  assert.equal(manager.runtime.netease.timer, null);
  await manager.poll('netease');
  assert.equal(manager.getState().accounts.netease.connected, false);
  assert.equal(manager.getState().flows.netease.state, 'verification_required');
  await manager.poll('netease');
  assert.equal(manager.getState().accounts.netease.connected, true);
  await manager.destroy();
});

test('a fresh PC capability cannot launch a Web challenge left in an earlier open', async () => {
  const timers = fakeTimers();
  let loads = 0;
  let challenges = 0;
  const manager = new PlatformAuthSession({ ...timers, clock: () => 1000,
    deviceToken: async () => 'legacy-device-context-token',
    challenge: async () => { ++challenges; return 'must-not-submit-web-proof'; },
    request: async path => {
      if (path === '/api/music-accounts') return ++loads === 1 ? accounts() : { ...accounts(), requiresBrowserContext: { netease: false, qq: false } };
      if (path.endsWith('/login')) return flow();
      if (path.endsWith('/poll')) return { state: 'verification_required', captchaId: '0123456789abcdef0123456789abcdef' };
      return { ok: true };
    },
  });
  await manager.open();
  await manager.start('netease');
  await manager.poll('netease');
  assert.ok(manager.getState().flows.netease.captchaId);
  await manager.open();
  await manager.beginChallenge('netease');
  assert.equal(challenges, 0);
  assert.equal(manager.getState().accounts.netease.connected, false);
  await manager.destroy();
});

test('local SDK failure after human verification preserves the flow, while real platform refusal remains terminal', async () => {
  for (const refusal of [false, true]) {
    const timers = fakeTimers();
    const canceled = [];
    let tokens = 0;
    const manager = new PlatformAuthSession({ ...timers, clock: () => 1000,
      deviceToken: async () => {
        if (++tokens === 3 && !refusal) throw Object.assign(new Error('网易云设备检查暂未完成，请重试。'), { code: 'NETEASE_SDK_UNAVAILABLE', status: 422, localSdkError: true });
        return `official-sdk-test-token-${tokens}`;
      },
      challenge: async () => 'human-validate-test-result',
      request: async (path, options) => {
        if (path === '/api/music-accounts') return accounts();
        if (path.endsWith('/login')) return flow();
        if (path.endsWith('/poll')) {
          if (options.body.secureCaptcha) throw Object.assign(new Error('平台未接受本次授权，请重新连接。'), { code: 'NETEASE_LOGIN_REJECTED', status: 403 });
          return { state: 'verification_required', captchaId: '0123456789abcdef0123456789abcdef' };
        }
        if (path.endsWith('/cancel')) canceled.push(options.body.flowId);
        return { ok: true };
      },
    });
    await manager.open();
    await manager.start('netease');
    await manager.poll('netease');
    await manager.beginChallenge('netease');
    assert.equal(manager.getState().accounts.netease.connected, false);
    assert.equal(manager.getState().flows.netease.state, refusal ? 'error' : 'verification_required');
    assert.deepEqual(canceled, refusal ? ['flow1'] : []);
    assert.equal(timers.timers.size, refusal ? 0 : 1);
    await manager.destroy();
  }
});

test('cancelled SDK and human challenge callbacks cannot send credentials into a later flow', async () => {
  const timers = fakeTimers();
  let finish;
  let started;
  const began = new Promise(resolve => { started = resolve; });
  const posts = [];
  const manager = new PlatformAuthSession({ ...timers, clock: () => 1000,
    deviceToken: async () => { started(); return new Promise(resolve => { finish = resolve; }); },
    request: async (path, options) => { if (options) posts.push(path); return accounts(); },
  });
  await manager.open();
  const pending = manager.start('netease');
  await began;
  await manager.cancel('netease');
  finish('late-sdk-token-must-not-post');
  await pending;
  assert.deepEqual(posts, []);
  assert.equal(manager.getState().flows.netease.flowId, null);
  await manager.destroy();
});

test('official popup temporarily releases native modal top-layer and restores it without cancelling the flow', () => {
  const app = { inert: false };
  const modal = () => ({
    open: true, modal: true, isConnected: true, style: {}, dataset: {},
    querySelector: () => null,
    getAttribute: () => null, removeAttribute() {}, setAttribute() {},
    close() { this.open = false; this.modal = false; },
    show() { this.open = true; this.modal = false; },
    showModal() { this.open = true; this.modal = true; },
  });
  for (const settings of [null, modal()]) {
    const dialog = modal();
    dialog.ownerDocument = { querySelector: selector => selector === '#app' ? app : settings };
    const ui = Object.assign(Object.create(PlatformAuth.prototype), { destroyed: false, challengePresentation: null, ignoreCloseEvents: 0, dialog, manager: { active: true } });
    ui.prepareChallengePresentation();
    assert.equal(dialog.modal, false, 'the SDK body popup no longer sits behind a native top-layer modal');
    if (settings) {
      assert.equal(settings.modal, false);
      assert.equal(settings.open, true);
    }
    assert.equal(app.inert, true, 'background music controls stay unavailable during human verification');
    ui.restoreChallengePresentation();
    assert.equal(dialog.modal, true);
    if (settings) assert.equal(settings.modal, true);
    assert.equal(app.inert, false);
    assert.equal(ui.ignoreCloseEvents, 2, 'presentation-only close events do not cancel the login flow');
  }
});

const extensionId = 'a'.repeat(32);
const bridgeStatus = () => ({ ...accounts(), browserBridge: { netease: { available: true, extensionId, keyId: 'public-key-1', nonce: 'must-not-be-copied' } } });
const bridgeCapability = () => ({ flowId: 'browser-flow-1', nonce: 'private_nonce_1234567890', expiresAt: 50000, keyId: 'public-key-1', extensionId });
const deferredBridge = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
function browserFixture({ browserConnect = async () => ({ envelope: { sealed: 'opaque-ciphertext' } }), status = bridgeStatus, start = bridgeCapability, complete = () => ({ state: 'authorized', nickname: 'Official Friend' }) } = {}) {
  const timers = fakeTimers();
  const calls = [];
  const connected = [];
  let now = 1000;
  const manager = new PlatformAuthSession({ ...timers, clock: () => now, browserConnect, onConnected: platform => connected.push(platform), request: async (path, options) => {
    calls.push({ path, options });
    if (path === '/api/music-accounts') return status();
    if (path.endsWith('/browser-bridge/start')) return start();
    if (path.endsWith('/browser-bridge/complete')) return complete();
    if (path.endsWith('/login')) return flow();
    return { ok: true };
  } });
  return { manager, timers, calls, connected, advance: value => { now = value; } };
}

test('browser bridge capability is opt-in, sanitized per fresh status, and does not replace SDK capability', async t => {
  t.mock.getter(globalThis, 'navigator', () => ({ userAgent: 'Mozilla/5.0 (Macintosh) Chrome/131.0.0.0' }));
  let available = true;
  const f = browserFixture({ status: () => available ? { ...bridgeStatus(), requiresBrowserContext: { netease: false, qq: false } } : accounts() });
  await f.manager.open();
  assert.deepEqual(f.manager.getState().browserBridge, { netease: { available: true, extensionId, keyId: 'public-key-1' } });
  assert.equal(f.manager.getState().requiresBrowserContext.netease, false);
  const html = PlatformAuth.prototype.card('netease', f.manager.getState());
  assert.match(html, /data-pa-action="browser-connect"/);
  assert.match(html, /用浏览器扩展连接/);
  assert.match(html, /href="\/netease-browser-bridge.zip" download/);
  assert.match(html, /扫码连接/);
  assert.doesNotMatch(PlatformAuth.prototype.card('qq', f.manager.getState()), /browser-connect/);
  available = false;
  const loading = f.manager.open();
  assert.deepEqual(f.manager.getState().browserBridge, { netease: { available: false } });
  await loading;
  assert.equal(f.manager.getState().requiresBrowserContext.netease, true);
  assert.doesNotMatch(PlatformAuth.prototype.card('netease', f.manager.getState()), /browser-connect|netease-browser-bridge.zip/);
  await f.manager.connectBrowser();
  assert.equal(f.calls.filter(call => call.path.endsWith('/browser-bridge/start')).length, 0);
  await f.manager.destroy();
});

test('desktop connector is hidden on mobile web while scanning and native connectors remain available', async t => {
  let browser = { userAgent: 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148' };
  t.mock.getter(globalThis, 'navigator', () => browser);
  const f = browserFixture();
  await f.manager.open();
  const render = () => PlatformAuth.prototype.card('netease', f.manager.getState());
  for (const userAgent of [browser.userAgent, 'Mozilla/5.0 (Linux; Android 15) Chrome/131.0.0.0 Mobile']) {
    browser = { userAgent };
    assert.doesNotMatch(render(), /browser-connect|netease-browser-bridge.zip/);
    assert.match(render(), /扫码连接/);
  }
  browser = { userAgent: 'Mozilla/5.0 (Linux x86_64) Chrome/131.0.0.0', userAgentData: { mobile: false, platform: 'Android' } };
  assert.doesNotMatch(render(), /browser-connect/);
  const native = Object.getOwnPropertyDescriptor(globalThis, 'TongpinNative');
  try {
    Object.defineProperty(globalThis, 'TongpinNative', { value: { postMessage() {} }, configurable: true });
    assert.match(render(), /class="pa-browser-connect"/);
  } finally {
    if (native) Object.defineProperty(globalThis, 'TongpinNative', native);
    else delete globalThis.TongpinNative;
    await f.manager.destroy();
  }
});

test('phone web NetEase keeps the original QR tab and offers only trusted verification continuation', async t => {
  let userAgent = 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148';
  t.mock.getter(globalThis, 'navigator', () => ({ userAgent }));
  const f = browserFixture();
  await f.manager.open();
  await f.manager.start('netease');
  const state = f.manager.getState();
  const card = platform => PlatformAuth.prototype.card(platform, state);
  assert.match(card('netease'), /网易云音乐 App 扫描此码并确认，再回到当前同频标签页/);
  assert.match(card('netease'), /data-pa-action="poll-qr"/);
  assert.doesNotMatch(card('netease'), /href=|打开官方扫码页面/);
  state.flows.qq = { ...state.flows.netease, qrUrl: 'https://ssl.ptlogin2.qq.com/qr?key=example' };
  assert.match(card('qq'), /在本机打开官方页面/);
  assert.doesNotMatch(card('qq'), /poll-qr/);

  userAgent = 'Mozilla/5.0 (Macintosh) Chrome/131.0.0.0';
  assert.match(card('netease'), /打开官方扫码页面<\/a>会显示同一次扫码请求/);
  assert.doesNotMatch(card('netease'), /poll-qr/);

  userAgent = 'Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 Mobile/15E148';
  state.flows.netease.state = 'verification_required';
  state.flows.netease.verificationUrl = 'https://evil.example/verify';
  assert.match(card('netease'), /网易云限制了本次扫码授权.*没有可用的官方验证入口.*取消连接/s);
  assert.doesNotMatch(card('netease'), /poll-qr|data-pa-action="continue"|href=|已连接/);
  state.flows.netease.verificationUrl = 'https://st.music.163.com/security/verify';
  assert.match(card('netease'), /href="https:\/\/st\.music\.163\.com\/security\/verify"/);
  assert.match(card('netease'), /回到当前同频标签页查询登录状态/);
  assert.match(card('netease'), /data-pa-action="continue"/);
  assert.doesNotMatch(card('netease'), /poll-qr|已连接/);
  await f.manager.destroy();
});

test('phone QR status check stays single-flight and cannot poll restricted verification', async () => {
  const timers = fakeTimers();
  const first = deferredBridge();
  const began = deferredBridge();
  let polls = 0;
  const manager = new PlatformAuthSession({ ...timers, clock: () => 1000, request: async (path, options) => {
    if (path === '/api/music-accounts') return accounts();
    if (path.endsWith('/qq/login')) return { ...flow('qq1'), qrUrl: 'https://ssl.ptlogin2.qq.com/qr?key=example' };
    if (path.endsWith('/login')) return flow();
    if (path.endsWith('/poll')) {
      assert.equal(path, '/api/music-accounts/netease/poll');
      assert.deepEqual(options.body, { flowId: 'flow1' });
      if (++polls === 1) { began.resolve(); return first.promise; }
      return { state: polls === 2 ? 'scanned' : 'verification_required' };
    }
    return { ok: true };
  } });
  await manager.open();
  await manager.start('netease');
  await manager.start('qq');
  manager.setPollingPaused(true);
  manager.setPollingPaused(false, 'netease');
  assert.ok(manager.runtime.netease.timer);
  assert.equal(manager.runtime.qq.timer, null);
  assert.equal(timers.delays.at(-1), 0);

  const inFlight = manager.poll('netease');
  await began.promise;
  const feedback = { textContent: '' };
  const button = { disabled: false, isConnected: true, parentElement: { querySelector: () => feedback } };
  const ui = { manager, dialog: { open: true } };
  await PlatformAuth.prototype.queryNetEaseQR.call(ui, button);
  assert.equal(polls, 1);
  assert.match(feedback.textContent, /查询已在进行/);
  assert.equal(button.disabled, false);
  first.resolve({ state: 'scanned' });
  await inFlight;

  const manual = PlatformAuth.prototype.queryNetEaseQR.call(ui, button);
  assert.equal(button.disabled, true);
  assert.match(feedback.textContent, /正在查询扫码状态/);
  await manual;
  assert.equal(polls, 2);
  assert.match(feedback.textContent, /已扫码，正在等待网易云确认/);
  assert.equal(button.disabled, false);

  await manager.poll('netease');
  assert.equal(manager.getState().flows.netease.state, 'verification_required');
  assert.equal(await manager.poll('netease', { qrOnly: true }), false);
  assert.equal(polls, 3);
  assert.equal(manager.runtime.netease.timer, null);
  assert.equal(manager.getState().accounts.netease.connected, false);
  await manager.destroy();
});

test('browser bridge cancels the old QR then sends only the closure capability and trusts only server completion', async () => {
  let sent;
  const extension = deferredBridge();
  const began = deferredBridge();
  const f = browserFixture({ browserConnect: (id, message, options) => { sent = { id, message, options }; began.resolve(); return extension.promise; } });
  const snapshots = [];
  f.manager.subscribe(state => snapshots.push(JSON.stringify(state)));
  await f.manager.open();
  await f.manager.start('netease');
  const pending = f.manager.connectBrowser();
  await began.promise;
  assert.ok(f.calls.findIndex(call => call.path.endsWith('/cancel') && call.options.body.flowId === 'flow1') < f.calls.findIndex(call => call.path.endsWith('/browser-bridge/start')));
  assert.equal(sent.id, extensionId);
  assert.deepEqual(sent.message, { type: 'TONGPIN_NETEASE_CONNECT', version: 1, flowId: 'browser-flow-1', nonce: bridgeCapability().nonce, expiresAt: 50000, keyId: 'public-key-1' });
  assert.ok(sent.options.signal instanceof AbortSignal);
  assert.equal(f.manager.getState().flows.netease.state, 'browser_waiting');
  assert.equal(f.manager.getState().accounts.netease.connected, false);
  assert.match(PlatformAuth.prototype.card('netease', f.manager.getState()), /请在连接器中确认/);
  assert.deepEqual(f.connected, []);
  extension.resolve({ state: 'authorized', connected: true, envelope: { sealed: 'opaque-ciphertext' }, cookie: 'must-not-forward' });
  await pending;
  const completed = f.calls.find(call => call.path.endsWith('/browser-bridge/complete'));
  assert.deepEqual(completed.options.body, { flowId: 'browser-flow-1', envelope: { sealed: 'opaque-ciphertext' } });
  assert.deepEqual(f.connected, ['netease']);
  assert.deepEqual(f.manager.getState().accounts.netease, { connected: true, nickname: 'Official Friend' });
  assert.equal(f.timers.timers.size, 0);
  assert.doesNotMatch(snapshots.join('\n'), /private_nonce|opaque-ciphertext|must-not-forward|must-not-be-copied/);
  await f.manager.destroy();
});

test('browser bridge accepts a slightly slower device clock without extending the server ticket', async () => {
  const localNow = 1000;
  const serverExpiry = localNow + 120_526;
  let sentExpiry;
  const f = browserFixture({
    start: () => ({ ...bridgeCapability(), expiresAt: serverExpiry }),
    browserConnect: async (_id, message) => {
      sentExpiry = message.expiresAt;
      return { envelope: { sealed: 'opaque-ciphertext' } };
    },
  });
  await f.manager.open();
  await f.manager.connectBrowser();
  assert.equal(sentExpiry, localNow + 120_000);
  assert.deepEqual(f.connected, ['netease']);
  await f.manager.destroy();
});

test('extension self-reported authorization, missing plugin, and server rejection never connect or leak errors', async () => {
  for (const settings of [
    { browserConnect: async () => ({ state: 'authorized', connected: true }) },
    { browserConnect: async () => { throw Object.assign(new Error('private_nonce_1234567890 opaque-ciphertext'), { code: 'BROWSER_BRIDGE_MISSING' }); } },
    { complete: () => ({ state: 'waiting', connected: true }) },
    { complete: () => { throw Object.assign(new Error('private_nonce_1234567890 opaque-ciphertext'), { status: 422 }); } },
    { complete: () => { throw Object.assign(new Error('private_nonce_1234567890 opaque-ciphertext'), { status: 401 }); } },
  ]) {
    const f = browserFixture(settings);
    const errors = [];
    f.manager.onError = error => errors.push(error.message);
    await f.manager.open();
    await f.manager.connectBrowser();
    assert.deepEqual(f.connected, []);
    assert.equal(f.manager.getState().accounts.netease.connected, false);
    assert.equal(f.manager.getState().flows.netease.state, 'error');
    assert.doesNotMatch(JSON.stringify(f.manager.getState()), /private_nonce|opaque-ciphertext/);
    assert.doesNotMatch(errors.join('\n'), /private_nonce|opaque-ciphertext/);
    assert.ok(f.calls.some(call => call.path.endsWith('/cancel') && call.options.body.flowId === 'browser-flow-1'));
    assert.equal(f.timers.timers.size, 0);
    if (settings.browserConnect) assert.equal(f.calls.some(call => call.path.endsWith('/browser-bridge/complete')), false);
    if (f.manager.getState().flows.netease.error.includes('连接器')) assert.match(f.manager.getState().flows.netease.error, /安装|重新连接/);
    await f.manager.destroy();
  }
});

test('browser bridge rejects changed extension/key scope and expired or malformed one-time capabilities', async () => {
  for (const override of [{ extensionId: 'b'.repeat(32) }, { keyId: 'another-key' }, { nonce: '' }, { expiresAt: 999 }]) {
    let runtimeCalls = 0;
    const f = browserFixture({ start: () => ({ ...bridgeCapability(), ...override }), browserConnect: async () => { runtimeCalls++; return { envelope: {} }; } });
    await f.manager.open();
    await f.manager.connectBrowser('qq');
    assert.equal(f.calls.length, 1, 'QQ cannot invoke the NetEase connector');
    await f.manager.connectBrowser();
    assert.equal(runtimeCalls, 0);
    assert.equal(f.calls.some(call => call.path.endsWith('/browser-bridge/complete')), false);
    assert.deepEqual(f.connected, []);
    await f.manager.destroy();
  }
});

test('cancel close reopen refresh destroy and expiry invalidate a pending connector and every late callback', async () => {
  for (const action of ['cancel', 'close', 'reopen', 'refresh', 'destroy', 'expiry']) {
    const extension = deferredBridge();
    const began = deferredBridge();
    let signal;
    const f = browserFixture({ browserConnect: (_id, _message, options) => { signal = options.signal; began.resolve(); return extension.promise; } });
    await f.manager.open();
    const pending = f.manager.connectBrowser();
    await began.promise;
    if (action === 'cancel') await f.manager.cancel('netease');
    if (action === 'close') await f.manager.close();
    if (action === 'reopen') { await f.manager.close(); await f.manager.open(); }
    if (action === 'refresh') await f.manager.open();
    if (action === 'destroy') await f.manager.destroy();
    if (action === 'expiry') { f.advance(50001); for (const timer of [...f.timers.timers.values()]) timer(); }
    await pending;
    assert.equal(signal.aborted, true);
    extension.resolve({ envelope: { sealed: 'late-ciphertext' } });
    await Promise.resolve();
    assert.equal(f.calls.some(call => call.path.endsWith('/browser-bridge/complete')), false, action);
    assert.deepEqual(f.connected, [], action);
    assert.equal(f.manager.getState().accounts.netease.connected, false);
    assert.equal(f.timers.timers.size, 0);
    assert.doesNotMatch(JSON.stringify(f.manager.getState()), /private_nonce|late-ciphertext/);
    await f.manager.destroy();
  }
});

test('late bridge start or completion cannot authorize a new opening or account scope', async () => {
  for (const phase of ['start', 'complete']) {
    const delayed = deferredBridge();
    const began = deferredBridge();
    const f = browserFixture({ [phase]: () => { began.resolve(); return delayed.promise; } });
    await f.manager.open();
    const pending = f.manager.connectBrowser();
    await began.promise;
    await f.manager.close();
    await f.manager.open();
    delayed.resolve(phase === 'start' ? bridgeCapability() : { state: 'authorized', nickname: 'Old owner' });
    await pending;
    assert.deepEqual(f.connected, []);
    assert.equal(f.manager.getState().accounts.netease.connected, false);
    assert.equal(f.manager.getState().flows.netease.state, 'idle');
    assert.ok(f.calls.some(call => call.path.endsWith('/cancel') && call.options.body.flowId === 'browser-flow-1'));
    await f.manager.destroy();
  }
});

test('runtime bridge uses callback delivery without reading cookies or storage and handles missing installs', async () => {
  const oldDocument = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const oldStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { get cookie() { throw new Error('must not read Cookie'); } } });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('must not read storage'); } });
  try {
    let callback;
    let received;
    const runtime = { sendMessage(id, message, done) { received = { id, message }; callback = done; } };
    const message = { type: 'TONGPIN_NETEASE_CONNECT', version: 1, ...bridgeCapability() };
    const pending = requestNetEaseBrowserBridge(extensionId, message, { runtime });
    assert.deepEqual(received, { id: extensionId, message });
    callback({ envelope: { sealed: 'ciphertext' } });
    assert.deepEqual(await pending, { envelope: { sealed: 'ciphertext' } });
    await assert.rejects(requestNetEaseBrowserBridge(extensionId, message, { runtime: {} }), { code: 'BROWSER_BRIDGE_MISSING' });
    const missing = requestNetEaseBrowserBridge(extensionId, message, { runtime: { lastError: { message: 'not-installed' }, sendMessage(_id, _message, done) { done(); } } });
    await assert.rejects(missing, { code: 'BROWSER_BRIDGE_MISSING' });
    const controller = new AbortController();
    const canceled = requestNetEaseBrowserBridge(extensionId, message, { runtime, signal: controller.signal });
    controller.abort();
    await assert.rejects(canceled, { name: 'AbortError' });
    callback({ envelope: { sealed: 'late' } });
  } finally {
    if (oldDocument) Object.defineProperty(globalThis, 'document', oldDocument); else delete globalThis.document;
    if (oldStorage) Object.defineProperty(globalThis, 'localStorage', oldStorage); else delete globalThis.localStorage;
  }
});

test('connector failures use fixed actionable messages without exposing external payloads', async () => {
 for (const [code,text] of [['PERMISSION_CLEANUP_FAILED','移除网易云站点权限'],['PERMISSION_DENIED','没有允许'],['COOKIE_MISSING','官网完成登录'],['__proto__','连接未完成']]) {
  const f=browserFixture({browserConnect:async()=>({error:{code,message:'MUSIC_U=private-value; nonce=do-not-show'}})});
  await f.manager.open();await f.manager.connectBrowser();const s=f.manager.getState();assert.equal(s.accounts.netease.connected,false);assert.match(s.flows.netease.error,new RegExp(text));assert.doesNotMatch(JSON.stringify(s),/private-value|do-not-show/);assert.equal(f.calls.some(c=>c.path.endsWith('/browser-bridge/complete')),false);await f.manager.destroy();
 }
});

test('a manual NetEase status check explains the wait and cannot confirm a cancelled flow', async t => {
  for (const outcome of ['pending', 'cancelled', 'retry', 'no-link']) {
    await t.test(outcome, async () => {
      const timers = fakeTimers();
      let polls = 0;
      const deferred = Promise.withResolvers();
      const restricted = { state: 'verification_required', verificationUrl: 'https://st.music.163.com/security/verify' };
      const manager = new PlatformAuthSession({ ...timers, clock: () => 1000, request: async path => {
        if (path === '/api/music-accounts') return { ...accounts(), requiresBrowserContext: { netease: false } };
        if (path.endsWith('/login')) return flow();
        if (path.endsWith('/poll')) {
          if (++polls === 1) return restricted;
          return deferred.promise;
        }
        return { ok: true };
      } });
      const card = () => PlatformAuth.prototype.card('netease', manager.getState());
      await manager.open();
      await manager.start('netease');
      await manager.poll('netease');
      const checking = manager.poll('netease');
      await new Promise(resolve => setImmediate(resolve));
      assert.match(card(), /aria-disabled="true".*正在查询/);
      assert.equal(await manager.poll('netease'), false);
      assert.equal(polls, 2);
      if (outcome === 'cancelled') {
        await manager.cancel('netease');
        deferred.resolve({ state: 'authorized' });
      } else if (outcome === 'retry') {
        deferred.reject(Object.assign(new Error('暂时无法查询'), { status: 503 }));
      } else if (outcome === 'no-link') {
        deferred.resolve({ state: 'verification_required' });
      } else deferred.resolve(restricted);
      await checking;
      assert.doesNotMatch(card(), /正在查询|aria-disabled="true"/);
      assert.equal(manager.getState().accounts.netease.connected, false);
      if (outcome === 'pending') assert.match(card(), /尚未确认.*查询登录状态/s);
      if (outcome === 'cancelled') assert.doesNotMatch(card(), /尚未确认|查询登录状态/);
      if (outcome === 'no-link') assert.doesNotMatch(card(), /官方组件|尚未确认|查询登录状态|href=/);
      if (outcome === 'retry') {
        assert.match(card(), /暂时无法查询/);
        await manager.poll('netease');
        assert.match(card(), /手动继续查询/);
        assert.doesNotMatch(card(), /正在查询|aria-disabled="true"/);
      }
      assert.equal(manager.runtime.netease.timer, null);
      await manager.destroy();
    });
  }
});

test('web verification is offered on a capable browser and only submits a human result for the selected scan', async () => {
  const sent = [];
  let tokens = 0;
  const manager = new PlatformAuthSession({
    ...fakeTimers(), clock: () => 1000,
    deviceToken: async () => `browser-device-test-${++tokens}`,
    challenge: async () => 'human-test-response',
    request: async (path, options) => {
      if (path === '/api/music-accounts') return { ...accounts(), neteaseWebQR: true, requiresBrowserContext: { netease: false } };
      sent.push(options.body);
      if (path.endsWith('/login')) return flow('web');
      if (path.endsWith('/poll')) return options.body.secureCaptcha
        ? { state: 'authorized' }
        : { state: 'verification_required', captchaId: 'a'.repeat(32) };
      return {};
    },
  });
  await manager.open();
  const card = () => PlatformAuth.prototype.card('netease', manager.getState());
  assert.match(card(), /免插件扫码连接/);
  assert.match(card(), /data-pa-action="standard-scan"/);
  assert.doesNotMatch(PlatformAuth.prototype.card('qq', manager.getState()), /免插件|standard-scan/);
  await manager.start('netease');
  assert.doesNotMatch(card(), /standard-scan|browser-connect/);
  await manager.poll('netease');
  assert.match(card(), /开始安全验证/);
  assert.equal(manager.getState().accounts.netease.connected, false);
  await manager.beginChallenge('netease');
  assert.equal(manager.getState().accounts.netease.connected, true);
  assert.deepEqual(sent, [
    { webQR: true, ydDeviceToken: 'browser-device-test-1' },
    { flowId: 'web', ydDeviceToken: 'browser-device-test-2' },
    { flowId: 'web', ydDeviceToken: 'browser-device-test-3', secureCaptcha: 'human-test-response' },
  ]);
  assert.doesNotMatch(JSON.stringify(manager.getState()), /human-test-response|browser-device-test/);
  await manager.destroy();
});

test('an unavailable device SDK leaves the ordinary scan usable without another SDK call', async () => {
  const sent = [];
  let attempts = 0;
  const manager = new PlatformAuthSession({
    ...fakeTimers(), clock: () => 1000,
    deviceToken: async () => { attempts++; throw new Error('组件加载失败'); },
    request: async (path, options) => {
      if (path === '/api/music-accounts') return { ...accounts(), neteaseWebQR: true, requiresBrowserContext: { netease: false } };
      sent.push(options.body);
      return path.endsWith('/login') ? flow('standard') : { state: 'waiting' };
    },
  });
  await manager.open();
  await manager.start('netease');
  assert.equal(manager.getState().flows.netease.state, 'error');
  assert.match(PlatformAuth.prototype.card('netease', manager.getState()), /改用普通扫码/);
  await manager.start('netease', { standardScan: true });
  await manager.poll('netease');
  assert.deepEqual(sent, [{}, { flowId: 'standard' }]);
  assert.equal(attempts, 1);
  await manager.close();
  assert.equal(manager.getState().neteaseWebQR, false);
  await manager.destroy();
});

test('a late cancellation or duplicate click cannot replace the most recent scan choice', async () => {
  let finish;
  const sent = [];
  const manager = new PlatformAuthSession({
    ...fakeTimers(), clock: () => 1000,
    deviceToken: async () => 'device-test-fresh-token',
    request: async (path, options) => {
      if (path === '/api/music-accounts') return { ...accounts(), neteaseWebQR: true, requiresBrowserContext: { netease: false } };
      if (path.endsWith('/login')) { sent.push(options.body); return flow('flow-' + sent.length); }
      if (options.body.flowId === 'flow-1') return new Promise(resolve => { finish = resolve; });
      return {};
    },
  });
  await manager.open();
  await Promise.all([manager.start('netease'), manager.start('netease', { standardScan: true })]);
  assert.deepEqual(sent, [{}]);
  const earlier = manager.start('netease');
  await manager.start('netease', { standardScan: true });
  finish({});
  await earlier;
  assert.deepEqual(sent, [{}, {}]);
  assert.equal(manager.getState().flows.netease.flowId, 'flow-2');
  await manager.destroy();
});

test('retired QR images are evicted and late encoders cannot put a cancelled login back in the cache', async () => {
  let release;
  const view = {
    dialog: { open: true, querySelector: () => null },
    qrCache: new Map(), qrGeneration: 0,
    encode: () => new Promise(resolve => { release = resolve; }),
  };
  const inactive = { state: 'idle' };
  const fill = netease => PlatformAuth.prototype.fillQRCodes.call(view, {
    flows: { netease, qq: inactive, bilibili: inactive },
  });
  const pending = fill(flow());
  await fill(inactive);
  release('data:image/png;base64,AAAA');
  await pending;
  assert.equal(view.qrCache.size, 0);
  view.encode = async () => 'data:image/png;base64,AAAA';
  await fill(flow());
  assert.equal(view.qrCache.size, 1);
  await fill({ ...flow(), state: 'verification_required' });
  assert.equal(view.qrCache.size, 0);
});

test('membership status is an explicit query and only booleans from connected playback accounts are displayed', async () => {
  const calls = [];
  const manager = new PlatformAuthSession({ request: async path => {
    calls.push(path);
    return { accounts: { netease: { connected: true, member: true }, qq: { connected: true, member: false },
      bilibili: { connected: true, member: 'true' }, kugou: { connected: false, member: true } } };
  } });
  await manager.open();
  await manager.open({ membership: true });
  assert.deepEqual(calls, ['/api/music-accounts', '/api/music-accounts?membership=1']);
  const state = manager.getState();
  assert.equal(state.accounts.netease.member, true);
  assert.equal(state.accounts.qq.member, false);
  assert.equal(state.accounts.bilibili.member, undefined);
  assert.equal(state.accounts.kugou.member, undefined);
  manager.destroy();
});
