import { fork } from 'node:child_process';

const reader = new URL('../tools/kugou-cloud/playlist.cjs', import.meta.url);
const collection = /^collection_[0-9]{1,3}_[0-9]{1,20}_[0-9]{1,20}_[0-9]{1,20}$/;
const error = (code, message, status) => Object.assign(new Error(message), { code, status });
const aborted = () => error('REQUEST_ABORTED', '歌单读取已取消。', 499);
const unavailable = () => error('KUGOU_PLAYLIST_UNAVAILABLE', '酷狗歌单暂时无法读取。', 502);

// One process per page. The SDK may log raw failures and inspect the host
// environment, so neither its logs nor any account context cross this boundary.
export async function readKugouPlaylistPage({ id, page = 1, pagesize = 100, signal } = {}) {
  if (signal?.aborted) throw aborted();
  if (typeof id !== 'string' || !collection.test(id) || !Number.isInteger(page) || page < 1 || page > 20 || pagesize !== 100) {
    throw error('INVALID_KUGOU_PLAYLIST_PAGE', '酷狗歌单编号或分页参数无效。', 400);
  }
  return new Promise((resolve, reject) => {
    const child = fork(reader, [], { env: {}, execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const cancel = () => finish(aborted());
    const timer = setTimeout(() => finish(unavailable()), 7000);
    let done = false;
    function finish(failure, data) {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancel);
      if (child.exitCode === null && !child.killed) child.kill();
      if (failure) reject(failure);
      else resolve(data);
    }
    child.once('message', message => {
      if (message?.code === 'KUGOU_SDK_MISSING') {
        return finish(error('KUGOU_SDK_MISSING', '未安装酷狗歌单组件，请在 tools/kugou-cloud 目录执行 npm ci。', 503));
      }
      if (!Array.isArray(message?.data?.songs) || message.data.songs.length > pagesize) return finish(unavailable());
      finish(null, message.data);
    });
    child.once('error', () => finish(unavailable()));
    child.once('exit', () => finish(unavailable()));
    signal?.addEventListener('abort', cancel, { once: true });
    child.send({ id, page, pagesize }, failure => { if (failure) finish(unavailable()); });
  });
}
