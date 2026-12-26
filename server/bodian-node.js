// The client is confined to the Node server. Worker and older Node deployments
// retain the public H5 search adapter, without exposing any SDK methods to users.
import { randomBytes } from 'node:crypto';
import { request as httpsRequest } from 'node:https';
import { createBodianApi } from 'bodian-music-api';
import { SEARCH_TIMEOUT_MS, aborted, unavailable } from './search-helpers.js';
import { bodianResults, searchBodian } from './bodian.js';

const deviceId = randomBytes(16).toString('hex');

export async function searchBodianNode(query, limit, { signal, request = httpsRequest } = {}) {
  if (Number(process.versions.node.split('.')[0]) < 24) return searchBodian(query, limit, { signal });
  if (signal?.aborted) throw aborted();
  const timeout = AbortSignal.timeout(SEARCH_TIMEOUT_MS);
  const deadline = signal ? AbortSignal.any([timeout, signal]) : timeout;
  const api = createBodianApi({
    deviceId,
    requestFactory({ url, method }, onResponse) {
      const target = new URL(url);
      if (method !== 'GET' || target.username || target.password ||
        target.origin + target.pathname !== 'https://bd-api.kuwo.cn/api/search/music/list') throw unavailable();
      return request(target, { method, signal: deadline }, onResponse);
    },
  });
  const result = await api.request('search', { query, limit, offset: 0 });
  if (signal?.aborted) throw aborted();
  if (deadline.aborted || !result.ok) throw unavailable();
  return bodianResults(result.data, limit);
}
