import { createHash, randomUUID } from 'node:crypto';
import { MemoryPresence } from './memory-presence.js';

export const LEGACY_ROOM_ID = 'shared';
export const ROOM_ABSENCE_LIMIT = 72 * 60 * 60 * 1000;
const PRESENCE_WRITE_INTERVAL = 30_000;
const JOIN_WINDOW = 60_000;
const MAX_JOIN_MISSES = 8;
const ROOM_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CODE_PATTERN = /^[^\p{C}\p{Z}]{4,64}$/u;
const clean = value => typeof value === 'string' ? value.trim().normalize('NFC') : '';
// code_hash is unique and NOT NULL. Open rooms get a per-room key outside the
// hex digest namespace, so neither a blank code nor an ordinary code can match it.
const OPEN_PREFIX = 'open:';
const OPEN_ROOM_SQL = `(p.code_hash = '${OPEN_PREFIX}' || p.id)`;
const ROOM_INFO_SQL = `json_extract(r.state_json, '$.roomName') AS name, ${OPEN_ROOM_SQL} AS is_open`;
const publicRoom = row => row ? { id: row.id, name: row.name, ...(row.is_open ? { requiresCode: false } : {}) } : null;
const changed = result => Number(result.meta?.changes ?? result.changes ?? 0) > 0;
const hashCode = code => createHash('sha256').update('tongpin-private-room\0').update(code).digest('hex');

// Check the fixed flag at write time so an expired ordinary room cannot be revived.
const CAN_RENEW_ACTIVITY = `(last_active_at > ? OR EXISTS (
  SELECT 1 FROM room WHERE room.id = private_rooms.id AND json_extract(room.state_json, '$.fixedRoom') = 1
))`;

// Scope independent players to the authenticated login. Never accept a session key from the client.
const SESSION_SOLO_PREFIX = 'solo:session:';
export const sessionSoloId = sidHash => SESSION_SOLO_PREFIX + sidHash;

