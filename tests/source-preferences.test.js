import test from 'node:test';
import assert from 'node:assert/strict';
import { SourcePreferences, networkClass, preferences, sourcePlan, selectSource } from '../public/source-preferences.js';

function option(platform, sourceId, quality = {}) {
  return { id: platform + ':' + sourceId, platform, sourceId, title: 'Fixture', artist: 'Fixture', duration: 200,
    availability: 'available', quality };
}
const current = option('netease', '1', { bitrate: 320000 });
const qq = option('qq', 'alt', { bitrate: 128000 });
const kugou = option('kugou', 'A'.repeat(32), { lossless: true, level: 'lossless' });
const bodian = option('bodian', '2');
const bilibili = option('bilibili', 'BV1234567890');
const state = { current, currentId: current.id, playbackScope: 'room', members: [{}, {}] };
function plan(mode, rows, changes = {}) {
  return sourcePlan({ state, rows, preference: preferences({ mode }),
    timings: new Map(), failed: new Set(), ...changes });
}

test('enabled platforms can each lead, but catalog labels, wrong versions, availability and trials gate eligibility', () => {
  const rows = [current, qq, kugou, bodian, bilibili];
  assert.deepEqual(preferences({ order: ['bodian', 'qq'] }).order, ['qq', 'netease', 'kugou', 'bilibili']);
  assert.ok(!plan('quality', rows).options.includes(bodian));
  for (const key of ['netease', 'qq', 'kugou', 'bilibili']) {
    const preference = preferences({ mode: 'order', order: [key, key, 'fake'] });
    assert.equal(preference.order.length, 4);
    assert.equal(plan('order', rows, { preference }).options[0].platform, key);
  }
  assert.deepEqual(plan('quality', [{ ...bodian, catalogOnly: true }, { ...qq, duration: 181 },
    { ...qq, title: 'Fixture (Live)' }, { ...qq, artist: 'Other' },
    { ...kugou, availability: 'unverified' }, { ...bilibili, availability: 'unavailable' }, current]).options, [current]);
});

test('issued quality beats requested level, limited streams and unknown rates do not win traffic comparisons', () => {
  const limited = { ...qq, requestedQuality: 'hires', vip: true };
  assert.equal(plan('quality', [limited, current, kugou]).options[0], kugou);
  assert.equal(plan('quality', [limited, current]).options[0], current);
  assert.equal(plan('data', [bodian, current, limited, kugou]).options[0], limited);
  assert.equal(plan('data', [current, { ...qq, quality: { bitrate: 0 } }]).options[0], current);
});

test('room counts need complete confirmation and current membership, never override personal eligibility', () => {
  const coverage = { confirmed: 2, unknown: 0, unavailable: 0, total: 2 };
  const confirmed = { ...qq, coverage };
  assert.equal(plan('room', [current, confirmed]).options[0], confirmed);
  for (const patch of [{ total: 1 }, { unknown: 1 }, { unavailable: 1 }, { confirmed: 1 }, { total: '2' }]) {
    const result = plan('room', [current, { ...qq, coverage: { ...coverage, ...patch } }]);
    assert.equal(result.options[0], current);
    assert.match(result.reason, /缺少/);
  }
  assert.deepEqual(plan('room', [current, { ...confirmed, availability: 'unavailable' }]).options, [current]);
  assert.equal(plan('room', [current, confirmed], { state: { ...state, playbackScope: 'solo' } }).options[0], current);
});

