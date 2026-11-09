import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import vm from 'node:vm';
import { createBridgeController, sealGrant, validConnectMessage, trustedWebsite, OPTIONAL_ACCESS } from '../deploy/netease-browser-bridge/bridge-core.js';

const directory = new URL('../deploy/netease-browser-bridge/', import.meta.url);
const pair = await webcrypto.subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['wrapKey', 'unwrapKey']);
const spki = Buffer.from(await webcrypto.subtle.exportKey('spki', pair.publicKey)).toString('base64');
const config = { SERVER_PUBLIC_KEY_SPKI: spki, KEY_ID: '579d5e134f0352aa', EXTENSION_ID: 'fhjnfobdepadfckkeneahcmbgeajjnkg' };
const now = 1_800_000_000_000;
const flowId = '00000000-0000-4000-8000-000000000001';
const nonce = Buffer.alloc(32, 0xa5).toString('base64url');
const message = (extra = {}) => ({ type: 'TONGPIN_NETEASE_CONNECT', version: 1, flowId, nonce, expiresAt: now + 120_000, keyId: config.KEY_ID, ...extra });
const sender = (extra = {}) => ({ url: 'https://otisuki.xyz/music/?v=review', origin: 'https://otisuki.xyz', tab: { id: 7 }, frameId: 0, ...extra });
const decoded = value => Buffer.from(value, 'base64');

async function until(check) {
  for (let step = 0; step < 100; step++) { if (check()) return; await delay(1); }
  assert.ok(check(), 'bounded mock operation did not finish');
}

function harness(t, extra = {}) {
  let time = now;
  let cookieAccess = false, hostAccess = false;
  const opened = [], removed = [], reads = [], permissionRemovals = [], responses = [];
  const timers = new Map();
  let timerSequence = 0;
  const chrome = {
    runtime: { id: config.EXTENSION_ID, getURL: path => `chrome-extension://${config.EXTENSION_ID}/${path}` },
    windows: {
      create: async options => { const item = { id: 20 + opened.length, ...options }; opened.push(item); return item; },
      remove: async id => { removed.push(id); },
    },
    permissions: {
      contains: async value => (!value.permissions?.includes('cookies') || cookieAccess) && (!value.origins?.length || hostAccess),
      remove: async value => {
        permissionRemovals.push(value);
        if (extra.permissionRemove && await extra.permissionRemove({ granted: cookieAccess || hostAccess }) === false) return false;
        cookieAccess = false; hostAccess = false; return true;
      },
    },
    cookies: { get: async value => { reads.push(value); return extra.cookie ? extra.cookie() : { name: 'MUSIC_U', value: 'private-cookie-value', expirationDate: (now + 60_000) / 1000 }; } },
  };
  const controller = createBridgeController({ chrome, crypto: webcrypto, config: extra.config || config, now: () => time,
    setTimer: (callback, ms) => { const id = ++timerSequence; timers.set(id, { callback, at: time + ms }); return id; },
    clearTimer: id => timers.delete(id),
  });
  t.after(() => controller.close());
  function connect(value = message(), source = sender()) {
    const index = responses.length;
    responses.push([]);
    const keep = controller.onExternal(value, source, result => responses[index].push(result));
    return { keep, responses: responses[index] };
  }
  function popup(index = opened.length - 1) {
    const url = opened[index].url;
    return { id: new URL(url).searchParams.get('requestId'), sender: { id: config.EXTENSION_ID, url, frameId: 0 } };
  }
  function internal(type, value = {}, item = popup()) {
    return new Promise(resolve => {
      const keep = controller.onInternal({ type, requestId: item.id, ...value }, item.sender, resolve);
      if (!keep && !['TONGPIN_BRIDGE_GET_REQUEST', 'TONGPIN_BRIDGE_PERMISSION_START', 'TONGPIN_BRIDGE_CANCEL'].includes(type)) resolve(undefined);
    });
  }
  async function consent(permissionGranted = true) {
    assert.deepEqual(await internal('TONGPIN_BRIDGE_PERMISSION_START'), { ok: true });
    cookieAccess = permissionGranted; hostAccess = permissionGranted;
    controller.onPermissionsAdded();
    return internal('TONGPIN_BRIDGE_CONFIRM', { permissionGranted });
  }
  async function advance(ms) {
    time += ms;
    for (const timer of [...timers.values()]) if (timer.at <= time) timer.callback();
    await delay(0);
  }
  return { controller, chrome, opened, removed, reads, permissionRemovals, connect, popup, internal, consent, advance,
    grant: () => { cookieAccess = hostAccess = true; }, get granted() { return cookieAccess || hostAccess; } };
}

