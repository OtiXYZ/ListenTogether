import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, webcrypto } from 'node:crypto';
import { NetEaseBrowserBridge } from '../server/netease-browser-bridge.js';

const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
const spki = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
const publicKey = await webcrypto.subtle.importKey('spki', spki, { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
const owner = { sidHash: 'a'.repeat(64), expiresAt: 1_000_000 };
const other = { sidHash: 'b'.repeat(64), expiresAt: 1_000_000 };
const fakeCookie = 'only-a-test-session-value';
const flush = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const code = expected => error => error.code === expected && error.publicMessage === error.message && !Object.hasOwn(error, 'cause');

async function seal(issued, { plaintext = {}, aad = {}, iv = randomBytes(12), keyBytes = randomBytes(32) } = {}) {
  const key = await webcrypto.subtle.importKey('raw', keyBytes, 'AES-GCM', false, ['encrypt']);
  const content = { flowId: issued.flowId, nonce: issued.nonce, cookieValue: fakeCookie, ...plaintext };
  const additionalData = new TextEncoder().encode(JSON.stringify({ version: 1, origin: 'https://otisuki.xyz', path: '/music/', platform: 'netease', flowId: issued.flowId, ...aad }));
  const ciphertext = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData, tagLength: 128 }, key, new TextEncoder().encode(JSON.stringify(content)));
  const wrappedKey = await webcrypto.subtle.encrypt('RSA-OAEP', publicKey, keyBytes);
  return { version: 1, keyId: issued.keyId, wrappedKey: Buffer.from(wrappedKey).toString('base64'), iv: Buffer.from(iv).toString('base64'), ciphertext: Buffer.from(ciphertext).toString('base64') };
}

function fixture(t, changes = {}) {
  let now = 1000;
  const commits = [];
  let grant = 'previous-grant';
  const bridge = new NetEaseBrowserBridge({ privateKey, now: () => now, verifyCookie: async () => ({ nickname: 'Music Friend' }), ...changes });
  t.after(() => bridge.close());
  const options = { validateOwner: async () => true, commit: (cookie, profile) => { commits.push({ cookie, profile }); grant = cookie; } };
  return { bridge, commits, options, grant: () => grant, setNow: value => { now = value; } };
}

test('bridge accepts private KeyObjects and PEM and derives only public key identifiers', t => {
  const f = fixture(t);
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const second = new NetEaseBrowserBridge({ privateKey: pem, verifyCookie: async () => ({}), now: () => 1000 });
  t.after(() => second.close());
  const fingerprint = createHash('sha256').update(spki).digest('hex');
  const extensionId = fingerprint.slice(0, 32).replace(/[0-9a-f]/g, digit => String.fromCharCode(97 + Number.parseInt(digit, 16)));
  assert.equal(f.bridge.keyId, fingerprint.slice(0, 16));
  assert.equal(f.bridge.extensionId, extensionId);
  assert.equal(second.extensionId, extensionId);
  assert.match(extensionId, /^[a-p]{32}$/);
  assert.doesNotMatch(JSON.stringify(f.bridge), /PRIVATE KEY|previous-grant/);
});

test('a browser WebCrypto envelope verifies then commits once without exposing the cookie', async t => {
  const observed = [];
  const f = fixture(t, { verifyCookie: async (cookie, { signal }) => {
    assert.equal(signal.aborted, false);
    observed.push(cookie);
    return { nickname: '\u0000 Music Friend\n', cookie: 'never-public' };
  } });
  const issued = f.bridge.issue(owner);
  assert.deepEqual(Object.keys(issued).sort(), ['expiresAt', 'extensionId', 'flowId', 'keyId', 'nonce']);
  assert.match(issued.flowId, /^[0-9a-f-]{36}$/);
  assert.match(issued.nonce, /^[A-Za-z0-9_-]{43}$/);
  const result = await f.bridge.complete(owner, { flowId: issued.flowId, envelope: await seal(issued) }, f.options);
  assert.deepEqual(observed, [`MUSIC_U=${fakeCookie}`]);
  assert.deepEqual(f.commits, [{ cookie: `MUSIC_U=${fakeCookie}`, profile: { nickname: 'Music Friend' } }]);
  assert.deepEqual(result, { state: 'authorized', nickname: 'Music Friend' });
  assert.doesNotMatch(JSON.stringify(result), /MUSIC_U|test-session|nonce|never-public/);
});

