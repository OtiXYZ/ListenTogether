// Public playlist metadata only. Load the single read-only SDK operation
// directly, without its HTTP server, dotenv, login or playback modules.
const { randomBytes } = require('node:crypto');
const maxBytes = 8 * 1024 * 1024;

async function readPage({ id, page, pagesize }) {
  const axios = require('axios');
  const { createRequest } = require('kugoumusicapi/util/request');
  const { calculateMid } = require('kugoumusicapi/util/util');
  const playlist = require('kugoumusicapi/module/playlist_track_all');
  Object.assign(axios.defaults, { timeout: 6000, maxRedirects: 0, maxContentLength: maxBytes, proxy: false });
  const cookie = { KUGOU_API_MID: String(calculateMid(randomBytes(16).toString('hex'))) };
  const { status, body } = await playlist({ id, page, pagesize, cookie }, createRequest);
  if (status !== 200 || body?.status !== 1 || Number(body.error_code ?? 0) !== 0
    || !Array.isArray(body.data?.songs) || body.data.songs.length > pagesize
    || Buffer.byteLength(JSON.stringify(body.data)) > maxBytes) return null;
  return { data: body.data };
}

process.once('message', async params => {
  try {
    process.send(await readPage(params));
  } catch (error) {
    process.send(error?.code === 'MODULE_NOT_FOUND' ? { code: 'KUGOU_SDK_MISSING' } : null);
  }
});
