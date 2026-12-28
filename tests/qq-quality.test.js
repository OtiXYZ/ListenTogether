import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveTrack } from '../server/music-providers.js';
import { formatAudioQuality } from '../public/audio-player.js';

const mid = '000v8ubl4VVuEb';
const mediaMid = '001DistinctMedia';
const track = { platform: 'qq', sourceId: mid };
const json = body => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
const baseFile = { media_mid: mediaMid, size_flac: 10000000, size_320mp3: 2000000, size_128mp3: 1000000, size_96aac: 700000, size_hires: 0 };

function fixture({ file = {}, pay = { pay_play: 0 }, issue = () => false, song = {}, lifetime = { expiration: 1200 } } = {}) {
  const calls = [];
  const fetchImpl = async (url, options) => {
    assert.equal(new URL(url).origin, 'https://u.y.qq.com');
    const request = JSON.parse(new URL(url).searchParams.get('data'));
    calls.push({ request, options });
    const req = request.req_0;
    if (req.module === 'music.pf_song_detail_svr') {
      assert.deepEqual(req.param, { song_mid: mid, song_type: 0 });
      return json({ code: 0, req_0: { code: 0, data: { track_info: { mid, file: { ...baseFile, ...file }, pay, ...song } } } });
    }
    assert.equal(req.module, 'vkey.GetVkeyServer');
    assert.equal(req.method, 'CgiGetVkey');
    assert.deepEqual(req.param.songmid, [mid]);
    const filename = req.param.filename[0];
    const issued = issue(filename, req.param);
    const row = issued ? { songmid: mid, mid, filename, purl: `${filename}?vkey=fixture`, pneedbuy: 0, pneed: 0, result: 0, ...(issued === true ? {} : issued) } : { songmid: mid, filename, purl: '' };
    return json({ code: 0, req_0: { code: 0, data: { sip: ['http://aqqmusic.tc.qq.com/'], ...lifetime, testfilewifi: 'different-song.m4a', midurlinfo: [row] } } });
  };
  return { calls, fetchImpl, requested: () => calls.slice(1).map(call => call.request.req_0.param.filename[0]) };
}

test('QQ asks for the advertised FLAC using media_mid and reports the issued quality', async () => {
  const f = fixture({ issue: name => name.startsWith('F000') });
  const result = await resolveTrack(track, { fetchImpl: f.fetchImpl });
  assert.deepEqual(f.requested(), [`F000${mediaMid}.flac`]);
  assert.equal(result.url, `https://aqqmusic.tc.qq.com/F000${mediaMid}.flac?vkey=fixture`);
  assert.equal(result.kind, 'full');
  assert.deepEqual(result.quality, { level: 'lossless', label: '无损 FLAC', format: 'flac', lossless: true, bitrate: null, bitDepth: null, sampleRate: null });
  assert.equal(result.requestedQuality, 'auto');
  assert.equal(result.qualityLimited, false);
  assert.equal(f.calls.length, 2, 'only metadata requests; audio remains client-side');
});

test('QQ explicit quality targets do not prefetch higher tiers and report real fallback', async () => {
  for (const [quality, expected] of [['standard', 'M500'], ['high', 'M800'], ['lossless', 'F000']]) {
    const f = fixture({ file: { size_hires: 25000000, hires_sample: 96000, hires_bitdepth: 24 }, issue: () => true });
    const result = await resolveTrack(track, { quality, fetchImpl: f.fetchImpl });
    assert.equal(result.requestedQuality, quality);
    assert.equal(result.fallbackReason, null);
    assert.equal(f.requested().length, 1);
    assert.ok(f.requested()[0].startsWith(expected));
  }
  const fallback = fixture({ issue: filename => filename.startsWith('M500') });
  const actual = await resolveTrack(track, { quality: 'lossless', fetchImpl: fallback.fetchImpl });
  assert.equal(actual.quality.level, 'standard');
  assert.equal(actual.quality.lossless, false);
  assert.equal(actual.qualityLimited, true);
  assert.equal(typeof actual.fallbackReason, 'string');
  assert.equal(actual.availableQualities, undefined, 'advertised file sizes do not prove playback rights');
});