test('issue is fresh and owner-bound with a maximum 120 second lifetime', t => {
  const f = fixture(t, { ttl: 999_999 });
  const first = f.bridge.issue(owner);
  const second = f.bridge.issue(other);
  assert.notEqual(first.flowId, second.flowId);
  assert.notEqual(first.nonce, second.nonce);
  assert.equal(first.expiresAt, 121_000);
  const shortOwner = f.bridge.issue({ sidHash: 'c'.repeat(64), expiresAt: 1500 });
  assert.equal(shortOwner.expiresAt, 1500);
  for (const invalid of [null, {}, { ...owner, sidHash: 'invalid' }, { ...owner, expiresAt: 1000 }, { ...owner, expiresAt: Infinity }]) {
    assert.throws(() => f.bridge.issue(invalid), code('NETEASE_BRIDGE_OWNER_INVALID'));
  }
});

test('a different session cannot consume or cancel the legitimate owner flow', async t => {
  const f = fixture(t);
  const issued = f.bridge.issue(owner);
  const input = { flowId: issued.flowId, envelope: await seal(issued) };
  await assert.rejects(f.bridge.complete(other, input, f.options), code('NETEASE_BRIDGE_INVALID'));
  f.bridge.cancel(other, issued.flowId);
  assert.equal((await f.bridge.complete(owner, input, f.options)).state, 'authorized');
  assert.equal(f.commits.length, 1);
});

test('bridge requires explicit direct-origin configuration and binds completion and AAD to it', async t => {
  const directOrigin = 'https://music-direct.otisuki.xyz';
  const canonicalOnly = fixture(t);
  assert.equal(canonicalOnly.bridge.supportsOrigin(directOrigin), false);
  assert.throws(() => canonicalOnly.bridge.issue(owner, { origin: directOrigin }), code('NETEASE_BRIDGE_INVALID'));

  const f = fixture(t, { directOrigin });
  assert.equal(f.bridge.supportsOrigin(directOrigin), true);
  assert.throws(() => f.bridge.issue(owner, { origin: `${directOrigin}.invalid` }), code('NETEASE_BRIDGE_INVALID'));
  const issued = f.bridge.issue(owner, { origin: directOrigin });
  const payload = { flowId: issued.flowId, envelope: await seal(issued, { aad: { origin: directOrigin } }) };
  await assert.rejects(f.bridge.complete(owner, payload, f.options), code('NETEASE_BRIDGE_INVALID'));
  f.bridge.cancel(owner, issued.flowId);
  assert.equal(f.commits.length, 0);
  assert.equal((await f.bridge.complete(owner, payload, { ...f.options, origin: directOrigin })).state, 'authorized');

  const wrongEnvelope = f.bridge.issue(owner, { origin: directOrigin });
  await assert.rejects(f.bridge.complete(owner, { flowId: wrongEnvelope.flowId, envelope: await seal(wrongEnvelope) },
    { ...f.options, origin: directOrigin }), code('NETEASE_BRIDGE_INVALID'));
  assert.equal(f.commits.length, 1);
});

test('consumption is atomic before verification and subsequent replays never commit', async t => {
  const verification = deferred();
  const f = fixture(t, { verifyCookie: () => verification.promise });
  const issued = f.bridge.issue(owner);
  const input = { flowId: issued.flowId, envelope: await seal(issued) };
  const first = f.bridge.complete(owner, input, f.options);
  await assert.rejects(f.bridge.complete(owner, input, f.options), code('NETEASE_BRIDGE_USED'));
  verification.resolve({});
  assert.deepEqual(await first, { state: 'authorized' });
  await assert.rejects(f.bridge.complete(owner, input, f.options), code('NETEASE_BRIDGE_INVALID'));
  assert.equal(f.commits.length, 1);
});

