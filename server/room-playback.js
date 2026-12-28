// Shared rooms keep the next random draw in queue[0] for all clients to preload.
// A new request can reopen the draw until preloading or voting begins.
// Songs are consumed when their playback ends or a vote skips them.
export const ROOM_POOL_LIMIT = 101;

const poolModes = new Set(['random', 'fair-random', 'weighted-random', 'balanced-random']);
export const usesRoomPool = mode => poolModes.has(mode);
export const randomRoom = state => !state.soloPlayback && usesRoomPool(state.roomPlayback?.mode);
export const roomPool = state => randomRoom(state) && Array.isArray(state.roomPlayback.pool) ? state.roomPlayback.pool : [];

export function roomPlayback(state) {
  return {
    mode: randomRoom(state) ? state.roomPlayback.mode : 'sequential',
    pool: roomPool(state),
    canNext: state.queue.length > 0,
  };
}

// The current request counts when entering fair random mode.
function playedThisRound(state) {
  if (state.queueFinished) return new Set();
  const played = new Set(state.roomPlayback.playedRequesters);
  if (state.current) played.add(state.current.requestedBy ?? '');
  return played;
}

function weightedSongs(groups, random) {
  const weights = groups.map(songs => Math.sqrt(songs.length));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  let ticket = random() * total;
  for (let i = 0; i < groups.length - 1; i++) {
    if (ticket < weights[i]) return groups[i];
    ticket -= weights[i];
  }
  return groups.at(-1);
}

function drawByRequester(state, candidates, random) {
  const groups = new Map();
  for (const track of candidates) {
    const requester = track.requestedBy ?? '';
    if (!groups.has(requester)) groups.set(requester, []);
    groups.get(requester).push(track);
  }
  let choices = [...groups.values()];
  if (state.roomPlayback.mode === 'fair-random') {
    const played = playedThisRound(state);
    const pending = [...groups].filter(([name]) => !played.has(name)).map(([, songs]) => songs);
    if (pending.length) choices = pending;
  }
  let songs = choices[0];
  if (choices.length > 1) {
    songs = state.roomPlayback.mode === 'weighted-random'
      ? weightedSongs(choices, random)
      : choices[Math.floor(random() * choices.length)];
  }
  return songs[Math.floor(random() * songs.length)];
}

// A preview can be redrawn or deleted. Only promotion to current spends a turn.
export function commitRoomDraw(state) {
  if (!randomRoom(state) || state.roomPlayback.mode !== 'fair-random') return;
  if (!state.queue.length) {
    delete state.roomPlayback.playedRequesters;
    return;
  }
  const played = playedThisRound(state);
  const requester = state.queue[0].requestedBy ?? '';
  if (played.has(requester)) played.clear();
  played.add(requester);
  state.roomPlayback.playedRequesters = [...played];
}

export function prepareRoomDraw(state, random = Math.random, { redraw = false } = {}) {
  if (!randomRoom(state)) return;
  const pool = roomPool(state);
  const candidates = pool.filter(track => state.queueFinished || track.id !== state.current?.id);
  const previous = state.queue[0]?.id;
  const retained = redraw ? null : candidates.find(track => track.id === previous);
  let selected = retained;
  if (!selected && candidates.length) {
    selected = state.roomPlayback.mode === 'random'
      ? candidates[Math.floor(random() * candidates.length)]
      : drawByRequester(state, candidates, random);
  }
  state.queue = selected ? [selected] : [];
  if (previous !== selected?.id) state.votes = [];
}

export function changeRoomMode(state, mode, random = Math.random) {
  if (mode === roomPlayback(state).mode) return false;
  const wasRandom = randomRoom(state);
  if (!wasRandom && !usesRoomPool(mode)) return true;
  state.votes = [];
  if (usesRoomPool(mode)) {
    // A current track removed from the pool stays removed when toggling modes
    // before it finishes, including when its restored queue is already full.
    const current = state.queueFinished || state.current?.id === state.roomPlayback?.excludedCurrentId ? null : state.current;
    // Between draws the queue holds just one preview. Keep the entire pool on a mode switch.
    const pool = randomRoom(state) ? roomPool(state)
      : [...new Map([current, ...state.queue].filter(Boolean).map(track => [track.id, track])).values()];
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
