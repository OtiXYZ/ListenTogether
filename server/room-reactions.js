// Only the live room owns these messages. Never put them in state_json, recaps or activities.
const rooms = new WeakMap();
const labels = new Set(['喜欢', '好听', '太燃', '感动', '鼓掌']);

function channel(space, room, online, now) {
  let feed = rooms.get(space.key);
  if (!feed || feed.version !== room.playbackVersion || feed.track !== room.current?.id) {
    feed = { run: crypto.randomUUID(), version: room.playbackVersion, track: room.current?.id,
      events: [], cooldown: feed?.cooldown || new Map(), sequence: 0 };
    rooms.set(space.key, feed);
  }
  const present = name => online.visits.get(name);
  const events = feed.events.filter(event => event.expires > now && present(event.name) === event.visit);
  if (events.length !== feed.events.length) {
    feed.events = events;
    feed.sequence++;
  }
  for (const [name, limits] of feed.cooldown) {
    if (limits.until <= now) feed.cooldown.delete(name);
  }
  const poll = feed.poll;
  if (poll) {
    if (poll.expires <= now || present(poll.host) !== poll.yes.get(poll.host)) {
      feed.poll = null;
      feed.sequence++;
    } else {
      for (const [name, visit] of poll.yes) {
        if (present(name) !== visit) {
          poll.yes.delete(name);
          feed.sequence++;
        }
      }
    }
  }
  return feed;
}

// Pause, resume and seeking move the same performance to a new clock version.
// Only an acknowledged command can carry its timeline across that boundary.
export function carryReactions(space, before, after) {
  const feed = rooms.get(space.key);
  if (feed && feed.version === before && after.playbackVersion === before + 1 && after.current?.id === feed.track) {
    feed.version = after.playbackVersion;
    feed.poll = null;
  }
}

export function attachReactions(room, space, online, now) {
  if (space.kind !== 'room') return;
  if (!room.current || room.position >= room.current.duration) {
    rooms.delete(space.key);
    return;
  }
  const feed = channel(space, room, online, now);
  const poll = feed.poll;
  room.reactions = {
    run: feed.run, sequence: feed.sequence,
    events: feed.events.map(({ id, name, label, expires }) => ({ id, name, label, expires })),
    replay: poll ? { id: poll.id, host: poll.host, yes: [...poll.yes.keys()], expires: poll.expires } : null,
  };
}

export function react(space, room, online, name, data, now, fail) {
  const visit = online.visits.get(name);
  if (!visit) fail('room-offline', '请先回到房间。', 403);
  const feed = channel(space, room, online, now);
  const limits = feed.cooldown.get(name) || {};
  // Network retries can arrive after the UI cooldown. Retain identifiers only,
  // bounded by the sender's 2s / 45s rate limits during this window.
  if (typeof data.requestId !== 'string' || !/^[0-9a-f]{32}$/.test(data.requestId) ||
      !Number.isSafeInteger(data.sentAt) || data.sentAt > now + 2000 || now - data.sentAt >= 15_000) {
    fail('reaction-expired', '发送已超时，请重新确认。', 409);
  }
  const requests = limits.requests || new Map();
  for (const [id, expiry] of requests) if (expiry <= now) requests.delete(id);
  if (requests.has(data.requestId)) fail('reaction-duplicate', '这次互动已经收到。', 409);
  function rememberRequest() {
    requests.set(data.requestId, data.sentAt + 15_000);
    limits.requests = requests;
    limits.until = Math.max(limits.until || 0, data.sentAt + 15_000);
    feed.cooldown.set(name, limits);
  }
  if (data.action === 'room-replay') {
    if (room.members.length < 2) fail('replay-alone', '等其他听众加入后再提议。', 409);
    const poll = feed.poll;
    if (data.proposalId !== (poll?.id ?? null)) fail('replay-changed', '提议已更新，请重新确认。', 409);
    if (poll?.yes.has(name)) fail('replay-duplicate', '你已经同意了。', 409);
    if (!poll && limits.replay > now) fail('reaction-cooldown', '稍后再发起重播吧。', 429);
    const proposal = poll || { host: name, id: crypto.randomUUID(), expires: now + 30_000, yes: new Map() };
    // Keep the pending ballot intact until the playback compare-and-swap succeeds.
    if (proposal.yes.size + 1 >= room.threshold) return true;
    proposal.yes.set(name, visit);
    limits.replay = now + 45_000;
    limits.until = Math.max(limits.until || 0, limits.replay);
    rememberRequest();
    feed.sequence++;
    feed.poll = proposal;
    return false;
  }

  if (!labels.has(data.label)) fail('invalid-reaction', '请选择一种轻反应。');
  if (limits.pulse > now) fail('reaction-cooldown', '每 2 秒可发送一次轻反应。', 429);
  limits.pulse = now + 2000;
  limits.until = Math.max(limits.until || 0, limits.pulse);
  rememberRequest();
  feed.events.push({ id: crypto.randomUUID(), name, visit, label: data.label, expires: now + 6000 });
  if (feed.events.length > 64) feed.events.shift();
  feed.sequence++;
  return false;
}
