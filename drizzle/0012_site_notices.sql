CREATE TABLE `notice_receipts` (
	`notice_id` integer NOT NULL,
	`username` text NOT NULL,
	`delivered_at` integer NOT NULL,
	`read_at` integer,
	`confirmed_at` integer,
	PRIMARY KEY(`notice_id`, `username`),
	FOREIGN KEY (`notice_id`) REFERENCES `site_notices`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `notice_receipts_user` ON `notice_receipts` (`username`);--> statement-breakpoint
CREATE TABLE `panel_operator` (
	`id` integer PRIMARY KEY NOT NULL,
	`name` text,
	`verifier` text,
	`setup_hash` text,
	`setup_until` integer,
	CONSTRAINT "single_panel_operator" CHECK("panel_operator"."id"=1),
	CONSTRAINT "panel_operator_state" CHECK(("panel_operator"."name" is not null and "panel_operator"."verifier" is not null and "panel_operator"."setup_hash" is null and "panel_operator"."setup_until" is null)
      or ("panel_operator"."name" is null and "panel_operator"."verifier" is null and "panel_operator"."setup_hash" is not null and "panel_operator"."setup_until" is not null))
);
--> statement-breakpoint
CREATE TABLE `site_notices` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`request_id` text NOT NULL,
	`title` text NOT NULL,
	`content` text NOT NULL,
	`category` text NOT NULL,
	`published_at` integer NOT NULL,
	`expires_at` integer,
	`withdrawn_at` integer
);
--> statement-breakpoint
CREATE UNIQUE INDEX `site_notices_request_id_unique` ON `site_notices` (`request_id`);--> statement-breakpoint
CREATE INDEX `site_notices_live` ON `site_notices` (`withdrawn_at`,`id`);