for (const action of ['cancel', 'revoke', 'close', 'new-issue', 'signal']) {
  test(`a ${action} during verification immediately invalidates a late result`, async t => {
    const verification = deferred();
    let forwarded;
    const f = fixture(t, { verifyCookie: (_cookie, { signal }) => { forwarded = signal; return verification.promise; } });
    const issued = f.bridge.issue(owner);
    const signal = new AbortController();
    const operation = f.bridge.complete(owner, { flowId: issued.flowId, envelope: await seal(issued) }, { ...f.options, signal: signal.signal });
    const checked = assert.rejects(operation, code('NETEASE_BRIDGE_CANCELLED'));
    await flush();
    assert.ok(forwarded);
    if (action === 'cancel') f.bridge.cancel(owner, issued.flowId);
    if (action === 'revoke') f.bridge.revoke(owner);
    if (action === 'close') f.bridge.close();
    if (action === 'new-issue') f.bridge.issue(owner);
    if (action === 'signal') signal.abort(new Error('untrusted cancellation details'));
    await checked;
    assert.equal(forwarded.aborted, true);
    verification.resolve({ nickname: 'Too late' });
    await flush();
    assert.equal(f.commits.length, 0);
    assert.equal(f.grant(), 'previous-grant');
  });
}

test('an older cancelled completion cannot remove a newer intent', async t => {
  const firstVerification = deferred();
  let calls = 0;
  const f = fixture(t, { verifyCookie: () => ++calls === 1 ? firstVerification.promise : Promise.resolve({}) });
  const first = f.bridge.issue(owner);
  const old = f.bridge.complete(owner, { flowId: first.flowId, envelope: await seal(first) }, f.options);
  const rejected = assert.rejects(old, code('NETEASE_BRIDGE_CANCELLED'));
  await flush();
  const current = f.bridge.issue(owner);
  await rejected;
  firstVerification.resolve({});
  await flush();
  assert.equal((await f.bridge.complete(owner, { flowId: current.flowId, envelope: await seal(current) }, f.options)).state, 'authorized');
  assert.equal(f.commits.length, 1);
});

test('abort before consumption makes no verification call and does not burn another valid attempt', async t => {
  let calls = 0;
  const f = fixture(t, { verifyCookie: async () => { ++calls; return {}; } });
  const issued = f.bridge.issue(owner);
  const input = { flowId: issued.flowId, envelope: await seal(issued) };
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(f.bridge.complete(owner, input, { ...f.options, signal: controller.signal }), code('NETEASE_BRIDGE_CANCELLED'));
  assert.equal(calls, 0);
  await f.bridge.complete(owner, input, f.options);
  assert.equal(calls, 1);
});

test('overall expiry stops a verifier that ignores its signal and never replaces the grant', async t => {
  let forwarded;
  const f = fixture(t, { ttl: 15, verifyCookie: (_cookie, { signal }) => { forwarded = signal; return new Promise(() => {}); } });
  const issued = f.bridge.issue(owner);
  await assert.rejects(f.bridge.complete(owner, { flowId: issued.flowId, envelope: await seal(issued) }, f.options), code('NETEASE_BRIDGE_EXPIRED'));
  assert.equal(forwarded.aborted, true);
  assert.equal(f.commits.length, 0);
  assert.equal(f.grant(), 'previous-grant');
});

test('a wall-clock rollback cannot extend an in-flight verification beyond the configured bound', async t => {
  const f = fixture(t, { ttl: 15, verifyCookie: () => new Promise(() => {}) });
  const issued = f.bridge.issue(owner);
  const envelope = await seal(issued);
  f.setNow(0);
  const operation = f.bridge.complete(owner, { flowId: issued.flowId, envelope }, f.options);
  let watchdog;
  try {
    const outcome = await Promise.race([
      operation.then(result => ({ result }), error => ({ error })),
      new Promise(resolve => { watchdog = setTimeout(() => resolve({ delayed: true }), 70); }),
    ]);
    assert.equal(outcome.delayed, undefined, 'a backwards wall clock must not increase the maximum verification wait');
    assert.equal(outcome.error?.code, 'NETEASE_BRIDGE_EXPIRED');
    assert.equal(f.grant(), 'previous-grant');
  } finally {
    clearTimeout(watchdog);
  }
});

test('an expired unused flow and an owner check that exceeds the deadline cannot commit', async t => {
  const f = fixture(t);
  const expired = f.bridge.issue(owner);
  f.setNow(expired.expiresAt);
  await assert.rejects(f.bridge.complete(owner, { flowId: expired.flowId, envelope: await seal(expired) }, f.options), code('NETEASE_BRIDGE_EXPIRED'));
  assert.equal(f.commits.length, 0);
  const bounded = fixture(t, { ttl: 15 });
  const issued = bounded.bridge.issue(owner);
  await assert.rejects(bounded.bridge.complete(owner, { flowId: issued.flowId, envelope: await seal(issued) }, { ...bounded.options, validateOwner: () => new Promise(() => {}) }), code('NETEASE_BRIDGE_EXPIRED'));
  assert.equal(bounded.grant(), 'previous-grant');
});

