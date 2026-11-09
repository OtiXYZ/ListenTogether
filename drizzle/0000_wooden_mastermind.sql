CREATE TABLE `room` (
	`id` text PRIMARY KEY NOT NULL,
	`revision` integer NOT NULL,
	`state_json` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `sessions` (
	`sid_hash` text PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`expires_at` integer NOT NULL,
	`last_seen` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `sessions_presence_idx` ON `sessions` (`last_seen`);--> statement-breakpoint
CREATE INDEX `sessions_expiry_idx` ON `sessions` (`expires_at`);--> statement-breakpoint
CREATE TABLE `user_library` (
	`username` text PRIMARY KEY NOT NULL,
	`favorites_json` text DEFAULT '[]' NOT NULL,
	`history_json` text DEFAULT '[]' NOT NULL
);
--> statement-breakpoint
CREATE TABLE `user_playlists` (
	`id` text PRIMARY KEY NOT NULL,
	`username` text NOT NULL,
	`platform` text NOT NULL,
	`source_id` text NOT NULL,
	`name` text NOT NULL,
	`data_json` text NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `user_playlists_owner_source_idx` ON `user_playlists` (`username`,`platform`,`source_id`);