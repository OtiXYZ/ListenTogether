import { randomUUID } from 'node:crypto';

const DAY = 86_400_000;
const MAX_GAP = 15_000;
const member = '(sender = ? OR recipient = ?)';
const scope = 'id = ? AND ' + member;
const changed = result => Number(result.meta.changes) === 1;
const other = (row, me) => row.sender === me ? row.recipient : row.sender;
const side = (row, me) => row.sender === me ? 0 : 1;
const conflict = bad => bad('duo-changed', '邀请或空间已更新，请刷新后重试。', 409);

export function renameDuo(db, before, after) {
  return [
    db.prepare('UPDATE duo_privacy SET username = ? WHERE username = ?').bind(after, before),
    ...['sender', 'recipient'].map(column => db.prepare(
      `UPDATE duo_space SET ${column} = ?, samples = '{}', version = version + 1 WHERE ${column} = ?`
    ).bind(after, before)),
  ];
}

// Share catalog identity and display fields only. No artwork URLs, provider
// receipts, room names, requesters, stream addresses or membership information.
function metadata(track) {
  const { id, platform, sourceId, title, artist, duration } = track;
  return { id, platform, sourceId, title, artist, duration };
}

async function sharedTrack(db, row, profile, id, me) {
  const saved = profile.tracks.find(track => track.id === id);
  if (saved && (profile.playlist.includes(id) || profile.gifts.some(g => g?.id === id)
      || profile.likes[side(row, me)].includes(id))) return saved;
  const entry = await db.prepare('SELECT track FROM duo_runs WHERE space = ? AND json_extract(track, \'$.id\') = ? LIMIT 1')
    .bind(row.id, id).first();
  return entry && JSON.parse(entry.track);
}

export async function duoSelection(db, me, data, bad) {
  const row = await db.prepare(`SELECT * FROM duo_space WHERE ${scope} AND joined IS NOT NULL`)
    .bind(data.duoId, me, me).first();
  const track = row && typeof data.trackId === 'string' && await sharedTrack(db, row, JSON.parse(row.profile), data.trackId, me);
  if (!track) bad('duo-unavailable', '这首歌已移除或空间已解除。', 403);
  return track;
}

function history(runs, zone) {
  let calendar;
  try {
    calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' });
  } catch {
    calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: 'UTC' });
  }
  const days = new Map();
  const tracks = new Map();
  const plays = new Set();
  let duration = 0;
  for (const run of runs) {
    const track = JSON.parse(run.track);
    if (!tracks.has(track.id)) tracks.set(track.id, { ...track, count: 0, duration: 0 });
    const item = tracks.get(track.id);
    if (!plays.has(run.playback)) item.count++;
    plays.add(run.playback);
    item.duration += run.duration;
    duration += run.duration;
    // A continuous run can straddle local midnight, including DST days.
    let start = run.started;
    while (start < run.ended) {
      const date = calendar.format(start);
      let end = run.ended;
      if (calendar.format(end - 1) !== date) {
        let low = start;
        while (end - low > 1) {
          const mid = Math.floor((end + low) / 2);
          if (calendar.format(mid) === date) low = mid;
          else end = mid;
        }
      }
      days.set(date, (days.get(date) || 0) + end - start);
      start = end;
    }
  }
  const songs = [...tracks.values()].sort((a, b) => b.count - a.count || b.duration - a.duration);
  const first = runs.at(-1);
  return { first: first && { at: first.started, track: JSON.parse(first.track) }, duration, songs,
    days: [...days].map(([date, ms]) => ({ date, ms })), zone: calendar.resolvedOptions().timeZone };
}

