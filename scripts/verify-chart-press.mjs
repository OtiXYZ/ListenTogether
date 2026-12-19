// node scripts/verify-chart-press.mjs <checkout> <output> [chromium|webkit]
// Release the in-flight chart response *during* a real press, after the slide ends.
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { browserFor, fixture } from './qa/listening-fixture.mjs';
const [source, dir, engine = 'chromium'] = process.argv.slice(2);
const target = resolve(dir, engine);
await mkdir(target, { recursive: true });
const browser = await browserFor(engine);
const lab = await fixture({ source, platform: 'netease', count: 8 });
const checks = [];
try {
  for (const theme of ['classic', 'glass']) {
    const p = await lab.open(browser, '榜单触控' + theme, theme, { viewport: { width: 870, height: 510 } });
    p.setDefaultTimeout(5000);
    const errors = [];
    p.on('pageerror', e => errors.push(e.name));
    const gate = Promise.withResolvers();
    const sent = Promise.withResolvers();
    const chart = url => url.pathname === '/api/home-music' && url.searchParams.get('kind') === 'chart';
    await p.route(chart, async r => {
      const platform = new URL(r.request().url()).searchParams.get('platform');
      if (platform === 'netease') { sent.resolve(); await gate.promise; }
      const tracks = lab.tracks.map(t => ({ ...t, id: platform + ':' + t.sourceId, platform, title: platform + ' ' + t.title }));
      await r.fulfill({ json: { status: 'ready', tracks } });
    });
    const result = { theme, errors, pass: false };
    checks.push(result);
    try {
      const panel = p.locator('.ms-home-feed-page');
      const tab = id => panel.locator(`[data-ms-action="home-music-chart-tab"][data-ms-id="${id}"]`);
      const current = panel.locator('.listening-chart-viewport > .listening-platform-results:not(.listening-chart-outgoing)');
      await p.locator('[data-ms-action="home-music-section"][data-ms-id="chart"]').click();
      await current.getByText('qq 连续播放 1', { exact: true }).waitFor();
      await tab('netease').click();
      await Promise.race([sent.promise, p.waitForTimeout(1500)]);
      await current.locator('.listening-discovery-progress').waitFor();
      await p.waitForTimeout(450);
      const trigger = await tab('qq').elementHandle();
      const box = await trigger.boundingBox();
      await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await p.mouse.down();
      gate.resolve();
      await current.getByText('netease 连续播放 1', { exact: true }).waitFor();
      result.keptTrigger = await trigger.evaluate(el => el.isConnected);
      await p.mouse.up();
      await p.waitForTimeout(450);
      result.selection = await panel.locator('[aria-pressed=true][data-ms-action=home-music-chart-tab]').getAttribute('data-ms-id');
      result.correctRows = await current.getByText('qq 连续播放 1', { exact: true }).isVisible();
      await p.screenshot({ path: join(target, theme + '-selected.png'), scale: 'css' });
      await p.goBack({ waitUntil: 'commit' });
      await p.locator('.ms-home-page').waitFor();
      await p.goForward({ waitUntil: 'commit' });
      await panel.waitFor();
      result.persisted = await current.getByText('qq 连续播放 1', { exact: true }).isVisible();
      result.pass = result.keptTrigger && result.selection === 'qq' && result.correctRows && result.persisted && !errors.length;
    } catch (error) {
      errors.push(error.message.slice(0, 130));
    } finally {
      gate.resolve();
      await p.context().close();
      console.log(result);
      await writeFile(join(target, 'checks.json'), JSON.stringify(checks, null, 2));
    }
  }
} finally {
  await browser.close();
  await lab.app.close();
  if (checks.some(c => !c.pass)) process.exitCode = 1;
}
