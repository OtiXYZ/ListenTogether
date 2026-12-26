export function initialSoloPlayback() {
  return { shuffle: false, repeat: 'off', played: [], loopStart: 0, priority: [], sequential: [] };
}

function shuffled(tracks, random) {
  const result = [...tracks];
  for (let index = result.length - 1; index > 0; index--) {
    const target = Math.floor(random() * (index + 1));
    [result[index], result[target]] = [result[target], result[index]];
  }
  return result;
}

function moveBefore(ids, id, before) {
  const from = ids.indexOf(id);
  if (from >= 0) ids.splice(from, 1);
  const to = before === null ? -1 : ids.indexOf(before);
  ids.splice(to < 0 ? ids.length : to, 0, id);
}

export function playbackOrder(state) {
  const { shuffle, repeat, played, loopStart } = state.soloPlayback;
  return {
    shuffle,
    repeat,
    ...(state.soloPlayback.autoContinue ? { autoContinue: true } : {}),
    canPrevious: Boolean(state.current),
    canNext: Boolean(state.queue.length || (repeat === 'all' && state.current
      && played.length > loopStart
      && played.findLastIndex(track => track.id !== state.current.id) >= loopStart)),
  };
}

export function updatePlaybackOrder(state, { shuffle, repeat }, random) {
  const solo = state.soloPlayback;
  if ((shuffle ?? solo.shuffle) === solo.shuffle && (repeat ?? solo.repeat) === solo.repeat) return false;
  if (shuffle === true && !solo.shuffle) {
    // A replay added to the queue has a new position. Its old occurrence
    // in the listening history must not move it ahead of the next songs.
    const upcoming = new Set([...(state.current ? [state.current.id] : []), ...state.queue.map(track => track.id)]);
    const history = new Set(solo.played.map(track => track.id).filter(id => !upcoming.has(id)));
    solo.sequential = [...history, ...upcoming];
    const priority = new Set(solo.priority);
    const pending = state.queue.filter(track => priority.has(track.id));
    state.queue = pending.concat(shuffled(state.queue.filter(track => !priority.has(track.id)), random));
  } else if (shuffle === false && solo.shuffle) {
    const ranks = new Map(solo.sequential.map((id, index) => [id, index]));
    const priority = new Set(solo.priority);
    const pending = state.queue.filter(track => priority.has(track.id));
    state.queue = pending.concat(state.queue.filter(track => !priority.has(track.id))
      .sort((a, b) => (ranks.get(a.id) ?? Infinity) - (ranks.get(b.id) ?? Infinity)));
    solo.sequential = [];
  }
  solo.shuffle = shuffle ?? solo.shuffle;
  solo.repeat = repeat ?? solo.repeat;
  return true;
}

export function beginSoloPlaylist(solo, { tracks, offset }, random) {
  solo.played = [];
  solo.loopStart = 0;
  solo.priority = [];
  if (!solo.shuffle) return tracks.slice(offset ?? 0);
  solo.sequential = tracks.map(track => track.id);
  if (offset === undefined) return shuffled(tracks, random);
  return [tracks[offset], ...shuffled(tracks.filter((_, index) => index !== offset), random)];
}

export function rememberSoloTrack(solo, track, limit) {
  if (!track) return;
  solo.played.push(track);
  if (solo.played.length > limit) {
    solo.played.shift();
    solo.loopStart = Math.max(0, solo.loopStart - 1);
  }
}

export function reopenSoloLoop(state) {
  const solo = state.soloPlayback;
  const played = solo.played.slice(solo.loopStart);
  const seen = new Set([state.current.id]);
  for (const track of played) {
    if (seen.has(track.id)) continue;
    seen.add(track.id);
    state.queue.push(track);
  }
  if (state.queue.length) state.queue.push(state.current);
  solo.played = state.queue.length ? [state.current] : [];
  solo.loopStart = solo.played.length;
  solo.priority = [];
}

export function queueSoloTrack(solo, id, { before = null, priority = false } = {}) {
  if (solo.shuffle) moveBefore(solo.sequential, id, before);
  const index = solo.priority.indexOf(id);
  if (index >= 0) solo.priority.splice(index, 1);
  if (priority) solo.priority.unshift(id);
}

export function forgetSoloQueueTrack(solo, id, removeFromSequence = false) {
  const index = solo.priority.indexOf(id);
  if (index >= 0) solo.priority.splice(index, 1);
  if (!removeFromSequence) return;
  const sequentialIndex = solo.sequential.indexOf(id);
  if (sequentialIndex >= 0) solo.sequential.splice(sequentialIndex, 1);
}

export function clearSoloQueue(state) {
  const solo = state.soloPlayback;
  state.queue = [];
  solo.priority = [];
  solo.sequential = state.current && solo.shuffle ? [state.current.id] : [];
  // Previous can still traverse playback history. A future loop starts here.
  solo.loopStart = solo.played.length;
}

export function boundSoloOrder(state, limit) {
  const solo = state.soloPlayback;
  if (solo.sequential.length <= 2 * limit + 1) return;
  const known = new Set([...solo.played.map(track => track.id), ...state.queue.map(track => track.id), state.current?.id]);
  solo.sequential = solo.sequential.filter(id => known.has(id));
}
