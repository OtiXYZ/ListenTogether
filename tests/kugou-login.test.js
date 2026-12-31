import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { AccountVault } from '../server/account-vault.js';
import { MusicAccountService } from '../server/music-account-service.js';
import {
  checkKugouMembership, createKugouLogin, isKugouLoginURL, kugouAvatar, KugouLoginError,
  kugouLoginAvailable, parseKugouCookie, pollKugouLogin, refreshKugouLogin, registerKugouDevice,
} from '../server/kugou-login.js';
import { PlatformAuth, PlatformAuthSession, officialLoginURL } from '../public/platform-auth.js';
import adapter from '../tools/kugou-cloud/account.cjs';

const key = 'test-key';
const qrUrl = 'https://h5.kugou.com/apps/loginQRCode/html/index.html?qrcode=' + key;
const device = { KUGOU_API_MID: 'device-123', KUGOU_API_DEV: 'AABBCCDDEE' };
const cookie = { ...device, userid: '12345', token: 'test-opaque-grant' };
const avatar = 'https://c1.kgimg.com/v2/kugouicon/120/20241201/test.jpg';
const profile = { nickname: '测试昵称', avatar, member: true };
const response = data => ({ status: 200, body: { status: 1, error_code: 0, data } });
const valid = {
  key: () => response({ qrcode: key }),
  qr: () => response({ url: qrUrl }),
  poll: () => response({ status: 4, ...cookie, nickname: '原昵称' }),
  detail: () => response({ userid: 12345, nickname: profile.nickname, pic: avatar, mobile: 'never-return', email: 'private' }),
  vip: () => response({ userid: 12345, main_vip: { is_vip: 1 }, busi_vip: [{ is_vip: 0 }] }),
  mid: () => 'device-123',
};
const call = async message => adapter.run(message, valid);
const owner = (letter = 'a') => ({ sidHash: letter.repeat(64), expiresAt: 1_800_100_000_000 });

test('Kugou login trusts only exact official links and static avatars without secret query parameters', async () => {
  assert.ok(isKugouLoginURL(qrUrl));
  assert.equal(officialLoginURL('kugou', qrUrl), qrUrl);
  for (const url of ['http' + qrUrl.slice(5), qrUrl.replace('h5.', 'user@h5.'), qrUrl + '&next=x',
    qrUrl + '#a', qrUrl.replace('kugou.com', 'kugou.com.example'), qrUrl.replace(key, ''), qrUrl.replace(key, '%20')]) {
    assert.equal(isKugouLoginURL(url), false);
    assert.equal(officialLoginURL('kugou', url), null);
  }
  assert.equal(kugouAvatar(avatar.replace('https:', 'http:').replace('120/', '{size}/')), avatar);
  for (const url of [avatar + '?token=private', avatar.replace('kgimg.com', 'kgimg.com.example'), 'javascript:alert(1)', avatar.replace('jpg', 'svg')]) {
    assert.equal(kugouAvatar(url), '');
  }
  await assert.rejects(adapter.run({ action: 'create' }, { ...valid, qr: () => response({ url: qrUrl + '&evil=1' }) }));
  await assert.rejects(createKugouLogin({ signal: AbortSignal.abort() }), { code: 'REQUEST_ABORTED' });
});

test('QR device stays private and unique, only an approved response can grant a session', async () => {
  const flow = await createKugouLogin({ call });
  assert.deepEqual(flow.public, { qrUrl });
  assert.notEqual(flow.private.cookie.KUGOU_API_DEV, (await createKugouLogin({ call })).private.cookie.KUGOU_API_DEV);
  const actions = [];
  for (const [status, state] of [[1, 'waiting'], ['2', 'scanned'], [0, 'expired']]) {
    const result = await pollKugouLogin(flow.private, { call: async message => {
      assert.deepEqual(message, { action: 'poll', key, cookie: flow.private.cookie });
      return adapter.run(message, { ...valid, poll: () => response({ status, ...cookie }) });
    } });
    assert.deepEqual(result, { state });
  }
  const result = await pollKugouLogin(flow.private, { call: async message => {
    actions.push(message.action);
    if (message.action === 'profile') assert.deepEqual(message.cookie, { ...cookie, ...flow.private.cookie });
    return call(message);
  } });
  assert.deepEqual(actions, ['poll', 'profile']);
  assert.deepEqual(result.profile, profile);
  assert.equal(result.state, 'authorized');
  assert.deepEqual(parseKugouCookie(result.cookie), { ...cookie, ...flow.private.cookie });
  assert.equal(JSON.stringify(result).includes('never-return'), false);
  await assert.rejects(pollKugouLogin(flow.private, { call: async () => ({ status: 4, token: 'abc', userid: 0 }) }), { code: 'KUGOU_LOGIN_UNAVAILABLE' });
  await assert.rejects(pollKugouLogin(flow.private, { call: async () => ({ status: 3 }) }), { code: 'KUGOU_LOGIN_UNAVAILABLE' });
  for (const corrupt of [{ userid: '9007199254740993' }, { userid: ['12345'] }, { token: '\r\nabc' },
    { KUGOU_API_MID: 'x\n' }, { KUGOU_API_DEV: null }, { token: '' }]) {
    assert.equal(parseKugouCookie(JSON.stringify({ ...cookie, ...corrupt })), null);
  }
  assert.deepEqual(parseKugouCookie(JSON.stringify({ ...cookie, vip_type: '6', admin: true })), cookie);
});

