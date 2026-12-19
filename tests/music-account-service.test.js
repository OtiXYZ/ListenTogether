import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, stat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { AccountVault } from '../server/account-vault.js';
import { MusicAccountService } from '../server/music-account-service.js';

const owner = (letter = 'a') => ({ sidHash: letter.repeat(64), expiresAt: 1_800_100_000_000 });
async function fixture(t, provider = {}) {
  let time = 1_800_000_000_000;
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-accounts-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const now = () => time;
  const vault = new AccountVault({ directory, now });
  const service = new MusicAccountService({ vault, now, providers: { netease: {
    create: async () => ({ public: { qrUrl: 'https://music.163.com/login?codekey=public-qr-key', expiresAt: now() + 180_000 }, private: { cookie: 'upstream-private-secret', key: 'private-poll-key' } }),
    poll: async () => ({ state: 'authorized', cookie: 'MUSIC_U=account-private-secret', profile: { nickname: '测试昵称' } }),
    ...provider,
  } } });
  return { directory, now, vault, service, advance(ms = 2100) { time += ms; } };
}

test('account vault encrypts credentials, persists across restart, isolates snapshots and enforces owner expiry', async t => {
  const f = await fixture(t);
  f.vault.set(owner(), 'netease', 'MUSIC_U=account-private-secret', { nickname: '昵称' });
  const bytes = await readFile(join(f.directory, 'accounts.enc'), 'utf8');
  assert.doesNotMatch(bytes, /account-private-secret|MUSIC_U|昵称/);
  assert.equal((await stat(join(f.directory, 'accounts.key'))).mode & 0o777, 0o600);
  assert.equal((await stat(join(f.directory, 'accounts.enc'))).mode & 0o777, 0o600);
  const restarted = new AccountVault({ directory: f.directory, now: f.now });
  assert.equal(restarted.get(owner(), 'netease').cookie, 'MUSIC_U=account-private-secret');
  const copy = restarted.get(owner(), 'netease'); copy.cookie = 'changed';
  assert.equal(restarted.get(owner(), 'netease').cookie, 'MUSIC_U=account-private-secret');
  assert.equal(restarted.get(owner('b'), 'netease'), null);
  f.advance(100_000_001);
  assert.equal(restarted.get(owner(), 'netease'), null);
  restarted.prune();
  assert.equal(Object.keys(restarted.entries).length, 0);
});

test('vault rejects authenticated-ciphertext tampering without exposing credentials', async t => {
  const f = await fixture(t);
  f.vault.set(owner(), 'qq', 'uin=123; qqmusic_key=private-account');
  const path = join(f.directory, 'accounts.enc');
  const stored = JSON.parse(await readFile(path, 'utf8'));
  const data = Buffer.from(stored.data, 'base64'); data[0] ^= 1; stored.data = data.toString('base64');
  await writeFile(path, JSON.stringify(stored));
  assert.throws(() => new AccountVault({ directory: f.directory, now: f.now }), error => error.code === 'ACCOUNT_VAULT_UNREADABLE' && !error.message.includes('private-account'));
});

test('QR responses expose only QR data; successful polls save once and never return account cookies', async t => {
  let polls = 0;
  const f = await fixture(t, { poll: async () => {
    polls++;
    return polls === 1 ? { state: 'scanned', private: { key: 'new-private-key' } } : { state: 'authorized', cookie: 'MUSIC_U=account-private-secret', profile: { nickname: '测试昵称' } };
  } });
  const flow = await f.service.start(owner(), 'netease');
  assert.doesNotMatch(JSON.stringify(flow), /upstream-private-secret|private-poll-key|cookie|private/);
  assert.deepEqual(await f.service.poll(owner(), 'netease', flow.flowId), { state: 'scanned' });
  assert.deepEqual(await f.service.poll(owner(), 'netease', flow.flowId), { state: 'scanned' });
  assert.equal(polls, 1, 'repeated fast polls do not hit the platform');
  f.advance();
  assert.deepEqual(await f.service.poll(owner(), 'netease', flow.flowId), { state: 'authorized', nickname: '测试昵称' });
  assert.deepEqual(await f.service.poll(owner(), 'netease', flow.flowId), { state: 'authorized', nickname: '测试昵称' });
  assert.equal(polls, 2);
  const status = f.service.status(owner());
  assert.equal(status.accounts.netease.connected, true);
  assert.equal(status.support.qq, false);
  assert.doesNotMatch(JSON.stringify(status), /account-private-secret|MUSIC_U|cookie/);
  assert.equal(f.service.cookie(owner(), 'netease'), 'MUSIC_U=account-private-secret');
});