test('QQ Hi-Res request with no confirmed Hi-Res file falls to ordinary FLAC honestly', async () => {
  const f = fixture({ file: { size_hires: 10000000, hires_sample: 44100, hires_bitdepth: 16 }, issue: () => true });
  const result = await resolveTrack(track, { quality: 'hires', fetchImpl: f.fetchImpl });
  assert.deepEqual(f.requested(), [`F000${mediaMid}.flac`]);
  assert.equal(result.requestedQuality, 'hires');
  assert.equal(result.quality.level, 'lossless');
  assert.equal(typeof result.fallbackReason, 'string');
});

test('QQ Hi-Res requires both advertised metadata and an exact official filename URL', async () => {
  const f = fixture({ file: { size_hires: 25000000, hires_sample: 96000, hires_bitdepth: 24 }, issue: name => name.startsWith('RS01') });
  const result = await resolveTrack(track, { fetchImpl: f.fetchImpl });
  assert.deepEqual(f.requested(), [`RS01${mediaMid}.flac`]);
  assert.equal(result.quality.level, 'hires');
  assert.equal(result.quality.sampleRate, 96000);
  assert.equal(result.quality.bitDepth, 24);
  assert.equal(result.qualityLimited, false);
});

test('QQ confirmed Hi-Res depth or sample-rate elevations retain the same client label', async () => {
  for (const [hires_bitdepth, hires_sample] of [[24, 44100], [24, 48000], [16, 96000]]) {
    const f = fixture({ file: { size_hires: 25000000, hires_bitdepth, hires_sample }, issue: () => true });
    const result = await resolveTrack(track, { quality: 'hires', fetchImpl: f.fetchImpl });
    assert.deepEqual(f.requested(), [`RS01${mediaMid}.flac`]);
    assert.equal(formatAudioQuality({ state: 'paused', quality: result.quality }, { compact: true }), 'FLAC Hi-Res');
  }
});

test('QQ falls from unavailable advertised Hi-Res to FLAC and marks the limitation', async () => {
  const f = fixture({ file: { size_hires: 25000000, hires_sample: 192000, hires_bitdepth: 24 }, issue: name => name.startsWith('F000') });
  const result = await resolveTrack(track, { fetchImpl: f.fetchImpl });
  assert.deepEqual(f.requested(), [`RS01${mediaMid}.flac`, `F000${mediaMid}.flac`]);
  assert.equal(result.quality.level, 'lossless');
  assert.equal(result.quality.bitDepth, null, 'never attach the denied Hi-Res metadata to a different file');
  assert.equal(result.qualityLimited, true);
});

test('QQ defaults to available lossy audio in descending quality without calling it lossless', async () => {
  const f = fixture({ issue: name => name.startsWith('C400') });
  const result = await resolveTrack(track, { fetchImpl: f.fetchImpl });
  assert.deepEqual(f.requested(), [`F000${mediaMid}.flac`, `M800${mediaMid}.mp3`, `M500${mediaMid}.mp3`, `C400${mediaMid}.m4a`]);
  assert.equal(result.quality.lossless, false);
  assert.equal(result.quality.bitrate, 96000);
  assert.equal(result.quality.format, 'm4a');
  assert.equal(result.qualityLimited, true);
});

test('QQ standard falling to AAC 96 kbps reports the actual lower tier and limitation', async () => {
  const f = fixture({ issue: name => name.startsWith('C400') });
  const result = await resolveTrack(track, { quality: 'standard', fetchImpl: f.fetchImpl });
  assert.deepEqual(f.requested(), [`M500${mediaMid}.mp3`, `C400${mediaMid}.m4a`]);
  assert.equal(result.requestedQuality, 'standard');
  assert.equal(result.kind, 'full');
  assert.equal(result.quality.level, 'low');
  assert.equal(result.quality.bitrate, 96000);
  assert.equal(result.quality.lossless, false);
  assert.equal(result.qualityLimited, true);
  assert.equal(typeof result.fallbackReason, 'string');
});