test('an owner expiring while verification runs cannot commit', async t => {
  const verification = deferred();
  const f = fixture(t, { verifyCookie: () => verification.promise });
  const shortOwner = { ...owner, expiresAt: 1100 };
  const issued = f.bridge.issue(shortOwner);
  const operation = f.bridge.complete(shortOwner, { flowId: issued.flowId, envelope: await seal(issued) }, f.options);
  f.setNow(1101);
  verification.resolve({});
  await assert.rejects(operation, code('NETEASE_BRIDGE_EXPIRED'));
  assert.equal(f.commits.length, 0);
});

test('a final owner check failing or being cancelled never overwrites a previous grant', async t => {
  const f = fixture(t);
  const invalid = f.bridge.issue(owner);
  await assert.rejects(f.bridge.complete(owner, { flowId: invalid.flowId, envelope: await seal(invalid) }, { ...f.options, validateOwner: async () => false }), code('NETEASE_BRIDGE_OWNER_INVALID'));
  assert.equal(f.grant(), 'previous-grant');
  const pending = deferred();
  let validating;
  const began = new Promise(resolve => { validating = resolve; });
  const issued = f.bridge.issue(owner);
  const operation = f.bridge.complete(owner, { flowId: issued.flowId, envelope: await seal(issued) }, { ...f.options, validateOwner: () => { validating(); return pending.promise; } });
  const checked = assert.rejects(operation, code('NETEASE_BRIDGE_CANCELLED'));
  await began;
  f.bridge.revoke(owner);
  await checked;
  pending.resolve(true);
  await flush();
  assert.equal(f.commits.length, 0);
  assert.equal(f.grant(), 'previous-grant');
});

test('verification and final-validation exception details never escape publicly', async t => {
  const secret = `MUSIC_U=${fakeCookie}; private-service-details`;
  for (const stage of ['verify', 'validate']) {
    const f = fixture(t, { verifyCookie: async () => { if (stage === 'verify') throw new Error(secret); return {}; } });
    const issued = f.bridge.issue(owner);
    await assert.rejects(f.bridge.complete(owner, { flowId: issued.flowId, envelope: await seal(issued) }, { ...f.options, validateOwner: async () => { throw new Error(secret); } }), error => {
      assert.equal(error.code, 'NETEASE_BRIDGE_VERIFY_FAILED');
      assert.equal(error.publicMessage, error.message);
      assert.doesNotMatch(JSON.stringify(error), /MUSIC_U|test-session|private-service/);
      assert.equal(Object.hasOwn(error, 'cause'), false);
      return true;
    });
    assert.equal(f.grant(), 'previous-grant');
  }
});

test('nonce, flow and cookie validation reject malformed plaintext without calling the verifier', async t => {
  let calls = 0;
  const f = fixture(t, { verifyCookie: async () => { ++calls; return {}; } });
  for (const plaintext of [
    { nonce: 'x'.repeat(43) }, { nonce: 'short' }, { nonce: null }, { flowId: '00000000-0000-4000-8000-000000000000' },
    { cookieValue: '' }, { cookieValue: 'x'.repeat(4097) }, { cookieValue: 'value; other=bad' },
    { cookieValue: 'value\r\nCookie: another' }, { cookieValue: '你好' }, { cookieValue: 'value\0' },
    { cookieValue: 'has space' }, { extra: 'not-allowed' },
  ]) {
    const issued = f.bridge.issue(owner);
    const input = { flowId: issued.flowId, envelope: await seal(issued, { plaintext }) };
    await assert.rejects(f.bridge.complete(owner, input, f.options), code('NETEASE_BRIDGE_INVALID'));
    await assert.rejects(f.bridge.complete(owner, input, f.options), code('NETEASE_BRIDGE_INVALID'));
  }
  assert.equal(calls, 0);
  assert.equal(f.grant(), 'previous-grant');
});

