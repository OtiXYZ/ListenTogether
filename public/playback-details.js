const unknown = '未确认';
const platforms = { netease: '网易云音乐', qq: 'QQ 音乐', kugou: '酷狗音乐', bodian: '波点音乐', bilibili: 'B 站' };
const tiers = { standard: '标准', high: '高品质', exhigh: '高品质', low: '低码率', lossless: '无损',
  hires: 'Hi-Res', jymaster: '母带', aac: 'AAC', auto: '自动' };
const types = { flac: 'audio/flac', mp3: 'audio/mpeg', aac: 'audio/aac', m4a: 'audio/mp4', mp4: 'audio/mp4',
  wav: 'audio/wav', ogg: 'audio/ogg', opus: 'audio/ogg; codecs=opus', alac: 'audio/mp4; codecs=alac' };
const lookup = (map, value) => typeof value === 'string' && Object.hasOwn(map, value) ? map[value] : unknown;
const amount = (value, unit, divisor = 1) => Number.isFinite(value) && value > 0
  ? Number((value / divisor).toFixed(3)) + ' ' + unit : unknown;

// Only public recording metadata can supply free text. Never forward provider reasons or media URLs.
function recordingName(track) {
  const clean = value => typeof value === 'string' && !/[:：]\/\/|[/?&=#@\\]|(?:token|cookie|bearer|session|authorization)|[a-z0-9_-]{32,}/i.test(value)
    ? value.trim().slice(0, 96) : '';
  return [clean(track?.title), clean(track?.album)].filter(Boolean).join(' · ') || unknown;
}

function entitlement(status, accountSource) {
  if (status.kind === 'preview' || status.previewEnded) return '仅试听 · 已拒绝播放';
  if (status.kind === 'client-check') return '正在核验整曲';
  if (status.kind !== 'full' || ['error', 'recovering-source', 'idle'].includes(status.state)) return unknown;
  if (status.shared) return '整曲 · 房间会员增益';
  if (status.source === 'catalog-media') return '整曲 · 站点授权';
  if (accountSource) return '整曲 · 个人账号';
  if (status.source === 'netease-public-outer' || status.source === 'qq-public-jsonp') return '整曲 · 公开来源';
  return '整曲 · 账号类型未确认';
}

function sourceType(source, platform) {
  if (source === 'catalog-media') return '授权曲库';
  if (source === 'kugou') return '平台直连';
  if (source === 'netease-public-outer') return '公开外链';
  if (source === 'qq-public-jsonp') return '本机公开查询';
  if (platform === 'bilibili') return '站点转送';
  return ['netease', 'qq'].includes(platform) ? '平台直连' : unknown;
}

function actualTier(quality) {
  if (quality?.lossless) {
    if (quality.level === 'hires' && [16, 24, 32].includes(quality.bitDepth)
      && quality.sampleRate >= 32000 && quality.sampleRate <= 768000
      && (quality.bitDepth > 16 || quality.sampleRate > 48000)) return 'Hi-Res 无损';
    return quality.level === 'jymaster' ? '母带' : '无损';
  }
  return ['standard', 'high', 'exhigh', 'low', 'aac'].includes(quality?.level) ? tiers[quality.level] : unknown;
}

function decoding(media, format) {
  const mime = lookup(types, format);
  if (mime === unknown || !media?.canPlayType) return unknown;
  try {
    const support = media.canPlayType(mime);
    return support === 'probably' ? '很可能支持' : support === 'maybe' ? '可能支持' : '未声明支持';
  } catch { return unknown; }
}

function roomDrift(state, time, expected) {
  if (state.playbackScope === 'solo') return '独自听';
  if (state.playbackScope !== 'room' || !state.connected || state.recoveringSync || state.awaitingSync
    || state.transition || state.startInMs || state.clockTrusted !== true || state.clockSampleExpired
    || !Number.isFinite(time) || !Number.isFinite(expected)) return unknown;
  const ms = Math.round((time - expected) * 1000);
  return ms === 0 ? '同步 · 0 ms' : '本机' + (ms > 0 ? '领先 ' : '落后 ') + Math.abs(ms) + ' ms';
}

const errorReasons = {
  FULL_AUDIO_REQUIRED: '完整播放权限未确认。', AUDIO_TIMELINE_MISMATCH: '时长与当前录音不符。',
  MEDIA_DECODE_FAILED: '本机解码失败。',
};

function reasonFor(status, { localVersion, manualVersion, codecFallback, flacSupported, sourceRequest }) {
  if (status.kind === 'preview' || status.previewEnded) return '仅提供试听，已拒绝播放。';
  if (status.state === 'error') return Object.hasOwn(errorReasons, status.code)
    ? errorReasons[status.code] : '音源暂不可用，可尝试切换。';
  if (status.kind !== 'full') return unknown;
  const reasons = [];
  if (localVersion && !manualVersion) reasons.push('原来源未提供整曲，已换用同一录音。');
  if (status.source === 'netease-public-outer') reasons.push('公开外链无法指定音质。');
  else if (status.source === 'catalog-media') reasons.push('音质由授权文件决定。');
  else {
    if (codecFallback) reasons.push('无损解码失败，已改请求高品质。');
    else if (flacSupported === false && ['auto', 'lossless', 'hires'].includes(status.qualityPreference))
      reasons.push('浏览器不支持 FLAC，已改请求高品质。');
    if (status.weakNetwork && sourceRequest === 'standard' && ['auto', 'lossless', 'hires'].includes(status.qualityPreference))
      reasons.push('弱网优化先加载标准音质。');
    if (status.qualityLimited || (status.fallbackReason && !reasons.length)) reasons.push('当前音源受限，已使用可用整曲。');
  }
  if (status.qualityChange === 'pending') reasons.push('新音质准备中。');
  if (status.qualityChange === 'deferred') reasons.push('新偏好从下一首生效。');
  return reasons.join(' ') || '未报告降级';
}

export function playbackDetails({ state, status, media, ahead, expected, online, connection, ...source }) {
  const room = state.playbackScope === 'room';
  const current = state.currentId && state.current?.id === state.currentId && !state.scopeChanging;
  const matched = current && status.currentId === state.currentId;
  const active = matched && status.kind === 'full' && !['idle', 'error', 'recovering-source'].includes(status.state);
  const track = active && source.localVersion ? source.localVersion : state.current;
  const platform = active && (status.resolvedPlatform || source.platform || track.platform);
  const route = active && source.publicQQ ? 'qq-public-jsonp' : status.source;
  const quality = active && status.quality;
  const format = typeof quality?.format === 'string' ? quality.format.toLowerCase() : '';
  const time = active && media?.readyState >= 1 && !media.seeking ? media.currentTime : null;
  const connected = state.connected && online !== false && !state.recoveringSync && !state.awaitingSync;
  const network = online === false ? '设备离线' : !connected ? '等待重连' : '已连接';
  const type = ['slow-2g', '2g', '3g', '4g'].includes(connection?.effectiveType) ? connection.effectiveType.toUpperCase() : null;
  const gain = status.loudnessGainDb;
  const normalization = !status.loudnessNormalization ? '已关闭'
    : active && Number.isFinite(gain) ? '已开启 · ' + (gain > 0 ? '+' : '') + Math.max(-18, Math.min(6, gain)) + ' dB' : '已开启 · 增益未确认';
  const title = current ? recordingName(state.current) : state.scopeChanging ? '正在切换…' : '暂无本机曲目';
  const transport = lookup({ playing: '播放中', paused: '已暂停', 'local-paused': '本机暂停', ready: '已就绪',
    error: '播放失败', blocked: '等待操作', loading: '加载中', 'recovering-source': '恢复音源中', disconnected: '连接中断' }, status.state);
  const sourceAvailable = current && connected && !state.transition && !state.startInMs
    && (!room || state.recordingSources);
  return {
    title, status: [room ? '一起听' : '独自听', matched ? transport : current ? '切换中' : '等待播放', network].join(' · '),
    sourceAvailable: Boolean(sourceAvailable), action: room ? '本机音源' : '切换音源',
    fields: {
      platform: lookup(platforms, platform),
      source: active ? sourceType(route, platform) : unknown,
      version: active ? (source.localVersion ? '同一录音 · ' + recordingName(track)
        : status.resolvedPlatform && status.resolvedPlatform !== state.current.platform ? '同一录音 · 专辑未确认' : '原曲版本') : unknown,
      grant: matched ? entitlement({ ...status, source: route }, source.accountSource) : unknown,
      preference: lookup(tiers, status.qualityPreference),
      requested: active && !['catalog-media', 'netease-public-outer'].includes(route)
        ? lookup(tiers, status.requestedQuality || source.sourceRequest) : unknown,
      actual: actualTier(quality),
      format: Object.hasOwn(types, format) ? format.toUpperCase() : unknown,
      sample: amount(quality?.sampleRate, 'kHz', 1000), depth: amount(quality?.bitDepth, 'bit'),
      bitrate: amount(quality?.bitrate, 'kbps', 1000),
      reason: matched ? reasonFor(status, source) : unknown,
      normalize: normalization, decode: active ? decoding(media, format) : unknown, output: '未确认',
      buffer: Number.isFinite(time) && Number.isFinite(ahead) && ahead >= 0 ? ahead.toFixed(1) + ' 秒' : unknown,
      drift: roomDrift(state, time, connected ? expected : null),
      network: connected && type ? network + ' · 估算 ' + type : network,
    },
  };
}

const sections = [
  ['当前音源', { platform: '实际平台', source: '来源类型', version: '曲目版本', grant: '授权类型' }],
  ['音质 · 平台声明', { preference: '本机偏好', requested: '请求档位', actual: '实际档位', format: '格式',
    sample: '采样率', depth: '位深', bitrate: '码率', reason: '降级与切换' }],
  ['本机播放', { decode: '格式解码预估', output: '硬件输出', normalize: '响度均衡', buffer: '前方缓冲',
    drift: '房间偏差估算', network: '网络' }],
];

export function detailsBody() {
  return `<div class="dialog-body playback-details">
    <div class="pd-summary" role="status" aria-atomic="true">
      <strong data-detail="title"></strong><span data-detail="status"></span>
    </div>
    <div class="pd-actions">
      <button type="button" class="button outline" data-action="details-source" aria-describedby="pd-availability"></button>
      <button type="button" class="button primary" data-action="details-quality">音质设置</button>
    </div>
    <p id="pd-availability" hidden></p>
    ${sections.map(([name, rows]) => `<section><h3>${name}</h3><dl>
      ${Object.entries(rows).map(([id, label]) => `<div><dt>${label}</dt><dd data-detail="${id}"></dd></div>`).join('')}
    </dl></section>`).join('')}
    <p>音源参数来自平台。缓冲取自当前媒体，房间偏差按本机进度与同步时钟估算。硬件输出规格未确认。</p>
  </div>`;
}

export function watchDetails(dialog, read) {
  const fields = [...dialog.querySelectorAll('[data-detail]')];
  const action = dialog.querySelector('[data-action="details-source"]');
  const note = dialog.querySelector('#pd-availability');
  const update = () => {
    if (!dialog.open || !dialog.contains(action) || document.hidden) return;
    const sample = read();
    for (const field of fields) {
      const value = sample.fields[field.dataset.detail] ?? sample[field.dataset.detail];
      if (field.textContent !== value) field.textContent = value;
    }
    if (action.textContent !== sample.action) action.textContent = sample.action;
    action.disabled = !sample.sourceAvailable;
    note.hidden = !action.disabled;
    const explanation = '当前无法切换，请确认连接、播放设备及房间音源权限。';
    if (action.disabled && note.textContent !== explanation) note.textContent = explanation;
  };
  update();
  const timer = setInterval(update, 1000);
  document.addEventListener('visibilitychange', update);
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  dialog.addEventListener('close', () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', update);
    if (!dialog.open) dialog.replaceChildren();
    window.removeEventListener('online', update);
    window.removeEventListener('offline', update);
  }, { once: true });
}
