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
  });
  const { body, status } = response;
  if (status !== 200 || !body || typeof body !== 'object' || Number(body.error_code ?? 0) !== 0
      || (body.status != null && Number(body.status) !== 1 && !(['lyric','search_lyric'].includes(method) && Number(body.status) === 200))) return null;
  let result = ['lyric', 'search_lyric','song_url','playlist_tracks_add','playlist_tracks_del'].includes(method) ? body : body.data ?? body;
  if (['user_history','user_playlist','playlist_track_all_new'].includes(method) && body.data != null) {
    const { bp, has_more, total, total_count } = body;
    result = { bp, has_more, total, total_count, ...(Array.isArray(body.data) ? { list: body.data } : body.data) };
  }
  if (Buffer.byteLength(JSON.stringify(result)) > maxBytes) return null;
  return { result };
}
if (require.main === module) process.once('message', async payload => {
  try { process.send(await run(payload)); }
  catch (error) { process.send(error?.code === 'MODULE_NOT_FOUND' ? { missing: true } : null); }
});
module.exports = { run };
