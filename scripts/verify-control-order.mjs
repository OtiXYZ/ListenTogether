// node scripts/verify-control-order.mjs <checkout> <folder> [chromium|webkit] [case-regexp]
// Use the real buttons and range with one deliberately delayed request, never edit server state.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFor, fixture, playing, queue, start } from './qa/listening-fixture.mjs';

const [source, dir, engine = 'chromium', pattern = '.'] = process.argv.slice(2);
const folder = join(dir, engine);
await mkdir(folder, { recursive: true });
const browser = await browserFor(engine);
const report = [];
async function snapshot(p) {
  return p.evaluate(() => {
    const { store, audio } = window.listeningQA();
    const state = store.getState(), a = audio.audio;
    return { id: state.currentId, version: state.playbackVersion, playing: state.playing, connected: state.connected,
      expected: store.getExpectedPosition(), paused: a.paused, position: a.currentTime, status: audio.getStatus().state,
      pending: audio.getStatus().pendingStart, label: document.querySelector('.lp-play').getAttribute('aria-label'),
      range: Number(document.querySelector('.lp-progress').value) };
  });
}

async function run(theme, kind) {
  const key = theme + '-' + kind;
  if (!new RegExp(pattern).test(key)) return;
  const site = await fixture({ source, duration: 100, count: 3 });
  const record = { key, writes: [], replies: [], errors: [], pass: false };
  report.push(record);
  const gate = Promise.withResolvers(), arrived = Promise.withResolvers();
  let p;
  try {
    p = await site.open(browser, '操作顺序', theme);
    p.setDefaultTimeout(5500);
    p.on('pageerror', e => record.errors.push(e.name));
    await queue(p, 3);
    await start(p);
    await playing(p);
    await p.locator('.ms-mini-song').click();
    const play = p.locator('.lp-play');
    const bar = p.locator('.lp-progress');
    await bar.waitFor();
    await p.waitForTimeout(550);
    const drag = async ratio => {
      const box = await bar.boundingBox();
      await bar.click({ position: { x: box.width * ratio, y: box.height / 2 } });
    };
    const firstPlay = kind.startsWith('play-');
    if (firstPlay) {
      await play.click();
      await p.waitForFunction(() => !window.listeningQA().store.getState().playing && window.listeningQA().audio.audio.paused);
    }
    record.before = await snapshot(p);
    const room = u => u.pathname === '/api/room';
    await p.route(room, async route => {
      const request = route.request();
      if (request.method() === 'POST') {
        const { action, playbackVersion, position } = request.postDataJSON();
        record.writes.push({ action, playbackVersion, position });
        if (record.writes.length === 1) { arrived.resolve(); await gate.promise; }
      }
      await route.continue().catch(() => {});
    });
    p.on('response', res => {
      const req = res.request();
      if (room(new URL(res.url())) && req.method() === 'POST') {
        record.replies.push({ action: req.postDataJSON().action, status: res.status() });
      }
    });
    if (firstPlay || kind === 'pause-seek') await play.click();
    else await drag(.25);
    await Promise.race([arrived.promise, p.waitForTimeout(2000)]);
    await p.waitForTimeout(330);
    record.pending = await snapshot(p);
    if (kind === 'seek-burst') { await drag(.45); await drag(.74); }
    else if (kind.endsWith('-seek')) await drag(.74);
    else if (kind.endsWith('-system')) await p.evaluate(() => { void window.listeningQA().webMedia.handlers.onPause(); });
    else await play.click();
    await p.waitForTimeout(300);
    record.held = await snapshot(p);
    if (theme === 'glass') await p.screenshot({ path: join(folder, key + '.png'), scale: 'css' });
    gate.resolve();
    await p.waitForTimeout(1100);
    record.after = await snapshot(p);
    await p.evaluate(() => window.listeningQA().store.refresh().then(() => true));
    await p.waitForTimeout(350);
    const refreshed = record.refreshed = await snapshot(p);
    const wantPlaying = kind === 'play-seek' || kind === 'seek-burst';
    const range = kind === 'seek-pause' ? [18, 33] : kind.endsWith('-seek') || kind === 'seek-burst' ? [70, 83] : [0, 9];
    record.pass = !record.errors.length && record.writes.length === 2 && record.replies.length === 2
      && record.replies.every(r => r.status === 200) && refreshed.id === record.before.id
      && refreshed.playing === wantPlaying && refreshed.paused !== wantPlaying && refreshed.connected
      && [refreshed.position, refreshed.expected, refreshed.range].every(n => n >= range[0] && n <= range[1]);
  } catch (error) {
    record.errors.push(error.message.slice(0, 160));
  } finally {
    gate.resolve();
    console.log(key, record.pass, record.replies, record.refreshed?.position, record.errors);
    await writeFile(join(folder, 'checks.json'), JSON.stringify(report, null, 2));
    await p?.context().close();
    await site.app.close();
  }
}
try {
  for (const theme of ['classic', 'glass']) {
    for (const kind of ['play-seek', 'seek-burst', 'seek-pause', 'play-system', 'play-pause', 'pause-seek']) await run(theme, kind);
  }
} finally {
  await browser.close();
  if (!report.length || report.some(r => !r.pass)) process.exitCode = 1;
}