test('version, key, strict standard base64, GCM authentication and exact AAD are required', async t => {
  let calls = 0;
  const f = fixture(t, { verifyCookie: async () => { ++calls; return {}; } });
  const mutations = [
    envelope => ({ ...envelope, version: 2 }),
    envelope => ({ ...envelope, keyId: '0'.repeat(16) }),
    envelope => ({ ...envelope, wrappedKey: Buffer.alloc(32).toString('base64') }),
    envelope => ({ ...envelope, iv: Buffer.alloc(11).toString('base64') }),
    envelope => ({ ...envelope, wrappedKey: `${envelope.wrappedKey}\n` }),
    envelope => ({ ...envelope, wrappedKey: envelope.wrappedKey.replace(/=+$/, '') }),
    envelope => ({ ...envelope, ciphertext: Buffer.alloc(16).toString('base64') }),
    envelope => { const bytes = Buffer.from(envelope.ciphertext, 'base64'); bytes[0] ^= 1; return { ...envelope, ciphertext: bytes.toString('base64') }; },
    envelope => ({ ...envelope, extra: 'not-allowed' }),
  ];
  for (const mutate of mutations) {
    const issued = f.bridge.issue(owner);
    await assert.rejects(f.bridge.complete(owner, { flowId: issued.flowId, envelope: mutate(await seal(issued)) }, f.options), code('NETEASE_BRIDGE_INVALID'));
  }
  for (const aad of [{ origin: 'https://elsewhere.test' }, { path: '/' }, { platform: 'qq' }, { flowId: 'different-flow' }]) {
    const issued = f.bridge.issue(owner);
    await assert.rejects(f.bridge.complete(owner, { flowId: issued.flowId, envelope: await seal(issued, { aad }) }, f.options), code('NETEASE_BRIDGE_INVALID'));
  }
  assert.equal(calls, 0);
  assert.equal(f.grant(), 'previous-grant');
});

test('OAEP SHA-1 and AES-128 envelopes cannot downgrade the required cryptographic parameters', async t => {
  const f = fixture(t);
  const issued = f.bridge.issue(owner);
  const keyBytes = randomBytes(32);
  const envelope = await seal(issued, { keyBytes });
  const sha1Key = await webcrypto.subtle.importKey('spki', spki, { name: 'RSA-OAEP', hash: 'SHA-1' }, false, ['encrypt']);
  envelope.wrappedKey = Buffer.from(await webcrypto.subtle.encrypt('RSA-OAEP', sha1Key, keyBytes)).toString('base64');
  await assert.rejects(f.bridge.complete(owner, { flowId: issued.flowId, envelope }, f.options), code('NETEASE_BRIDGE_INVALID'));
  const downgraded = f.bridge.issue(owner);
  await assert.rejects(f.bridge.complete(owner, { flowId: downgraded.flowId, envelope: await seal(downgraded, { keyBytes: randomBytes(16) }) }, f.options), code('NETEASE_BRIDGE_INVALID'));
  assert.equal(f.grant(), 'previous-grant');
});

test('capacity and issuance limits are bounded and recover after the 120 second window', t => {
  const f = fixture(t);
  for (let index = 0; index < 100; index++) f.bridge.issue({ ...owner, sidHash: index.toString(16).padStart(64, '0') });
  assert.throws(() => f.bridge.issue(owner), code('NETEASE_BRIDGE_BUSY'));
  f.setNow(121_001);
  assert.ok(f.bridge.issue(owner).flowId);

  const oneOwner = fixture(t);
  for (let index = 0; index < 100; index++) oneOwner.bridge.issue(owner);
  assert.throws(() => oneOwner.bridge.issue(owner), code('NETEASE_BRIDGE_BUSY'));
  oneOwner.setNow(121_001);
  assert.ok(oneOwner.bridge.issue(owner).flowId);
});

test('closed bridges and malformed completion inputs fail with fixed public errors', async t => {
  const f = fixture(t);
  for (const input of [null, [], {}, { flowId: 'invalid', envelope: {} }]) {
    await assert.rejects(f.bridge.complete(owner, input, f.options), code('NETEASE_BRIDGE_INVALID'));
  }
  f.bridge.close();
  assert.throws(() => f.bridge.issue(owner), code('NETEASE_BRIDGE_UNAVAILABLE'));
  await assert.rejects(f.bridge.complete(owner, {}, f.options), code('NETEASE_BRIDGE_UNAVAILABLE'));
  assert.throws(() => new NetEaseBrowserBridge({ privateKey: 'not-a-key', verifyCookie: () => ({}) }), code('NETEASE_BRIDGE_UNAVAILABLE'));
});
