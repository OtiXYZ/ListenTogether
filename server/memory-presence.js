// Presence is short-lived transport state, not durable user data. Each local
// server owns one instance; authorization still checks SQLite on every request.
export class MemoryPresence {
  constructor({ lifetime = 30_000, maxSessions = 4096 } = {}) {
    this.lifetime = lifetime;
    this.maxSessions = maxSessions;
    this.sessions = new Map();
  }

  prune(now) {
    for (const [sid, entry] of this.sessions) {
      if (entry.expiresAt <= now || entry.lastSeen < now - this.lifetime) this.sessions.delete(sid);
    }
  }

  touch({ sidHash, username, expiresAt }, now) {
    // A slow request can finish after a newer heartbeat for this session.
    if (this.sessions.get(sidHash)?.lastSeen > now) return;
    this.prune(now);
    // A visit belongs to the member's online window, including their other
    // sessions. Keeping the object also preserves a visit across a rename.
    let visit = this.sessions.get(sidHash)?.visit;
    if (!visit) {
      for (const entry of this.sessions.values()) {
        if (entry.username === username) { visit = entry.visit; break; }
      }
    }
    this.sessions.delete(sidHash);
    if (expiresAt > now) this.sessions.set(sidHash, { username, expiresAt, lastSeen: now, visit: visit || { time: now } });
    while (this.sessions.size > this.maxSessions) this.sessions.delete(this.sessions.keys().next().value);
  }

  forget(sidHash) { this.sessions.delete(sidHash); }

  visit(sidHash) { return this.sessions.get(sidHash)?.visit; }

  isOnline(sidHash, now) {
    const entry = this.sessions.get(sidHash);
    return Boolean(entry && entry.expiresAt > now && entry.lastSeen >= now - this.lifetime);
  }

  activeSessionIds(now) {
    this.prune(now);
    return [...this.sessions.keys()];
  }

  members(now, validSessions) {
    this.prune(now);
    const valid = validSessions && new Map(validSessions.map(entry => [entry.sid_hash, entry.username]));
    const entries = [...this.sessions].filter(([sid, entry]) => !valid || valid.get(sid) === entry.username);
    return [...new Set(entries.map(([, entry]) => entry.username))].sort().map(username => ({ username }));
  }
}
