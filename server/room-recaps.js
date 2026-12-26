const SESSION_BREAK_MS = 30 * 60 * 1000;
const PAGE_SIZE = 50;

export const fixedRecapRoom = state => state.fixedRoom === true || state.fixedRoom === 1;

export function recapPlayback(state) {
  const remaining = Math.max(0, (state.current?.duration || 0) - state.position);
  return {
    playing: state.playing, trackId: state.current?.id, projectedEnd: state.updatedAt + remaining * 1000,
    preparingAt: state.transitionStartedAt, finished: state.queueFinished,
  };
}

// Only a new shared playback start creates an entry. Room presence and queue
// edits cannot prove a song started, including when upgrading an existing room.
export function prepareRecapEntry(db, id, row, now) {
  const before = row.recapPlayback;
  if (!before) return;
  const state = row.state;
  const after = recapPlayback(state);
  let marker = state.recapMarker;
  const changedTrack = before.trackId !== after.trackId;
  const prepared = after.preparingAt != null && before.preparingAt !== after.preparingAt;
  const finished = after.finished && !before.finished;
  if (marker && before.playing && (!after.playing || changedTrack)) {
    marker.lastActiveUntil = Math.min(before.projectedEnd, now);
  }
  if (marker && (changedTrack || prepared || finished)) marker.currentTrackId = null;
  const starts = after.playing && after.trackId && (!before.playing || changedTrack);
  const startedAt = state.updatedAt;
  let insert;
  if (starts) {
    const sequence = row.revision + 1;
    if (!marker || startedAt - marker.lastActiveUntil >= SESSION_BREAK_MS) {
      marker = state.recapMarker = { sessionId: sequence, sessionStartedAt: startedAt, ordinal: 0 };
    }
    if (marker.currentTrackId !== after.trackId) {
      marker.ordinal++;
      marker.currentTrackId = after.trackId;
      marker.sequence = sequence;
      // The room revision predicate and the update run in one database batch.
      // A losing CAS writes neither entry nor state, even across server processes.
      insert = db.prepare(`INSERT INTO room_recap_tracks
        (room_id, sequence, session_started_at, session_id, ordinal, started_at, track_json)
        SELECT id, ?, ?, ?, ?, ?, ? FROM room WHERE id = ? AND revision = ?`)
        .bind(sequence, marker.sessionStartedAt, marker.sessionId, marker.ordinal, startedAt,
          JSON.stringify(state.current), id, row.revision);
    }
  }
  if (after.playing && marker && marker.currentTrackId === after.trackId) marker.lastActiveUntil = after.projectedEnd;
  return insert;
}

export async function readRoomRecaps(db, roomId, before, bad) {
  if (before !== null && (!/^[1-9]\d*$/.test(before) || !Number.isSafeInteger(Number(before)))) {
    bad('invalid-recap-cursor', '无效的回顾页码。', 400);
  }
  const { results } = await db.prepare(`SELECT sequence, session_started_at, session_id, ordinal, started_at, track_json
    FROM room_recap_tracks WHERE room_id = ? AND sequence < ? ORDER BY sequence DESC LIMIT ?`)
    .bind(roomId, before === null ? Number.MAX_SAFE_INTEGER : Number(before), PAGE_SIZE + 1).all();
  const entries = results.slice(0, PAGE_SIZE).map(row => {
    const { id, title, artist, requestedBy, platform, vip } = JSON.parse(row.track_json);
    return { sequence: row.sequence, sessionId: row.session_id, sessionStartedAt: row.session_started_at,
      ordinal: row.ordinal, startedAt: row.started_at, track: { id, title, artist, requestedBy: requestedBy || null,
        ...(vip === true && ['qq', 'netease'].includes(platform) ? { platform, vip } : {}) } };
  });
  return { entries, before: results.length > PAGE_SIZE ? entries.at(-1).sequence : null };
}

export async function recapTrack(db, space, data, bad) {
  if (space.kind !== 'room' || !Number.isSafeInteger(data.recapSequence) || data.recapSequence < 1) {
    bad('invalid-recap-entry', '请从固定房间的共听回顾中选择一首歌。', 400);
  }
  const found = await db.prepare(`SELECT t.track_json FROM room_recap_tracks AS t JOIN room AS r ON r.id = t.room_id
    WHERE t.room_id = ? AND t.sequence = ? AND json_extract(r.state_json, '$.fixedRoom') = 1`)
    .bind(space.id, data.recapSequence).first();
  const track = found && JSON.parse(found.track_json);
  if (!track || track.id !== data.trackId) bad('recap-not-found', '这首歌不在本房间的回顾中。', 404);
  return track;
}
