CREATE TABLE IF NOT EXISTS duo_privacy (
  username TEXT PRIMARY KEY NOT NULL,
  blocked INTEGER NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS duo_space (
  id TEXT PRIMARY KEY NOT NULL,
  sender TEXT NOT NULL,
  recipient TEXT NOT NULL CHECK(sender <> recipient),
  invited INTEGER NOT NULL,
  joined INTEGER,
  version INTEGER NOT NULL DEFAULT 0,
  profile TEXT NOT NULL DEFAULT '{"tracks":[],"likes":[[],[]],"gifts":[null,null],"playlist":[],"record":[true,true]}',
  samples TEXT NOT NULL DEFAULT '{}'
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS duo_sender ON duo_space(sender);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS duo_recipient ON duo_space(recipient);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS duo_runs (
  space TEXT NOT NULL REFERENCES duo_space(id) ON DELETE CASCADE,
  run TEXT NOT NULL,
  playback TEXT NOT NULL,
  track TEXT NOT NULL,
  started INTEGER NOT NULL,
  ended INTEGER NOT NULL,
  duration INTEGER NOT NULL,
  PRIMARY KEY(space, run)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS duo_runs_recent ON duo_runs(space, started DESC);
