// Test-only observer for the isolated, in-memory 12-song Android fixture.
// A client ended POST and a server-side reconciliation can race each other.
// Record the winner's committed version, never account, invite or room data.
import assert from 'node:assert/strict';

export async function observeTransitions(db) {
  assert.equal(db.path, ':memory:');
  await db.ready;
  await db.exec(`
    CREATE TEMP TABLE qa_advances (
      scope TEXT, previous INTEGER, current INTEGER, priorVersion INTEGER, version INTEGER,
      playing INTEGER, duration REAL, dueMs REAL, changedMs INTEGER, remaining INTEGER
    );
    CREATE TEMP TRIGGER qa_advance AFTER UPDATE OF state_json ON main.room
    WHEN json_extract(OLD.state_json, '$.current.id') IS NOT NULL
      AND json_extract(OLD.state_json, '$.current.id') IS NOT json_extract(NEW.state_json, '$.current.id')
    BEGIN
      INSERT INTO qa_advances VALUES (
        CASE WHEN json_type(OLD.state_json, '$.soloPlayback') = 'object' THEN 'solo' ELSE 'room' END,
        CAST(substr(json_extract(OLD.state_json, '$.current.id'), -2) AS INTEGER),
        CAST(substr(json_extract(NEW.state_json, '$.current.id'), -2) AS INTEGER),
        json_extract(OLD.state_json, '$.playbackVersion'), json_extract(NEW.state_json, '$.playbackVersion'),
        json_extract(OLD.state_json, '$.playing'), json_extract(OLD.state_json, '$.current.duration'),
        json_extract(OLD.state_json, '$.updatedAt') +
          (json_extract(OLD.state_json, '$.current.duration') - json_extract(OLD.state_json, '$.position')) * 1000,
        json_extract(NEW.state_json, '$.updatedAt'), json_array_length(NEW.state_json, '$.queue')
      );
    END;
  `);
  return async () => (await db.prepare('SELECT * FROM qa_advances ORDER BY rowid').all()).results;
}

export function matchTransitions(rows, report, ends) {
  const { scope, trackSeconds, sides } = report;
  const device = sides.device.transitions;
  const paired = scope === 'room';
  const commits = rows.map(row => {
    const reports = ends.filter(e => e.version === row.priorVersion && e.track === row.previous);
    return { ...row, reports: reports.map(e => e.key) };
  });
  const ok = device.length > 1 && commits.length === device.length - 1 &&
    (!paired || sides.host.transitions.length === device.length) &&
    ends.every(e => commits.some(c => c.previous === e.track && c.priorVersion === e.version)) &&
    commits.every((c, i) => {
      const prev = device[i], next = device[i + 1];
      return c.scope === scope && c.previous === i + 1 && c.current === i + 2 &&
        c.previous === prev.current && c.current === next.current &&
        c.playing === 1 && c.priorVersion === prev.version && c.version === next.version &&
        c.version === c.priorVersion + 1 && c.remaining === 12 - c.current &&
        c.duration === trackSeconds && Number.isFinite(c.changedMs) && Number.isFinite(c.dueMs) &&
        // The solo decoder is allowed to finish a rounded catalogue duration.
        (paired ? c.changedMs >= c.dueMs && sides.host.transitions[i].version === prev.version &&
          sides.host.transitions[i + 1].version === next.version : c.reports.length > 0);
    });
  return { ok, commits };
}
