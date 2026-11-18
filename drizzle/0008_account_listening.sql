CREATE TABLE account_listening_stats (
  username TEXT PRIMARY KEY NOT NULL,
  legacy_ms INTEGER NOT NULL DEFAULT 0,
  archived_ms INTEGER NOT NULL DEFAULT 0,
  retained_from INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE account_listening_minutes (
  username TEXT NOT NULL,
  minute INTEGER NOT NULL,
  intervals_json TEXT NOT NULL,
  listened_ms INTEGER NOT NULL CONSTRAINT account_listening_minutes_duration_check CHECK (listened_ms >= 0 AND listened_ms <= 60000),
  PRIMARY KEY (username, minute)
);

CREATE INDEX account_listening_minutes_age_idx ON account_listening_minutes (minute);