test('startup samples are local, scoped by network and never let unknown beat a known time', async () => {
  const prefs = new SourcePreferences(null);
  prefs.save({ mode: 'speed' });
  const wifi = networkClass({ type: 'wifi', effectiveType: '4g' });
  const cell = networkClass({ type: 'cellular', effectiveType: '3g' });
  assert.notEqual(wifi, cell);
  prefs.record(wifi, 'qq', 140);
  prefs.record(cell, 'qq', 5000);
  prefs.record(wifi, 'qq', NaN);
  assert.equal(prefs.samples.get(wifi + ':qq'), 140);
  assert.equal(prefs.samples.get(cell + ':qq'), 5000);
  const timings = new Map([['qq', 140], ['netease', 250]]);
  assert.equal(plan('speed', [bodian, current, qq], { timings }).options[0], qq);
  assert.equal(plan('speed', [bodian, current, qq]).options[0], current);
  prefs.record(networkClass(), 'qq', 25);
  const selected = await selectSource({ state, preferences: prefs, failed: new Set(),
    request: { signal: new AbortController().signal }, client: { songVersions: async () => [qq, kugou] },
    resolve: async () => ({ kind: 'full' }), resolveOriginal: async () => ({ kind: 'full' }) });
  assert.equal(selected.option.id, qq.id);
  assert.match(selected.reason, /25 ms/);
});

test('storage is bounded per account and device, rejects transient identifiers and supports clear/reset', () => {
  const memory = new Map();
  const storage = { getItem: key => memory.get(key), setItem: (key, value) => memory.set(key, value) };
  const prefs = new SourcePreferences(storage, 'a');
  prefs.save({ mode: 'order', order: ['qq'], remember: true });
  assert.ok(prefs.pin(current.id, qq.id));
  assert.equal(prefs.pin(current.id, 'qq:test?url=invalid'), false);
  assert.equal(prefs.pin('wrong:4', qq.id), false);
  assert.deepEqual(new SourcePreferences(storage, 'a').value, prefs.value);
  assert.deepEqual(new SourcePreferences(storage, 'b').value, preferences());
  const otherDevice = new Map();
  const second = new SourcePreferences({
    getItem: key => otherDevice.get(key), setItem: (key, value) => otherDevice.set(key, value),
  }, 'a');
  assert.deepEqual(second.value, preferences());
  second.save({ mode: 'room' });
  assert.deepEqual(new SourcePreferences(storage, 'a').value, prefs.value);
  assert.deepEqual(new SourcePreferences(null, 'a').value, preferences());
  assert.equal(new SourcePreferences(storage).save({ mode: 'quality' }), false);
  for (let i = 1; i < 205; i++) prefs.pin('netease:' + i, qq.id);
  assert.equal(Object.keys(prefs.value.pins).length, 200);
  assert.equal(prefs.value.pins[current.id], undefined);
  assert.deepEqual(Object.keys(JSON.parse(memory.get(prefs.key))).sort(), ['mode','order','pins','remember']);
  prefs.save({ pins: {} });
  assert.equal(prefs.value.mode, 'order');
  prefs.save(preferences());
  assert.deepEqual(new SourcePreferences(storage, 'a').value, preferences());
  memory.set(prefs.key, 'bad JSON');
  assert.equal(new SourcePreferences(storage, 'a').value.mode, 'default');
  assert.equal(new SourcePreferences({ setItem() { throw new Error(); } }, 'x').save({ mode: 'room' }), false);
});

test('source settings bind the current stable id, prevent stale writes and support forget, clear and reset', async t => {
  const { JSDOM } = await import('jsdom');
  const { openSourcePreferences } = await import('../public/source-preferences-ui.js');
  const dom = new JSDOM('<dialog open></dialog>', { url: 'http://127.0.0.1' });
  t.after(() => dom.window.close());
  const dialog = dom.window.document.querySelector('dialog');
  const prefs = new SourcePreferences(dom.window.localStorage, 'fixture');
  const player = { sourcePreferences: prefs, getStatus: () => ({
    currentId: current.id, kind: 'full', state: 'playing', resolvedTrackId: qq.id, resolvedPlatform: 'qq',
  }) };
  let snapshot = { ...state, user: { username: 'fixture' } };
  const open = () => openSourcePreferences({
    player, getState: () => snapshot, dialogHeader: () => '',
    openDialog: (_, Content) => { dialog.innerHTML = Content; return dialog; },
  });
  const button = action => dialog.querySelector('[data-source="' + action + '"]');
  open();
  button('pin').click();
  assert.equal(prefs.value.pins[current.id], qq.id);
  button('pin').click();
  assert.deepEqual(prefs.value.pins, {});
  prefs.pin(current.id, current.id);
  open();
  button('clear').click();
  assert.deepEqual(prefs.value.pins, {});
  const select = dialog.querySelector('select');
  for (const key of ['order', 'quality', 'room', 'speed', 'data']) {
    select.value = key;
    select.dispatchEvent(new dom.window.Event('change'));
    assert.equal(prefs.value.mode, key);
  }
  button('reset').click();
  assert.deepEqual(prefs.value, preferences());
  snapshot = { ...snapshot, currentId: 'netease:9' };
  button('pin').click();
  assert.deepEqual(prefs.value.pins, {});
  snapshot = { ...snapshot, user: { username: 'other' } };
  select.value = 'quality';
  select.dispatchEvent(new dom.window.Event('change'));
  assert.deepEqual(prefs.value, preferences());
});

