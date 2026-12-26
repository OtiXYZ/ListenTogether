// Run in a short-lived process with no inherited credentials or log streams.
// Only two read-only SDK modules are loaded. No third-party HTTP server.
import { createRequire } from 'node:module';
import { listFiles } from './files.mjs';

const require = createRequire(import.meta.url);
const { createRequest } = require('kugoumusicapi/util/request');
const userCloud = require('kugoumusicapi/module/user_cloud');
const cloudUrl = require('kugoumusicapi/module/user_cloud_url');
const axios = createRequire(require.resolve('kugoumusicapi'))('axios');
Object.assign(axios.defaults, { timeout: 5000, maxRedirects: 0, maxContentLength: 2 ** 20, proxy: false });

process.once('message', async ({ cookie, shared, file }) => {
  try {
    if (file) {
      const { hash, name, album_audio_id, audio_id } = file;
      const response = await cloudUrl({ cookie, hash, name, album_audio_id, audio_id }, createRequest);
      if (response.status === 200) return process.send(response.body);
    } else {
      const allowed = new Set(shared);
      const rows = await listFiles(params => userCloud(params, createRequest), cookie, shared);
      return process.send(rows.filter(row => allowed.has(String(row.kv_id))));
    }
  } catch { /* Never return SDK errors, request bodies or credentials. */ }
  process.send(null);
});
