import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { joinPair, queue, start } from './listening-fixture.mjs';

// Observe one real, signed-in WebView and a healthy desktop. Never replace
// the app's player or record account data, URLs or the room invitation.
export async function verifyStartupOutage({ host, device, result, fixture, both, active, check, save, events, setPhase }) {
  const control = async (path, method = 'POST') => {
    const response = await fetch(fixture + path, { method });
    assert.ok(response.ok, 'Expected an isolated startup-outage fixture');
    return response;
  };
  await joinPair(host, device);
  await device.evaluate(() => {
    const { store } = window.listeningQA();
    const { events, controller } = window.qaRoom;
    const report = store.reportDiagnostic;
    store.reportDiagnostic = function (type, data = {}) {
      if (type === 'room-sync' || type === 'source-recovery' || type === 'media-error') {
        const safe = value => /^[a-zA-Z0-9_-]{1,64}$/.test(value || '') ? value : undefined;
        events.push({ type, at: Date.now(), connected: this.getPlaybackState().connected,
          action: safe(data.action), code: safe(data.code) });
      }
      return report.call(this, type, data);
    };
    controller.signal.addEventListener('abort', () => { store.reportDiagnostic = report; }, { once: true });
  });
  async function observe(phase, end) {
    setPhase(phase);
    while (Date.now() < end) {
      result.stages.push({ phase, ...await both() });
      await wait(220);
    }
    await save();
  }

  await control('/audit-startup?hold=1');
  await queue(host, 1, 'netease');
  await start(host);
  const began = Date.now();
  await observe('waiting', began + 7900);
  // The normal heartbeat would race the source timeout. Confirm once, while
  // the control link is still healthy, to put the next heartbeat after it.
  const confirmed = await device.evaluate(async () => (await window.listeningQA().store.refresh()).connected);
  assert.ok(confirmed);
  await observe('waiting', began + 10000);
  await control('/audit-offline-server?unavailable=1&target=device');
  await observe('offline', Date.now() + 20400);
  await control('/audit-startup?hold=0');
  await observe('restored', Date.now() + 10000);

  const trace = result.delivery = await (await control('/audit-startup', 'GET')).json();
  const rows = result.stages;
  const last = rows.at(-1);
  const moving = rows.find((row, i) => {
    const prior = rows[i - 1];
    if (prior?.phase !== 'restored' || !active(prior) || !active(row)) return false;
    const step = row.a.t - prior.a.t;
    return step > 30 && step < 1.55 * (row.at - prior.at) + 65;
  });
  const phone = await events(device);
  const timeout = phone.find(e => e.type === 'media-error' && e.code === 'SOURCE_RECOVERY_TIMEOUT');
  const recovered = phone.filter(e => e.type === 'source-recovery' && e.action === 'room-restored');
  result.recoveryMs = moving ? moving.at - trace.released : null;
  result.lastDeltaMs = last.a.t - last.b.t;
  check('media and the second resolve held', trace.media[0]?.held && trace.resolves[1]?.held);
  check('source timeout before room heartbeat', timeout?.connected);
  check('room temporarily unavailable', rows.some(r => r.phase === 'offline' && !r.a.connected));
  check('no unsolicited controls', result.writes.every(w => w.label === 'setup' && w.key === 'host'));
  check('desktop unaffected', last.b.t > 34000 && last.b.pauses === 0 && last.b.loads === 1);
  check('one fresh resolve after reconnect', recovered.length === 1 && trace.resolves.length === 3
    && trace.resolves[2].at >= trace.released && !trace.resolves[2].held);
  check('both moving on original track', moving && active(last) && last.a.current === rows[0].b.current
    && last.a.version === rows[0].b.version && last.a.t > moving.a.t);
  console.log('Startup recovery (ms)', result.recoveryMs, 'delta (ms)', result.lastDeltaMs,
    result.checks.filter(c => !c.passed).map(c => c.name));
}