test('retired services in saved preferences and older search results are skipped', async () => {
  const prefs = new SourcePreferences(null);
  prefs.save({ mode: 'order', order: ['apple', 'kugou'], pins: { 'netease:1': 'apple:2', 'qq:alt': kugou.id } });
  assert.equal(prefs.value.order[0], 'kugou');
  assert.ok(!prefs.value.order.includes('apple'));
  assert.deepEqual(prefs.value.pins, { 'qq:alt': kugou.id });
  const rows = [option('apple', '2'), kugou];
  assert.deepEqual(plan('order', rows, { preference: prefs.value }).options, [kugou]);
  const choose = overrides => selectSource({
    preferences: prefs, state, failed: new Set(), request: { signal: new AbortController().signal, quality: 'auto' },
    resolveOriginal: async () => ({ kind: 'full' }), ...overrides,
  });
  await assert.rejects(choose({ client: { songVersions: async () => { throw Object.assign(new Error(), { status: 401 }); } } }), { status: 401 });
});

test('a late quality downgrade, unsupported FLAC or failed full grant cannot outrank an issued original', async () => {
  const prefs = new SourcePreferences(null);
  prefs.save({ mode: 'quality' });
  const full = { kind: 'full', quality: current.quality };
  const high = { ...kugou, quality: { lossless: true, format: 'flac', level: 'hires' } };
  const choose = (grant, supportsFlac) => selectSource({
    state, preferences: prefs, failed: new Set(), client: { songVersions: async () => [high] },
    request: { signal: new AbortController().signal, quality: 'auto', supportsFlac },
    resolveOriginal: async () => full, resolve: grant,
  });
  for (const result of [{ kind: 'preview' }, { ...full, quality: { bitrate: 96000 } }, { ...full, shared: true }]) {
    assert.equal((await choose(async () => result, true)).source, full);
  }
  let attempts = 0;
  assert.equal((await choose(async () => { attempts++; return full; }, false)).source, full);
  assert.equal(attempts, 0);
});


test('an unavailable personal original, an authorization rotation and a pinned lower tier use separate decision paths', async () => {
  const prefs = new SourcePreferences(null);
  prefs.save({ mode: 'quality' });
  prefs.pin(current.id, qq.id);
  const request = { signal: new AbortController().signal, quality: 'auto' };
  const choose = overrides => selectSource({
    client: { songVersions: async () => [qq, kugou] }, state, request, preferences: prefs, failed: new Set(),
    resolveOriginal: async () => ({ kind: 'full', quality: current.quality }),
    resolve: async row => ({ kind: 'full', quality: row.quality }),
    ...overrides,
  });
  assert.equal((await choose()).option.id, qq.id);
  const fallback = await choose({ resolve: async row => {
    if (row.id === qq.id) throw Object.assign(new Error(), { status: 403 });
    return { kind: 'full', quality: row.quality };
  } });
  assert.equal(fallback.option.id, kugou.id);
  assert.equal(prefs.value.pins[current.id], qq.id);
  await assert.rejects(choose({ resolve: async () => {
    throw Object.assign(new Error(), { code: 'RESOLVE_AUTH_CHANGED' });
  } }), { code: 'RESOLVE_AUTH_CHANGED' });
  prefs.save({ pins: {} });
  assert.equal((await choose({ resolveOriginal: async () => ({ kind: 'preview' }) })).option.id, kugou.id);
});
