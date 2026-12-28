import { compareSources, sameRecording } from './song-versions.js';
import { searchPlatforms, KUGOU_SOURCE_ID, BODIAN_SOURCE_ID } from './catalog-sources.js';

export const platforms = {
  netease: '网易云音乐', qq: 'QQ 音乐', kugou: '酷狗音乐',
  bodian: '波点音乐', bilibili: 'B 站',
};
export const strategies = {
  default: ['跟随原曲', '先用原曲，无法完整播放时按原规则找同版。'],
  quality: ['最高实际音质', '按本次返回的音质比较，受音质设置和设备支持限制。'],
  speed: ['优先起播', '参考当前网络下本机加载到可播的耗时。没有记录时先试原曲。'],
  data: ['节省流量', '请求标准音质，优先已知低码率，暂停预载和双路下载。'],
  order: ['指定平台顺序', '拖动平台或用上下按钮调整。键盘可用 Alt + ↑ / ↓。'],
  room: ['优先房间全员可播', '只影响本机播放。缺少全员验证时按实际音质选择。'],
};

const idPatterns = {
  netease: /^\d{1,24}$/, qq: /^[a-zA-Z0-9]{1,40}$/, kugou: KUGOU_SOURCE_ID,
  bodian: BODIAN_SOURCE_ID, bilibili: /^BV[A-Za-z0-9]{10}(?:-p[1-9]\d{0,3})?$/,
};
function validId(id) {
  if (typeof id !== 'string') return false;
  const [platform, value, extra] = id.split(':');
  return extra === undefined && Boolean(value && Object.hasOwn(idPatterns, platform) && idPatterns[platform].test(value));
}

export function preferences(input = {}) {
  const order = Array.isArray(input?.order) ? input.order : [];
  const pins = Object.entries(input?.pins || {}).filter(([id, target]) => validId(id) && validId(target)).slice(-200);
  return {
    mode: typeof input?.mode === 'string' && Object.hasOwn(strategies, input.mode) ? input.mode : 'default',
    order: [...new Set([...order.filter(key => searchPlatforms.includes(key)), ...searchPlatforms])],
    remember: input?.remember === true,
    pins: Object.fromEntries(pins),
  };
}

export class SourcePreferences {
  constructor(storage, username) {
    this.storage = storage;
    this.key = username && 'tongpin.source-preferences.v1.' + encodeURIComponent(username);
    this.value = preferences();
    this.samples = new Map();
    try {
      if (this.key) this.value = preferences(JSON.parse(storage?.getItem(this.key) || '{}'));
    } catch { /* Private browsing or invalid data. */ }
  }

  save(changes) {
    this.value = preferences({ ...this.value, ...changes });
    try {
      if (!this.storage || !this.key) return false;
      this.storage.setItem(this.key, JSON.stringify(this.value));
      return true;
    } catch { return false; }
  }

  pin(id, target) {
    const pins = { ...this.value.pins };
    delete pins[id];
    if (target) {
      if (!validId(id) || !validId(target)) return false;
      pins[id] = target;
    }
    return this.save({ pins });
  }

  active(trackId) {
    return this.value.mode !== 'default' || Boolean(this.value.pins[trackId]);
  }

  record(network, platform, ms) {
    if (!Object.hasOwn(platforms, platform) || !(ms > 0 && ms < 60000)) return;
    const key = network + ':' + platform;
    const previous = this.samples.get(key);
    this.samples.set(key, previous ? Math.round(previous * .6 + ms * .4) : Math.round(ms));
  }
}

export function networkClass(connection = globalThis.navigator?.connection) {
  return [connection?.type || '?', connection?.effectiveType || '?', Boolean(connection?.saveData)].join('/');
}

// Only an explicit, complete aggregate for this particular recording counts.
export function everyone(summary, count) {
  if (!summary || !Number.isSafeInteger(count) || count < 1) return false;
  const { confirmed, unknown, unavailable, total } = summary;
  return total === count && confirmed === total && unknown === 0 && unavailable === 0;
}

function rate(row) {
  const value = row.quality?.bitrate;
  return Number.isFinite(value) && value > 0 ? value : Infinity;
}

export function sourcePlan({ state, rows, preference, timings, failed, supportsFlac = true }) {
  const track = state.current;
  const { mode, order, pins } = preference;
  const pin = pins[track.id];
  const count = state.members?.length;
  const options = rows.filter(row => {
    if (!validId(row?.id) || (row.id !== track.id && !searchPlatforms.includes(row.platform))
      || row.id !== row.platform + ':' + row.sourceId || row.catalogOnly
      || row.preview || row.shared || failed.has(row.id) || !sameRecording(track, row)) return false;
    if (!supportsFlac && row.quality?.format === 'flac') return false;
    return row.availability === 'available';
  });
  const isCommon = row => state.playbackScope === 'room'
    && everyone(row.coverage ?? state.sourceCoverage?.[row.id], count);
  const common = mode === 'room' && options.some(isCommon);
  const reason = mode !== 'room' ? strategies[mode][0] : common ? '全员已确认可播'
    : state.playbackScope !== 'room' ? '独自听，按实际音质选择'
    : '缺少全员可播确认，按实际音质选择';
  const speed = row => timings.get(row.platform) ?? Infinity;
  options.sort((a, b) => {
    const remembered = Number(b.id === pin) - Number(a.id === pin);
    if (remembered) return remembered;
    if (mode === 'order') return order.indexOf(a.platform) - order.indexOf(b.platform) || compareSources(a, b);
    if (mode === 'speed') return speed(a) - speed(b) || Number(b.id === track.id) - Number(a.id === track.id);
    if (mode === 'data') return rate(a) - rate(b) || Number(Boolean(a.quality?.lossless)) - Number(Boolean(b.quality?.lossless))
      || Number(b.id === track.id) - Number(a.id === track.id);
    if (mode === 'default') return Number(b.id === track.id) - Number(a.id === track.id) || compareSources(a, b);
    return Number(isCommon(b) && common) - Number(isCommon(a) && common) || compareSources(a, b);
  });
  return { options, reason };
}