async function view(db, me, zone) {
  const blocked = Boolean(await db.prepare('SELECT blocked FROM duo_privacy WHERE username = ?').bind(me).first('blocked'));
  const { results } = await db.prepare(`SELECT * FROM duo_space WHERE ${member} ORDER BY invited DESC`).bind(me, me).all();
  const row = results.find(item => item.joined != null);
  if (!row) return { owner: me, blocked, invites: results.map(item => ({
    id: item.id, partner: other(item, me), incoming: me === item.recipient, expires: item.invited + DAY,
  })) };
  const i = side(row, me);
  const profile = JSON.parse(row.profile);
  const mine = profile.likes[i];
  const theirs = profile.likes[1 - i];
  const common = mine.filter(id => theirs.includes(id));
  const sample = new Set([...mine, ...theirs]).size;
  const { results: runs } = await db.prepare('SELECT playback, track, started, ended, duration FROM duo_runs WHERE space = ? ORDER BY started DESC')
    .bind(row.id).all();
  return { owner: me, blocked, pair: { id: row.id, partner: other(row, me), joined: row.joined, version: row.version,
    mine, common, sample, score: sample >= 3 && mine.length && theirs.length ? Math.round(100 * common.length / sample) : null,
    playlist: profile.playlist, tracks: profile.tracks.filter(t => mine.includes(t.id) || profile.playlist.includes(t.id)
      || profile.gifts.some(gift => gift?.id === t.id)),
    sent: profile.gifts[i], received: profile.gifts[1 - i], recording: profile.record[i],
    together: profile.record.every(Boolean), ...history(runs, zone) } };
}

// Samples prove progress only between two recent reports from this same
// authenticated output. Never extrapolate an interval forward from presence.
function progress(previous, current) {
  if (!previous || current.run !== previous.run || previous.sid !== current.sid) return current.time;
  const span = current.time - previous.time;
  const moved = current.position - previous.position;
  if (span <= 0 || span > MAX_GAP || moved < span * .65 || moved > span * 1.35) return current.time;
  return current.time - Math.min(span, moved);
}

async function pulse(db, spaces, env, session, row, data, now, normalize) {
  const i = side(row, session.username);
  const profile = JSON.parse(row.profile);
  if (!profile.record.every(Boolean)) return { active: false };
  const samples = JSON.parse(row.samples);
  const roomId = spaces.activeSpace(env, session.sidHash);
  const peer = samples[1 - i];
  const presence = roomId && spaces.existing(env, roomId)?.env.PRESENCE;
  const partner = other(row, session.username);
  // Do not retain even a timing sample from a room the partner has not joined.
  const bothPresent = roomId && roomId === data.roomId && !roomId.startsWith('solo:')
    && session.allowedNames.includes(partner) && presence?.isOnline(session.sidHash, now)
    && presence.members(now).some(user => user.username === partner);
  if (bothPresent && Number.isFinite(data.position)) {
    const room = await spaces.membership(db, session, now, roomId);
    const source = room && await db.prepare('SELECT state_json FROM room WHERE id = ?').bind(roomId).first();
    const state = source && JSON.parse(source.state_json);
    const track = state?.current && normalize(state.current);
    const expected = state && state.position + (now - state.updatedAt) / 1000;
    if (track && state.playing && !state.transition && state.updatedAt <= now && expected < track.duration
        && track.id === data.trackId && state.playbackVersion === data.playbackVersion
        && data.position >= 0 && data.position <= track.duration && Math.abs(expected - data.position) <= 3) {
      const run = JSON.stringify([roomId, state.playbackVersion, track.id]);
      const sample = { run, sid: session.sidHash, time: now, position: Math.round(data.position * 1000) };
      const last = samples[i];
      if (last?.time >= now) return { active: true };
      // A round trip through solo or another room ends this visit, even if
      // playback did not change and the previous sample has not expired.
      const visit = presence.visit(session.sidHash);
      sample.start = Math.max(visit?.time ?? now, progress(last, sample));
      samples[i] = sample;
      const from = Math.max(sample.start, peer?.start ?? now, samples.until ?? 0, row.joined, state.updatedAt);
      const to = Math.min(now, peer?.time ?? 0);
      const statements = [];
      if (peer?.run === run && to > from && spaces.activeSpace(env, peer.sid) === roomId
          && presence.isOnline(peer.sid, now)) {
        const sessionRow = await db.prepare(`SELECT 1 FROM private_room_sessions p JOIN sessions s ON p.sid_hash = s.sid_hash
          WHERE p.sid_hash = ? AND p.room_id = ? AND s.username = ? AND s.expires_at > ?`)
          .bind(peer.sid, roomId, partner, now).first();
        if (sessionRow) {
          samples.until = to;
          // Keep a single contiguous interval per run. A gap starts a new
          // segment, with the same recording key for frequency aggregation.
          if (samples.lastRun !== run) samples.playback = randomUUID();
          if (samples.lastEnd !== from || samples.lastRun !== run) samples.segment = randomUUID();
          samples.lastEnd = to;
          samples.lastRun = run;
          statements.push(db.prepare(`INSERT INTO duo_runs(space, run, playback, track, started, ended, duration)
            SELECT id, ?, ?, ?, ?, ?, ? FROM duo_space WHERE id = ? AND samples = ? AND version = ?
            ON CONFLICT(space, run) DO UPDATE SET ended = excluded.ended, duration = duration + excluded.duration`)
            .bind(samples.segment, samples.playback, JSON.stringify(metadata(track)), from, to, to - from, row.id, row.samples, row.version));
        }
      }
      statements.push(db.prepare('UPDATE duo_space SET samples = ? WHERE id = ? AND samples = ? AND version = ?')
        .bind(JSON.stringify(samples), row.id, row.samples, row.version));
      await db.batch(statements);
      return { active: true };
    }
  }
  if (bothPresent) delete samples[i];
  const next = bothPresent ? JSON.stringify(samples) : '{}';
  if (next !== row.samples) {
    await db.prepare('UPDATE duo_space SET samples = ? WHERE id = ? AND samples = ?')
      .bind(next, row.id, row.samples).run();
  }
  return { active: true };
}

