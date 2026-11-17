import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const source = readFileSync(new URL('../mobile/shared/netease-bridge.js', import.meta.url), 'utf8');
const extensionId = 'fhjnfobdepadfckkeneahcmbgeajjnkg';
const keyId = '579d5e134f0352aa';
const flowId = '1674ccbc-c3aa-43dd-8f16-d5932af62cf5';
const requestId = '088e254d-a4a6-4686-aed2-0ac0286eed3a';

function load({ origin = 'https://otisuki.xyz', pathname = '/music/', mainFrame = true, android = false,
  androidOrigin = 'https://otisuki.xyz',
  document = { addEventListener() {} }, MutationObserver } = {}) {
  const calls = [];
  const window = { TongpinNative: { postMessage: data => calls.push(JSON.parse(data)) }, TongpinAndroidShell: android ? androidOrigin : undefined };
  window.top = mainFrame ? window : {};
  let now = 1_700_000_000_000;
  vm.runInNewContext(source, {
    window, location: { origin, pathname }, Date: { now: () => now },
    crypto: { randomUUID: () => requestId }, setTimeout: () => 1, clearTimeout() {},
    document, MutationObserver,
  });
  return {
    window, calls, setTime: time => { now = time; },
    message: { type: 'TONGPIN_NETEASE_CONNECT', version: 1, keyId, flowId, nonce: 'A'.repeat(43), expiresAt: now + 1_000 },
    send: (id, message, callback) => window.chrome.runtime.sendMessage(id, message, callback),
    reply: data => window.TongpinNative.onmessage({ data: JSON.stringify(data) }),
  };
}

const envelope = {
  version: 1, keyId, wrappedKey: Buffer.alloc(256).toString('base64'),
  iv: Buffer.alloc(12).toString('base64'), ciphertext: Buffer.alloc(32).toString('base64'),
};

test('only the trusted main music page installs the mobile transport', () => {
  for (const options of [{ origin: 'https://music.163.com' }, { pathname: '/xeno/' }, { mainFrame: false }]) {
    assert.equal(load(options).window.chrome, undefined);
  }
});

test('the Android bridge uses only the selected direct origin and exact music page', () => {
  const directOrigin = 'https://music-direct.otisuki.xyz';
  assert.equal(load({ origin: directOrigin }).window.chrome, undefined);
  const direct = { origin: directOrigin, androidOrigin: directOrigin, android: true };
  assert.equal(typeof load(direct).window.chrome.runtime.sendMessage, 'function');
  for (const options of [{ origin: 'https://otisuki.xyz' }, { origin: directOrigin + '.invalid' },
    { pathname: '/music/other' }, { mainFrame: false }]) {
    assert.equal(load({ ...direct, ...options }).window.chrome, undefined);
  }
});

test('only Android can resolve a fixed public track and ignore cancelled replies', async () => {
  assert.equal(load().window.TongpinResolveNetEasePublicAudio, undefined);
  const client = load({ android: true });
  const resolve = client.window.TongpinResolveNetEasePublicAudio;
  assert.equal(await resolve('https://invalid.test'), null);
  assert.deepEqual(client.calls, []);
  const controller = new AbortController();
  const cancelled = resolve('22774556', controller.signal);
  assert.deepEqual(client.calls[0], { type: 'TONGPIN_RESOLVE_NETEASE_PUBLIC_AUDIO', version: 1, requestId, trackId: '22774556' });
  controller.abort();
  assert.equal(await cancelled, null);
  client.reply({ type: 'TONGPIN_NETEASE_PUBLIC_AUDIO_RESULT', requestId, url: 'https://m801.music.126.net/old.mp3' });
  const active = resolve('22774556');
  const url = 'https://m801.music.126.net/current.mp3';
  client.reply({ type: 'TONGPIN_NETEASE_PUBLIC_AUDIO_RESULT', requestId, url });
  assert.equal(await active, url);
});

test('the mobile transport forwards only the bounded production connector request', () => {
  const client = load();
  const results = [];
  const capture = response => results.push(JSON.parse(JSON.stringify(response)));
  client.send('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', client.message, capture);
  client.send(extensionId, { ...client.message, keyId: 'different' }, capture);
  client.send(extensionId, { ...client.message, url: 'https://example.test/' }, capture);
  client.send(extensionId, client.message, capture);
  assert.deepEqual(client.calls, [{ requestId, ...client.message }]);
  assert.deepEqual(results.map(result => result.error.code), ['INVALID_REQUEST', 'INVALID_REQUEST', 'BUSY']);
  client.reply({ requestId: flowId, envelope });
  assert.equal(results.length, 3);
  client.reply({ requestId, envelope: { ...envelope, cookieValue: 'must-not-be-forwarded' } });
  assert.deepEqual(results[3], { envelope });
});

test('an expired native reply cannot complete the page request', () => {
  const client = load();
  let result;
  client.send(extensionId, client.message, value => { result = value; });
  client.setTime(client.message.expiresAt);
  client.reply({ requestId, envelope });
  assert.equal(result.error.code, 'EXPIRED');
});

test('Android moves the provider login into the account panel and requires a user click', () => {
  for (const android of [false, true]) {
    const buttons = [];
    const hint = { textContent: 'Desktop instructions' };
    const actions = { querySelector: selector => selector === '.pa-scan-hint' ? hint : buttons[0], prepend: button => buttons.unshift(button) };
    const content = { querySelector: selector => selector === '.pa-browser-connect' ? actions : null };
    const dialog = { querySelector: () => content };
    const observers = new Map();
    const client = load({ android,
      document: {
        body: {}, querySelector: () => dialog,
        createElement: () => ({ dataset: {}, style: {}, addEventListener(_name, callback) { this.click = callback; } }),
      },
      MutationObserver: class {
        constructor(callback) { this.callback = callback; }
        observe(target) { observers.set(target, this.callback); }
      },
    });
    observers.get(content)();
    assert.equal(buttons.length, android ? 1 : 0);
    if (!android) continue;
    buttons[0].click({ isTrusted: false });
    assert.deepEqual(client.calls, []);
    buttons[0].click({ isTrusted: true });
    assert.deepEqual(client.calls, [{ type: 'TONGPIN_NETEASE_OPEN_LOGIN', version: 1 }]);
  }
});
