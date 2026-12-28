CREATE TABLE IF NOT EXISTS smart_playlists (
  username TEXT NOT NULL,
  id TEXT NOT NULL,
  rule_json TEXT NOT NULL,
  revision INTEGER NOT NULL,
  PRIMARY KEY (username, id)
);
