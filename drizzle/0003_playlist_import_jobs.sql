CREATE TABLE playlist_import_jobs (
  id TEXT PRIMARY KEY NOT NULL,
  username TEXT NOT NULL,
  input TEXT NOT NULL,
  status TEXT NOT NULL CONSTRAINT playlist_import_jobs_status_check CHECK (status IN ('queued', 'running', 'succeeded', 'failed')),
  lease_token TEXT,
  lease_until INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  playlist_id TEXT,
  playlist_name TEXT,
  imported_count INTEGER,
  total INTEGER,
  partial INTEGER,
  error TEXT
);
--> statement-breakpoint
CREATE INDEX playlist_import_jobs_owner_idx ON playlist_import_jobs (username, created_at);
--> statement-breakpoint
CREATE INDEX playlist_import_jobs_lease_idx ON playlist_import_jobs (status, lease_until, created_at);
--> statement-breakpoint
CREATE UNIQUE INDEX playlist_import_jobs_pending_source_idx ON playlist_import_jobs (username, input)
  WHERE status IN ('queued', 'running');
