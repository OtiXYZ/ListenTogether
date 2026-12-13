// node scripts/verify-held-transport.mjs <checkout> <file.json> [chromium|webkit] [mouse|touch|keyboard]
// Hold Next while the track ends naturally, or Pause as a peer also pauses.
// Release and check both players. A separate, fresh command must still work.
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { browserFor, fixture, joinPair, playing, queue, start, testAudio } from './qa/listening-fixture.mjs';
const [source, file, engine = 'chromium', input = 'mouse'] = process.argv.slice(2);
const touch = input === 'touch';
const keyboard = input === 'keyboard';
assert.ok(keyboard || input === 'mouse' || (touch && engine === 'chromium'));
const browser = await browserFor(engine);
const encoding = await testAudio(40, 'wav44');
const report = { engine, input, checks: [], ok: false };
const save = () => writeFile(file, JSON.stringify(report, null, 2) + '\n');
const state = page => page.evaluate(() => {
  const { audio, store } = window.listeningQA();
  const { currentId, queue, votes } = store.getState();
  return { currentId, queue, votes: votes.length, playing: !audio.audio.paused, time: audio.audio.currentTime };
});
async function run(theme, scope, control) {
  const lab = await fixture({ source, count: 5, duration: 40, encoding });
  const pages = [];
  const room = scope === 'room';
  const pause = control.endsWith('pause');
  const record = { theme, scope, control, writes: [], ok: false };
  report.checks.push(record);
  try {
    const listener = await lab.open(browser, '松开切歌', theme, {
      viewport: { width: control === 'mini' ? 1360 : 390, height: 815 },
      ...(touch ? { isMobile: true, hasTouch: true } : {}),
    });
    pages.push(listener);
    listener.setDefaultTimeout(6500);
    const host = room ? await lab.open(browser, '共听对照', 'classic') : listener;
    if (room) {
      pages.push(host);
      await joinPair(host, listener);
    }
    await queue(host, 5);
    await start(host);
    await playing(listener);
    if (control.startsWith('player')) await listener.locator('.ms-mini-song').click();
    const button = listener.locator({
      mini: '.ms-mini-next', vote: '.ms-vote', player: '[data-lp="next"]',
      'mini-pause': '.ms-mini-play', 'player-pause': '.lp-play',
    }[control]);
    await button.waitFor();
    await listener.waitForTimeout(600);
    const session = touch && await listener.context().newCDPSession(listener);
    const contact = (type, box) => session.send('Input.dispatchTouchEvent', {
      type, touchPoints: box ? [{ x: box.x + box.width / 2, y: box.y + box.height / 2, force: .7 }] : [],
    });
    listener.on('request', req => {
      if (req.method() !== 'POST' || new URL(req.url()).pathname !== '/api/room') return;
      const { action, currentId } = req.postDataJSON();
      if (['vote', 'next', 'play', 'pause'].includes(action)) record.writes.push({ action, currentId });
    });
    if (!pause) {
      await host.evaluate(() => window.listeningQA().store.seek(38).then(() => true));
      await listener.waitForFunction(() => window.listeningQA().store.getExpectedPosition() > 39.45);
    }
    record.before = await state(listener);
    const box = await button.boundingBox();
    record.hit = await button.evaluate((b, rect) => !b.disabled &&
      b.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2)), box);
    if (keyboard) { await button.focus(); await listener.keyboard.down('Space'); }
    else if (touch) await contact('touchStart', box);
    else {
      await listener.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await listener.mouse.down();
    }
    if (pause) {
      await host.locator('.ms-mini-play').click();
      await listener.waitForFunction(() => !window.listeningQA().store.getState().playing);
      await listener.waitForTimeout(100);
    } else {
      await listener.waitForFunction(id => window.listeningQA().store.getState().currentId === id, lab.tracks[1].id);
    }
    record.during = await state(listener);
    if (keyboard) await listener.keyboard.up('Space');
    else if (touch) await contact('touchEnd');
    else await listener.mouse.up();
    await listener.waitForTimeout(pause ? 850 : 2400);
    record.after = await state(listener);
    record.peer = await state(host);
    record.unintended = record.writes.length;
    const expected = lab.tracks[pause ? 0 : 1].id;
    record.ok = record.hit && record.before.currentId === lab.tracks[0].id && record.before.playing &&
      record.after.currentId === expected && record.after.playing !== pause && !record.after.votes &&
      record.after.queue.length === (pause ? 4 : 3) && record.peer.currentId === expected &&
      record.peer.playing !== pause && !record.peer.votes && !record.writes.length;
    if (record.ok) {
      // The guard applies to this gesture only. A new press must still work.
      if (keyboard) await button.press('Space');
      else if (touch) await button.tap();
      else await button.click();
      await listener.waitForTimeout(750);
      record.confirmed = await state(listener);
      record.ok = record.writes.length === 1 && (pause ? record.confirmed.playing
        : room ? record.confirmed.votes === 1 : record.confirmed.currentId === lab.tracks[2].id);
    }
    console.log(theme, scope, control, record.before.time.toFixed(2), record.writes.length, record.ok);
    await save();
  } finally {
    await Promise.all(pages.map(p => p.context().close()));
    await lab.app.close();
  }
}
try {
  for (const theme of ['classic', 'glass']) {
    for (const control of ['mini', 'player']) await run(theme, 'solo', control);
    for (const control of ['vote', 'mini', 'player', 'mini-pause', 'player-pause']) await run(theme, 'room', control);
  }
  assert.ok(report.checks.every(r => r.ok));
  report.ok = true;
} finally {
  await save();
  await browser.close();
}
