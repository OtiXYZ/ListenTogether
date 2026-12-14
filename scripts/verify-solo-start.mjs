// node scripts/verify-solo-start.mjs <checkout> <new-report.json> [webkit|chromium] [rounds]
// Only local synthetic audio. One short source lookup, then an explicit seek
// to a different part of the same track. No audio reaches the system mixer.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, createWave, fixture, playing, queue, start } from './qa/listening-fixture.mjs';
import { attachToneMeter } from './qa/continuity-signal.mjs';

const [source, output, engine = 'webkit', rounds = '3'] = process.argv.slice(2);
assert.ok(source && output && ['webkit', 'chromium'].includes(engine));
assert.ok(Number.isSafeInteger(+rounds) && +rounds > 0);
const duration = 45, rate = 44100, intro = 1800, body = 220, target = 660;
const first = createWave(duration, body, rate);
const offset = seconds => 44 + Math.round(seconds * rate) * 2;
createWave(duration, intro, rate).copy(first, 44, 44, offset(.4));
createWave(duration, target, rate).copy(first, offset(15), offset(15));
const encoding = { tones: [first], mime: 'audio/wav', format: 'WAV', bitrate: rate * 16 };
const browser = await browserFor(engine);
const records = [];

function heard(rows, hz) {
  const matches = r => Math.abs(r.hz - hz) <= 20 && r.rms > .0001 && r.delay < 300;
  return rows.some((row, i) => i && matches(row) && matches(rows[i - 1]));
}

async function check(round, theme) {
  let allow, page;
  const gate = new Promise(resolve => { allow = resolve; });
  const record = { round, theme, engine, errors: [], passed: false };
  const lab = await fixture({ source, encoding, duration, resolveFault: async ({ index, attempt }) => {
    if (index || attempt !== 1) return;
    await gate;
    const at = Date.now();
    await wait(125);
    record.waitMs = Date.now() - at;
  } });
  try {
    page = await lab.open(browser, '独听起播', theme, { viewport: { width: 320, height: 804 } });
    page.on('pageerror', e => record.errors.push(e.name));
    const sampleRate = await attachToneMeter(page);
    await page.evaluate(() => {
      const { store, audio } = window.listeningQA(), media = audio.audio;
      const events = [];
      for (const type of ['pause', 'ratechange', 'seeking', 'seeked', 'ended', 'error', 'playing']) {
        media.addEventListener(type, () => events.push({ type, ms: Math.round(media.currentTime * 1000) }));
      }
      window.readOpening = () => {
        const s = store.getPlaybackState();
        const { probe, rows, error } = window.qaTone;
        return { events: events.splice(0), rows: rows.splice(0), active: !error && probe.state === 'running',
          same: media === audio.audio && s.currentId === audio._currentId, online: s.connected && s.soloOutput === 'local',
          playing: s.playing && !media.paused && media.readyState >= 3, position: media.currentTime };
      };
    });
    await queue(page, 3);
    allow();
    await start(page);
    await playing(page);
    await wait(4900);
    const a = record.start = await page.evaluate(() => window.readOpening());
    await page.evaluate(() => window.listeningQA().store.seek(18).then(() => null));
    await wait(2400);
    const b = record.sought = await page.evaluate(() => window.readOpening());
    const windows = [...a.rows, ...b.rows];
    record.checks = {
      active: !record.errors.length && [a, b].every(r => r.active && r.playing && r.same && r.online),
      measured: record.waitMs >= 123 && windows.length > 60
        && windows.every((r, i) => !i || r.end - windows[i - 1].end === Math.round(sampleRate / 10)),
      opening: heard(a.rows, intro) && heard(a.rows, body) && a.position > 3.5,
      noJump: !a.events.some(r => ['seeking', 'ratechange', 'pause', 'error', 'ended'].includes(r.type)),
      userSeek: b.events.filter(r => r.type === 'seeking').length === 1 && b.position > 18
        && !b.events.some(r => ['error', 'pause', 'ended'].includes(r.type)) && heard(b.rows, target),
    };
    record.passed = Object.values(record.checks).every(Boolean);
  } finally {
    allow();
    records.push(record);
    await page?.context().close();
    await lab.app.close();
  }
  console.log(engine, theme, round, record.passed, Object.keys(record.checks).filter(k => !record.checks[k]));
}

try {
  for (let i = 1; i <= +rounds; i++) {
    for (const theme of i % 2 ? ['classic', 'glass'] : ['glass', 'classic']) await check(i, theme);
  }
  assert.ok(records.every(r => r.passed), 'Inspect the saved control events and decoded tones');
} finally {
  await browser.close();
  await writeFile(output, JSON.stringify(records) + '\n', { flag: 'wx' });
}
