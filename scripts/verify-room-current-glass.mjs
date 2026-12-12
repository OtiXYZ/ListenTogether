// node scripts/verify-room-current-glass.mjs <checkout> <output> [chromium|webkit]
// The current artwork + title acts as one link-like control on an existing panel.
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, fixture, joinPair, queue, start, playing } from './qa/listening-fixture.mjs';

const [source, dir, engine = 'chromium'] = process.argv.slice(2);
const out = resolve(dir, engine);
await mkdir(out, { recursive: true });
const browser = await browserFor(engine);
const rows = [];
const sample = button => button.evaluate(b => {
  const pane = b.querySelector(':scope > tongpin-glass-pane');
  const s = getComputedStyle(b);
  const rect = b.getBoundingClientRect();
  const hit = [0.1, .5, .9].every(x => b.contains(document.elementFromPoint(rect.x + x * rect.width, rect.y + rect.height / 2)));
  const style = pane && getComputedStyle(pane);
  const root = document.documentElement;
  const { audio, store } = window.listeningQA();
  return { pane: !!pane, ready: !!pane?.hasAttribute('data-glass-ready'), radius: parseFloat(s.borderTopLeftRadius),
    glass: root.hasAttribute('data-tongpin-glass'), unavailable: root.hasAttribute('data-tongpin-glass-unavailable'),
    outline: s.outlineStyle, outlineWidth: parseFloat(s.outlineWidth), selected: document.activeElement === b,
    opacity: style ? Number(style.opacity) : 0, hidden: !style || style.visibility === 'hidden' || Number(style.opacity) === 0,
    active: b.matches(':active'), focused: b.matches(':focus-visible'), hover: b.matches(':hover'), hit, width: rect.width,
    title: b.querySelector('.ms-current-title-text')?.textContent, version: store.getState().playbackVersion,
    paused: audio.audio.paused, time: audio.audio.currentTime };
});
try {
  for (const width of [390, 1000]) for (const theme of ['classic', 'glass', 'fallback']) {
    const key = theme + '-' + width;
    const row = { key, errors: [], writes: [], pass: false };
    rows.push(row);
    const site = await fixture({ source, duration: 90 });
    let host, guest;
    try {
      const viewport = { width, height: width === 390 ? 812 : 700 };
      host = await site.open(browser, '房间画面甲', theme === 'classic' ? theme : 'glass', { viewport });
      host.on('pageerror', e => row.errors.push(e.name));
      if (theme === 'fallback') {
        await host.addInitScript(() => {
          const get = HTMLCanvasElement.prototype.getContext;
          HTMLCanvasElement.prototype.getContext = function (kind, ...args) {
            return kind === 'webgl2' ? null : get.call(this, kind, ...args);
          };
        });
        await host.reload();
        await host.locator('body.session-active').waitFor();
        row.noWebgl = await host.evaluate(() => !document.createElement('canvas').getContext('webgl2'));
      }
      guest = await site.open(browser, '房间画面乙', 'classic');
      await joinPair(host, guest);
      await queue(host, 2);
      await start(host);
      await Promise.all([playing(host), playing(guest)]);
      await host.bringToFront();
      host.on('request', r => {
        if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/room') row.writes.push(r.postDataJSON()?.action);
      });
      const btn = host.locator('button.ms-current');
      const shot = async phase => {
        await wait(230);
        row[phase] = await sample(btn);
        await host.screenshot({ path: join(out, key + '-' + phase + '.png'), scale: 'css' });
      };
      await btn.waitFor();
      await host.mouse.move(1, 1);
      await wait(700);
      await shot('idle');
      await btn.hover();
      await shot('hover');
      await host.mouse.move(1, 1);
      await btn.focus();
      // WebKit on macOS may skip ordinary buttons without full keyboard access.
      const prefix = engine === 'webkit' ? 'Alt+' : '';
      await host.keyboard.press(prefix + 'Tab');
      await host.keyboard.press(prefix + 'Shift+Tab');
      row.tabReturned = await btn.evaluate(b => document.activeElement === b);
      if (!row.tabReturned) await btn.focus();
      await shot('focus');
      await btn.hover();
      await host.mouse.down();
      await shot('down');
      await host.mouse.up();
      await host.locator('.lyrics-page[open]').waitFor();
      await wait(520);
      await host.locator('.lp-back').click();
      await host.locator('.lyrics-page[open]').waitFor({ state: 'hidden' });
      await host.mouse.move(2, 2);
      await wait(480);
      row.after = await sample(btn);
      row.peer = await guest.evaluate(() => {
        const { audio, store } = window.listeningQA();
        return { paused: audio.audio.paused, version: store.getState().playbackVersion, time: audio.audio.currentTime };
      });
      const phases = [row.idle, row.hover, row.focus, row.down, row.after];
      row.pass = row.idle.hidden && !row.idle.hover && row.hover.hover && row.focus.focused && row.down.active
        && (theme === 'classic' ? !row.idle.pane : theme === 'fallback' ? row.noWebgl && !row.idle.ready
          : row.idle.pane && row.idle.ready && row.idle.radius > 0 && !row.hover.hidden && !row.focus.hidden)
        && phases.every(p => p.hit && !p.paused && p.version === row.peer.version && p.title === row.idle.title)
        && row.after.time > row.idle.time + 1 && !row.peer.paused && !row.writes.length && !row.errors.length;
    } catch (error) {
      row.errors.push(error.message.split('\n')[0].slice(0, 140));
    } finally {
      await Promise.all([host, guest].filter(Boolean).map(p => p.context().close()));
      await site.app.close();
      await writeFile(join(out, 'checks.json'), JSON.stringify(rows, null, 2) + '\n');
      console.log(key, row.pass, row.idle?.hidden, row.idle?.radius, row.errors.join(', '));
    }
  }
} finally { await browser.close(); }
if (rows.some(r => !r.pass)) process.exitCode = 1;
