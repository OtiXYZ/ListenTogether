// node scripts/verify-solo-transfer.mjs <checkout> <directory> [webkit|chromium] [rounds]
// Two independent clients of one isolated account. The first finishes the
// queue, the second deliberately acts once. No account or provider data saved.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFor, fixture, queue, start, playing } from './qa/listening-fixture.mjs';

const [source, directory, engine = 'webkit', rounds = '1'] = process.argv.slice(2);
assert.ok(source && directory && ['webkit', 'chromium'].includes(engine));
assert.ok(/^[1-9]$/.test(rounds));
const dir = join(directory, engine);
await mkdir(dir, { recursive: true });
const browser = await browserFor(engine);
const results = [];

async function read(page) {
  return page.evaluate(() => {
    const { store, audio } = window.listeningQA();
    const s = store.getState();
    const el = audio.audio;
    const mini = document.querySelector('.ms-mini-play');
    return { at: Date.now(), version: s.playbackVersion, playing: s.playing, remote: s.soloNeedsTakeover,
      finished: s.soloFinishedNaturally, queued: s.queue.length, same: s.currentId?.endsWith('0000'),
      label: mini.getAttribute('aria-label'), pressed: mini.getAttribute('aria-pressed'),
      paused: el.paused, ended: el.ended, pos: el.currentTime, ready: el.readyState };
  });
}

async function trial(material, control, round) {
  const key = [round, material, control].join('-');
  const receiving = { register: false, hasTouch: true, viewport: { width: control === 'home' ? 320 : 390, height: 780 } };
  const site = await fixture({ source, duration: 12, count: 2 });
  const row = { key, engine, material, control, round, requests: [], errors: [], passed: false };
  results.push(row);
  let from, to;
  try {
    from = await site.open(browser, '换机复验', material);
    to = await site.open(browser, '换机复验', material, receiving);
    for (const page of [from, to]) page.on('pageerror', error => row.errors.push(error.name));
    if (control === 'cover') {
      await to.evaluate(async () => (await import('./theme.js')).setExperiment('home-layout', true));
    }
    await queue(from, 1);
    await start(from);
    await playing(from);
    await to.waitForFunction(() => window.listeningQA().store.getState().soloNeedsTakeover);
    row.moving = await read(to);
    await from.evaluate(() => window.listeningQA().store.seek(10.35));
    await from.waitForFunction(() => window.listeningQA().store.getState().soloFinishedNaturally);
    await to.waitForFunction(() => window.listeningQA().store.getState().soloFinishedNaturally);
    row.before = await read(to);
    if (control === 'full') await to.locator('.ms-mini-song').tap();
    const selector = { full: '.lp-play', mini: '.ms-mini-play', home: '.listening-continue[data-ms-action=play]',
      cover: '.tg-feature-play[data-ms-action=play]' }[control];
    const button = to.locator(selector);
    await button.waitFor({ timeout: 4500 });
    row.label = (await button.getAttribute('aria-label')) || (await button.innerText()).split('\n')[0];
    await button.scrollIntoViewIfNeeded();
    if (round === 1) await to.screenshot({ path: join(dir, key + '-before.png') });
    to.on('request', req => {
      if (new URL(req.url()).pathname !== '/api/room' || req.method() !== 'POST') return;
      const body = req.postDataJSON();
      row.requests.push({ action: body.action, replay: body.replayFinished === true, version: body.playbackVersion });
    });
    row.clicked = Date.now();
    await button.tap();
    await to.waitForFunction(() => !window.listeningQA().store.getState().soloNeedsTakeover);
    row.claimed = await read(to);
    await playing(to, 0, 7600).catch(() => {});
    row.start = await read(to);
    await to.waitForTimeout(950);
    row.end = await read(to);
    row.other = await read(from);
    if (round === 1) await to.screenshot({ path: join(dir, key + '-after.png') });
    const claims = row.requests.filter(x => x.action === 'takeover');
    row.checks = {
      live: row.moving.label === '在这台继续听',
      ended: row.before.finished && row.before.paused && !row.before.playing && row.before.remote,
      visible: row.before.label === '在这台重播' && row.label.startsWith('在这台重播'),
      one: claims.length === 1 && claims[0].replay && claims[0].version === row.before.version
        && !row.requests.some(x => ['play', 'seek', 'pause', 'next', 'ended'].includes(x.action)),
      replay: !row.start.paused && row.start.pos > 0 && row.start.pos < 1.5 && !row.start.finished && row.start.ready >= 3,
      advancing: row.end.pos > row.start.pos + .4 && row.end.same && row.end.playing && !row.end.remote
        && !row.end.queued && !row.end.paused && row.end.pressed === 'true' && row.end.version === row.before.version + 1,
      other: row.other.remote && row.other.paused && row.other.same && row.other.version === row.end.version,
    };
    row.passed = !row.errors.length && Object.values(row.checks).every(Boolean);
  } catch (error) {
    row.errors.push(error.name);
    row.at = error.stack?.split('\n').find(s => s.includes('verify-solo-transfer.mjs'))?.match(/:(\d+):\d+/)?.[1];
    await to?.screenshot({ path: join(dir, key + '-failed.png') }).catch(() => {});
  } finally {
    await Promise.all([to, from].map(page => page?.context().close()));
    await site.app.close();
    await writeFile(join(dir, 'summary.json'), JSON.stringify(results, null, 2) + '\n');
    console.log(engine, key, row.passed, Object.keys(row.checks || {}).filter(k => !row.checks[k]), row.errors, row.at || '');
  }
}

try {
  for (let round = 1; round <= Number(rounds); round++) {
    for (const control of ['mini', 'home', 'full', 'cover']) {
      for (const material of ['glass', 'classic']) await trial(material, control, round);
    }
  }
} finally { await browser.close(); }
if (!results.every(row => row.passed)) process.exitCode = 1;