test('QQ stops at 320 kbps when issued instead of requesting lower lossy quality', async () => {
  const f = fixture({ issue: name => name.startsWith('M800') });
  const result = await resolveTrack(track, { fetchImpl: f.fetchImpl });
  assert.deepEqual(f.requested(), [`F000${mediaMid}.flac`, `M800${mediaMid}.mp3`]);
  assert.equal(result.quality.bitrate, 320000);
  assert.equal(result.quality.lossless, false);
});

test('QQ accepts the exact songmid when the separate mid field differs', async () => {
  const f = fixture({ issue: name => name.startsWith('M500') ? { mid: '002DistinctMid' } : false });
  const result = await resolveTrack(track, { quality: 'standard', fetchImpl: f.fetchImpl });
  assert.deepEqual(f.requested(), [`M500${mediaMid}.mp3`]);
  assert.equal(result.url, `https://aqqmusic.tc.qq.com/M500${mediaMid}.mp3?vkey=fixture`);
  assert.equal(result.kind, 'full');
  assert.equal(result.quality.bitrate, 128000);
});

test('QQ uses mid as the song identity only when songmid is absent', async () => {
  const fallback = fixture({ issue: () => ({ songmid: undefined }) });
  assert.equal((await resolveTrack(track, { quality: 'standard', fetchImpl: fallback.fetchImpl })).kind, 'full');

  for (const override of [
    { songmid: '000WrongSource', mid },
    { songmid: undefined, mid: undefined },
    { songmid: undefined, mid: mediaMid },
    { songmid: null, mid },
    { songmid: '', mid },
    { songmid: 123, mid },
  ]) {
    const f = fixture({ issue: () => override });
    await assert.rejects(() => resolveTrack(track, { quality: 'standard', fetchImpl: f.fetchImpl }), error => error.code === 'AUDIO_UNAVAILABLE');
  }
});

test('QQ strict lossless mode never silently substitutes lossy audio or testfile', async () => {
  const f = fixture({ issue: name => name.startsWith('C400') });
  await assert.rejects(() => resolveTrack(track, { fetchImpl: f.fetchImpl, allowLossyFallback: false }), error => {
    assert.equal(error.code, 'LOSSLESS_UNAVAILABLE');
    assert.equal(error.status, 422);
    assert.match(error.message, /未提供这首歌的无损音源/);
    return true;
  });
  assert.deepEqual(f.requested(), [`F000${mediaMid}.flac`]);
});

test('QQ asks the listener to reconnect only when the separate login check rejects the saved authorization', async () => {
  const cookie = 'uin=123; qqmusic_key=fixture';
  for (const [profileCode, platformLogin] of [[1000, 'rejected'], [0, 'attached'], [12345, 'attached']]) {
    const f = fixture({ issue: () => ({ result: 104003, purl: '' }) });
    let profileChecks = 0;
    const fetchImpl = async (url, options) => {
      const target = new URL(url);
      if (target.host !== 'c6.y.qq.com') return f.fetchImpl(url, options);
      profileChecks++;
      assert.equal(target.pathname, '/rsc/fcgi-bin/fcg_get_profile_homepage.fcg');
      assert.equal(target.searchParams.get('loginUin'), '123');
      assert.equal(options.headers.Cookie, cookie);
      assert.equal(options.redirect, 'manual');
      return Response.json({ code: profileCode });
    };
    await assert.rejects(resolveTrack(track, { cookie, fetchImpl }), error => {
      assert.equal(error.code, 'AUDIO_UNAVAILABLE');
      assert.equal(error.status, 422);
      assert.equal(error.playback.platformLogin, platformLogin);
      assert.equal(error.message.includes('重新扫码连接'), platformLogin === 'rejected');
      return true;
    });
    assert.equal(profileChecks, 1);
    assert.equal(f.requested().length, 4);
  }
});

