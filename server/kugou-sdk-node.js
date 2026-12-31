import { fork } from 'node:child_process';
import { existsSync } from 'node:fs';
import { ProviderError } from './music-providers.js';
import { kugouProviderError } from './kugou-member.js';

const tool = file => new URL('../tools/kugou-cloud/' + file, import.meta.url);
export const hasKugouSDK = () => existsSync(tool('sdk.NOTICES.txt')) || existsSync(tool('node_modules/kugoumusicapi/package.json'));
const publicMethods = new Set(['search', 'artist_audios_new', 'artist_albums', 'artist_detail', 'album_audios',
  'search_hot', 'search_suggest', 'rank_list', 'rank_audio', 'search_lyric', 'lyric']);
const privateMethods = new Set(['user_playlist', 'user_history', 'everyday_recommend', 'playlist_track_all_new',
  'playlist_tracks_add', 'playlist_tracks_del', 'song_url']);
const aborted = () => new ProviderError('REQUEST_ABORTED', '请求已取消。', 499);
const unavailable = () => kugouProviderError();
let pending = 0;

// This is an internal transport. No route accepts arbitrary method names or
// SDK parameters. Pass account credentials via a private pipe and never argv.
export async function callKugou(method, params, { signal, account } = {}) {
  if (signal?.aborted) throw aborted();
  if (!params || typeof params !== 'object' || ['userid','token','cookie','dfid','baseURL','headers','proxy'].some(k => Object.hasOwn(params,k))
    || (account ? !privateMethods.has(method) || !account.userid || !account.token : !publicMethods.has(method))) throw unavailable();
  // song_url otherwise substitutes a new, unregistered identifier per request.
  if (method === 'song_url' && (typeof account.dfid !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(account.dfid))) {
    throw new ProviderError('KUGOU_DEVICE_UNAVAILABLE', '暂时无法向酷狗登记播放设备，请稍后重试。', 502);
  }
  if (pending >= 8) throw new ProviderError('KUGOU_BUSY', '酷狗请求较多，请稍后重试。', 429);
  const env = account?.lite === true ? { platform: 'lite' } : {};
  if (account) {
    account = { ...account };
    delete account.lite;
  }
  const child = fork(tool('sdk.cjs'), [], { env, execArgv: [], stdio: ['ignore','ignore','ignore','ipc'] });
  pending++;
  return new Promise((resolve, reject) => {
    let done = false;
    const abort = () => finish(aborted());
    const deadline = setTimeout(() => finish(unavailable()), 7400);
    function finish(error, result) {
      if (done) return;
      done = true;
      pending--;
      clearTimeout(deadline);
      signal?.removeEventListener('abort', abort);
      if (!child.killed && child.exitCode === null) child.kill();
      if (error) reject(error); else resolve(result);
    }
    child.once('message', msg => {
      if (msg?.missing) return finish(new ProviderError('KUGOU_SDK_MISSING','站点未安装酷狗组件。',503));
      if (msg?.code) {
        if ((!account && msg.code === 'KUGOU_LOGIN_EXPIRED')
            || (method !== 'song_url' && ['KUGOU_PLAY_LIMIT_REACHED', 'AUDIO_UNAVAILABLE'].includes(msg.code))) {
          return finish(unavailable());
        }
        return finish(kugouProviderError(msg.code));
      }
      if (!msg?.result || typeof msg.result !== 'object') return finish(unavailable());
      finish(null, msg.result);
    });
    child.once('error', () => finish(unavailable()));
    child.once('exit', () => finish(unavailable()));
    signal?.addEventListener('abort', abort, { once: true });
    try { child.send({ method, params, account }, error => { if (error) finish(unavailable()); }); }
    catch { finish(unavailable()); }
  });
}
