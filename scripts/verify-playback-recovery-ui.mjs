// node scripts/verify-playback-recovery-ui.mjs <checkout> <output> [chromium|webkit] [case-regexp]
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, fixture, joinPair, queue, start, playing } from './qa/listening-fixture.mjs';

const [source, dir, engine = 'chromium', pattern = '.'] = process.argv.slice(2);
const output = resolve(dir, engine);
await mkdir(output, { recursive: true });
const browser = await browserFor(engine);
const cases = [];
const save = () => writeFile(join(output, 'controls.json'), JSON.stringify(cases, null, 2));
const snapshot = page => page.evaluate(() => {
  const { store, audio, audioStatus } = window.listeningQA();
  const a = audio.audio;
  const state = store.getState();
  const control = selector => {
    const el = document.querySelector(selector);
    return { action: el.getAttribute('aria-label'), pressed: el.getAttribute('aria-pressed'), disabled: el.disabled };
  };
  const subtitle = document.querySelector('.ms-mini-subtitle');
  const progress = document.querySelector('.ms-mini-progress');
  const rail = progress.getBoundingClientRect();
  const edge = progress.firstElementChild.getBoundingClientRect().right;
  const cover = document.querySelector('.ms-current-cover img');
  return { status: audioStatus.state, track: state.currentId, version: state.playbackVersion,
    connected: state.connected, recovering: state.recoveringSync, awaiting: state.awaitingSync,
    sharedPlaying: state.playing, pausedHere: state.localRoomPaused || state.localSoloPaused,
    currentTime: a.currentTime, paused: a.paused, at: Date.now(), expected: state.expectedPosition,
    miniPosition: (edge - rail.left) / rail.width * state.current.duration,
    miniLabel: subtitle.textContent, clipped: subtitle.scrollWidth > subtitle.clientWidth,
    artwork: !cover ? 'absent' : !cover.complete ? 'pending' : !cover.naturalWidth ? 'broken'
      : cover.src.startsWith('data:image/svg+xml,') ? 'disc' : 'image',
    mini: control('.ms-mini-play'), full: control('.lp-play'),
    note: document.querySelector('.lp-audio-note').textContent,
    fullPosition: Number(document.querySelector('#lp-progress').value) };
});
async function run(theme, name, task) {
  const key = theme + '-' + name;
  if (!new RegExp(pattern).test(key)) return;
  const serverErrors = [];
  const site = await fixture({ source, duration: 90, requestHook: (req, res) => {
    const pathname = req.url.split('?')[0];
    if (pathname.startsWith('/api/')) res.once('finish', () => {
      if (res.statusCode >= 500) serverErrors.push({ path: pathname.split('/').slice(0, 3).join('/'), method: req.method, status: res.statusCode });
    });
  } });
  const pages = [];
  const card = { key, writes: [], errors: [], serverErrors, pass: false };
  cases.push(card);
  try {
    const make = async () => {
      const p = await site.open(browser, '恢复操作' + pages.length, theme,
        { viewport: { width: theme === 'classic' ? 320 : 390, height: theme === 'classic' ? 640 : 812 }, hasTouch: true });
      p.on('pageerror', e => card.errors.push(e.name));
      pages.push(p);
      return p;
    };
    const shot = (p, label) => p.screenshot({ path: join(output, key + '-' + label + '.png'), scale: 'css' });
    const listen = p => p.on('request', req => {
      if (new URL(req.url()).pathname === '/api/room' && req.method() === 'POST') card.writes.push(req.postDataJSON().action);
    });
    card.pass = Boolean(await task(make, card, shot, listen)) && !card.errors.length;
  } catch (e) {
    card.errors.push(e.message.slice(0, 130));
  } finally {
    await Promise.all(pages.map(p => p.context().close()));
    await site.app.close();
    if (serverErrors.length) card.pass = false;
    console.log(key, card.pass, card.errors.join(' '));
    await save();
  }
}
const fail = r => r.fulfill({ status: 503, json: { error: { code: 'PROVIDER_UNREACHABLE', message: '音源暂时不可用。' } } });
const active = p => p.waitForFunction(() => window.listeningQA().audioStatus.state === 'recovering-source');
try {
  for (const theme of ['classic', 'night']) {
    for (const area of ['mini', 'immersive']) for (const scope of ['room', 'solo']) {
      const timings = ['release', 'expired', 'space'];
      if (scope === 'room') timings.push('replaced');
      for (const timing of timings) await run(theme, [scope, area, timing].join('-'), async (make, card, shot, listen) => {
        const room = scope === 'room';
        const host = await make();
        const p = room ? await make() : host;
        if (room) await joinPair(host, p);
        await queue(host, 2);
        await start(host);
        await playing(host);
        await playing(p);
        const replaced = timing === 'replaced';
        if (replaced) await p.evaluate(() => window.listeningQA().store.voteSkip().then(() => null));
        const immersive = area === 'immersive';
        const play = p.locator(immersive ? '.lp-play' : '.ms-mini-play');
        if (immersive) await p.locator('.ms-mini-song').tap();
        await wait(450);
        listen(p);
        await p.context().setOffline(true);
        await p.waitForFunction(() => !window.listeningQA().store.getState().connected);
        const expired = timing === 'expired';
        if (expired) await p.waitForFunction(() => {
          const { store, audio } = window.listeningQA();
          return !store.getState().recoveringSync && audio.audio.paused;
        }, null, { timeout: 8500 });
        await wait(180);
        card.before = await snapshot(p);
        await shot(p, 'before');
        const expected = expired ? '取消自动接续' : '仅暂停本机';
        const target = immersive ? 'full' : 'mini';
        if (!card.before[target].disabled) {
          if (expired) await play.tap();
          else if (timing === 'space') {
            await play.focus();
            await p.keyboard.down('Space');
          }
          else {
            const b = await play.boundingBox();
            await p.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
            await p.mouse.down();
          }
        }
        card.held = await snapshot(p);
        if (replaced) {
          await host.evaluate(() => window.listeningQA().store.voteSkip().then(() => null));
          await playing(host, 1);
        }
        await p.context().setOffline(false);
        await p.waitForFunction(() => window.listeningQA().store.getState().connected);
        if (replaced) await playing(p, 1);
        await wait(120);
        card.connected = await snapshot(p);
        if (timing === 'space') await p.keyboard.up('Space');
        else if (!expired && !card.before[target].disabled) await p.mouse.up();
        await wait(1050);
        card.after = await snapshot(p);
        if (room) card.peer = await snapshot(host);
        await shot(p, 'after');
        if (replaced) return card.before.track !== card.connected.track && card.after.track === card.peer.track
          && card.peer.version === card.after.version && !card.after.paused && !card.peer.paused && !card.writes.length;
        if (card.after.pausedHere && card.after.sharedPlaying) {
          await play.tap();
          await playing(p, 0, 5000);
          await wait(300);
          card.resumed = await snapshot(p);
        }
        return card.before[target].action === expected && !card.before[target].disabled
          && !card.before.clipped && card.before.artwork !== 'broken' && card.held.artwork !== 'broken'
          && (!room || immersive || ['image', 'disc'].includes(card.before.artwork) && card.after.artwork === 'image')
          && (!expired || card.held.pausedHere && card.connected.pausedHere && card.connected.paused)
          && card.after.paused && card.after.pausedHere && card.after.sharedPlaying
          && card.after[target].action === (room ? '跟回房间' : '播放') && !card.after.clipped
          && (!room || !card.peer.paused && card.peer.version === card.before.version)
          && card.resumed?.version === card.before.version && !card.resumed.paused && !card.writes.length;
      });
    }
    for (const location of ['mini', 'immersive']) await run(theme, location + '-retry', async (make, card, shot, listen) => {
      const host = await make();
      const guest = await make();
      await joinPair(host, guest);
      let attempts = 0;
      await guest.route('**/api/resolve?**', route => ++attempts === 1 ? fail(route) : route.continue());
      await queue(host, 2);
      await start(host);
      await active(guest);
      await playing(host);
      listen(guest);
      const full = location === 'immersive';
      const play = guest.locator(full ? '.lp-play' : '.ms-mini-play');
      if (full) await guest.locator('.ms-mini-song').tap();
      await wait(320);
      card.before = await snapshot(guest);
      await shot(guest, 'before');
      await play.tap();
      await wait(2500);
      card.after = await snapshot(guest);
      card.peer = await snapshot(host);
      card.requestsAtRest = attempts;
      await shot(guest, 'after');
      if (card.after.pausedHere) {
        await play.tap();
        await playing(guest, 0, 5000);
        card.resumed = await snapshot(guest);
        await shot(guest, 'resumed');
      }
      const target = full ? 'full' : 'mini';
      return card.before.status === 'recovering-source' && card.before[target].action === '仅暂停本机'
        && card.before[target].pressed === 'false' && card.after.pausedHere && card.after.paused
        && card.after[target].action === '跟回房间' && card.after.miniPosition < .25 && !card.after.clipped
        && card.resumed?.version === card.before.version && card.peer.version === card.before.version
        && card.peer.currentTime > 2 && !card.peer.paused && !card.writes.length;
    });
    await run(theme, 'solo-offline', async (make, card, shot, listen) => {
      const p = await make();
      await queue(p, 2);
      await start(p);
      await playing(p);
      await p.locator('.ms-mini-song').tap();
      await wait(450);
      listen(p);
      await p.context().setOffline(true);
      await p.waitForFunction(() => !window.listeningQA().store.getState().connected);
      card.short = await snapshot(p);
      await p.waitForFunction(() => window.listeningQA().audio.audio.paused, null, { timeout: 8500 });
      await wait(350);
      card.stopped = await snapshot(p);
      await shot(p, 'offline');
      await wait(1550);
      card.later = await snapshot(p);
      await p.context().setOffline(false);
      await playing(p);
      card.resumed = await snapshot(p);
      return card.short.mini.action === '仅暂停本机' && !card.short.paused
        && !/房间/.test(card.stopped.note) && card.stopped.full.pressed === 'false'
        && Math.abs(card.later.miniPosition - card.stopped.currentTime) < .6
        && Math.abs(card.later.miniPosition - card.stopped.miniPosition) < .1
        && card.resumed.version === card.short.version && card.writes.length === 0;
    });
  }
} finally {
  await browser.close();
  await save();
  if (!cases.length || cases.some(row => !row.pass)) process.exitCode = 1;
}