test('QQ skips unadvertised files and refuses another song in track metadata', async () => {
  const f = fixture({ file: { size_flac: 0, size_320mp3: 0, size_128mp3: 0 }, issue: () => true });
  const result = await resolveTrack(track, { fetchImpl: f.fetchImpl });
  assert.deepEqual(f.requested(), [`C400${mediaMid}.m4a`]);
  assert.equal(result.quality.bitrate, 96000);
  const wrong = fixture({ song: { mid: '000WrongSource' }, issue: () => true });
  await assert.rejects(() => resolveTrack(track, { fetchImpl: wrong.fetchImpl }), error => error.code === 'AUDIO_UNAVAILABLE');
  assert.equal(wrong.calls.length, 1);
});

test('QQ refuses cross-song, cross-quality, forged basename and untrusted CDN responses', async () => {
  for (const override of [
    { songmid: '000WrongSource' },
    { filename: `M800${mediaMid}.mp3` },
    { purl: `C400${mediaMid}.m4a?vkey=fixture` },
    { purl: `https://evil.test/F000${mediaMid}.flac` },
    { purl: `RS02${mediaMid}.mp3?vkey=fixture` },
    { result: 1000 },
  ]) {
    const f = fixture({ issue: () => ({ mid: '002DistinctMid', ...override }) });
    await assert.rejects(() => resolveTrack(track, { fetchImpl: f.fetchImpl, allowLossyFallback: false }), error => error.code === 'LOSSLESS_UNAVAILABLE');
  }
});

test('QQ sends configured credentials only to its official API and derives web UIN/CSRF', async () => {
  const cookie = 'uin=o00123456789; skey=fixture-old; qqmusic_key=fixture-new; qqmusic_guid=1234567890';
  const f = fixture({ issue: () => true, pay: { pay_play: 1, pay_status: 0 } });
  const result = await resolveTrack(track, { fetchImpl: f.fetchImpl, cookie });
  const hash = text => { let value = 5381; for (let i = 0; i < text.length; i++) value += (value << 5) + text.charCodeAt(i); return value & 0x7fffffff; };
  for (const call of f.calls) {
    assert.equal(call.options.headers.Cookie, cookie);
    assert.equal(call.request.comm.uin, 123456789);
    assert.equal(call.request.comm.g_tk, hash('fixture-old'));
    assert.equal(call.request.comm.g_tk_new_20200303, hash('fixture-new'));
  }
  assert.equal(f.calls[1].request.req_0.param.uin, '123456789');
  assert.equal(f.calls[1].request.req_0.param.guid, '1234567890');
  assert.equal(result.kind, 'unknown', 'Cookie presence alone cannot establish full playback permission');
  assert.equal(JSON.stringify(result).includes('fixture-new'), false);
});

test('QQ recognizes an exact member FLAC grant without individual purchase flags', async () => {
  const f = fixture({
    pay: { pay_play: 1, pay_month: 1, pay_status: 0 },
    issue: () => ({ isbuy: 0, hisbuy: 0 }),
  });
  const result = await resolveTrack(track, { cookie: 'uin=123; qqmusic_key=fixture', fetchImpl: f.fetchImpl });
  assert.deepEqual(f.requested(), [`F000${mediaMid}.flac`]);
  assert.equal(result.kind, 'full');
  assert.equal(result.quality.lossless, true);
});