test('extension manifest has only optional NetEase cookie access and no self-host/content-script powers', async () => {
  const manifest = JSON.parse(await readFile(new URL('manifest.json', directory), 'utf8'));
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.optional_permissions, ['cookies']);
  assert.deepEqual(manifest.optional_host_permissions, ['https://music.163.com/*']);
  assert.deepEqual(manifest.externally_connectable.matches, ['https://otisuki.xyz/music/*']);
  assert.equal(manifest.host_permissions, undefined); assert.equal(manifest.permissions, undefined);
  assert.equal(manifest.content_scripts, undefined);
  assert.equal(manifest.background.type, 'module');
  const template = await readFile(new URL('config.js', directory), 'utf8');
  assert.match(template, /SERVER_PUBLIC_KEY_SPKI = ''/);
  const background = await readFile(new URL('background.js', directory), 'utf8');
  assert.match(background, /onMessageExternal\.addListener\(controller\.onExternal\)/);
});

test('sender and flow validation require the exact HTTPS top-level website and canonical two-minute ticket', () => {
  assert.equal(trustedWebsite(sender()), true);
  for (const other of [
    sender({ url: 'https://evil.invalid/music/' }), sender({ url: 'http://otisuki.xyz/music/' }),
    sender({ url: 'https://otisuki.xyz/not-music/' }), sender({ url: 'https://user:pass@otisuki.xyz/music/' }),
    sender({ frameId: 1 }), sender({ frameId: undefined }), sender({ tab: undefined }),
    sender({ id: 'another-extension' }), sender({ origin: 'https://evil.invalid' }),
  ]) assert.equal(trustedWebsite(other), false);
  assert.equal(validConnectMessage(message(), config, now), true);
  for (const value of [
    message({ expiresAt: now }), message({ expiresAt: now + 120_001 }), message({ expiresAt: 'later' }),
    message({ version: 2 }), message({ flowId: 'not-a-v4-uuid' }), message({ nonce: 'short' }),
    message({ nonce: nonce.slice(0, -1) + 'B' }), message({ keyId: 'different' }),
    message({ SERVER_PUBLIC_KEY_SPKI: spki }), message({ origin: 'https://evil.invalid' }),
  ]) assert.equal(validConnectMessage(value, config, now), false);
});

test('disabled/mismatched key configuration never opens a permission window or reads a cookie', async t => {
  for (const bad of [{ ...config, SERVER_PUBLIC_KEY_SPKI: '' }, { ...config, EXTENSION_ID: 'a'.repeat(32) }]) {
    const h = harness(t, { config: bad });
    const call = h.connect();
    assert.equal(call.keep, false);
    assert.equal(call.responses[0].error.code, 'CONFIGURATION_ERROR');
    assert.equal(h.opened.length, 0); assert.equal(h.reads.length, 0);
  }
  const h = harness(t, { config: { ...config, SERVER_PUBLIC_KEY_SPKI: 'A'.repeat(400) } });
  const call = h.connect();
  await until(() => call.responses.length > 0);
  assert.equal(call.responses[0].error.code, 'CONFIGURATION_ERROR');
  assert.equal(h.opened.length, 0); assert.equal(h.reads.length, 0);
});

test('permission refusal or an ungranted permission cannot read MUSIC_U', async t => {
  const h = harness(t);
  const call = h.connect();
  assert.equal(call.keep, true, 'callback channel is retained with literal true');
  await until(() => h.opened.length === 1);
  const detail = await h.internal('TONGPIN_BRIDGE_GET_REQUEST');
  assert.deepEqual(Object.keys(detail).sort(), ['expiresAt', 'ok', 'origin', 'path', 'platform']);
  assert.equal(JSON.stringify(detail).includes(nonce), false);
  await h.consent(false);
  assert.equal(call.responses[0].error.code, 'PERMISSION_DENIED');
  assert.equal(h.reads.length, 0); assert.equal(h.granted, false);

  const second = h.connect(message({ flowId: '00000000-0000-4000-8000-000000000002' }));
  await until(() => h.opened.length === 2);
  await h.internal('TONGPIN_BRIDGE_PERMISSION_START');
  await h.internal('TONGPIN_BRIDGE_CONFIRM', { permissionGranted: true });
  assert.equal(second.responses[0].error.code, 'PERMISSION_DENIED');
  assert.equal(h.reads.length, 0);
});