test('membership requires platform data for this account and never uses business add-ons or local flags', async () => {
  const encoded = JSON.stringify({ ...cookie, vip_type: 6 });
  const check = vip => checkKugouMembership(encoded, { call: message => adapter.run(message, { ...valid, vip: () => response(vip) }) });
  assert.equal(await check({ is_vip: 1 }), true);
  assert.equal(await check({ vip_type: 6 }), true);
  assert.equal(await check({ main_vip: { is_vip: 0, vip_type: 6 }, busi_vip: [{ is_vip: 1 }] }), false);
  assert.equal(await check({ vipinfo: { is_vip: '0' } }), false);
  for (const unknown of [{ busi_vip: [{ is_vip: 1 }] }, { is_vip: 'yes' }, { vip_type: 65530 }]) {
    await assert.rejects(check(unknown), { code: 'KUGOU_LOGIN_UNAVAILABLE' });
  }
  await assert.rejects(check({ userid: 54321, is_vip: 1 }), { code: 'KUGOU_LOGIN_EXPIRED' });
  for (const [field, code] of [['errcode', '20017'], ['error_code', 20018]]) {
    const detail = async () => { throw { status: 502, body: { [field]: code, private: 'hidden' } }; };
    await assert.rejects(refreshKugouLogin(encoded, { call: message => adapter.run(message, { ...valid, detail }) }),
      error => error.code === 'KUGOU_LOGIN_EXPIRED' && !error.message.includes('hidden'));
  }
  const expired = new KugouLoginError('KUGOU_LOGIN_EXPIRED');
  await assert.rejects(pollKugouLogin({ cookie: device, key }, { call: message => {
    if (message.action === 'profile') throw expired;
    return call(message);
  } }), { code: 'KUGOU_LOGIN_EXPIRED' });
  const accepted = await pollKugouLogin({ cookie: device, key }, { call: message => {
    if (message.action === 'profile') throw new KugouLoginError();
    return call(message);
  } });
  assert.deepEqual(accepted.profile, { nickname: '原昵称' });
});

async function fixture(t, refresh) {
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-kugou-auth-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let time = 1_800_000_000_000;
  const now = () => time;
  const vault = new AccountVault({ directory, now });
  const service = new MusicAccountService({ vault, now, providers: { kugou: {
    lite: { create: () => createKugouLogin({ call, lite: true }), poll: flow => pollKugouLogin(flow, { call }) },
    create: () => createKugouLogin({ call }), poll: flow => pollKugouLogin(flow, { call }), refresh,
  } } });
  return { service, vault, directory, now, advance(ms) { time += ms; } };
}

test('concept and standard QR sessions keep separate editions through approval, renewal and device registration', async t => {
  const { service, vault } = await fixture(t);
  const alice = owner(), bob = owner('b');
  assert.equal(service.status(alice).kugouLite, true);
  await assert.rejects(service.start(alice, 'qq', { kugouLite: true }), { status: 422 });
  const [lite, standard] = await Promise.all([service.start(alice, 'kugou', { kugouLite: true }), service.start(bob, 'kugou')]);
  assert.equal(lite.qrUrl, qrUrl);
  const authorized = await service.poll(alice, 'kugou', lite.flowId);
  await service.poll(bob, 'kugou', standard.flowId);
  assert.deepEqual(authorized, { state: 'authorized', ...profile, lite: true });
  const saved = service.cookie(alice, 'kugou');
  assert.equal(parseKugouCookie(saved).lite, true);
  assert.equal(parseKugouCookie(service.cookie(bob, 'kugou')).lite, undefined);
  await refreshKugouLogin(saved, { call: message => {
    assert.equal(message.cookie.lite, true);
    return call(message);
  } });
  vault.updateKugouProfile(alice, saved, { nickname: '更新' });
  assert.equal(service.status(alice).accounts.kugou.lite, true);
  await registerKugouDevice(saved, { call: async message => {
    const { userid, token, ...ids } = parseKugouCookie(saved);
    assert.deepEqual(message.cookie, ids);
    return { dfid: 'test-device-id' };
  } });
});

