// Shared rooms keep the next random draw in queue[0] for all clients to preload.
// A new request can reopen the draw until preloading or voting begins.
// Songs are consumed when their playback ends or a vote skips them.
export const ROOM_POOL_LIMIT = 101;

export const randomRoom = state => !state.soloPlayback && state.roomPlayback?.mode === 'random';
export const roomPool = state => randomRoom(state) && Array.isArray(state.roomPlayback.pool) ? state.roomPlayback.pool : [];

export function roomPlayback(state) {
  return {
    mode: randomRoom(state) ? 'random' : 'sequential',
    pool: roomPool(state),
    canNext: state.queue.length > 0,
  };
}

export function prepareRoomDraw(state, random = Math.random, { redraw = false } = {}) {
  if (!randomRoom(state)) return;
  const pool = roomPool(state);
  const candidates = pool.filter(track => state.queueFinished || track.id !== state.current?.id);
  const previous = state.queue[0]?.id;
  const retained = redraw ? null : candidates.find(track => track.id === previous);
  const selected = retained ?? (candidates.length ? candidates[Math.floor(random() * candidates.length)] : null);
  state.queue = selected ? [selected] : [];
  if (previous !== selected?.id) state.votes = [];
}

export function changeRoomMode(state, mode, random = Math.random) {
  if (mode === roomPlayback(state).mode) return false;
  state.votes = [];
  if (mode === 'random') {
    // A current track removed from the pool stays removed when toggling modes
    // before it finishes, including when its restored queue is already full.
    const current = state.queueFinished || state.current?.id === state.roomPlayback?.excludedCurrentId ? null : state.current;
    const pool = [...new Map([current, ...state.queue].filter(Boolean).map(track => [track.id, track])).values()];
    state.roomPlayback = { mode, pool };
    state.queue = [];
    prepareRoomDraw(state, random);
  } else {
    const pool = roomPool(state);
    state.queue = pool.filter(track => track.id !== state.current?.id);
    if (state.current && !pool.some(track => track.id === state.current.id)) {
      state.roomPlayback = { mode, excludedCurrentId: state.current.id };
    } else delete state.roomPlayback;
  }
  return true;
}
