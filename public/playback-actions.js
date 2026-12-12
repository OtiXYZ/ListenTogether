const attempts = new WeakMap();
const versionOf = state => Number.isFinite(state.playbackVersion) ? state.playbackVersion : state.revision;
const none = (reason, message) => ({ action: 'none', ready: false, reason, ...(message ? { message } : {}) });

export function hasPlaybackFailure(trackId, status) {
  return Boolean(trackId && status?.state === 'error' && status.currentId === trackId);
}

export function canPauseDuringSync(state, status) {
  return Boolean(state?.recoveringSync && !state.connected && !state.localRoomPaused && !state.localSoloPaused
    && !state.soloNeedsTakeover && state.playing && status?.state === 'playing');
}

export function roomPreparationLabel(state) {
  if (state.connected === false) return '';
  if (state.transition) return `正在准备下一首 · 已就绪 ${state.transition.ready}/${state.transition.total}`;
  return state.startInMs > 0 ? '即将同步播放' : '';
}

/**
 * Invoke directly from a playback click: unlock() receives the browser gesture
 * before any HTTP await. A failed local start never starts the room's clock.
 * A retry on a device that cannot hear an already-playing room is local only.
 */
export async function toggleRoomPlayback(client, player) {
  if (!client?.getState || !client?.togglePlay) return none('no-track');
  const sequence = (attempts.get(client) || 0) + 1;
  attempts.set(client, sequence);
  const initial = client.getState();
  if (initial.connected === false || !initial.user?.username) {
    throw Object.assign(new Error('房间连接中断，正在等待重连。'), { code: 'ROOM_OFFLINE' });
  }
  if (!initial.currentId) return none('no-track');
  if (roomPreparationLabel(initial)) return none('room-preparing');
  const status = player?.getStatus?.() || {};
  if (initial.localRoomPaused) {
    return { action: initial.playing ? 'pause' : 'play', ready: true, response: await client.togglePlay() };
  }
  if (initial.playing && !['blocked', 'error'].includes(status.state)) {
    return { action: 'pause', ready: true, response: await client.togglePlay() };
  }
  if (status.state === 'recovering-source') return none('source-recovering');
  if (!player?.unlock) return none('source-not-ready', '音源尚未就绪，请稍后重试或换一首歌。');

  const usesRoomStart = !initial.playing && typeof player.beginRoomStart === 'function';
  const roomStart = usesRoomStart ? player.beginRoomStart() : null;
  try {
    // Do not insert an await before this call: transient user activation matters.
    const ready = await player.unlock(roomStart);
    if (attempts.get(client) !== sequence) return none('superseded');
    const current = client.getState();
    if (current.connected === false || current.user?.username !== initial.user.username
        || current.localRoomPaused || current.scopeVersion !== initial.scopeVersion
        || current.currentId !== initial.currentId || versionOf(current) !== versionOf(initial)
        || Boolean(current.playing) !== Boolean(initial.playing)) {
      return none('stale', '歌曲或播放状态已更新，请重新确认。');
    }
    if (initial.playing) {
      return { action: 'local-retry', ready: ready === true, ...(ready === true ? {} : { reason: 'source-not-ready', message: '本机音源尚未就绪，可稍后重试或换一首歌。' }) };
    }
    if (ready !== true) return none('source-not-ready', '音源尚未就绪，请稍后重试或换一首歌。');
    if (usesRoomStart && !player.isRoomStartPending?.(roomStart)) return none('source-not-ready', '本次播放准备已取消，请重新点击播放。');
    const currentStatus = player.getStatus?.() || {};
    if (currentStatus.state === 'error' || (currentStatus.currentId && currentStatus.currentId !== initial.currentId)) {
      return none('source-not-ready', '这首歌的音源暂不可用，请重试或换一首歌。');
    }
    return { action: 'play', ready: true, response: await client.togglePlay() };
  } finally {
    player.finishRoomStart?.(roomStart);
  }
}
