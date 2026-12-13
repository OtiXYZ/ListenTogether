// node scripts/verify-search-counts.mjs <checkout> <new-results> [chromium|webkit]
// Compare the displayed count to the actual choices in solo search, a custom playlist and a room.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { browserFor, fixture, joinPair, queue } from './qa/listening-fixture.mjs';

const [source, dir, engine = 'chromium'] = process.argv.slice(2);
assert.ok(source && dir && ['chromium', 'webkit'].includes(engine));
const output = join(dir, engine);
await mkdir(output, { recursive: true });
const results = [];
const browser = await browserFor(engine);
try {
  for (const theme of ['classic', 'glass']) {
    const site = await fixture({ source, platform: 'netease', count: 24, duration: 150 });
    const songs = site.tracks.slice(0, 12);
    const versions = songs.map((song, i) => ({
      ...song, id: 'qq:ABC' + i, sourceId: 'ABC' + i, platform: 'qq',
    }));
    const pairs = [...songs, ...versions];
    const provide = tracks => site.tracks.splice(0, site.tracks.length, ...tracks);
    provide(pairs);
    const pages = [];
    const test = { theme, cases: [], errors: [], ok: false };
    try {
      const open = async name => {
        const page = await site.open(browser, name, theme, { viewport: { width: 320, height: 568 }, hasTouch: true });
        pages.push(page);
        page.setDefaultTimeout(6000);
        page.on('pageerror', error => test.errors.push(error.name));
        return page;
      };
      const page = await open('曲目计数甲');
      const dialog = page.locator('#search-dialog[open]');
      const list = dialog.locator('#search-results');
      const input = dialog.locator('#song-search');
      const search = async text => {
        await input.fill(text);
        await input.press('Enter');
      };
      const inspect = async (name, total, visible, grouped) => {
        await page.waitForFunction(n => {
          const list = document.querySelector('#search-dialog[open] #search-results[aria-busy=false]');
          return list && list.querySelectorAll('.search-result').length === n
            && (n || list.textContent.includes('没有找到'));
        }, visible);
        await page.waitForTimeout(370);
        const detail = await dialog.evaluate(d => {
          const label = d.querySelector('#search-results-label');
          return {
            label: label.textContent, feedback: d.querySelector('#search-feedback').textContent,
            rows: d.querySelectorAll('#search-results .search-result').length,
            sources: d.querySelectorAll('[data-action=search-versions]').length,
            overflow: Math.max(label.scrollWidth - label.clientWidth, d.scrollWidth - d.clientWidth),
          };
        });
        const count = Number(detail.label.match(/(\d+) 首/)?.[1]);
        const announce = detail.feedback.match(/已找到 (\d+) 首/);
        const pass = detail.rows === visible && count === visible && detail.sources === grouped
          && (visible < total ? detail.label.includes('合并前 ' + total + ' 条') : !detail.label.includes('合并前'))
          && (name === 'room' || !visible ? !announce : Number(announce?.[1]) === visible) && detail.overflow <= 1;
        test.cases.push({ name, total, ...detail, pass });
        await page.screenshot({ path: join(output, theme + '-' + name + '.png'), scale: 'css' });
      };
      const close = async () => {
        await dialog.locator('[data-action=close-dialog]').tap();
        await dialog.waitFor({ state: 'hidden' });
      };
      await page.locator('.listening-search:visible').first().tap();
      await search('双来源');
      await inspect('solo', 24, 12, 12);
      await dialog.locator('[data-platform=qq][data-action=search-platform]').tap();
      await list.locator('[data-id="qq:ABC0"]').first().waitFor();
      await inspect('single', 12, 12, 0);
      // Keep a live edition separate and keep both same-platform-only rows selectable.
      provide([...songs, { ...versions[0], title: songs[0].title + ' 现场' }, versions[1],
        { ...songs[2], id: 'netease:48491', sourceId: '48491' }]);
      await dialog.locator('[data-platform=all][data-action=search-platform]').tap();
      await inspect('partial', 15, 14, 1);
      provide([]);
      await search('无匹配');
      await inspect('empty', 0, 0, 0);
      await close();
      provide(pairs);
      const id = await page.evaluate(async () =>
        (await window.listeningQA().store.createPlaylist('两种来源')).id);
      await page.locator('.ms-tabs [data-ms-tab=library]').tap();
      await page.locator('.ms-library-page [data-ms-action=playlist][data-ms-id="' + id + '"]').tap();
      await page.locator('[data-ms-add-to-playlist]:visible').first().tap();
      await search('两种来源');
      await inspect('playlist', 24, 24, 0);
      const last = versions.at(-1).id;
      await list.locator('[data-action=playlist-add-track][data-id="' + last + '"]').tap();
      await page.waitForFunction(([id, last]) => window.listeningQA().state.playlists
        .find(p => p.id === id)?.tracks.some(t => t.id === last), [id, last]);
      await close();
      await page.reload();
      await page.waitForFunction(([id, last]) => window.listeningQA?.().state?.playlists
        .find(p => p.id === id)?.tracks.some(t => t.id === last), [id, last]);
      test.persisted = true;
      const peer = await open('曲目计数乙');
      await joinPair(page, peer);
      await queue(page, 1, 'netease');
      await page.locator('.ms-room-actions [data-ms-action=search]').tap();
      await search('同房点歌');
      await inspect('room', 24, 12, 12);
      await list.locator('[data-action=search-versions]').last().tap();
      const options = page.locator('#version-options [data-action=version-choose]');
      await options.last().waitFor();
      assert.equal(await options.count(), 2);
      await page.locator('#version-options [data-id="' + last + '"]').tap();
      await Promise.all(pages.map(p => p.waitForFunction(last =>
        window.listeningQA().state.queue.filter(id => id === last).length === 1, last)));
      test.written = true;
      test.ok = !test.errors.length && test.cases.length === 6 && test.cases.every(row => row.pass);
    } catch (error) {
      test.errors.push(error.name);
      console.error(theme, error.name, error.stack?.split('\n').find(s => s.includes('.mjs:')));
      await pages[0]?.screenshot({ path: join(output, theme + '-failure.png'), scale: 'css' }).catch(() => {});
    } finally {
      results.push(test);
      console.log(theme, test.cases.map(t => t.name + '=' + t.pass).join(' '), test.persisted, test.written);
      await writeFile(join(output, 'result.json'), JSON.stringify(results, null, 2) + '\n');
      await Promise.all(pages.map(p => p.context().close()));
      await site.app.close();
    }
  }
} finally {
  await browser.close();
}
assert.ok(results.length === 2 && results.every(test => test.ok));