test('QQ recognizes signed complete member MP3 and AAC when there is no FLAC', async () => {
  const cookie = 'uin=123; qqmusic_key=fixture';
  const pay = { pay_play: 1, pay_month: 1, pay_status: 0 };
  for (const [prefix, format, bitrate] of [['M800', 'mp3', 320000], ['M500', 'mp3', 128000], ['C400', 'm4a', 96000]]) {
    const f = fixture({
      file: { size_flac: 0 },
      pay,
      issue: name => name.startsWith(prefix) && { isbuy: 0, hisbuy: 0 },
    });
    const result = await resolveTrack(track, { cookie, fetchImpl: f.fetchImpl });
    assert.equal(result.kind, 'full', prefix);
    assert.equal(result.quality.format, format);
    assert.equal(result.quality.bitrate, bitrate);
    assert.equal(result.quality.lossless, false);
  }
});

test('QQ signed member MP3 still requires payment clearance and no trial', async () => {
  const cookie = 'uin=123; qqmusic_key=fixture';
  const pay = { pay_play: 1, pay_month: 1, pay_status: 0 };
  for (const [row, kind] of [[{ pneed: undefined }, 'unknown'], [{ pneedbuy: 1 }, 'unknown'], [{ is_preview: 1 }, 'preview']]) {
    const f = fixture({ file: { size_flac: 0 }, pay, issue: name => name.startsWith('M800') && row });
    assert.equal((await resolveTrack(track, { cookie, fetchImpl: f.fetchImpl })).kind, kind);
  }
});

test('QQ member tracks still require a login, a signed file, and explicit clearance', async () => {
  const member = 'uin=123; qqmusic_key=fixture';
  const pay = { pay_play: 1, pay_month: 1, pay_status: 0 };
  for (const [cookie, row, expected] of [
    [undefined, {}, 'unknown'],
    ['uin=123', {}, 'unknown'],
    ['qqmusic_key=fixture', {}, 'unknown'],
    [member, { result: undefined }, 'unknown'],
    [member, { pneed: undefined }, 'unknown'],
    [member, { pneedbuy: 1 }, 'unknown'],
    [member, { purl: `F000${mediaMid}.flac` }, 'unknown'],
    [member, { is_preview: 1 }, 'preview'],
    [member, { try_play: 'unexpected' }, 'unknown'],
  ]) {
    const f = fixture({ pay, issue: () => row });
    const result = await resolveTrack(track, { cookie, quality: 'lossless', allowLossyFallback: false, fetchImpl: f.fetchImpl });
    assert.equal(result.kind, expected, JSON.stringify(row));
  }
  const denied = fixture({ pay, issue: () => ({ result: 104003, purl: '' }) });
  await assert.rejects(() => resolveTrack(track, { cookie: member, fetchImpl: denied.fetchImpl, allowLossyFallback: false }), { code: 'LOSSLESS_UNAVAILABLE' });
});

test('QQ honors explicit trial and pay refusal even when a named FLAC URL is returned', async () => {
  const trial = fixture({ issue: () => ({ mid: '002DistinctMid', freeTrialInfo: { start: 30000, end: 60000 } }) });
  const result = await resolveTrack(track, { fetchImpl: trial.fetchImpl });
  assert.equal(result.kind, 'preview');
  assert.deepEqual(result.preview, { start: 30000, end: 60000 });
  for (const refusal of [{ pneedbuy: 1 }, { pneed: 1 }]) {
    const refused = fixture({ issue: () => ({ mid: '002DistinctMid', ...refusal }) });
    assert.equal((await resolveTrack(track, { fetchImpl: refused.fetchImpl })).kind, 'unknown');
  }
  const purchased = fixture({ pay: { pay_play: 1, pay_status: 1 }, issue: () => true });
  assert.equal((await resolveTrack(track, { fetchImpl: purchased.fetchImpl })).kind, 'full');
});

