import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AccountVault } from '../server/account-vault.js';
import { MusicAccountService } from '../server/music-account-service.js';

const day = 86_400_000;
const epoch = 1_800_000_000_000;
const alice = { sidHash: 'a'.repeat(64), username: '同名', expiresAt: epoch + 45 * day };
const bob = { ...alice, sidHash: 'b'.repeat(64) };
const account = { userid: '12345', token: 'test-opaque-grant', KUGOU_API_MID: 'device-123', KUGOU_API_DEV: 'AABBCCDDEE' };
const cookie = JSON.stringify(account);
const replacement = JSON.stringify({ ...account, token: 'replacement-grant' });
const devices = ['KgDevice1', 'KgDevice2', 'KgDevice3'].map(value => value.padEnd(24, 'A'));
const changed = { code: 'RESOLVE_AUTH_CHANGED' };

async function fixture(t, register) {
  t.mock.method(globalThis, 'fetch', () => assert.fail('No network expected'));
  const directory = await mkdtemp(join(tmpdir(), 'tongpin-kg-device-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let time = epoch;
  const now = () => time;
  const calls = [];
  const providers = { kugou: {
    async registerDevice(value) {
      calls.push(value);
      return register ? register(value, calls.length) : devices[calls.length - 1];
    },
    refresh: async () => ({ nickname: '新昵称', member: true }),
    create: async () => ({ public: { qrUrl: 'https://h5.kugou.com/apps/loginQRCode/html/index.html?qrcode=test-key' } }),
    poll: async () => ({ state: 'authorized', cookie: replacement, profile: { nickname: '新连接' } }),
  } };
  const open = () => {
    const vault = new AccountVault({ directory, now });
    return { vault, service: new MusicAccountService({ vault, providers, now }) };
  };
  const { vault, service } = open();
  vault.set(alice, 'kugou', cookie, { nickname: '旧昵称', member: false });
  return { directory, vault, service, calls, open, advance(ms) { time += ms; } };
}

test('Kugou device registration coalesces per session, even when two sessions have the same name and cookie', async t => {
  const { service, vault, calls } = await fixture(t);
  vault.set(bob, 'kugou', cookie);
  const lookup = owner => service.kugouPlaybackDevice({ ...owner }, cookie);
  const [a, b, againA, againB] = await Promise.all([lookup(alice), lookup(bob), lookup(alice), lookup(bob)]);
  assert.equal(a, againA);
  assert.equal(b, againB);
  assert.deepEqual([a, b].sort(), devices.slice(0, 2));
  assert.equal(await lookup(alice), a);
  assert.equal(await lookup(bob), b);
  assert.deepEqual(calls, [cookie, cookie]);
});

test('Kugou playback device survives profile refresh and vault restart without disclosure or extending authorization', async t => {
  const f = await fixture(t);
  const before = f.vault.get(alice, 'kugou');
  f.advance(day);
  assert.equal(await f.service.kugouPlaybackDevice(alice, cookie), devices[0]);
  f.advance(day);
  await f.service.refreshKugou(alice);
  f.service.close();
  const { service, vault } = f.open();
  assert.equal(await service.kugouPlaybackDevice(alice, cookie), devices[0]);
  assert.deepEqual(f.calls, [cookie]);
  assert.equal(service.cookie(alice, 'kugou'), cookie);
  const after = vault.get(alice, 'kugou');
  assert.equal(after.expiresAt, before.expiresAt);
  assert.equal(after.connectedAt, before.connectedAt);
  const status = service.status(alice);
  assert.deepEqual(status.accounts.kugou, { connected: true, nickname: '新昵称', member: true });
  for (const text of [JSON.stringify(status), await readFile(join(f.directory, 'accounts.enc'), 'utf8')]) {
    assert.doesNotMatch(text, /"dfid"|test-opaque-grant|KUGOU_API/i);
    assert.ok(!text.includes(devices[0]));
  }
  f.advance(28 * day);
  assert.equal(vault.get(alice, 'kugou'), null);
});

test('renewed Kugou credentials and reconnection after disconnect get fresh devices', async t => {
  const { service, vault, calls } = await fixture(t);
  assert.equal(await service.kugouPlaybackDevice(alice, cookie), devices[0]);
  const flow = await service.start(alice, 'kugou');
  await service.poll(alice, 'kugou', flow.flowId);
  await assert.rejects(service.kugouPlaybackDevice(alice, cookie), changed);
  assert.equal(await service.kugouPlaybackDevice(alice, replacement), devices[1]);
  service.disconnect(alice, 'kugou');
  await assert.rejects(service.kugouPlaybackDevice(alice, replacement), changed);
  vault.set(alice, 'kugou', replacement);
  assert.equal(await service.kugouPlaybackDevice(alice, replacement), devices[2]);
  assert.deepEqual(calls, [cookie, replacement, replacement]);
});

test('Kugou registration finishing after reauthorization cannot return or overwrite the new device', async t => {
  const started = Promise.withResolvers(), pending = Promise.withResolvers();
  const f = await fixture(t, value => {
    if (value === replacement) return devices[1];
    started.resolve();
    return pending.promise;
  });
  const first = assert.rejects(f.service.kugouPlaybackDevice(alice, cookie), changed);
  const second = assert.rejects(f.service.kugouPlaybackDevice(alice, cookie), changed);
  await started.promise;
  const flow = await f.service.start(alice, 'kugou');
  await f.service.poll(alice, 'kugou', flow.flowId);
  assert.equal(await f.service.kugouPlaybackDevice(alice, replacement), devices[1]);
  pending.resolve(devices[0]);
  await Promise.all([first, second]);
  assert.equal(await f.open().service.kugouPlaybackDevice(alice, replacement), devices[1]);
  assert.deepEqual(f.calls, [cookie, replacement]);
});

test('Kugou device registration cannot restore expired or revoked account data', async t => {
  for (const action of ['disconnect', 'expire', 'timeout', 'logout']) {
    const started = Promise.withResolvers(), pending = Promise.withResolvers();
    const f = await fixture(t, () => { started.resolve(); return pending.promise; });
    const result = assert.rejects(f.service.kugouPlaybackDevice(alice, cookie), changed);
    await started.promise;
    if (action === 'disconnect') f.service.disconnect(alice, 'kugou');
    if (action === 'expire') f.service.expireKugou(alice, cookie);
    if (action === 'timeout') f.advance(31 * day);
    if (action === 'logout') f.service.clearSession(alice);
    pending.resolve(devices[0]);
    await result;
    assert.equal(f.open().vault.get(alice, 'kugou'), null);
  }
});

test('disconnect and relink with the same credentials never revive a pending Kugou registration', async t => {
  const started = Promise.withResolvers(), pending = Promise.withResolvers();
  const f = await fixture(t, (_, attempt) => {
    if (attempt > 1) return devices[1];
    started.resolve();
    return pending.promise;
  });
  const stale = assert.rejects(f.service.kugouPlaybackDevice(alice, cookie), changed);
  await started.promise;
  f.service.disconnect(alice, 'kugou');
  f.vault.set(alice, 'kugou', cookie);
  const current = f.service.kugouPlaybackDevice(alice, cookie);
  pending.resolve(devices[0]);
  await stale;
  assert.equal(await current, devices[1]);
  assert.equal(await f.open().service.kugouPlaybackDevice(alice, cookie), devices[1]);
  assert.deepEqual(f.calls, [cookie, cookie]);
});

test('Kugou registration failures never expose the provider response and a later request can retry', async t => {
  const f = await fixture(t, (_, attempt) => {
    if (attempt === 1) throw new Error(account.token);
    if (attempt === 2) throw Object.assign(new Error(account.token), { code: 'KUGOU_LOGIN_VERIFICATION_REQUIRED' });
    return devices[0];
  });
  for (const code of ['KUGOU_DEVICE_UNAVAILABLE', 'KUGOU_VERIFICATION_REQUIRED']) {
    await assert.rejects(f.service.kugouPlaybackDevice(alice, cookie), error => {
      assert.equal(error.code, code);
      assert.doesNotMatch(error.message + JSON.stringify(error), /test-opaque-grant/);
      return true;
    });
    assert.equal(f.service.cookie(alice, 'kugou'), cookie);
  }
  assert.equal(await f.service.kugouPlaybackDevice(alice, cookie), devices[0]);
  assert.equal(f.calls.length, 3);
});

test('invalid Kugou device responses are not saved as playable devices', async t => {
  const invalid = ['', 'x'.repeat(400), ['bad-value'], 'invalid\r\nheader'];
  const f = await fixture(t, (_, attempt) => invalid[attempt - 1] ?? devices[0]);
  for (let i = 0; i < invalid.length; i++) {
    await assert.rejects(f.service.kugouPlaybackDevice(alice, cookie));
    assert.equal(f.open().vault.get(alice, 'kugou').dfid, undefined);
  }
  assert.equal(await f.service.kugouPlaybackDevice(alice, cookie), devices[0]);
  assert.equal(f.calls.length, invalid.length + 1);
});
