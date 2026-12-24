// node scripts/verify-solo-transfer.mjs <checkout> <directory> [webkit|chromium] [rounds]
// Two logins share a library. Selection stays local and neither homepage
// should render a transfer control. No audio provider or real account needed.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFor, fixture, queue } from './qa/listening-fixture.mjs';

const [source, directory, engine = 'webkit', rounds = '1'] = process.argv.slice(2);
assert.ok(source && directory && ['webkit', 'chromium'].includes(engine));
assert.ok(/^[1-9]$/.test(rounds));
const dir = join(directory, engine);
await mkdir(dir, { recursive: true });
const browser = await browserFor(engine);
const results = [];

async function read(page) {
  return page.evaluate(() => {
    const state = window.listeningQA().store.getState();
    return { currentId: state.currentId, queue: state.queue, playing: state.playing,
      remote: state.soloNeedsTakeover, elapsed: state.elapsed,
      transfer: /在这台继续听|在这台重播/.test(document.body.innerText)
        || Boolean(document.querySelector('.listening-continue[data-ms-action="play"], .tg-feature-play[data-ms-action="play"]')) };
  });
}

async function trial(material, control, round) {
  const key = [round, material, control].join('-');
  const receiving = { register: false, hasTouch: true, viewport: { width: control === 'home' ? 320 : 390, height: 780 } };
  const site = await fixture({ source, duration: 12, count: 2, resolveFault: () => { throw new Error("No playback in UI test"); } });
  const row = { key, engine, material, control, round, errors: [], passed: false };
  results.push(row);
  let from, to;
  try {
    from = await site.open(browser, '换机复验', material);
    to = await site.open(browser, '换机复验', material, receiving);
    for (const page of [from, to]) page.on('pageerror', error => row.errors.push(error.name));
    await to.evaluate(async enabled => (await import('./theme.js')).setExperiment('home-layout', enabled), control === 'cover');
    await to.waitForFunction(cover => Boolean(document.querySelector('.tg-home')) === cover, control === 'cover');
    await queue(from, 2);
    await to.evaluate(() => window.listeningQA().store.refresh());
    row.before = await read(to);
    const original = await read(from);
    await queue(to, 1);
    await from.evaluate(() => window.listeningQA().store.refresh());
    row.after = await read(to);
    row.other = await read(from);
    row.checks = {
      empty: !row.before.currentId && !row.before.queue.length && !row.before.playing && !row.before.elapsed,
      hidden: !row.before.transfer && !row.after.transfer && !row.other.transfer,
      independent: !row.before.remote && !row.after.remote && !row.other.remote,
      local: Boolean(row.after.currentId) && !row.after.queue.length,
      other: Boolean(original.currentId) && original.currentId === row.other.currentId && row.other.queue.length === 1,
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
    for (const control of ['home', 'cover']) {
      for (const material of ['classic', 'glass']) await trial(material, control, round);
    }
  }
} finally { await browser.close(); }
if (!results.every(row => row.passed)) process.exitCode = 1;
