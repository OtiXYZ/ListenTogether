// node scripts/verify-favorites-continuity.mjs <checkout> <results> [chromium|webkit] [songs|video|both]
// Use isolated in-memory accounts and the real API. Delays and missing replies
// apply to the page that performed the action, never the shared playback stream.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { browserFor, fixture, playing, queue, start } from './qa/listening-fixture.mjs';

const [source, dir, engine = 'chromium', cases = 'both'] = process.argv.slice(2);
const output = resolve(dir, engine);
await mkdir(output, { recursive: true });
const browser = await browserFor(engine);
assert.ok(['songs', 'video', 'both'].includes(cases));
const video = { id: 'bilibili:BV19test0001', sourceId: 'BV19test0001', platform: 'bilibili', title: '试听样例', duration: 150 };
const videoLink = 'https://www.bilibili.com/video/' + video.sourceId;
const site = await fixture({ source, duration: 110, count: 12, platform: 'netease',
  loadBilibiliLink: async url => { assert.equal(url, videoLink); return video; },
});
const results = [];
const save = () => writeFile(join(output, 'favorites.json'), JSON.stringify(results, null, 2));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const ordinal = id => id === video.id ? 13 : site.tracks.findIndex(s => s.id === id) + 1;
async function inspect(page) {
  const s = await page.evaluate(() => {
    const { store, audio } = window.listeningQA();
    const state = store.getState();
    return { liked: state.liked, playing: state.playing, paused: audio.audio.paused, t: audio.audio.currentTime,
      version: store.getPlaybackState().playbackVersion };
  });
  return { ...s, liked: s.liked.map(ordinal) };
}
async function persisted(page) {
  const data = await page.context().request.get(site.origin + '/api/bootstrap?space=solo');
  assert.equal(data.status(), 200);
  return (await data.json()).favorites.map(s => ordinal(s.id));
}
async function exercise(theme) {
  const run = { theme, errors: [], calls: [], stages: [], ok: false };
  results.push(run);
  const page = await site.open(browser, '收藏校验' + theme, theme, { viewport: { width: 360, height: 730 }, hasTouch: true });
  page.on('pageerror', error => run.errors.push(error.name));
  page.setDefaultTimeout(6500);
  await queue(page, 3, 'netease');
  await start(page);
  await playing(page);
  run.start = await inspect(page);
  const rows = page.locator('#ms-collection-results .ms-track');
  const nativeLabels = () => rows.evaluateAll(items => items.map(row => row.querySelector('[data-ms-action="like"]')?.getAttribute('aria-pressed')));
  async function enter(first = false, view = page) {
    await view.locator('.ms-tabs [data-ms-tab="library"]').tap();
    const library = view.locator('.ms-library-page');
    if (first) {
      await library.locator('[data-ms-action="import"]').first().tap();
      await view.locator('#playlist-url').fill('https://music.163.com/playlist?id=48101');
      await view.locator('#import-submit').tap();
    }
    await library.getByRole('button', { name: /菜单验证歌单/ }).tap();
    await view.locator('#ms-collection-results .ms-track').last().waitFor();
  }
  async function heart(number, view = page, preview) {
    const menu = view.locator('.tg-menu-items[data-menu-open]:visible, .tg-track-menu-popup:visible');
    const row = view.locator('#ms-collection-results .ms-track').nth(number - 1);
    const trigger = row.locator('tongpin-glass-menu button:visible, .tg-menu-fallback button[popovertarget]:visible').first();
    await row.evaluate(el => el.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await wait(230);
    await trigger.tap();
    await menu.waitFor();
    const like = menu.getByText(/^(取消)?收藏$/).first();
    await like.waitFor();
    const label = await like.innerText();
    if (preview) {
      await wait(360);
      await view.screenshot({ path: join(output, theme + '-' + preview + '.png') });
      await view.keyboard.press('Escape');
    } else await like.tap();
    await menu.waitFor({ state: 'hidden' });
    return label.trim();
  }
  let mode = 'ordered';
  const held = Promise.withResolvers();
  const sent = Promise.withResolvers();
  await page.route('**/api/favorites*', async route => {
    const req = route.request();
    if (req.method() !== 'POST') return route.continue();
    const body = req.postDataJSON();
    const number = ordinal(body.trackId);
    const item = { number, mode, began: Date.now(), liked: body.liked };
    run.calls.push(item);
    if (mode === 'rejected') {
      item.status = 503;
      return route.fulfill({ status: 503, json: { error: { code: 'unavailable', message: '收藏服务暂不可用。' } } });
    }
    const response = await route.fetch();
    item.status = response.status();
    item.committed = Date.now();
    if (item.mode === 'ordered' && number === 7) {
      sent.resolve();
      await Promise.race([held.promise, wait(5200)]);
    }
    if (item.mode === 'two-tabs') await wait(680);
    item.returned = Date.now();
    if (item.mode === 'lost') return route.abort('failed');
    return route.fulfill({ response });
  });
  async function check(name, wanted) {
    await wait(450);
    const now = await inspect(page);
    const saved = await persisted(page);
    const labels = await nativeLabels();
    const actions = labels.flatMap((x, n) => x === 'true' ? [n + 1] : []);
    const sorted = [...wanted].sort((a,b) => a - b);
    const ok = same(now.liked, wanted) && same(saved, wanted) && same(actions, sorted);
    run.stages.push({ name, wanted, now, saved, actions, ok });
    await save();
    return ok;
  }
  await enter(true);
  await check('empty', []);
  run.first = await heart(7);
  await Promise.race([sent.promise, wait(3000)]);
  run.second = await heart(8);
  await wait(420);
  run.whileFirstHeld = await inspect(page);
  held.resolve();
  await wait(650);
  await check('late-reply', [8, 7]);
  run.visibleAfterLate = await heart(8, page, 'late');
  async function toggleVisible(p, n) {
    const target = p.locator('#ms-collection-results .ms-track').nth(n - 1);
    const before = await target.locator('[data-ms-action="like"]').first().getAttribute('aria-pressed');
    return before === 'true';
  }
  mode = 'lost';
  run.lost = await heart(9);
  await wait(650);
  run.missingReply = { now: await inspect(page), saved: await persisted(page) };
  mode = 'retry';
  if (!await toggleVisible(page, 9)) run.retry = await heart(9);
  await check('lost-ack', [9, 8, 7]);
  const old = await persisted(page);
  mode = 'rejected';
  run.rejected = await heart(10);
  const feedback = page.locator('#toast.visible').filter({ hasText: /收藏服务暂不可用|未能|稍后重试|连接暂时/ });
  run.feedback = await feedback.waitFor({ timeout: 1600 }).then(() => true, () => false);
  if (run.feedback) {
    await wait(220);
    await page.screenshot({ path: join(output, theme + '-error.png') });
  }
  await check('rejected', old);
  mode = 'accepted';
  run.accepted = await heart(10);
  await check('retry-after-rejection', [10, ...old]);
  run.unlike = await heart(10);
  await check('remove', old);
  run.end = await inspect(page);
  run.undisturbed = run.start.version === run.end.version && run.end.playing && !run.end.paused && run.end.t > run.start.t + 2;
  await page.evaluate(() => window.listeningQA().store.togglePlay());
  const tab = await page.context().newPage();
  tab.on('pageerror', error => run.errors.push(error.name));
  tab.setDefaultTimeout(6500);
  async function reopen(other) {
    await other.goto(site.origin + '/music.html');
    await other.waitForFunction(() => window.listeningQA?.().audio?.audio && document.querySelector('body.session-active'));
    await enter(false, other);
  }
  await reopen(tab);
  const shared = async route => {
    if (route.request().method() !== 'POST') return route.continue();
    const response = await route.fetch();
    await wait(680);
    return route.fulfill({ response });
  };
  await tab.route('**/api/favorites*', shared);
  mode = 'two-tabs';
  run.labels = await Promise.all([heart(11), heart(11, tab)]);
  await wait(1250);
  await check('two-tabs-add', [11, ...old]);
  run.peer = await inspect(tab);
  if (await toggleVisible(page, 11) && await toggleVisible(tab, 11)) {
    [run.cancel, run.peerCancel] = await Promise.all([heart(11), heart(11, tab)]);
    await wait(1250);
    await check('two-tabs-remove', old);
    run.peerAfter = await inspect(tab);
  }
  mode = 'propagate';
  await heart(12);
  await wait(1200);
  await check('one-tab-add', [12, ...old]);
  run.peerRefreshed = await toggleVisible(tab, 12);
  run.peerVisible = await heart(12, tab, 'other-tab');
  await tab.close();
  await reopen(page);
  await check('reopen', [12, ...old]);
  run.ok = run.calls[1]?.began >= run.calls[0]?.returned && run.stages.length === 10 && run.stages.every(r => r.ok) && run.undisturbed && run.peerRefreshed
    && same(run.peer.liked, [11, ...old]) && same(run.peerAfter?.liked, old) && !run.errors.length
    && run.visibleAfterLate === '取消收藏' && run.peerVisible === '取消收藏' && run.feedback;
  await page.context().close();
}
async function withVideo(theme) {
  const run = { theme, errors: [], video: true, changes: [], ok: false };
  results.push(run);
  const page = await site.open(browser, '混合收藏' + theme, theme, { viewport: { width: 360, height: 730 }, hasTouch: true });
  page.on('pageerror', error => run.errors.push(error.name));
  page.setDefaultTimeout(6500);
  await queue(page, 3, 'netease');
  await start(page);
  await playing(page);
  run.start = await inspect(page);
  await page.locator('.ms-tabs [data-ms-tab="library"]').tap();
  const library = page.locator('.ms-library-page');
  await library.getByRole('button', { name: /收藏的 B 站视频/ }).first().tap();
  await page.locator('[data-ms-action="bilibili-link"]').tap();
  const field = page.locator('#bilibili-link');
  const submit = page.locator('[data-bili-form="link"] button').first();
  await field.fill(videoLink);
  const sent = Promise.withResolvers();
  const release = Promise.withResolvers();
  await page.route('**/api/favorites/bilibili*', async route => {
    const response = await route.fetch();
    assert.equal(response.status(), 200);
    run.changes.push('video-committed');
    sent.resolve();
    await Promise.race([release.promise, wait(3800)]);
    run.changes.push('video-response');
    await route.fulfill({ response });
  });
  await page.route('**/api/favorites?*', async route => {
    if (route.request().method() === 'POST') run.changes.push('song');
    return route.continue();
  });
  await submit.tap();
  await Promise.race([sent.promise, wait(4000)]);
  run.disabled = await submit.isDisabled();
  // Keep the video dialog open. Simulate a second save from a player control
  // using the same store. There is no external video or streaming request.
  await page.evaluate(() => {
    const { store } = window.listeningQA();
    window.songWrite = store.toggleLike();
  });
  await wait(450);
  release.resolve();
  await page.evaluate(() => window.songWrite);
  await page.locator('.bilibili-status').filter({ hasText: '已收藏' }).waitFor();
  await wait(420);
  run.shown = await inspect(page);
  run.saved = await persisted(page);
  run.cleared = !(await field.inputValue()) && await submit.isEnabled();
  await page.screenshot({ path: join(output, theme + '-video.png') });
  run.ok = same(run.shown.liked, [1, 13]) && same(run.saved, [1, 13]) && run.cleared && run.disabled
    && run.start.version === run.shown.version && !run.shown.paused && run.shown.t > run.start.t && !run.errors.length;
  await save();
  await page.context().close();
}
async function record(fn, theme) {
  const before = results.length;
  try { await fn(theme); }
  catch (err) {
    if (results.length === before) throw err;
    const row = results.at(-1);
    row.ok = false;
    row.incomplete = err.name;
    console.error(theme, fn.name, err.name, err.stack?.split('\n').find(line => line.includes('verify-favorites-continuity.mjs:'))?.trim());
    await save();
    for (const context of browser.contexts()) await context.close();
  }
}
try {
  for (const theme of ['classic', 'glass']) {
    if (cases !== 'video') await record(exercise, theme);
    if (cases !== 'songs') await record(withVideo, theme);
  }
  assert.ok(results.every(r => r.ok));
} finally {
  await save();
  await browser.close();
  await site.app.close();
}