test('another session cannot poll, cancel or inherit a flow even with the same display username', async t => {
  const f = await fixture(t, { poll: async () => ({ state: 'waiting' }) });
  const alice = { ...owner(), username: '同名' }, bob = { ...owner('b'), username: '同名' };
  const flow = await f.service.start(alice, 'netease');
  await assert.rejects(f.service.poll(bob, 'netease', flow.flowId), error => error.status === 404);
  f.service.cancel(bob, 'netease', flow.flowId);
  assert.deepEqual(await f.service.poll(alice, 'netease', flow.flowId), { state: 'waiting' });
  assert.equal(f.service.status(bob).accounts.netease.connected, false);
});

test('concurrent polls share one request and cancel blocks late authorized results', async t => {
  let finish, polls = 0;
  const f = await fixture(t, { poll: () => { polls++; return new Promise(resolve => { finish = resolve; }); } });
  const flow = await f.service.start(owner(), 'netease');
  const first = f.service.poll(owner(), 'netease', flow.flowId);
  const second = f.service.poll(owner(), 'netease', flow.flowId);
  await Promise.resolve();
  assert.equal(polls, 1);
  f.service.cancel(owner(), 'netease', flow.flowId);
  finish({ state: 'authorized', cookie: 'MUSIC_U=late-secret' });
  assert.deepEqual(await first, { state: 'expired' });
  assert.deepEqual(await second, { state: 'expired' });
  assert.equal(f.service.cookie(owner(), 'netease'), undefined);
});

test('logout revokes already-authenticated owners and stops a late creation from reviving credentials', async t => {
  let finish;
  const f = await fixture(t, { create: () => new Promise(resolve => { finish = resolve; }) });
  const pending = f.service.start(owner(), 'netease');
  f.service.clearSession(owner());
  finish({ public: { qrUrl: 'https://music.163.com/login?codekey=public-key', expiresAt: f.now() + 120_000 }, private: { key: 'private' } });
  await assert.rejects(pending, error => error.code === 'MUSIC_LOGIN_CANCELLED');
  await assert.rejects(f.service.start(owner(), 'netease'), error => error.status === 401);
  assert.throws(() => f.service.cookie(owner(), 'netease'), error => error.status === 401);
});

test('disconnect removes persisted credentials and invalidates an in-flight reconnect', async t => {
  let finish;
  const f = await fixture(t, { poll: () => new Promise(resolve => { finish = resolve; }) });
  f.vault.set(owner(), 'netease', 'MUSIC_U=old-private-secret');
  const flow = await f.service.start(owner(), 'netease');
  const pending = f.service.poll(owner(), 'netease', flow.flowId);
  await Promise.resolve();
  f.service.disconnect(owner(), 'netease');
  finish({ state: 'authorized', cookie: 'MUSIC_U=late-private-secret' });
  assert.deepEqual(await pending, { state: 'expired' });
  const restarted = new AccountVault({ directory: f.directory, now: f.now });
  assert.equal(restarted.get(owner(), 'netease'), null);
});

test('expired QR, unsafe QR URL and unexpected upstream failures never become a connected account', async t => {
  const f = await fixture(t, { poll: async () => { throw new Error('super-secret-upstream'); } });
  const flow = await f.service.start(owner(), 'netease');
  await assert.rejects(f.service.poll(owner(), 'netease', flow.flowId), error => error.code === 'MUSIC_LOGIN_UNAVAILABLE' && !error.message.includes('super-secret'));
  f.advance(180_001);
  assert.deepEqual(await f.service.poll(owner(), 'netease', flow.flowId), { state: 'expired' });
  const unsafe = await fixture(t, { create: async () => ({ public: { qrUrl: 'https://evil.test/capture' }, private: { cookie: 'private' } }) });
  await assert.rejects(unsafe.service.start(owner(), 'netease'), error => error.code === 'MUSIC_LOGIN_UNAVAILABLE');
  assert.equal(unsafe.service.status(owner()).accounts.netease.connected, false);
});

test('synchronous provider failures clear the in-flight operation for a later retry', async t => {
  let polls = 0;
  const f = await fixture(t, { poll: () => { polls++; throw new Error('private-sync-failure'); } });
  const flow = await f.service.start(owner(), 'netease');
  await assert.rejects(f.service.poll(owner(), 'netease', flow.flowId));
  f.advance();
  await assert.rejects(f.service.poll(owner(), 'netease', flow.flowId));
  assert.equal(polls, 2);
});