test('concept scan offers the right scanner and cancels without replacing a connected account', async () => {
  const manager = new PlatformAuthSession({
    clock: () => 1000, setTimer: () => 1, clearTimer() {},
    request: async (path, options) => {
      if (path === '/api/music-accounts') return { accounts: { kugou: { connected: true, ...profile } }, support: { kugou: true }, kugouLite: true };
      if (path.endsWith('/login')) {
        assert.deepEqual(options.body, { kugouLite: true });
        return { qrUrl, expiresAt: 60000, flowId: 'qr' };
      }
      return { ok: true };
    },
  });
  await manager.open();
  const card = () => PlatformAuth.prototype.card.call({}, 'kugou', manager.getState());
  assert.match(card(), /用酷狗概念版扫码/);
  await manager.start('kugou', { reconnect: true, kugouLite: true });
  assert.match(card(), /打开酷狗概念版扫一扫/);
  await manager.cancel('kugou');
  assert.deepEqual(manager.getState().accounts.kugou, { connected: true, ...profile });
  manager.accounts.kugou = { connected: true, ...profile, lite: true };
  assert.match(card(), /用概念版重新连接/);
  assert.match(card(), /改用酷狗音乐扫码/);
  manager.destroy();
});

test('Kugou persistence is session-specific, encrypted and revocable without publishing user ids or tokens', async t => {
  const { service, directory, now } = await fixture(t);
  const alice = { ...owner(), username: '同名' }, bob = { ...owner('b'), username: '同名' };
  const flow = await service.start(alice, 'kugou');
  assert.equal(flow.qrUrl, qrUrl);
  assert.equal(service.cookie(alice, 'kugou'), undefined);
  await assert.rejects(service.poll(bob, 'kugou', flow.flowId), { status: 404 });
  const result = await service.poll(alice, 'kugou', flow.flowId);
  assert.deepEqual(result, { state: 'authorized', ...profile });
  assert.deepEqual(service.status(alice).accounts.kugou, { connected: true, ...profile });
  assert.deepEqual(service.status(bob).accounts.kugou, { connected: false });
  assert.equal(service.cookie(bob, 'kugou'), undefined);
  assert.doesNotMatch(JSON.stringify({ flow, result, status: service.status(alice) }), /test-opaque-grant|userid|KUGOU_API|token|cookie/);
  assert.doesNotMatch(await readFile(join(directory, 'accounts.enc'), 'utf8'), /test-opaque-grant|测试昵称|kgimg|KUGOU_API/);
  const read = () => new AccountVault({ directory, now }).get(alice, 'kugou');
  assert.equal(parseKugouCookie(read().cookie).token, cookie.token);
  assert.equal(read().member, true);
  service.disconnect(bob, 'kugou');
  assert.equal(read().nickname, profile.nickname);
  service.disconnect(alice, 'kugou');
  assert.equal(read(), null);
  await assert.rejects(service.poll(alice, 'kugou', flow.flowId), { status: 404 });
});

test('direct Kugou expiry is session scoped and cannot revoke a replacement login or pending QR flow', async t => {
  const { service, vault } = await fixture(t);
  const alice = owner(), bob = owner('b');
  const expired = JSON.stringify({ ...cookie, token: 'old-fixture' });
  vault.set(alice, 'kugou', expired, profile);
  vault.set(bob, 'kugou', expired, profile);
  vault.set(alice, 'qq', 'unrelated');
  const flow = await service.start(alice, 'kugou');
  assert.equal(service.expireKugou(alice, expired), true);
  assert.equal(service.cookie(alice, 'kugou'), undefined);
  assert.equal(service.cookie(bob, 'kugou'), expired);
  assert.equal(service.cookie(alice, 'qq'), 'unrelated');
  assert.equal((await service.poll(alice, 'kugou', flow.flowId)).state, 'authorized');
  assert.equal(service.expireKugou(alice, expired), false);
  assert.equal(service.expireKugou(alice, undefined), false);
  assert.equal(parseKugouCookie(service.cookie(alice, 'kugou')).token, cookie.token);
});

