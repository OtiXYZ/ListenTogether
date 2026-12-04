CREATE TABLE `account_password_attempts` (
	`username` text PRIMARY KEY NOT NULL,
	`window_started_at` integer NOT NULL,
	`attempts` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `account_passwords` (
	`username` text PRIMARY KEY NOT NULL,
	`password_hash` text NOT NULL
);