export async function selectSource({ client, state, request, preferences, failed, resolve, resolveOriginal }) {
  const { current, currentId } = state;
  const { signal, quality, supportsFlac = true } = request;
  const now = () => client.getPlaybackState?.().serverNow ?? Date.now();
  const pref = preferences.value;
  const pin = pref.pins[currentId];
  const currentTimings = () => {
    const network = networkClass();
    return new Map(Object.keys(platforms).map(key => [key, preferences.samples.get(network + ':' + key)]));
  };
  const initial = currentTimings();
  const fastestKnown = Math.min(...Array.from(initial.values(), value => value ?? Infinity));
  const direct = !pin && !failed.size && pref.mode === 'speed'
    && (!Number.isFinite(fastestKnown) || initial.get(current.platform) === fastestKnown);

  // Query only metadata and personal availability. Recheck the selected grant
  // against the still-current track before allowing the decoder to switch.
  const lookup = new AbortController();
  const timer = setTimeout(() => lookup.abort(), pref.mode === 'speed' ? 1100 : 6500);
  const rows = [];
  let original, refusal;
  try {
    async function search() {
      try {
        return await client.songVersions(currentId, {
          quality, signal: AbortSignal.any([signal, lookup.signal]), alternativesOnly: true,
          candidates: pin ? [pin] : [],
        });
      } catch (error) {
        if (signal.aborted || error.status === 401 || error.code === 'RESOLVE_AUTH_CHANGED') throw error;
        return [];
      }
    }
    const primary = failed.has(currentId) ? null : resolveOriginal().catch(error => {
      if (signal.aborted || error.status === 401 || error.code === 'RESOLVE_AUTH_CHANGED') throw error;
      refusal = error;
    });
    const [alternatives, result] = await Promise.all([direct ? [] : search(), primary]);
    signal.throwIfAborted();
    original = result;
    if (original?.kind === 'full' && !original.preview && !original.shared && original.source !== 'netease-public-outer'
      && (original.expiresAt == null || original.expiresAt > now())
      && (!original.resolvedPlatform || original.resolvedPlatform === current.platform)) {
      rows.push({ ...current, availability: 'available', quality: original.quality });
    }
    if (direct && !rows.length && !original?.shared && !lookup.signal.aborted) {
      alternatives.push(...await search());
    }
    for (const option of alternatives) {
      if (!option?.id || failed.has(option.id)) continue;
      if (option.id !== currentId) rows.push(option);
    }
  } finally { clearTimeout(timer); }

  const timings = currentTimings();
  const plan = candidates => sourcePlan({ state, rows: candidates, preference: pref, timings,
    failed, supportsFlac });
  let { options, reason } = plan(rows);
  const first = options[0];
  const checked = new Map();
  while (options.length) {
    const option = options.shift();
    signal.throwIfAborted();
    const local = option.id !== currentId;
    try {
      const source = local ? checked.get(option.id) ?? await resolve(option) : original;
      if (source?.kind !== 'full' || source.shared || source.preview || (!supportsFlac && source.quality?.format === 'flac')) {
        failed.add(option.id);
        continue;
      }
      // An authorization refresh can downgrade the issued stream after
      // discovery. Re-rank with that grant, keeping it only for this load.
      if (local && !checked.has(option.id) && ['quality', 'room', 'data'].includes(pref.mode)) {
        checked.set(option.id, source);
        const updated = plan([{ ...option, quality: source.quality }, ...options]);
        options = updated.options;
        reason = updated.reason;
        continue;
      }
      if (source.expiresAt != null && !(source.expiresAt > now())) {
        failed.add(option.id);
        continue;
      }
      signal.throwIfAborted();
      const fallback = failed.size || (pin && option.id !== pin) || first.id !== option.id;
      const message = pin === option.id ? '已使用单曲记忆' : reason;
      const elapsed = timings.get(option.platform);
      const detail = pref.mode === 'speed' ? (elapsed ? '，本机近期加载约 ' + elapsed + ' ms' : '，暂无本机测速') : '';
      return { source, option: local ? option : null,
        reason: (fallback ? '首选不可用，已回退。' : '') + message + ' · ' + platforms[option.platform] + detail };
    } catch (error) {
      if (signal.aborted || error.status === 401 || error.code === 'RESOLVE_AUTH_CHANGED') throw error;
      failed.add(option.id);
    }
  }
  if (original && failed.has(currentId)) {
    throw Object.assign(new Error('本次可用的音源已全部尝试，请稍后重试。'), { code: 'AUDIO_UNAVAILABLE' });
  }
  if (original?.expiresAt != null && !(original.expiresAt > now())) {
    throw Object.assign(new Error('当前音源已过期，请重新加载。'), { code: 'AUDIO_UNAVAILABLE' });
  }
  if (original?.quality?.format === 'flac' && !supportsFlac) {
    throw Object.assign(new Error('本机不支持当前无损格式，请改用标准音质。'), { code: 'AUDIO_UNAVAILABLE' });
  }
  if (original) return { source: original, reason: '未找到可确认的其他完整版本，沿用原曲检查。' };
  throw refusal || Object.assign(new Error('暂无可完整播放的同版音源。'), { code: 'AUDIO_UNAVAILABLE' });
}