test('Kugou check coalesces per owner, never extends expiry, handles missing membership and expires only invalid sessions', async t => {
  let count = 0;
  const { service, vault, advance } = await fixture(t, async () => {
    count++;
    if (count === 1) return { nickname: '新昵称', member: false, avatar: 'https://attacker.invalid/', private: 'hidden' };
    if (count === 2) throw new Error('temporary network failure');
    throw new KugouLoginError('KUGOU_LOGIN_EXPIRED');
  });
  vault.set(owner(), 'kugou', JSON.stringify(cookie), profile);
  vault.set(owner('b'), 'kugou', 'other');
  const initial = vault.get(owner(), 'kugou');
  advance(500);
  await Promise.all([service.refreshKugou(owner()), service.refreshKugou(owner())]);
  assert.deepEqual(vault.get(owner(), 'kugou'), { ...initial, nickname: '新昵称', member: false });
  await service.refreshKugou(owner());
  assert.equal(count, 1);
  advance(301_000);
  await service.refreshKugou(owner());
  assert.deepEqual(service.status(owner()).accounts.kugou, { connected: true, nickname: '新昵称', avatar });
  advance(31_000);
  await service.refreshKugou(owner());
  assert.equal(service.cookie(owner(), 'kugou'), undefined);
  assert.equal(service.cookie(owner('b'), 'kugou'), 'other');
});

test('disconnect, reauthorization and logout defeat late account verification', async t => {
  for (const action of ['disconnect', 'replace', 'logout']) {
    let finish;
    const { service, vault } = await fixture(t, () => new Promise(resolve => { finish = resolve; }));
    vault.set(owner(), 'kugou', JSON.stringify(cookie));
    const pending = service.refreshKugou(owner());
    await Promise.resolve();
    if (action === 'disconnect') service.disconnect(owner(), 'kugou');
    else if (action === 'logout') service.clearSession(owner());
    else {
      const flow = await service.start(owner(), 'kugou');
      await service.poll(owner(), 'kugou', flow.flowId);
    }
    finish({ nickname: '迟到的昵称', member: false });
    await pending;
    if (action === 'replace') assert.deepEqual(service.status(owner()).accounts.kugou, { connected: true, ...profile });
    else assert.equal(vault.get(owner(), 'kugou'), null);
  }
});

test('Kugou account UI handles reconnect, filters sensitive fields, and opens the library only after closing', async () => {
  const manager = new PlatformAuthSession({
    clock: () => 1000, setTimer: () => 1, clearTimer() {},
    request: async path => {
      if (path === '/api/music-accounts') return { accounts: { kugou: { connected: false } }, support: { kugou: true } };
      if (path.endsWith('/login')) return { qrUrl, expiresAt: 60000, flowId: 'qr' };
      if (path.endsWith('/poll')) return { state: 'authorized', ...profile, ...cookie };
      return { ok: true };
    },
  });
  await manager.open();
  await manager.start('kugou');
  assert.equal(manager.getState().flows.kugou.state, 'waiting');
  await manager.poll('kugou');
  assert.deepEqual(manager.getState().accounts.kugou, { connected: true, ...profile });
  assert.doesNotMatch(JSON.stringify(manager.getState()), /test-opaque-grant|KUGOU_API/);
  const view = { manager, onKugouLibrary() { events.push('library'); },
    dialog: { open: true, classList: { contains: () => false, remove() {} }, removeAttribute() {},
      close() { this.open = false; events.push('close'); } } };
  const html = PlatformAuth.prototype.card.call(view, 'kugou', manager.getState());
  for (const value of ['我的酷狗', '酷狗会员', avatar, '测试昵称', '重新扫码连接']) assert.ok(html.includes(value));
  const events = [];
  const button = { dataset: { paAction: 'kugou-library', paPlatform: 'kugou' } };
  PlatformAuth.prototype.handleClick.call(view, { target: { closest: () => button }, stopPropagation() {} });
  assert.deepEqual(events, ['close']);
  view.afterClose();
  await Promise.resolve();
  assert.deepEqual(events, ['close', 'library']);
  await manager.start('kugou', { reconnect: true });
  assert.equal(manager.getState().flows.kugou.state, 'waiting');
  await manager.cancel('kugou');
  assert.equal(manager.getState().accounts.kugou.connected, true);
  await manager.disconnect('kugou');
  assert.deepEqual(manager.getState().accounts.kugou, { connected: false });
  await manager.destroy();
});

