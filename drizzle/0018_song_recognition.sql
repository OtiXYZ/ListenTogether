-- Only short-lived quota counters. No audio or recognition results.
CREATE TABLE IF NOT EXISTS song_recognition_quota (
  day INTEGER NOT NULL,
  account TEXT NOT NULL,
  minute INTEGER NOT NULL,
  attempts INTEGER NOT NULL,
  PRIMARY KEY (day, account, minute)
);