export function createPlaybackSpaces({ bad, initialRoom, onDeparture }) {
  const instances = new WeakMap();
  function instance(db) {
    if (!instances.has(db)) instances.set(db, { runtimes: new Map(), fingers: new Map(), misses: new Map(), cleanedAt: -Infinity });
    return instances.get(db);
  }

  function runtime(db, id, time) {
    const { runtimes } = instance(db);
    if (!runtimes.has(id)) runtimes.set(id, { presence: new MemoryPresence() });
    const entry = runtimes.get(id);
    entry.usedAt = time;
    return entry;
  }

  function forget(env, sidHash) {
    const { fingers, runtimes } = instance(env.DB);
    const room = runtimes.get(fingers.get(sidHash));
    if (room) {
      room.presence.forget(sidHash);
      onDeparture?.(room, sidHash);
    }
    fingers.delete(sidHash);
  }

  function existing(env, id) {
    if (id === LEGACY_ROOM_ID) return { key: env.DB, env };
    const key = instance(env.DB).runtimes.get(id);
    return key ? { key, env: { ...env, PRESENCE: key.presence } } : null;
  }

  async function bridgeRoom(env, id, time, { touchActivity = false } = {}) {
    if (id === LEGACY_ROOM_ID) return { kind: 'legacy', id, key: env.DB, env };
    const unavailable = () => bad('bridge-unavailable', '点歌联动的房间暂不可用。', 404);
    if (typeof id !== 'string' || !ROOM_ID_PATTERN.test(id)) unavailable();
    const room = await env.DB.prepare(`SELECT p.id, p.last_active_at FROM private_rooms AS p
      JOIN room AS r ON r.id = p.id
      WHERE p.id = ? AND (json_extract(r.state_json, '$.fixedRoom') = 1 OR p.last_active_at > ?)`)
      .bind(id, time - ROOM_ABSENCE_LIMIT).first();
    if (!room) unavailable();
    if (touchActivity) await lease(env.DB, room, time);
    const key = runtime(env.DB, room.id, time);
    return { kind: 'room', id: room.id, key, env: { ...env, PRESENCE: key.presence } };
  }

  function hasScopedSession(env, sidHash) {
    return instance(env.DB).fingers.has(sidHash);
  }

  function activeSpace(env, sidHash) {
    return instance(env.DB).fingers.get(sidHash);
  }

  function renameSolo(env, oldName, newName) {
    const { fingers, runtimes } = instance(env.DB);
    const oldId = `solo:${oldName}`;
    const newId = `solo:${newName}`;
    const entry = runtimes.get(oldId);
    if (entry) {
      runtimes.delete(oldId);
      runtimes.set(newId, entry);
    }
    for (const [sidHash, id] of fingers) if (id === oldId) fingers.set(sidHash, newId);
  }

  function ensureActive(env, session, id) {
    const prior = activeSpace(env, session.sidHash);
    if (prior && prior !== id) bad('space-active-elsewhere', '播放空间已切换，请刷新重试。', 409);
  }

  function touch(env, space, session, time, passive = false) {
    const { fingers } = instance(env.DB);
    const prior = fingers.get(session.sidHash);
    if (passive) ensureActive(env, session, space.id);
    const entry = runtime(env.DB, space.id, time);
    if (prior !== space.id) forget(env, session.sidHash);
    env.PRESENCE?.forget(session.sidHash);
    entry.presence.touch(session, time);
    fingers.set(session.sidHash, space.id);
    return { ...space, key: entry, env: { ...env, PRESENCE: entry.presence } };
  }

  async function membership(db, session, time, roomId = null, withName = false, codeHash = null) {
    return db.prepare(`SELECT p.id, p.last_active_at${withName ? ', ' + ROOM_INFO_SQL : ''}
      FROM private_room_sessions AS b
      JOIN private_rooms AS p ON p.id = b.room_id
      JOIN room AS r ON r.id = p.id
      JOIN sessions AS s ON s.sid_hash = b.sid_hash
      WHERE b.sid_hash = ? AND s.username = ? AND s.expires_at > ?
        AND (json_extract(r.state_json, '$.fixedRoom') = 1 OR p.last_active_at > ?)
        AND (? IS NULL OR p.id = ?)${codeHash ? ' AND p.code_hash = ?' : ''}`)
      .bind(session.sidHash, session.username, time, time - ROOM_ABSENCE_LIMIT, roomId, roomId, ...(codeHash ? [codeHash] : [])).first();
  }

  async function lobby(db, session, time) {
    // Reading the lobby must not touch a room, renew its lease or create presence.
    // Count each live account once, validating its session and room in one query.
    const { fingers, runtimes } = instance(db);
    const online = Object.create(null);
    for (const [sid, id] of fingers) {
      if (ROOM_ID_PATTERN.test(id) && runtimes.get(id)?.presence.isOnline(sid, time)) online[sid] = id;
    }
    const { results } = await db.prepare(`SELECT p.id, ${ROOM_INFO_SQL}, coalesce(active.listeners, 0) AS online_count
      FROM private_rooms AS p JOIN room AS r ON r.id = p.id
      LEFT JOIN (
        SELECT b.room_id, count(DISTINCT s.username) AS listeners
        FROM json_each(?) AS live
        JOIN private_room_sessions AS b ON b.sid_hash = live.key AND b.room_id = live.value
        JOIN sessions AS s ON s.sid_hash = b.sid_hash
        WHERE s.expires_at > ? AND s.username IN (SELECT value FROM json_each(?))
        GROUP BY b.room_id
      ) AS active ON active.room_id = p.id
      WHERE (${OPEN_ROOM_SQL} OR json_extract(r.state_json, '$.lobbyListed') = 1)
        AND (p.last_active_at > ? OR json_extract(r.state_json, '$.fixedRoom') = 1)
      ORDER BY online_count DESC, p.last_active_at DESC, p.id`)
      .bind(JSON.stringify(online), time, JSON.stringify(session.allowedNames), time - ROOM_ABSENCE_LIMIT).all();
    return results.map(row => ({
      id: row.id, name: row.name, requiresCode: !row.is_open, onlineCount: row.online_count,
    }));
  }

  async function lease(db, row, time) {
    if (row.last_active_at > time - PRESENCE_WRITE_INTERVAL) return;
    await db.prepare(`UPDATE private_rooms SET last_active_at = ?
      WHERE id = ? AND ${CAN_RENEW_ACTIVITY} AND last_active_at < ?`)
      .bind(time, row.id, time - ROOM_ABSENCE_LIMIT, time).run();
  }

  async function persistDeparture(env, session, time, destination = null) {
    const departing = activeSpace(env, session.sidHash);
    if (!departing || departing === destination || !ROOM_ID_PATTERN.test(departing)) return;
    const db = env.DB;
    await db.prepare(`UPDATE private_rooms SET last_active_at = ?
      WHERE id = ? AND ${CAN_RENEW_ACTIVITY} AND last_active_at < ?
        AND EXISTS (SELECT 1 FROM private_room_sessions WHERE sid_hash = ? AND room_id = ?)`)
      .bind(time, departing, time - ROOM_ABSENCE_LIMIT, time, session.sidHash, departing).run();
  }

  async function scope(env, session, params, time, { touchPresence = true, passivePresence = false } = {}) {
    const kinds = params.getAll('space');
    const ids = params.getAll('roomId');
    if (!kinds.length && !ids.length) {
      return { kind: 'legacy', id: LEGACY_ROOM_ID, key: env.DB, env };
    }
    if (kinds.length === 1 && kinds[0] === 'solo' && !ids.length) {
      const id = params.get('independent') === '1' ? sessionSoloId(session.sidHash) : `solo:${session.username}`;
      const value = { kind: 'solo', id };
      if (passivePresence) ensureActive(env, session, value.id);
      else if (touchPresence) await persistDeparture(env, session, time, value.id);
      return touchPresence ? touch(env, value, session, time, passivePresence) : value;
    }
    if (kinds.length !== 1 || kinds[0] !== 'room' || ids.length !== 1 || !ROOM_ID_PATTERN.test(ids[0])) {
      bad('invalid-space', '播放空间参数无效。', 400);
    }
    const row = await membership(env.DB, session, time, ids[0]);
    if (!row) bad('space-room-unavailable', '这个房间已离开或已过期，请重新加入。', 409);
    const value = { kind: 'room', id: row.id };
    if (passivePresence) ensureActive(env, session, value.id);
    if (!touchPresence) return value;
    if (!passivePresence) await persistDeparture(env, session, time, value.id);
    await lease(env.DB, row, time);
    return touch(env, value, session, time, passivePresence);
  }

  async function cleanup(db, time, force = false) {
    const state = instance(db);
    if (!force && state.cleanedAt > time - PRESENCE_WRITE_INTERVAL) return;
    state.cleanedAt = time;
    await db.prepare(`DELETE FROM room WHERE id GLOB '${SESSION_SOLO_PREFIX}*'
      AND NOT EXISTS (SELECT 1 FROM sessions WHERE sid_hash = substr(room.id, ${SESSION_SOLO_PREFIX.length + 1}) AND expires_at > ?)`).bind(time).run();
    const cutoff = time - ROOM_ABSENCE_LIMIT;
    const expired = await db.prepare(`SELECT p.id FROM private_rooms AS p JOIN room AS r ON r.id = p.id
      WHERE p.last_active_at <= ? AND json_extract(r.state_json, '$.fixedRoom') IS NOT 1 LIMIT 1`).bind(cutoff).first();
    if (expired) {
      await db.prepare(`DELETE FROM room WHERE id IN (
        SELECT p.id FROM private_rooms AS p JOIN room AS r ON r.id = p.id
        WHERE p.last_active_at <= ? AND json_extract(r.state_json, '$.fixedRoom') IS NOT 1
      )`).bind(cutoff).run();
    }
    const { runtimes, misses, fingers } = state;
    for (const [id, entry] of runtimes) if (entry.usedAt <= time - 60_000) runtimes.delete(id);
    for (const [name, entry] of misses) if (entry.until <= time) misses.delete(name);
    for (const [sid, id] of fingers) if (!runtimes.get(id)?.presence.isOnline(sid, time)) fingers.delete(sid);
  }

  function validateCode(input) {
    const code = clean(input);
    if (!CODE_PATTERN.test(code)) bad('invalid-room-code', '房间码需要 4 到 64 个无空格的字符。');
    return hashCode(code);
  }

  function checkCodeAttempts(db, username) {
    if (instance(db).misses.get(username)?.count >= MAX_JOIN_MISSES) {
      bad('room-code-attempts', '尝试次数过多，请稍后再试。', 429);
    }
  }

  function recordCodeMiss(db, username, time) {
    const { misses } = instance(db);
    let entry = misses.get(username);
    if (!entry) misses.set(username, entry = { count: 0, until: time + JOIN_WINDOW });
    entry.count++;
  }

  function bind(db, session, id, time) {
    return db.prepare(`INSERT INTO private_room_sessions(sid_hash, room_id)
      SELECT s.sid_hash, p.id FROM sessions AS s
      JOIN private_rooms AS p ON p.id = ?
      JOIN room AS r ON r.id = p.id
      WHERE (json_extract(r.state_json, '$.fixedRoom') = 1 OR p.last_active_at > ?)
        AND s.sid_hash = ? AND s.username = ? AND s.expires_at > ?
      ON CONFLICT(sid_hash) DO UPDATE SET room_id = excluded.room_id`)
      .bind(id, time - ROOM_ABSENCE_LIMIT, session.sidHash, session.username, time);
  }

  async function change(env, session, data, time, pauseSolo) {
    const db = env.DB;
    await cleanup(db, time, true);
    if (data.action === 'leave') {
      await persistDeparture(env, session, time);
      await db.prepare('DELETE FROM private_room_sessions WHERE sid_hash = ?').bind(session.sidHash).run();
      forget(env, session.sidHash);
      return null;
    }
    if (data.action !== 'create' && data.action !== 'join' && data.action !== 'verify-invite') {
      bad('unknown-space-action', '未知房间操作。');
    }
    const open = data.code === undefined || (typeof data.code === 'string' && !data.code.trim());
    const id = data.action === 'create' ? randomUUID() : data.expectedRoomId;
    if ((open || data.action === 'verify-invite') && (typeof id !== 'string' || !ROOM_ID_PATTERN.test(id))) {
      bad('invalid-space', '请选择一起听房间或输入房间口令。');
    }
    const codeHash = open ? OPEN_PREFIX + id : validateCode(data.code);
    if (!open) checkCodeAttempts(db, session.username);
    if (data.action === 'verify-invite') {
      const room = await membership(db, session, time, id, true, codeHash);
      if (!room) {
        if (!open) recordCodeMiss(db, session.username, time);
        bad('room-invite-mismatch', '口令与当前房间不符，或你已离开此房间。', 404);
      }
      return publicRoom(room);
    }
    let room;
    if (data.action === 'create') {
      const name = clean(data.name);
      if (!name || [...name].length > 24 || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) bad('invalid-room-name', '房间名称需要 1 到 24 个字。');
      if (!open && await db.prepare('SELECT 1 FROM private_rooms WHERE code_hash = ?').bind(codeHash).first()) {
        recordCodeMiss(db, session.username, time);
        bad('room-code-taken', '这个房间码已被使用，请换一个。', 409);
      }
      room = { id, name, is_open: open };
      const state = { ...initialRoom(time), roomName: name };
      // Existing private rooms and old clients never opted in to discovery.
      if (!open && data.listed === true) state.lobbyListed = true;
      const pause = await pauseSolo?.();
      await persistDeparture(env, session, time, room.id);
      try {
        const batch = await db.batch([
          db.prepare(`INSERT INTO room (id, revision, state_json)
            SELECT ?, 0, ? FROM sessions WHERE sid_hash = ? AND username = ? AND expires_at > ?`)
            .bind(room.id, JSON.stringify(state), session.sidHash, session.username, time),
          db.prepare(`INSERT INTO private_rooms (id, code_hash, last_active_at)
            SELECT id, ?, ? FROM room WHERE id = ?`).bind(codeHash, time, room.id),
          bind(db, session, room.id, time),
          ...(pause ? [pause] : []),
        ]);
        if (!changed(batch[2])) bad('unauthorized', '请先输入名字登录。', 401);
      } catch (error) {
        if (!open && await db.prepare('SELECT 1 FROM private_rooms WHERE code_hash = ? AND id <> ?').bind(codeHash, room.id).first()) {
          recordCodeMiss(db, session.username, time);
          bad('room-code-taken', '这个房间码已被使用，请换一个。', 409);
        }
        throw error;
      }
    } else {
      room = await db.prepare(`SELECT p.id, ${ROOM_INFO_SQL}, p.last_active_at
        FROM private_rooms AS p JOIN room AS r ON r.id = p.id
        WHERE p.code_hash = ? AND (json_extract(r.state_json, '$.fixedRoom') = 1 OR p.last_active_at > ?)`)
        .bind(codeHash, time - ROOM_ABSENCE_LIMIT).first();
      if (!room || (data.expectedRoomId !== undefined && data.expectedRoomId !== room.id)) {
        if (!open) recordCodeMiss(db, session.username, time);
        bad('room-code-not-found', open ? '房间已过期或需要口令，请刷新大厅。' : '口令不正确或房间已过期。', 404);
      }
      if (data.expectedScheduleId !== undefined) bad('invalid-invite', '请使用新的房间邀请。', 409);
      const pause = await pauseSolo?.();
      await persistDeparture(env, session, time, room.id);
      const bound = pause ? (await db.batch([bind(db, session, room.id, time), pause]))[0] : await bind(db, session, room.id, time).run();
      if (!changed(bound)) bad('unauthorized', '请先输入名字登录。', 401);
      await lease(db, room, time);
    }
    touch(env, { kind: 'room', id: room.id }, session, time);
    return publicRoom(room);
  }

  async function current(db, session, time) { return publicRoom(await membership(db, session, time, null, true)); }
  return { scope, forget, cleanup, lobby, current, change, membership, existing, bridgeRoom, hasScopedSession, activeSpace, renameSolo };
}
