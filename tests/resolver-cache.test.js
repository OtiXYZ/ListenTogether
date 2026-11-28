import test from 'node:test';
import assert from 'node:assert/strict';
import { ResolverCache } from '../server/resolver-cache.js';

const identity = { sidHash: 'owner', platform: 'qq', trackId: 'qq:track', quality: 'auto', authFingerprint: 'auth-one' };
const resource = (time = 1000) => ({ url: 'https://aqqmusic.tc.qq.com/fixture.flac?vkey=private-fixture', kind: 'full', expiresAt: time + 120_000, quality: { level: 'lossless' } });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const turn = () => new Promise(resolve => setImmediate(resolve));

test('resolver cache coalesces inflight work and isolates owner, platform, song, target and authorization', async () => {
  const cache = new ResolverCache({ now: () => 1000 });
  const pending = deferred(); let calls = 0;
  const load = async () => { calls++; await pending.promise; return resource(); };
  const first = cache.resolve(identity, load), same = cache.resolve(identity, load);
  await turn(); assert.equal(calls, 1);
  pending.resolve();
  const [a, b] = await Promise.all([first, same]);
  a.quality.level = 'changed'; assert.equal(b.quality.level, 'lossless');
  await cache.resolve(identity, load); assert.equal(calls, 1);
  for (const update of [{ sidHash: 'other' }, { platform: 'netease' }, { trackId: 'qq:other' }, { quality: 'standard' }, { authFingerprint: 'auth-two' }]) await cache.resolve({ ...identity, ...update }, load);
  assert.equal(calls, 6);
});

test('cache expires before signatures and never invents a missing or short lifetime', async () => {
  let time = 1000, calls = 0;
  const cache = new ResolverCache({ now: () => time, safetyMs: 30_000 });
  const load = () => { calls++; return resource(1000); };
  await cache.resolve(identity, load);
  time = 90_999; await cache.resolve(identity, load); assert.equal(calls, 1);
  time = 91_000; await cache.resolve(identity, load); assert.equal(calls, 2);
  for (const expiresAt of [undefined, time + 5000, NaN]) {
    const key = { ...identity, trackId: String(expiresAt) }; const before = calls;
    const noCache = () => { calls++; return { ...resource(time), expiresAt }; };
    await cache.resolve(key, noCache); await cache.resolve(key, noCache);
    assert.equal(calls, before + 2);
  }
});

test('cache bounds stored entries and retries failures only after exponential backoff', async () => {
  let time = 1000, calls = 0;
  const cache = new ResolverCache({ now: () => time, maxEntries: 2 });
  const fail = () => { calls++; throw Object.assign(new Error('固定平台拒绝'), { name: 'ProviderError', code: 'AUDIO_UNAVAILABLE', status: 422 }); };
  await assert.rejects(cache.resolve(identity, fail));
  await assert.rejects(cache.resolve(identity, fail)); assert.equal(calls, 1);
  time += 2000; await assert.rejects(cache.resolve(identity, fail)); assert.equal(calls, 2);
  time += 2000; await assert.rejects(cache.resolve(identity, fail)); assert.equal(calls, 2);
  time += 2000; await assert.rejects(cache.resolve(identity, fail)); assert.equal(calls, 3);
  for (let i = 0; i < 5; i++) await cache.resolve({ ...identity, trackId: String(i) }, () => resource(time));
  assert.equal(cache.entries.size, 2);
});

test('bounded concurrency and queue refuse excess work without contacting a provider', async () => {
  const cache = new ResolverCache({ now: () => 1000, concurrency: 1, maxQueued: 1 });
  const pending = deferred(); let calls = 0;
  const load = async () => { calls++; await pending.promise; return resource(); };
  const first = cache.resolve(identity, load);
  const second = cache.resolve({ ...identity, trackId: 'second' }, load);
  await assert.rejects(cache.resolve({ ...identity, trackId: 'third' }, load), error => error.code === 'RESOLVER_BUSY');
  assert.equal(calls, 1); pending.resolve(); await Promise.all([first, second]); assert.equal(calls, 2);
});

test('account invalidation aborts old work and prevents both return and late cache refill', async () => {
  const cache = new ResolverCache({ now: () => 1000 });
  const pending = deferred(); let oldSignal;
  const old = cache.resolve(identity, async ({ signal }) => { oldSignal = signal; await pending.promise; return resource(); });
  await turn(); cache.invalidate(identity.sidHash, identity.platform);
  await assert.rejects(old, error => error.code === 'RESOLVE_AUTH_CHANGED');
  assert.equal(oldSignal.aborted, true); pending.resolve(); await turn();
  assert.equal(cache.entries.size, 0);
  let calls = 0; await cache.resolve(identity, () => { calls++; return resource(); }); assert.equal(calls, 1);
});

test('one cancelled subscriber cannot cancel the shared resolver needed by another device', async () => {
  const cache = new ResolverCache({ now: () => 1000 }); const pending = deferred();
  const controller = new AbortController(); let sharedSignal;
  const load = async ({ signal }) => { sharedSignal = signal; await pending.promise; return resource(); };
  const cancelled = cache.resolve({ ...identity, signal: controller.signal }, load);
  const waiting = cache.resolve(identity, load); await turn(); controller.abort();
  await assert.rejects(cancelled, error => error.code === 'REQUEST_ABORTED');
  assert.equal(sharedSignal.aborted, false); pending.resolve(); assert.equal((await waiting).kind, 'full');
});

test('deadline bounds the response while a fetch ignoring abort retains its concurrency slot', async () => {
  const cache = new ResolverCache({ now: () => 1000, concurrency: 1, maxQueued: 0, timeoutMs: 15 });
  const pending = deferred(); let signal;
  await assert.rejects(cache.resolve(identity, async options => { signal = options.signal; await pending.promise; return resource(); }), error => error.code === 'RESOLVER_TIMEOUT');
  assert.equal(signal.aborted, true); assert.equal(cache.active, 1);
  await assert.rejects(cache.resolve({ ...identity, trackId: 'other' }, () => assert.fail('must not start')), error => error.code === 'RESOLVER_BUSY');
  pending.resolve(); await turn(); assert.equal(cache.active, 0);
  await assert.rejects(cache.resolve(identity, () => assert.fail('late success must not replace failure backoff')), error => error.code === 'RESOLVER_TIMEOUT');
});

test('media refresh replaces only the cached URL and joins a concurrent refresh', async () => {
  let now = 100;
  const cache = new ResolverCache({ now: () => now });
  const query = { sidHash: 'device', platform: 'netease', trackId: 'netease:1', quality: 'auto', authFingerprint: 'account' };
  const address = name => ({ kind: 'full', url: 'https://audio.example.invalid/' + name, expiresAt: 200_000 });
  assert.deepEqual(await cache.resolve(query, () => address('first')), address('first'));
  const other = { ...query, trackId: 'netease:2' };
  await cache.resolve(other, () => address('other'));
  const forced = { ...query, refresh: true };
  let complete;
  const refreshed = cache.resolve(forced, () => new Promise(resolve => { complete = resolve; }));
  const joined = cache.resolve(forced, () => assert.fail('parallel recovery should join'));
  await Promise.resolve();
  complete(address('second'));
  assert.deepEqual(await refreshed, address('second'));
  assert.deepEqual(await joined, address('second'));
  assert.deepEqual(await cache.resolve(forced, () => assert.fail('refresh cooldown')), address('second'));
  assert.deepEqual(await cache.resolve(other, () => assert.fail('evicted unrelated source')), address('other'));
  now += 2100;
  assert.deepEqual(await cache.resolve(forced, () => address('third')), address('third'));
});
