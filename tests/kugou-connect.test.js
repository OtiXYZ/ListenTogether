import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { connect } from '../tools/kugou-cloud/connect.mjs';

const result = data => ({ status: 200, body: { status: 1, data } });
const key = 'fake-qr-data';
const url = 'https://h5.kugou.com/apps/loginQRCode/html/index.html?qrcode=' + key;
const token = 'private-test-value';
const mid = '123456789';

async function fixture(t, inputs = ['','YES']) {
  const root = await mkdtemp(join(tmpdir(), 'tongpin-qr-offline-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, 'config.json');
  const messages = [], requests = [], rendered = [];
  const checks = [1, 2, 2, 4];
  const sdk = {
    mid,
    login_qr_key(params) {
      requests.push(params);
      console.log(token);
      return result({ qrcode: key });
    },
    login_qr_create(params) { requests.push(params); return result({ url }); },
    login_qr_check(params) {
      requests.push(params);
      const status = checks.shift();
      return result(status === 4 ? { status, token, userid: 1234, unrelated: 'ignored' } : { status });
    },
    user_cloud(params) {
      requests.push(params);
      console.error(token);
      return result({ list: [
        { kv_id: 101, filename: '原\x1b[2J创\n录\u202e音' },
        { kv_id: '12345678901234567890', name: '第二个文件' },
        { kv_id: '99\r', filename: '无效编号' },
      ] });
    },
  };
  const run = () => connect({
    sdk, path, sleep: async () => {}, render: async value => { rendered.push(value); return '[QR]'; },
    ask: async prompt => { messages.push(prompt); return inputs.shift(); },
    write: text => messages.push(text),
  });
  return { run, root, path, sdk, messages, requests, rendered };
}

test('offline QR confirmation saves one private file and shares nothing by default', async t => {
  const f = await fixture(t);
  const original = console;
  assert.equal(await f.run(), true);
  assert.equal(console, original);
  assert.deepEqual(f.rendered, [url]);
  assert.equal(f.requests.length, 7);
  for (const request of f.requests.slice(0, -1)) {
    assert.equal(request.cookie.KUGOU_API_MID, mid);
    assert.equal(request.cookie.KUGOU_API_DEV, f.requests[0].cookie.KUGOU_API_DEV);
    assert.equal(request.cookie.token, undefined);
    assert.ok(Number.isSafeInteger(request.timestamp));
  }
  const cookie = { userid: '1234', token, KUGOU_API_MID: mid };
  assert.deepEqual(f.requests.at(-1), { page: 1, pagesize: 100, cookie });
  assert.deepEqual(await readdir(f.root), ['config.json']);
  assert.equal((await stat(f.path)).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(await readFile(f.path, 'utf8')), { cookie, shared: [] });
  assert.equal(f.messages.filter(line => line.startsWith('已扫码')).length, 1);
  assert.ok(f.messages.includes('101    原创 录 音'));
  assert.doesNotMatch(f.messages.join('\n'), /\x1b|\u202e|private-test-value|fake-qr-data|无效编号/);
});

test('only explicitly selected upload IDs are shared and large IDs stay strings', async t => {
  const f = await fixture(t, ['101， 12345678901234567890, 101', 'YES']);
  assert.equal(await f.run(), true);
  assert.deepEqual(JSON.parse(await readFile(f.path, 'utf8')).shared, ['101', '12345678901234567890']);
  assert.match(f.messages.join('\n'), /所有已登录用户/);
});

test('unlisted file IDs, declined confirmation, invalid QR origins and expired codes never write files', async t => {
  for (const [input, override] of [
    [['101,999', 'YES'], {}], [['101', ''], {}],
    [[], { login_qr_create: () => result({ url: url + '&redirect=example.org' }) }],
    [[], { login_qr_check: () => result({ status: 0 }) }],
    [[], { login_qr_check: () => result({ status: 4, userid: 123 }) }],
  ]) {
    const f = await fixture(t, input);
    Object.assign(f.sdk, override);
    assert.equal(await f.run(), false);
    assert.deepEqual(await readdir(f.root), []);
    if (override.login_qr_create) assert.deepEqual(f.rendered, []);
  }
});

test('SDK errors and diagnostic output never appear in terminal messages', async t => {
  const f = await fixture(t);
  f.sdk.user_cloud = () => { console.error(token); throw new Error(token); };
  const original = console;
  assert.equal(await f.run(), false);
  assert.equal(console, original);
  assert.deepEqual(await readdir(f.root), []);
  assert.doesNotMatch(f.messages.join('\n'), /private-test-value|fake-qr-data/);
});

test('an existing configuration blocks a new QR and a racing writer cannot be overwritten', async t => {
  for (const existing of [true, false]) {
    const f = await fixture(t);
    if (existing) await writeFile(f.path, 'existing');
    else f.sdk.user_cloud = async () => { await writeFile(f.path, 'existing'); return result({ list: [] }); };
    assert.equal(await f.run(), false);
    if (existing) assert.deepEqual(f.requests, []);
    assert.equal(await readFile(f.path, 'utf8'), 'existing');
  }
});