test('QQ continues past Hi-Res trial and FLAC pay refusal to an authorized full MP3', async () => {
  const f = fixture({
    file: { size_hires: 25000000, hires_sample: 96000, hires_bitdepth: 24 },
    issue: filename => filename.startsWith('RS01')
      ? { freeTrialInfo: { start: 30000, end: 60000 } }
      : filename.startsWith('F000') ? { pneedbuy: 1 }
        : filename.startsWith('M500'),
  });
  const result = await resolveTrack(track, { fetchImpl: f.fetchImpl });
  assert.deepEqual(f.requested(), [`RS01${mediaMid}.flac`, `F000${mediaMid}.flac`, `M800${mediaMid}.mp3`, `M500${mediaMid}.mp3`]);
  assert.equal(result.kind, 'full');
  assert.equal(result.quality.lossless, false);
  assert.equal(result.quality.bitrate, 128000);
  assert.equal(result.preview, undefined);
});

test('QQ keeps the highest honest trial when every available quality is restricted', async () => {
  const f = fixture({ issue: () => ({ freeTrialInfo: { start: 30000, end: 60000 } }) });
  const result = await resolveTrack(track, { fetchImpl: f.fetchImpl });
  assert.equal(f.requested().length, 4);
  assert.equal(result.kind, 'preview');
  assert.equal(result.quality.level, 'lossless');
  assert.deepEqual(result.preview, { start: 30000, end: 60000 });
});

test('QQ rejects malformed configured Cookie before any network request', async () => {
  for (const cookie of ['uin=1\r\nX-Injected: yes', 'x'.repeat(16385), 42]) {
    await assert.rejects(() => resolveTrack(track, { cookie, fetchImpl: () => { throw new Error('must not fetch'); } }), error => error.code === 'INVALID_PLATFORM_COOKIE');
  }
});

test('QQ never invents missing Hi-Res metadata or copies it onto ordinary FLAC', async () => {
  const f = fixture({ file: { size_hires: 10000000, hires_sample: 96, hires_bitdepth: 24 }, issue: () => true });
  const result = await resolveTrack(track, { fetchImpl: f.fetchImpl });
  assert.deepEqual(f.requested(), [`F000${mediaMid}.flac`]);
  assert.equal(result.quality.level, 'lossless');
  assert.equal(result.quality.sampleRate, null);
  assert.equal(result.qualityLimited, true);
});

test('QQ preserves only explicit valid source lifetimes and conservatively caps long ones', async () => {
  for (const expiration of [undefined, null, 0, -1, '', 'invalid', true]) {
    const f = fixture({ issue: () => true, lifetime: { expiration } });
    assert.equal((await resolveTrack(track, { fetchImpl: f.fetchImpl })).expiresAt, null);
  }
  for (const [expiration, expectedMs] of [['45', 45_000], [7200, 3_600_000]]) {
    const f = fixture({ issue: () => true, lifetime: { expiration } });
    const before = Date.now();
    const result = await resolveTrack(track, { fetchImpl: f.fetchImpl });
    assert.ok(result.expiresAt >= before + expectedMs && result.expiresAt <= Date.now() + expectedMs);
  }
});

test('member Hi-Res requires the same exact signed file and explicit clearance as ordinary FLAC', async () => {
  const member = 'uin=123; qqmusic_key=fixture';
  for (const [cookie, row, expected] of [
    [member, {}, 'full'], [undefined, {}, 'unknown'], [member, { pneed: 1 }, 'unknown'],
    [member, { pneedbuy: undefined }, 'unknown'], [member, { is_preview: 1 }, 'preview'],
    [member, { purl: `RS01${mediaMid}.flac` }, 'unknown'],
  ]) {
    const f = fixture({
      file: { size_hires: 25000000, hires_sample: 96000, hires_bitdepth: 24, size_flac: 0 },
      pay: { pay_play: 1, pay_month: 1, pay_status: 0 }, issue: () => row,
    });
    const result = await resolveTrack(track, { cookie, quality: 'hires', allowLossyFallback: false, fetchImpl: f.fetchImpl });
    assert.equal(result.kind, expected);
    assert.equal(result.quality.level, 'hires');
  }
});