test('NetEase verification retains its flow and private jar without authorizing; manual continuation can authorize', async t => {
  let polls = 0;
  const f = await fixture(t, { poll: async state => {
    polls++;
    if (polls === 1) return { state: 'verification_required', verificationUrl: 'https://st.music.163.com/security?opaque=challenge', message: 'upstream-private-secret', cookie: 'MUSIC_U=not-authorized', private: { key: 'same-private-key', jar: 'challenge-private-cookie' } };
    assert.deepEqual(state, { key: 'same-private-key', jar: 'challenge-private-cookie' });
    return { state: 'authorized', cookie: 'MUSIC_U=verified-account' };
  } });
  const flow = await f.service.start(owner(), 'netease');
  const result = await f.service.poll(owner(), 'netease', flow.flowId);
  assert.equal(result.state, 'verification_required');
  assert.equal(result.verificationUrl, 'https://st.music.163.com/security?opaque=challenge');
  assert.doesNotMatch(JSON.stringify(result), /upstream-private-secret|MUSIC_U|private-key|private-cookie/);
  assert.equal(f.service.cookie(owner(), 'netease'), undefined);
  assert.equal(f.service.flows.get(flow.flowId).expiresAt, flow.expiresAt);
  result.verificationUrl = 'https://evil.test/changed';
  assert.equal((await f.service.poll(owner(), 'netease', flow.flowId)).verificationUrl, 'https://st.music.163.com/security?opaque=challenge');
  assert.equal(polls, 1);
  await assert.rejects(f.service.poll(owner('b'), 'netease', flow.flowId), error => error.status === 404);
  f.advance();
  assert.deepEqual(await f.service.poll(owner(), 'netease', flow.flowId), { state: 'authorized' });
  assert.equal(f.service.cookie(owner(), 'netease'), 'MUSIC_U=verified-account');
});

test('verification accepts only official HTTPS navigation and expires or cancels with the original flow', async t => {
  for (const verificationUrl of ['https://evil.test/security', 'https://music.163.com.evil.test/', 'http://music.163.com/security', 'https://user@music.163.com/security', 'https://music.163.com:8443/security', 'javascript:alert(1)', undefined]) {
    const f = await fixture(t, { poll: async () => ({ state: 'verification_required', verificationUrl }) });
    const flow = await f.service.start(owner(), 'netease');
    const result = await f.service.poll(owner(), 'netease', flow.flowId);
    assert.equal(result.state, 'verification_required');
    assert.equal(result.verificationUrl, undefined);
    assert.match(result.message, /没有可用/);
    assert.equal(f.service.status(owner()).accounts.netease.connected, false);
    f.advance(180_001);
    assert.deepEqual(await f.service.poll(owner(), 'netease', flow.flowId), { state: 'expired' });
    assert.equal(f.service.flows.has(flow.flowId), false);
  }
  const f = await fixture(t, { poll: async () => ({ state: 'verification_required', verificationUrl: 'https://c.dun.163.com/security' }) });
  const flow = await f.service.start(owner(), 'netease');
  await f.service.poll(owner(), 'netease', flow.flowId);
  f.service.cancel(owner(), 'netease', flow.flowId);
  await assert.rejects(f.service.poll(owner(), 'netease', flow.flowId), error => error.status === 404);
  assert.equal(f.service.cookie(owner(), 'netease'), undefined);
});