test('installed SDK uses only its official HTTPS account endpoints with isolated fake transport', { skip: !kugouLoginAvailable() }, async t => {
  const require = createRequire(new URL('../tools/kugou-cloud/account.cjs', import.meta.url));
  const axios = require('axios');
  const calls = [];
  const defaults = { ...axios.defaults };
  t.after(() => {
    Object.assign(axios.defaults, defaults);
    axios.interceptors.request.clear();
    axios.interceptors.response.clear();
  });
  axios.defaults.adapter = async config => {
    calls.push([config.baseURL + config.url, config.maxRedirects, config.proxy, config.params.userid, config.params.token]);
    const answer = {
      '/v2/qrcode': { qrcode: key },
      '/v2/get_userinfo_qrcode': { status: 4, userid: cookie.userid, token: cookie.token },
      '/v3/get_my_info': { userid: cookie.userid, nickname: profile.nickname, pic: avatar },
      '/v1/get_union_vip': { userid: cookie.userid, main_vip: { is_vip: 1 } },
    }[config.url];
    return { status: 200, headers: {}, config, data: response(answer).body };
  };
  const run = message => adapter.run(message);
  const qr = await createKugouLogin({ call: run });
  const login = await pollKugouLogin(qr.private, { call: run });
  assert.deepEqual(login.profile, profile);
  assert.deepEqual(calls, [
    ['https://login-user.kugou.com/v2/qrcode', 0, false, undefined, undefined],
    ['https://login-user.kugou.com/v2/get_userinfo_qrcode', 0, false, undefined, undefined],
    ['https://gateway.kugou.com/v3/get_my_info', 0, false, cookie.userid, cookie.token],
    ['https://kugouvip.kugou.com/v1/get_union_vip', 0, false, cookie.userid, cookie.token],
  ]);
});

test('Kugou registers a private playback device with only the QR session identifiers', async () => {
  const dfid = 'DeviceKey'.padEnd(24, 'A');
  const enroll = async result => registerKugouDevice(JSON.stringify(cookie), {
    call(message) {
      assert.deepEqual(message, { action: 'register', cookie: device });
      return adapter.run(message, { register: params => {
        assert.deepEqual(params.cookie, device);
        assert.equal(params.device, 'Node.js');
        assert.equal(params.imei, 'unknown');
        assert.equal(params.uuid, 'unknown');
        return result;
      } });
    },
  });
  assert.equal(await enroll(response({ dfid, token: 'never-forward' })), dfid);
  for (const invalid of [undefined, 12345678, [], 'bad/value', 'X'.repeat(129)]) {
    await assert.rejects(enroll(response({ dfid: invalid })), { code: 'KUGOU_LOGIN_UNAVAILABLE' });
  }
  for (const code of [20028, '34139']) {
    await assert.rejects(enroll({ status: 502, body: { status: 2, errcode: code } }), { code: 'KUGOU_LOGIN_VERIFICATION_REQUIRED' });
  }
  await assert.rejects(registerKugouDevice('invalid', { call: () => assert.fail('no SDK call') }), { code: 'KUGOU_LOGIN_EXPIRED' });
});

test('only an empty successful device response retries once with the same client identifiers', async () => {
  const dfid = 'A'.repeat(24);
  const register = replies => {
    const seen = [];
    const operation = registerKugouDevice(JSON.stringify(cookie), { call: message => adapter.run(message, {
      register: params => { seen.push(params.cookie); return replies.shift(); },
    }) });
    return { seen, operation };
  };
  const recovered = register([response([]), response({ dfid })]);
  assert.equal(await recovered.operation, dfid);
  assert.deepEqual(recovered.seen, [device, device]);
  for (const [reply, count] of [[response([]), 2], [{ ...response([]), headers: { 'ssa-code': 'required' } }, 1],
    [{ status: 200, body: { status: 1, error_code: 20028, data: [] } }, 1], [{ ...response([]), status: 502 }, 1]]) {
    const failed = register([reply, reply, response({ dfid })]);
    await assert.rejects(failed.operation);
    assert.equal(failed.seen.length, count);
  }
});
