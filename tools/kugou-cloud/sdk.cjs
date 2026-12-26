// Only expose the selected operations to the isolated worker. Never load the
// SDK's standalone HTTP server or read the host's configuration.
const { randomBytes } = require('node:crypto');
const operations = {
  search: () => require('kugoumusicapi/module/search'),
  artist_audios_new: () => require('kugoumusicapi/module/artist_audios_new'),
  artist_albums: () => require('kugoumusicapi/module/artist_albums'),
  artist_detail: () => require('kugoumusicapi/module/artist_detail'),
  album_audios: () => require('kugoumusicapi/module/album_audios'),
  search_hot: () => require('kugoumusicapi/module/search_hot'),
  search_suggest: () => require('kugoumusicapi/module/search_suggest'),
  rank_list: () => require('kugoumusicapi/module/rank_list'),
  rank_audio: () => require('kugoumusicapi/module/rank_audio'),
  search_lyric: () => require('kugoumusicapi/module/search_lyric'),
  lyric: () => require('kugoumusicapi/module/lyric'),
  user_playlist: () => require('kugoumusicapi/module/user_playlist'),
  user_history: () => require('kugoumusicapi/module/user_history'),
  everyday_recommend: () => require('kugoumusicapi/module/everyday_recommend'),
  playlist_track_all_new: () => require('kugoumusicapi/module/playlist_track_all_new'),
  playlist_tracks_add: () => require('kugoumusicapi/module/playlist_tracks_add'),
  playlist_tracks_del: () => require('kugoumusicapi/module/playlist_tracks_del'),
  song_url: () => require('kugoumusicapi/module/song_url'),
};
const maxBytes = 8 * 1024 * 1024;
async function run({ method, params, account }) {
  if (!Object.hasOwn(operations, method)) return null;
  if (method === 'lyric' && (params.fmt !== 'lrc' || params.decode !== true)) return null;
  if (method === 'search' && !['album', 'special', 'author', 'song'].includes(params.type)) return null;
  const axios = require('axios');
  const { createRequest } = require('kugoumusicapi/util/request');
  const { calculateMid } = require('kugoumusicapi/util/util');
  Object.assign(axios.defaults, { timeout: 6200, maxRedirects: 0, maxContentLength: maxBytes, proxy: false });
  const cookie = account || { KUGOU_API_MID: String(calculateMid(randomBytes(16).toString('hex'))) };
  const handler = operations[method]();
  const response = await handler({ ...params, cookie }, options => {
    if (options.baseURL && !['https://gateway.kugou.com','https://lyrics.kugou.com'].includes(options.baseURL)) throw Error();
    const addPath = method === 'playlist_tracks_add' && options.url === '/cloudlist.service/v6/add_song';
    if ((!addPath && !/^\/[a-zA-Z_0-9/-]+$/.test(options.url)) || options.url.startsWith('//')) throw Error();
    return createRequest(options);
  }).catch(error => ({ status: 502, body: error?.body, headers: error?.headers }));
  const { body, status, headers } = response;
  // The SDK rejects some API errors and resolves others. Only pass an
  // allowlisted error code across IPC, never the challenge or SDK payload.
  const codes = [body?.error_code, body?.errcode];
  const song = method === 'song_url';
  if (song) codes.push(body?.data?.error_code, body?.data?.errcode);
  if (body?.ssaCode || (song && body?.data?.ssaCode)
      || Object.entries(headers || {}).some(([key, value]) => key.toLowerCase() === 'ssa-code' && value)
      || codes.some(code => [20028, 34139, '20028', '34139'].includes(code))) {
    return { code: 'KUGOU_VERIFICATION_REQUIRED' };
  }
  if (account && codes.some(code => [20017, 20018, '20017', '20018'].includes(code))) {
    return { code: 'KUGOU_LOGIN_EXPIRED' };
  }
  if (song && codes.some(code => code === 20030 || code === '20030')) return { code: 'KUGOU_PLAY_LIMIT_REACHED' };
  if (song && [body?.status, body?.data?.status].some(value => [2, 3, '2', '3'].includes(value))) {
    return { code: 'AUDIO_UNAVAILABLE' };
  }
  if (status !== 200 || !body || typeof body !== 'object' || codes.some(code => Number(code ?? 0) !== 0)
      || (body.status != null && Number(body.status) !== 1 && !(['lyric','search_lyric'].includes(method) && Number(body.status) === 200))) return null;
  let result = ['lyric', 'search_lyric','song_url','playlist_tracks_add','playlist_tracks_del'].includes(method) ? body : body.data ?? body;
  if (['user_history','user_playlist','playlist_track_all_new'].includes(method) && body.data != null) {
    const { bp, has_more, total, total_count, count, begin_idx, list_info } = body;
    result = { bp, has_more, total, total_count, count, begin_idx, list_info, ...(Array.isArray(body.data) ? { list: body.data } : body.data) };
  }
  if (Buffer.byteLength(JSON.stringify(result)) > maxBytes) return null;
  return { result };
}
if (require.main === module) process.once('message', async payload => {
  try { process.send(await run(payload)); }
  catch (error) { process.send(error?.code === 'MODULE_NOT_FOUND' ? { missing: true } : null); }
});
module.exports = { run };
