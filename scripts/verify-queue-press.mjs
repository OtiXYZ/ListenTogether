// node scripts/verify-queue-press.mjs <checkout> <file.json> [chromium|webkit] [long|short|empty] [mouse|touch]
// Keep a room queue action attached until release when another listener
// adds a song. If the target leaves the queue, never act on the next row.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { browserFor, fixture, joinPair, playing, queue, start } from './qa/listening-fixture.mjs';

const [source, file, engine = 'chromium', scenario = 'long', input = 'mouse'] = process.argv.slice(2);
assert.ok(input === 'mouse' || (input === 'touch' && engine === 'chromium'));
const touch = input === 'touch';
const widths = touch ? [390] : [390, 1280];
const steps = {
  long: ['pause', 'remove', 'retire', 'remove', 'retire', 'close'],
  short: ['pause', 'pause', 'cancel', 'close'],
  empty: ['close', 'cancel', 'close', 'close'],
}[scenario];
assert.ok(steps, 'Use long, short or empty');
const browser = await browserFor(engine);
const report = { engine, scenario, input, checks: [], ok: false };
const save = () => writeFile(file, JSON.stringify(report, null, 2) + '\n');
const songs = page => page.evaluate(() => window.listeningQA().store.getState().queue);
async function run(theme, width) {
  const lab = await fixture({ source, count: 20, duration: 120 });
  const pages = [];
  try {
    const host = await lab.open(browser, '点歌更新', 'classic');
    pages.push(host);
    const guest = await lab.open(browser, '等候松手', theme, {
      viewport: { width, height: 820 }, ...(touch ? { isMobile: true, hasTouch: true } : {}),
    });
    pages.push(guest);
    const session = touch && await guest.context().newCDPSession(guest);
    const contact = (type, point) => session.send('Input.dispatchTouchEvent', {
      type, touchPoints: point ? [{ ...point, radiusX: 2, radiusY: 2, force: .8 }] : [],
    });
    await guest.evaluate(() => {
      window.taps = [];
      for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'click']) {
        window.addEventListener(type, event => {
          const button = event.target.closest?.('[data-ms-action]');
          const row = { type, pointer: event.pointerType, id: event.pointerId,
            action: button?.dataset.msAction, track: button?.dataset.msId };
          window.taps.push(row);
          setTimeout(() => { row.blocked = event.defaultPrevented; }, 0);
        }, true);
      }
    });
    await joinPair(host, guest);
    let added = scenario === 'long' ? 16 : 1;
    await queue(host, added);
    await guest.waitForFunction(n => window.listeningQA().store.getState().queue.length === n, added - 1);
    const sheet = guest.locator(width > 980 ? '.ms-queue-rail[aria-hidden=false]' : '.ms-sheet[open]');
    await start(host);
    await Promise.all([playing(host), playing(guest)]);
    const calls = [];
    guest.on('request', req => {
      if (req.method() !== 'POST' || new URL(req.url()).pathname !== '/api/room') return;
      const { action, trackId } = req.postDataJSON();
      if (action === 'remove') calls.push(trackId);
    });
    for (const [i, mode] of steps.entries()) {
      const panel = scenario === 'long' ? i >= 3 : mode !== 'pause';
      if (panel && !await sheet.isVisible()) {
        await guest.locator('.ms-mini-queue').click();
        await sheet.waitFor();
        await guest.waitForTimeout(550);
      }
      const record = { theme, width, mode, panel };
      report.checks.push(record);
      const initial = await songs(host);
      record.before = initial.length;
      const song = initial[1];
      const list = panel ? sheet : guest.locator('.ms-room-page');
      const button = mode === 'pause' ? guest.locator('.ms-room-header [data-ms-action=local-room-pause]')
        : list.locator(mode === 'close' || mode === 'cancel' ? '[data-ms-action=close-queue]'
        : `[data-ms-queued-id="${song}"] [data-ms-action=remove]`);
      await button.scrollIntoViewIfNeeded();
      await guest.waitForTimeout(180);
      const box = await button.boundingBox();
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      record.hit = await button.evaluate((node, point) => {
        window.heldButton = node;
        window.taps = [];
        const top = item => item?.getBoundingClientRect().top;
        return { over: node.contains(document.elementFromPoint(point.x, point.y)), y: point.y,
          activity: document.querySelector('.ms-room-activity-list')?.clientHeight,
          list: top(document.querySelector('.ms-room-queue')), scroll: document.querySelector('.ms-page').scrollTop };
      }, point);
      const count = calls.length;
      const id = mode === 'retire' ? song : lab.tracks[added++].id;
      if (touch) await contact('touchStart', point);
      else {
        await guest.mouse.move(point.x, point.y);
        await guest.mouse.down();
      }
      await host.evaluate(async ({ id, mode }) => {
        const { store } = window.listeningQA();
        if (mode === 'retire') await store.removeTrack(id);
        else await store.addTrack(id);
      }, { id, mode });
      await guest.waitForFunction(({ id, mode }) =>
        window.listeningQA().store.getState().queue.includes(id) === (mode !== 'retire'), { id, mode });
      await guest.waitForTimeout(85);
      record.held = await guest.evaluate(({ x, y }) => {
        const target = document.elementFromPoint(x, y)?.closest('[data-ms-action]');
        return { attached: window.heldButton.isConnected, same: target === window.heldButton,
          activity: document.querySelector('.ms-room-activity-list')?.clientHeight,
          list: document.querySelector('.ms-room-queue')?.getBoundingClientRect().top,
          scroll: document.querySelector('.ms-page').scrollTop,
          action: target?.dataset.msAction, id: target?.dataset.msId };
      }, point);
      if (touch) {
        if (mode === 'cancel') await contact('touchMove', { x: point.x - 120, y: point.y });
        await contact('touchEnd');
      } else {
        if (mode === 'cancel') await guest.mouse.move(point.x - 120, point.y);
        await guest.mouse.up();
      }
      await guest.waitForTimeout(620);
      record.events = await guest.evaluate(() => window.taps);
      record.wrongPlayer = await guest.locator('.lyrics-page[open]').isVisible();
      if (record.wrongPlayer) {
        // Save the wrong activation, then recover to test the next tap.
        await guest.keyboard.press('Escape');
        await guest.waitForTimeout(550);
      }
      record.closed = panel && !await sheet.isVisible();
      record.released = await guest.evaluate(() => document.querySelector('#ms-queue-sheet').style.height === '');
      if (mode === 'pause') {
        record.pausedHere = await guest.evaluate(() => {
          const { store, audio } = window.listeningQA();
          return store.getState().localRoomPaused && audio.audio.paused;
        });
        record.peerPlaying = await host.evaluate(() => !window.listeningQA().audio.audio.paused);
        if (record.pausedHere) {
          await button.click();
          await playing(guest);
        }
      }
      record.removals = calls.slice(count);
      const expected = mode === 'retire' ? initial.filter(key => key !== song) : [...initial, id];
      if (mode === 'remove') expected.splice(1, 1);
      const equal = q => JSON.stringify(q) === JSON.stringify(expected);
      record.both = equal(await songs(host)) && equal(await songs(guest));
      record.ok = !record.wrongPlayer && record.hit.over && record.closed === (mode === 'close') && record.released && record.both &&
        (mode !== 'pause' || (record.pausedHere && record.peerPlaying)) &&
        (mode === 'retire' ? !record.held.attached : record.held.same) &&
        (mode === 'remove' ? record.removals.length === 1 && record.removals[0] === song : !record.removals.length);
      console.log(theme, width, panel ? 'panel' : 'room', mode, record.ok);
      await save();
    }
  } finally {
    await Promise.all(pages.map(page => page.context().close()));
    await lab.app.close();
  }
}
try {
  for (const theme of ['classic', 'glass']) {
    for (const width of widths) await run(theme, width);
  }
  assert.equal(report.checks.length, steps.length * widths.length * 2);
  assert.ok(report.checks.every(row => row.ok));
  report.ok = true;
} finally {
  await save();
  await browser.close();
}