test('popup close/cancel and source navigation terminate the pending channel without a cookie read', async t => {
  for (const cause of ['close', 'cancel', 'source']) {
    const h = harness(t);
    const call = h.connect();
    await until(() => h.opened.length === 1);
    assert.equal(h.opened[0].url.includes(nonce), false);
    assert.match(new URL(h.opened[0].url).searchParams.get('requestId'), /^[a-f0-9]{32}$/);
    if (cause === 'close') h.controller.onWindowRemoved(h.opened[0].id);
    if (cause === 'cancel') await h.internal('TONGPIN_BRIDGE_CANCEL');
    if (cause === 'source') h.controller.onTabUpdated(7, { status: 'loading' });
    await until(() => call.responses.length === 1);
    assert.equal(call.responses[0].error.code, cause === 'source' ? 'SOURCE_CLOSED' : 'CANCELLED');
    assert.equal(h.reads.length, 0);
  }
});

test('at most four flows wait FIFO, with one confirmation window and expiry cleanup', async t => {
  const h = harness(t);
  const calls = [];
  for (let n = 1; n <= 5; n++) calls.push(h.connect(message({ flowId: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}` })));
  assert.equal(calls[4].keep, false); assert.equal(calls[4].responses[0].error.code, 'BUSY');
  await until(() => h.opened.length === 1);
  await h.internal('TONGPIN_BRIDGE_CANCEL');
  await until(() => h.opened.length === 2);
  assert.equal(calls[0].responses.length, 1);
  await h.advance(120_001);
  await until(() => calls.slice(1, 4).every(call => call.responses.length === 1));
  assert.ok(calls.slice(1, 4).every(call => call.responses[0].error.code === 'EXPIRED'));
  assert.equal(h.reads.length, 0);
});

test('one explicit confirmation reads only MUSIC_U and returns only a fixed-key encrypted envelope', async t => {
  const h = harness(t);
  const call = h.connect();
  await until(() => h.opened.length === 1);
  const result = await h.consent();
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(h.reads, [{ url: 'https://music.163.com/', name: 'MUSIC_U' }]);
  assert.deepEqual(Object.keys(call.responses[0]), ['envelope']);
  assert.equal(h.granted, false, 'optional cookie and host permissions are removed before returning');
  const serialized = JSON.stringify(call.responses[0]);
  assert.equal(serialized.includes('private-cookie-value'), false); assert.equal(serialized.includes(nonce), false);
  const envelope = call.responses[0].envelope;
  assert.deepEqual(Object.keys(envelope).sort(), ['ciphertext', 'iv', 'keyId', 'version', 'wrappedKey']);
  assert.equal(envelope.keyId, config.KEY_ID); assert.equal(envelope.version, 1);
  assert.equal(decoded(envelope.iv).length, 12);
  const aesKey = await webcrypto.subtle.unwrapKey('raw', decoded(envelope.wrappedKey), pair.privateKey, { name: 'RSA-OAEP' }, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const aad = Buffer.from(JSON.stringify({ version: 1, origin: 'https://otisuki.xyz', path: '/music/', platform: 'netease', flowId }));
  const plaintext = await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: decoded(envelope.iv), additionalData: aad, tagLength: 128 }, aesKey, decoded(envelope.ciphertext));
  assert.deepEqual(JSON.parse(Buffer.from(plaintext).toString()), { flowId, nonce, cookieValue: 'private-cookie-value' });
  await assert.rejects(() => webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: decoded(envelope.iv), additionalData: Buffer.from(aad.toString().replace('/music/', '/other/')) }, aesKey, decoded(envelope.ciphertext)));
});

test('AES-GCM IV/key material is fresh; malformed/oversized cookie text never produces an envelope', async () => {
  const first = await sealGrant(message(), 'same-cookie', config, webcrypto);
  const second = await sealGrant(message(), 'same-cookie', config, webcrypto);
  assert.notEqual(first.iv, second.iv); assert.notEqual(first.wrappedKey, second.wrappedKey); assert.notEqual(first.ciphertext, second.ciphertext);
  const boundary = await sealGrant(message(), 'x'.repeat(4096), config, webcrypto);
  const key = await webcrypto.subtle.unwrapKey('raw', decoded(boundary.wrappedKey), pair.privateKey, { name: 'RSA-OAEP' }, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const aad = Buffer.from(JSON.stringify({ version: 1, origin: 'https://otisuki.xyz', path: '/music/', platform: 'netease', flowId }));
  const plaintext = await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: decoded(boundary.iv), additionalData: aad }, key, decoded(boundary.ciphertext));
  assert.equal(JSON.parse(Buffer.from(plaintext).toString()).cookieValue.length, 4096);
  for (const value of ['', 'has;separator', 'control\ncharacter', 'has a space', '字', 'x'.repeat(4097), '\\'.repeat(4096)]) await assert.rejects(() => sealGrant(message(), value, config, webcrypto), /COOKIE_INVALID/);
});

test('a ready confirmation page retains an early permission event without reading until the explicit START/CONFIRM', async t => {
  const h = harness(t);
  const call = h.connect();
  await until(() => h.opened.length === 1);
  await h.internal('TONGPIN_BRIDGE_GET_REQUEST');
  h.grant(); h.controller.onPermissionsAdded();
  await delay(0);
  assert.equal(h.granted, true, 'onAdded may arrive before the button START message');
  assert.equal(h.reads.length, 0);
  assert.equal((await h.internal('TONGPIN_BRIDGE_CONFIRM', { permissionGranted: true })).error.code, 'INVALID_REQUEST');
  assert.equal(h.reads.length, 0, 'ready alone is not consent');
  assert.deepEqual(await h.internal('TONGPIN_BRIDGE_PERMISSION_START'), { ok: true });
  assert.deepEqual(await h.internal('TONGPIN_BRIDGE_CONFIRM', { permissionGranted: true }), { ok: true });
  assert.equal(h.reads.length, 1);
  assert.ok(call.responses[0].envelope);
  assert.equal(h.granted, false);
});

test('the ready-window permission lease expires or closes without reading a cookie', async t => {
  for (const cause of ['expiry', 'close']) {
    const h = harness(t);
    const call = h.connect();
    await until(() => h.opened.length === 1);
    await h.internal('TONGPIN_BRIDGE_GET_REQUEST');
    h.grant(); h.controller.onPermissionsAdded();
    if (cause === 'expiry') await h.advance(120_001);
    else h.controller.onWindowRemoved(h.opened[0].id);
    await until(() => call.responses.length === 1);
    assert.equal(h.granted, false);
    assert.equal(h.reads.length, 0);
    assert.equal(call.responses[0].error.code, cause === 'expiry' ? 'EXPIRED' : 'CANCELLED');
    h.grant(); h.controller.onPermissionsAdded();
    await until(() => !h.granted);
  }
});

test('expiry during a slow cookie read drops late credentials and responds once', async t => {
  let complete;
  const h = harness(t, { cookie: () => new Promise(resolve => { complete = resolve; }) });
  const call = h.connect();
  await until(() => h.opened.length === 1);
  const pending = h.consent();
  await until(() => h.reads.length === 1);
  await h.advance(120_001);
  await until(() => call.responses.length === 1);
  complete({ name: 'MUSIC_U', value: 'late-private-cookie' });
  await pending;
  assert.equal(call.responses.length, 1); assert.equal(call.responses[0].error.code, 'EXPIRED');
  assert.equal(JSON.stringify(call.responses).includes('late-private-cookie'), false);
  assert.equal(h.granted, false);
});

test('a permission cleanup failure returns a visible fixed error and never reports delivery success', async t => {
  const h = harness(t, { permissionRemove: ({ granted }) => !granted });
  const call = h.connect();
  await until(() => h.opened.length === 1);
  const result = await h.consent();
  assert.equal(result.error.code, 'PERMISSION_CLEANUP_FAILED');
  assert.equal(result.ok, undefined);
  assert.equal(call.responses.length, 1);
  assert.deepEqual(call.responses[0], result);
  assert.equal(call.responses[0].envelope, undefined);
  assert.match(result.error.message, /扩展设置中移除该权限/);
});

test('permission cleanup cannot extend a ticket beyond its expiry before envelope delivery', async t => {
  let h;
  h = harness(t, { permissionRemove: async ({ granted }) => { if (granted) await h.advance(120_001); return true; } });
  const call = h.connect();
  await until(() => h.opened.length === 1);
  const result = await h.consent();
  assert.equal(result.error.code, 'EXPIRED');
  assert.deepEqual(call.responses[0], result);
  assert.equal(call.responses[0].envelope, undefined);
  assert.equal(h.granted, false);
});

test('cancel, confirmation close, or source navigation during slow cleanup prevents envelope delivery', async t => {
  for (const cause of ['cancel', 'close', 'source']) {
    let complete;
    const h = harness(t, { permissionRemove: ({ granted }) => granted ? new Promise(resolve => { complete = resolve; }) : true });
    const call = h.connect();
    await until(() => h.opened.length === 1);
    const result = h.consent();
    await until(() => Boolean(complete));
    if (cause === 'cancel') assert.deepEqual(await h.internal('TONGPIN_BRIDGE_CANCEL'), { ok: true });
    if (cause === 'close') h.controller.onWindowRemoved(h.opened[0].id);
    if (cause === 'source') h.controller.onTabUpdated(7, { status: 'loading' });
    complete(true);
    const response = await result;
    assert.equal(response.error.code, cause === 'source' ? 'SOURCE_CLOSED' : 'CANCELLED');
    assert.deepEqual(call.responses[0], response);
    assert.equal(call.responses.length, 1);
    assert.equal(call.responses[0].envelope, undefined);
    assert.equal(h.granted, false);
  }
});

test('a duplicate confirmation cannot cause a second cookie read while the first is in flight', async t => {
  let complete;
  const h = harness(t, { cookie: () => new Promise(resolve => { complete = resolve; }) });
  const call = h.connect();
  await until(() => h.opened.length === 1);
  const first = h.consent();
  await until(() => h.reads.length === 1);
  const duplicate = await h.internal('TONGPIN_BRIDGE_CONFIRM', { permissionGranted: true });
  assert.equal(duplicate.error.code, 'INVALID_REQUEST');
  assert.equal(h.reads.length, 1);
  complete({ name: 'MUSIC_U', value: 'one-read-only' });
  assert.deepEqual(await first, { ok: true });
  assert.equal(call.responses.length, 1);
  assert.ok(call.responses[0].envelope);
});

test('unowned confirmation messages cannot read a cookie and orphan permission additions are removed', async t => {
  const h = harness(t);
  h.connect(); await until(() => h.opened.length === 1);
  let responded = false;
  const p = h.popup();
  assert.equal(h.controller.onInternal({ type: 'TONGPIN_BRIDGE_CONFIRM', requestId: p.id, permissionGranted: true }, { ...p.sender, url: 'https://otisuki.xyz/music/' }, () => { responded = true; }), false);
  assert.equal(responded, false); assert.equal(h.reads.length, 0);
  h.grant(); h.controller.onPermissionsAdded();
  await until(() => !h.granted);
});

test('confirmation UI requests permissions only on the explicit button click while retaining its gesture', async () => {
  const code = await readFile(new URL('confirm.js', directory), 'utf8');
  const handlers = new Map();
  const nodes = new Map(['#status', '#confirm', '#cancel'].map(id => [id, { disabled: id === '#confirm', textContent: '', addEventListener: (name, fn) => handlers.set(id + ':' + name, fn) }]));
  const calls = [];
  let resolveStart;
  const chrome = { runtime: { sendMessage(value) {
    calls.push(value.type);
    if (value.type === 'TONGPIN_BRIDGE_GET_REQUEST') return Promise.resolve({ ok: true, expiresAt: now + 120_000 });
    if (value.type === 'TONGPIN_BRIDGE_PERMISSION_START') return new Promise(resolve => { resolveStart = resolve; });
    return Promise.resolve({ ok: true });
  } }, permissions: { request(value) { calls.push('permission-request'); assert.deepEqual(JSON.parse(JSON.stringify(value)), OPTIONAL_ACCESS); return Promise.resolve(false); } } };
  vm.runInNewContext(code, { chrome, document: { querySelector: id => nodes.get(id) }, location: { href: `chrome-extension://${config.EXTENSION_ID}/confirm.html?requestId=${'a'.repeat(32)}` }, URL, Date, Promise, window: { close() {} } });
  await delay(0);
  assert.deepEqual(calls, ['TONGPIN_BRIDGE_GET_REQUEST']);
  handlers.get('#confirm:click')();
  assert.equal(calls.at(-1), 'permission-request', 'permission is requested before the async start acknowledgement resolves');
  resolveStart({ ok: true }); await delay(0);
  assert.equal(calls.at(-1), 'TONGPIN_BRIDGE_CONFIRM');
  assert.equal(code.includes('cookies.get'), false, 'the confirmation DOM never receives the credential');
});