async function edit(db, me, row, data, time, normalize, bad) {
  const profile = JSON.parse(row.profile);
  const i = side(row, me);
  const id = data.trackId;
  const likes = profile.likes[i];
  const list = profile.playlist;
  const remove = ids => ids.splice(ids.indexOf(id), 1);
  if (row.version !== data.version) conflict(bad);
  if (data.action === 'record' && typeof data.enabled === 'boolean') {
    profile.record[i] = data.enabled;
  } else if (data.action === 'clear') {
    // The deletion and the new sample boundary must commit together.
  } else if (data.action === 'withdraw') {
    profile.gifts[i] = null;
  } else if (data.action === 'remove' && list.includes(id)) {
    remove(list);
  } else if (data.action === 'unlike' && likes.includes(id)) {
    remove(likes);
  } else if (['add', 'gift', 'like'].includes(data.action) && typeof id === 'string' && id.length <= 120) {
    let track = await sharedTrack(db, row, profile, id, me);
    if (!track && data.action !== 'like') {
      // One explicit selection only. Never hydrate a partner's personal library.
      const saved = await db.prepare(`SELECT item.value FROM user_library, json_each(favorites_json) AS item
        WHERE username = ? AND json_extract(item.value, '$.id') = ? LIMIT 1`).bind(me, id).first('value');
      const selected = saved && normalize(JSON.parse(saved));
      if (selected?.id === id) track = metadata(selected);
    }
    if (!track) bad('duo-song', '请重新选择一首已分享或收藏的歌曲。', 403);
    if (data.action === 'gift') {
      if (typeof data.note !== 'string' || data.note.length > 120) bad('duo-note', '留言最多 120 个字符。');
      profile.gifts[i] = { id, note: data.note.trim(), at: time };
    } else {
      const ids = data.action === 'add' ? list : likes;
      if (!ids.includes(id)) {
        if (ids.length >= 200) bad('duo-full', '已达 200 首上限，请先移除部分歌曲。');
        ids.unshift(id);
      }
    }
    if (!profile.tracks.some(t => t.id === id)) profile.tracks.push(track);
  } else bad('duo-action', '操作无效，请刷新后重试。');
  const keep = new Set([...list, ...profile.likes.flat(), ...profile.gifts.map(g => g?.id)]);
  profile.tracks = profile.tracks.filter(t => keep.has(t.id));
  const reset = ['clear', 'record'].includes(data.action);
  const statements = [db.prepare(`UPDATE duo_space SET version = version + 1, profile = ?,
    samples = CASE WHEN ? THEN '{}' ELSE samples END WHERE id = ? AND version = ?`)
    .bind(JSON.stringify(profile), Number(reset), row.id, row.version)];
  if (data.action === 'clear') statements.push(db.prepare('DELETE FROM duo_runs WHERE space = ? AND changes() = 1').bind(row.id));
  if (!changed((await db.batch(statements))[0])) conflict(bad);
}