test('real browser context and human verification stay on the same owned flow, never in public responses', async t => {
  const calls = [];
  const captchaId = 'a'.repeat(32);
  const f = await fixture(t, { requiresBrowserContext: true,
    create: async options => { calls.push(options.loginContext); return { public: { qrUrl: 'https://music.163.com/st/platform/scanlogin?codekey=public-qr-key', expiresAt: f.now() + 180_000 }, private: { key: 'server-private-key' } }; },
    poll: async (state, options) => { calls.push({ ...options.loginContext, key: state.key }); return options.loginContext.secureCaptcha ? { state: 'authorized', cookie: 'MUSIC_U=verified' } : { state: 'verification_required', captchaId }; },
  });
  await assert.rejects(f.service.start(owner(), 'netease'), error => error.code === 'NETEASE_DEVICE_CONTEXT_REQUIRED');
  const context = { ydDeviceToken: 'official-device-token', userAgent: 'Actual Browser/1.0', cookie: 'must-not-forward', deviceId: 'must-not-forward' };
  const flow = await f.service.start(owner(), 'netease', { loginContext: context });
  assert.deepEqual(calls[0], { ydDeviceToken: 'official-device-token', userAgent: 'Actual Browser/1.0' });
  await assert.rejects(f.service.poll(owner(), 'netease', flow.flowId, { loginContext: { ...context, secureCaptcha: 'too-early' } }), error => error.code === 'NETEASE_CAPTCHA_NOT_REQUESTED');
  const result = await f.service.poll(owner(), 'netease', flow.flowId, { loginContext: context });
  assert.equal(result.captchaId, captchaId);
  assert.equal(result.verificationUrl, undefined);
  assert.equal(f.service.status(owner()).accounts.netease.connected, false);
  await assert.rejects(f.service.poll(owner('b'), 'netease', flow.flowId, { loginContext: { ...context, secureCaptcha: 'stolen-proof' } }), error => error.status === 404);
  const authorized = await f.service.poll(owner(), 'netease', flow.flowId, { loginContext: { ...context, ydDeviceToken: 'fresh-device-token', secureCaptcha: 'human-proof' } });
  assert.equal(authorized.state, 'authorized', 'a human proof is not discarded by the ordinary poll cache');
  assert.equal(calls[2].key, 'server-private-key');
  assert.equal(calls[2].secureCaptcha, 'human-proof');
  for (const response of [flow, result, authorized]) assert.doesNotMatch(JSON.stringify(response), /human-proof|official-device-token|fresh-device-token|must-not-forward|server-private-key|MUSIC_U/);
  assert.equal(f.service.flows.get(flow.flowId).private, null);
});

test('browser context has bounded opaque fields and cannot smuggle credentials or extend an expired QR', async t => {
  const f = await fixture(t, { requiresBrowserContext: true });
  for (const ydDeviceToken of [null, '', 'short', 'a'.repeat(8193), 'device-token\nheader', {}]) {
    await assert.rejects(f.service.start(owner(), 'netease', { loginContext: { ydDeviceToken } }), error => error.code === 'NETEASE_DEVICE_CONTEXT_REQUIRED');
  }
  const flow = await f.service.start(owner(), 'netease', { loginContext: { ydDeviceToken: 'valid-device-token' } });
  f.advance(180_001);
  assert.deepEqual(await f.service.poll(owner(), 'netease', flow.flowId, { loginContext: { ydDeviceToken: 'fresh-device-token', secureCaptcha: 'late-human-proof' } }), { state: 'expired' });
  assert.equal(f.service.cookie(owner(), 'netease'), undefined);
});

test('a pending human challenge pauses ordinary polls and deduplicates or rate-limits proof submissions', async t => {
  let polls = 0;
  const f = await fixture(t, { poll: async () => { polls++; return { state: 'verification_required', captchaId: 'c'.repeat(32) }; } });
  const flow = await f.service.start(owner(), 'netease');
  await f.service.poll(owner(), 'netease', flow.flowId);
  f.advance();
  await f.service.poll(owner(), 'netease', flow.flowId);
  assert.equal(polls, 1, 'ordinary polling remains paused while the human challenge is pending');
  const loginContext = { ydDeviceToken: 'real-browser-token', secureCaptcha: 'human-proof-one' };
  await f.service.poll(owner(), 'netease', flow.flowId, { loginContext });
  await f.service.poll(owner(), 'netease', flow.flowId, { loginContext });
  assert.equal(polls, 2, 'the same one-time proof is never replayed upstream');
  await assert.rejects(f.service.poll(owner(), 'netease', flow.flowId, { loginContext: { ...loginContext, secureCaptcha: 'human-proof-two' } }), error => error.status === 429);
  f.advance();
  await f.service.poll(owner(), 'netease', flow.flowId, { loginContext: { ...loginContext, secureCaptcha: 'human-proof-two' } });
  assert.equal(polls, 3);
  assert.equal(f.service.cookie(owner(), 'netease'), undefined);
});

test('a new proof arriving during another query is submitted after that query, rather than silently coalesced', async t => {
  let polls = 0, finish;
  const pending = { state: 'verification_required', captchaId: 'd'.repeat(32) };
  const f = await fixture(t, { poll: async () => {
    polls++;
    if (polls === 2) return new Promise(resolve => { finish = resolve; });
    return polls === 3 ? { state: 'authorized', cookie: 'MUSIC_U=confirmed' } : pending;
  } });
  const flow = await f.service.start(owner(), 'netease');
  await f.service.poll(owner(), 'netease', flow.flowId);
  const first = f.service.poll(owner(), 'netease', flow.flowId, { loginContext: { ydDeviceToken: 'real-device-token', secureCaptcha: 'human-proof-first' } });
  await Promise.resolve();
  const second = f.service.poll(owner(), 'netease', flow.flowId, { loginContext: { ydDeviceToken: 'real-device-token', secureCaptcha: 'human-proof-second' } });
  f.advance();
  finish(pending);
  assert.equal((await first).state, 'verification_required');
  assert.equal((await second).state, 'authorized');
  assert.equal(polls, 3);
});

