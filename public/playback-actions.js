const attempts = new WeakMap();
const versionOf = state => Number.isFinite(state.playbackVersion) ? state.playbackVersion : state.revision;
const none = (reason, message) => ({ action: 'none', ready: false, reason, ...(message ? { message } : {}) });

// Next, Previous and Vote can remain mounted while the song ends.
// A release on the successor must not advance the player a second time.
export function guardTransportPress(root, readState) {
  const selector = '[data-ms-action="vote"], [data-lp="next"], [data-lp="previous"]';
  let press, space;
  const intent = button => {
    const state = readState();
    return JSON.stringify([state?.scopeVersion, state?.currentId ?? state?.track?.id,
      button.dataset.msAction ?? button.dataset.lp]);
  };
  root.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    const button = event.target.closest(selector);
    press = button && { id: event.pointerId, intent: intent(button) };
  }, true);
  root.addEventListener('pointercancel', event => {
    if (press?.id === event.pointerId) press = null;
  }, true);
  // Native buttons activate on Space release. Check there so a stale
  // keystroke cannot be confused with a screen reader or scripted click.
  root.addEventListener('keydown', event => {
    if (event.key !== ' ' || event.repeat || event.isComposing) return;
    const button = event.target.closest(selector);
    space = button && intent(button);
  }, true);
  root.addEventListener('keyup', event => {
    if (event.key !== ' ' || !space) return;
    const button = event.target.closest(selector);
    if (button && space !== intent(button)) event.preventDefault();
    space = null;
  }, true);
  root.addEventListener('click', event => {
    // Keyboard, assistive and programmatic actions have no pointer gesture.
    if (!press || !event.detail || (event.pointerType && event.pointerId !== press.id)) return;
    const original = press;
    press = null;
    const button = event.target.closest(selector);
    if (button && original.intent !== intent(button)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
}

export function hasPlaybackFailure(trackId, status) {
  return Boolean(trackId && status?.state === 'error' && status.currentId === trackId);
}

function automaticResumePending(status) {
  return status?.state === 'disconnected' || (status?.state === 'error' && status.pendingSourceResume === true);
}

export function canPauseDuringSync(state, status) {
  if (!state || state.connected !== false || !state.playing || state.scopeChanging || state.localRoomPaused
    || state.localSoloPaused || state.soloNeedsTakeover || state.transition || state.startInMs) return false;
  const id = state.currentId ?? state.track?.id;
  if (!id || status?.currentId !== id) return false;
  if (state.awaitingSync && automaticResumePending(status)) return true;
  return Boolean(state.recoveringSync && (status.state === 'playing' || status.state === 'loading' && status.kind === 'full'));
}

// Both player surfaces share the same scope decision as the actual command.
// The server clock can still be running while this listener has no audio.
function needsLocalPause(state, status) {
  if (state.soloNeedsTakeover || state.scopeChanging || state.transition || state.startInMs || state.preparationLabel
    || state.localRoomPaused || state.localSoloPaused) return false;
  if (canPauseDuringSync(state, status)) return true;
  const room = state.playbackScope === 'room' || state.solo === false;
  return room && state.playing && state.connected !== false && status?.currentId === (state.currentId ?? state.track?.id)
    && ['loading', 'recovering-source'].includes(status?.state);
}

function canCancelStart(state, status) {
  return !state.playing && status?.pendingStart && status.currentId === (state.currentId ?? state.track?.id)
    && ['ready', 'loading', 'recovering-source'].includes(status.state);
}

export function playbackControl(state, status = {}) {
  const room = state.playbackScope === 'room' || state.solo === false;
  const preparation = state.preparationLabel || roomPreparationLabel(state);
  const control = (label, showPause = false, disabled = false) => ({ label, showPause, disabled });
  if (needsLocalPause(state, status)) return control(automaticResumePending(status) ? '取消自动接续' : '仅暂停本机', true);
  if (state.connected === false) return control('等待重连', false, true);
  if (state.soloNeedsTakeover) return control('播放', false, true);
  if (preparation) return control(preparation, false, true);
  if (state.localRoomPaused) return control('跟回房间');
  if (state.localSoloPaused) return control('播放');
  if (state.pausePending) return control('正在暂停', false, true);
  if (state.playPending) return control(room ? '共享暂停' : '暂停', true);
  if (canCancelStart(state, status)) return control('取消播放', true);
  if (hasPlaybackFailure(state.currentId ?? state.track?.id, status)) return control('重试播放');
  if (status.state === 'blocked') return control('开始本机收听');
  if (state.playing) return control(room ? '共享暂停' : '暂停', true);
  return control(room ? '共享播放' : '播放');
}

export function playbackNotice(state, status, compact = false) {
  const room = state.playbackScope === 'room' || state.solo === false;
  if (state.soloNeedsTakeover || state.preparationLabel || state.transition || state.startInMs) return '';
  if (state.localRoomPaused || state.localSoloPaused) {
    if (state.connected === false) return compact ? '已暂停 · 重连' : '本机已暂停，重连后可手动接续';
    if (state.localRoomPaused) return compact ? '已暂停 · 跟回' : '本机已暂停，点播放跟回房间';
    return compact ? '已暂停 · 接续' : '本机已暂停，点播放接续当前进度';
  }
  if (state.connected === false) {
    if (automaticResumePending(status) && canPauseDuringSync(state, status)) {
      return compact ? '待自动接续' : '重连后会自动接续，点暂停取消';
    }
    if (state.recoveringSync && status?.state === 'playing') {
      return compact ? '在播 · 重连中' : '正在恢复同步，暂用本机缓冲播放';
    }
    return compact ? '正在重连…' : room ? '房间连接中断，正在重连…' : '连接中断，正在重连…';
  }
  if (!status || status.currentId !== (state.currentId ?? state.track?.id)) return '';
  if (status.state === 'blocked' && status.code === 'OUTPUT_INTERRUPTED') {
    return compact ? '本机中断 · 点播放' : '本机播放反复中断，点播放重试';
  }
  if (status.state === 'recovering-source') {
    if (status.code === 'MEDIA_OUTPUT_FAILED') {
      if (compact) return '恢复本机输出';
      return room && state.playing ? '正在恢复本机输出，暂停不影响同伴' : '正在恢复本机音频输出…';
    }
    if (status.retryPending) {
      if (compact) return '稍后自动重试';
      return room && state.playing ? '即将重试音源，点暂停只影响这台设备' : '音源暂不可用，即将自动重试';
    }
    if (compact) return room ? '本机重试中' : '重试音源中';
    return room && state.playing ? '本机正在重试音源，点暂停只影响这台设备' : '正在重试这首歌的音源…';
  }
  if (status.state === 'loading' && status.kind === 'full') {
    if (status.code === 'CLOCK_STOPPED') {
      if (compact) return '本机播放停滞';
      return room && state.playing ? '本机播放停滞，点暂停只影响这台设备' : '本机播放停滞，正在检查…';
    }
    if (room && state.playing && status.resumingRoom) {
      return compact ? '正在跟回房间' : '正在跟回房间，点暂停只影响这台设备';
    }
    if (compact) return '本机缓冲中';
    return room && state.playing ? '本机缓冲中，点暂停只影响这台设备' : '本机未播放，歌词跟随已暂停。正在缓冲…';
  }
  return '';
}

export function roomPreparationLabel(state) {
  if (state.connected === false) return '';
  if (state.transition) return `正在准备下一首 · 已就绪 ${state.transition.ready}/${state.transition.total}`;
  return state.startInMs > 0 ? '即将同步播放' : '';
}

// Both surfaces use this single decision for a Play/Pause gesture. A peer
// pausing first must not turn Pause into Play. When reconnecting, a local
// pause must still take effect even if the button now says shared pause.
export function protectPlaybackToggle(button, read) {
  let press;
  const cancel = () => { press = null; };
  const remember = keyboard => {
    const { client, state, status } = read() || {};
    if (!client || !state || button.disabled) return cancel();
    const { label, showPause } = playbackControl(state, status);
    press = { keyboard, client, id: state.currentId, scope: state.scopeVersion, version: state.playbackVersion,
      label, showPause, local: needsLocalPause(state, status) };
  };
  button.addEventListener('pointerdown', event => {
    if (event.button === 0 && event.isPrimary !== false) remember(false);
  });
  button.addEventListener('keydown', event => {
    if (!event.repeat && (event.key === ' ' || event.key === 'Enter')) remember(true);
  });
  button.addEventListener('pointercancel', cancel);
  button.addEventListener('blur', cancel);
  button.addEventListener('click', event => {
    const held = press;
    cancel();
    if (!held || (!held.keyboard && event.detail === 0)) return;
    const { client, state, status } = read() || {};
    const same = client === held.client && state && state.currentId === held.id && state.scopeVersion === held.scope;
    if (same && !held.local && playbackControl(state, status).label === held.label) return;
    event.stopPropagation();
    if (same && state.playbackVersion === held.version && !state.soloNeedsTakeover &&
      (held.local || (held.showPause && needsLocalPause(state, status)))) client.pauseLocalOutput();
  });
}

/**
 * Invoke directly from a playback click: unlock() receives the browser gesture
 * before any HTTP await. A failed local start never starts the room's clock.
 * A retry on a device that cannot hear an already-playing room is local only.
 */
export async function toggleRoomPlayback(client, player, { fromControl = false } = {}) {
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
  if (initial.localRoomPaused) return none('locally-paused');
  if (initial.playPending || initial.pausePending) {
    return { action: 'pause', ready: true, response: await client.togglePlay() };
  }
  // Only a control that actually offers cancellation can turn a second tap
  // into Cancel. An explicit Play from a system key is still a play request.
  if (fromControl && canCancelStart(initial, status)) {
    return { action: 'cancel-start', ready: player.cancelRoomStart?.() === true };
  }
  if (needsLocalPause(initial, status)) {
    return { action: 'local-pause', ready: client.pauseLocalRoom?.() === true };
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
