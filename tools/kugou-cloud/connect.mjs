import { Console } from 'node:console';
import { randomBytes } from 'node:crypto';
import { lstat, mkdir, open, unlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { stripVTControlCharacters } from 'node:util';
import { listFiles } from './files.mjs';

const require = createRequire(import.meta.url);
const defaultPath = fileURLToPath(new URL('../../.local/kugou-cloud.json', import.meta.url));
const qrBase = 'https://h5.kugou.com/apps/loginQRCode/html/index.html?qrcode=';
class Notice extends Error {}

function loadSdk() {
  // The package's general server entry loads .env from the working directory.
  // Use only its QR and upload-list modules with a new, isolated device session.
  const axios = createRequire(require.resolve('kugoumusicapi'))('axios');
  Object.assign(axios.defaults, { timeout: 8000, maxRedirects: 0, maxContentLength: 2 ** 20, proxy: false });
  const { createRequest, calculateMid } = require('kugoumusicapi/util');
  const api = { mid: String(calculateMid(randomBytes(16).toString('hex'))) };
  for (const method of ['login_qr_key', 'login_qr_create', 'login_qr_check', 'user_cloud']) {
    const handler = require('kugoumusicapi/module/' + method);
    api[method] = params => handler(params, createRequest);
  }
  return api;
}

function data(result) {
  if (result?.status !== 200 || !result.body?.data || Number(result.body.error_code ?? 0) !== 0) {
    throw new Notice('酷狗暂时无法完成扫码登录，请稍后重试。');
  }
  return result.body.data;
}

async function login({ sdk, render, write, sleep }) {
  if (typeof sdk.mid !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(sdk.mid)) throw new Notice('无法初始化酷狗设备会话。');
  const device = { KUGOU_API_MID: sdk.mid, KUGOU_API_DEV: randomBytes(5).toString('hex').toUpperCase() };
  const options = () => ({ cookie: { ...device }, timestamp: Date.now() });
  const first = data(await sdk.login_qr_key(options()));
  const key = first.qrcode ?? first.key;
  if (typeof key !== 'string' || !/^[A-Za-z0-9_.~-]{1,256}$/.test(key)) throw new Notice('酷狗未返回有效的二维码。');
  const { url } = data(await sdk.login_qr_create({ ...options(), key }));
  if (url !== qrBase + key) throw new Notice('二维码地址无法确认，已取消连接。');
  write('请用你自己的酷狗音乐 App 扫码，核对登录设备后再确认。请勿分享二维码。');
  write(await render(url));
  let scanned = false;
  const deadline = Date.now() + 120_000;
  for (let attempt = 0; attempt < 60 && Date.now() < deadline; attempt++) {
    await sleep(2000);
    const check = data(await sdk.login_qr_check({ ...options(), key }));
    const status = String(check.status);
    if (status === '1') continue;
    if (status === '2') {
      if (!scanned) write('已扫码，等待你在酷狗 App 内确认。');
      scanned = true;
      continue;
    }
    if (status === '0') break;
    const { userid, token } = check;
    if (status !== '4' || !(typeof userid === 'string' || Number.isSafeInteger(userid))
      || !/^[1-9]\d{0,19}$/.test(userid) || typeof token !== 'string' || !/^[!-~]{1,2048}$/.test(token)) {
      throw new Notice('未获得有效的酷狗登录授权，未保存配置。');
    }
    return { userid: String(userid), token, KUGOU_API_MID: device.KUGOU_API_MID };
  }
  throw new Notice('二维码已过期，请重新运行连接工具。');
}

function title(row) {
  const text = [row.filename, row.songname, row.name, row.audio_info?.songname]
    .find(value => typeof value === 'string' && value.trim()) || '未命名文件';
  return stripVTControlCharacters(text).replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim().slice(0, 160);
}

async function choose(files, ask, write) {
  const available = new Map(files.map(row => [String(row.kv_id), title(row)]));
  write(`已找到 ${available.size} 个云盘文件，最多列出前 1,000 个。`);
  if (!available.size) return [];
  write('文件编号（kv_id）    文件名');
  for (const [id, name] of available) write(`${id}    ${name}`);
  write('选中的文件可供同频所有已登录用户播放。请只选择你有权向他们提供的文件。');
  const answer = (await ask('输入文件编号，用逗号分隔。直接回车不共享任何文件。\n> ')).trim();
  if (!answer) return [];
  const ids = [...new Set(answer.split(/[,，]/).map(id => id.trim()))];
  if (!ids.every(id => available.has(id))) throw new Notice('选项中有未列出的文件编号，未保存配置。');
  write('即将共享以下文件');
  for (const id of ids) write(`${id}    ${available.get(id)}`);
  return ids;
}

async function ensureNew(path) {
  try { await lstat(path); }
  catch (error) { if (error.code === 'ENOENT') return; throw error; }
  throw new Notice('配置文件已存在，工具不会读取或覆盖它。');
}

async function save(path, config) {
  const directory = dirname(path);
  try { await mkdir(directory, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const parent = await lstat(directory);
  if (!parent.isDirectory() || (parent.mode & 0o022)) throw new Notice('请使用仅自己可写的私有目录。');
  const file = await open(path, 'wx', 0o600);
  try {
    await file.chmod(0o600);
    await file.writeFile(JSON.stringify(config, null, 2) + '\n');
    await file.sync();
  } catch (error) {
    await unlink(path);
    throw error;
  } finally { await file.close(); }
}

// Run only in this standalone process. The SDK may log whole response objects.
export async function connect({ sdk, ask, write, path = defaultPath, sleep = wait,
  render = url => require('qrcode').toString(url, { type: 'terminal', small: true }) }) {
  const original = globalThis.console;
  globalThis.console = new Console(new Writable({ write(_chunk, _encoding, done) { done(); } }));
  try {
    await ensureNew(path);
    sdk ??= loadSdk();
    const cookie = await login({ sdk, render, write, sleep });
    const files = await listFiles(params => sdk.user_cloud(params), { ...cookie });
    const shared = await choose(files, ask, write);
    const confirmation = await ask(`将以 0600 权限保存酷狗登录凭据，共享 ${shared.length} 个文件。输入 YES 确认，直接回车取消。\n> `);
    if (confirmation.trim() !== 'YES') { write('已取消，未保存配置。'); return false; }
    await save(path, { cookie, shared });
    write('已保存私密配置，请勿发送或提交此文件。以后可在 shared 数组中按字符串列出允许共享的文件编号。');
    write('在服务端用 TONGPIN_KUGOU_CLOUD_FILE 指定该配置的绝对路径，重启同频后在酷狗中搜索。');
    return true;
  } catch (error) {
    write(error instanceof Notice ? error.message : '连接或保存失败，请检查依赖、网络和私密目录权限。');
    return false;
  } finally { globalThis.console = original; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 2 || !process.stdin.isTTY || !process.stdout.isTTY) {
    process.stderr.write('请在本机交互式终端直接运行 node tools/kugou-cloud/connect.mjs，勿重定向输入输出。\n');
    process.exitCode = 1;
  } else {
    // Same isolated SDK settings as the server's cloud reader.
    delete process.env.KUGOU_API_PROXY;
    delete process.env.platform;
    const tty = createInterface({ input: process.stdin, output: process.stdout });
    try {
      const saved = await connect({ ask: prompt => tty.question(prompt), write: line => process.stdout.write(line + '\n') });
      if (!saved) process.exitCode = 1;
    } finally { tty.close(); }
  }
}