test('login context requirement is advertised from the server-owned provider', async t => {
  for (const required of [false, true]) {
    const f = await fixture(t, { requiresBrowserContext: required });
    const status = f.service.status(owner());
    assert.equal(status.requiresBrowserContext.netease, required);
    assert.equal(status.requiresBrowserContext.qq, false);
    if (!required) {
      const qr = await f.service.start(owner(), 'netease');
      assert.equal(qr.state, 'waiting');
    } else {
      await assert.rejects(f.service.start(owner(), 'netease'), error => error.code === 'NETEASE_DEVICE_CONTEXT_REQUIRED');
    }
  }
});

test('a NetEase web QR pins its provider and context through a human check even when the default is PC', async t => {
  const loginContext = { ydDeviceToken: 'fixture-device-context', userAgent: 'FixtureBrowser' };
  let calls = 0;
  const webQR = {
    requiresBrowserContext: true,
    create: async options => {
      assert.deepEqual(options.loginContext, loginContext);
      return { public: { qrUrl: 'https://music.163.com/login?codekey=web-qr' }, private: { kind: 'web' } };
    },
    poll: async (state, options) => {
      assert.equal(state.kind, 'web');
      assert.equal(options.loginContext.ydDeviceToken, loginContext.ydDeviceToken);
      ++calls;
      return options.loginContext.secureCaptcha === 'fixture-human-result'
        ? { state: 'authorized', cookie: 'MUSIC_U=fixture-web' }
        : { state: 'verification_required', captchaId: 'a'.repeat(32) };
    },
  };
  const { service, advance } = await fixture(t, { requiresBrowserContext: false, webQR });
  assert.equal(service.status(owner()).neteaseWebQR, true);
  assert.equal(service.status(owner()).requiresBrowserContext.netease, false);
  await assert.rejects(service.start(owner(), 'netease', { webQR: true }), { code: 'NETEASE_DEVICE_CONTEXT_REQUIRED' });
  await assert.rejects(service.start(owner(), 'netease', { webQR: true, loginContext: { ...loginContext, secureCaptcha: 'too-early' } }),
    { code: 'NETEASE_CAPTCHA_NOT_REQUESTED' });
  const { flowId } = await service.start(owner(), 'netease', { webQR: true, loginContext });
  await assert.rejects(service.poll(owner(), 'netease', flowId), { code: 'NETEASE_DEVICE_CONTEXT_REQUIRED' });
  await assert.rejects(service.poll(owner('b'), 'netease', flowId, { loginContext }), { status: 404 });
  const verify = await service.poll(owner(), 'netease', flowId, { loginContext });
  assert.equal(verify.state, 'verification_required');
  assert.equal(verify.captchaId, 'a'.repeat(32));
  assert.equal(service.status(owner()).accounts.netease.connected, false);
  advance();
  assert.deepEqual(await service.poll(owner(), 'netease', flowId, { loginContext }), verify);
  const auth = await service.poll(owner(), 'netease', flowId, {
    loginContext: { ...loginContext, secureCaptcha: 'fixture-human-result' },
  });
  assert.deepEqual(auth, { state: 'authorized' });
  assert.equal(calls, 2);
  assert.equal(service.cookie(owner(), 'netease'), 'MUSIC_U=fixture-web');
  assert.doesNotMatch(JSON.stringify([verify, auth, service.status(owner())]), /fixture-|MUSIC_U|ydDeviceToken|secureCaptcha/);
  advance();
  const other = await service.start(owner(), 'netease');
  assert.match(other.qrUrl, /public-qr-key/);
  assert.equal((await service.poll(owner(), 'netease', other.flowId)).state, 'authorized');
  assert.equal(calls, 2);
});

test('an unsupported web QR never starts a different login or cancels an existing QR', async t => {
  const { service } = await fixture(t);
  const legacy = await service.start(owner(), 'netease');
  assert.notEqual(service.status(owner()).neteaseWebQR, true);
  for (const webQR of [true, 'true', 1]) {
    await assert.rejects(service.start(owner(), 'netease', { webQR }), { code: 'MUSIC_LOGIN_UNSUPPORTED' });
  }
  assert.equal((await service.poll(owner(), 'netease', legacy.flowId)).state, 'authorized');
});