export async function duoSpace({ env, spaces, session, data, time, zone, normalize, cleanName, bad }) {
  const db = env.DB;
  const me = session.username;
  if (!await db.prepare('SELECT 1 FROM account_passwords WHERE username = ?').bind(me).first()) {
    bad('duo-password', '请先为账号设置密码，再打开双人空间。', 403);
  }
  if (data && data.owner !== me) bad('duo-user', '账号已切换，请重新打开。', 409);
  if (data?.action === 'pulse' || data?.action === 'status') {
    const row = await db.prepare(`SELECT * FROM duo_space WHERE joined IS NOT NULL AND ${member}`).bind(me, me).first();
    if (!row || (data.action === 'pulse' && row.id !== data.id)) return { active: false };
    if (data.action === 'status') return { active: JSON.parse(row.profile).record.every(Boolean), id: row.id };
    return pulse(db, spaces, env, session, row, data, time, normalize);
  }
  await db.prepare('DELETE FROM duo_space WHERE joined IS NULL AND invited <= ? AND ' + member).bind(time - DAY, me, me).run();
  if (!data) return view(db, me, zone);
  if (data.action === 'privacy' && typeof data.blocked === 'boolean') {
    await db.batch([
      db.prepare('INSERT INTO duo_privacy VALUES (?, ?) ON CONFLICT(username) DO UPDATE SET blocked = excluded.blocked')
        .bind(me, Number(data.blocked)),
      ...(data.blocked ? [db.prepare('DELETE FROM duo_space WHERE joined IS NULL AND ' + member).bind(me, me)] : []),
    ]);
  } else if (data.action === 'invite') {
    const target = cleanName(data.target);
    if (!target || target === me) bad('duo-target', '请输入对方的完整账号名。');
    if (!session.allowedNames.includes(target)) bad('duo-busy', '暂时无法邀请，请检查账号、已有邀请或隐私设置。', 409);
    await db.prepare('DELETE FROM duo_space WHERE joined IS NULL AND invited <= ? AND recipient = ?')
      .bind(time - DAY, target).run();
    const result = await db.prepare(`INSERT OR IGNORE INTO duo_space(id,sender,recipient,invited)
      SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM account_passwords WHERE username = ?)
      AND NOT EXISTS (SELECT 1 FROM duo_privacy WHERE username IN (?, ?) AND blocked = 1)
      AND NOT EXISTS (SELECT 1 FROM duo_space WHERE (sender IN (?, ?) OR recipient IN (?, ?)) AND joined IS NOT NULL)
      AND NOT EXISTS (SELECT 1 FROM duo_space WHERE sender = ? AND recipient = ?)
      AND (SELECT count(*) FROM duo_space WHERE recipient = ?) < 10`)
      .bind(randomUUID(), me, target, time, target, me, target, me, target, me, target, target, me, target).run();
    if (!changed(result)) bad('duo-busy', '暂时无法邀请，请检查账号、已有邀请或隐私设置。', 409);
  } else {
    if (typeof data.id !== 'string') conflict(bad);
    const row = await db.prepare(`SELECT * FROM duo_space WHERE ${scope}`).bind(data.id, me, me).first();
    if (!row) conflict(bad);
    if (row.joined == null) {
      if (data.action === 'accept' && row.recipient === me && session.allowedNames.includes(row.sender)) {
        const [accepted] = await db.batch([
          db.prepare(`UPDATE duo_space SET joined = ? WHERE id = ? AND recipient = ? AND joined IS NULL AND invited > ?
            AND NOT EXISTS (SELECT 1 FROM duo_space WHERE joined IS NOT NULL AND (sender IN (?, ?) OR recipient IN (?, ?)))`)
            .bind(time, row.id, me, time - DAY, me, row.sender, me, row.sender),
          db.prepare(`DELETE FROM duo_space WHERE joined IS NULL AND (sender IN (?, ?) OR recipient IN (?, ?))
            AND EXISTS (SELECT 1 FROM duo_space WHERE id = ? AND joined IS NOT NULL)`)
            .bind(me, row.sender, me, row.sender, row.id),
        ]);
        if (!changed(accepted)) conflict(bad);
      } else if (data.action === (row.sender === me ? 'cancel' : 'reject')) {
        const removed = await db.prepare('DELETE FROM duo_space WHERE id = ? AND joined IS NULL').bind(row.id).run();
        if (!changed(removed)) conflict(bad);
      } else conflict(bad);
    } else if (data.action === 'unlink') {
      const removed = await db.prepare(`DELETE FROM duo_space WHERE ${scope} AND joined IS NOT NULL`)
        .bind(row.id, me, me).run();
      if (!changed(removed)) conflict(bad);
    } else await edit(db, me, row, data, time, normalize, bad);
  }
  return view(db, me, zone);
}
