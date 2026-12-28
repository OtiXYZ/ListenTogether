-- Independent, repeatable upgrade. No backfill from queue/history or lifetime totals.
CREATE TABLE IF NOT EXISTS listening_reports_preferences (
  username TEXT PRIMARY KEY NOT NULL,
  revision TEXT NOT NULL,
  enabled_at INTEGER
);
CREATE TABLE IF NOT EXISTS listening_reports_hours (
  username TEXT NOT NULL,
  hour INTEGER NOT NULL,
  segments TEXT NOT NULL,
  PRIMARY KEY (username, hour)
);
