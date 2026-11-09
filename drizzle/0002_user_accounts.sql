CREATE TABLE `user_accounts` (
  `username` text PRIMARY KEY NOT NULL,
  `created_at` integer NOT NULL,
  `last_renamed_at` integer NOT NULL DEFAULT 0
);
--> statement-breakpoint
CREATE TABLE `retired_names` (
  `username` text PRIMARY KEY NOT NULL,
  `retired_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `registration_throttle` (
  `client_hash` text PRIMARY KEY NOT NULL,
  `last_registered_at` integer NOT NULL
);
