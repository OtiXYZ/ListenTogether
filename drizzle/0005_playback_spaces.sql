CREATE TABLE `private_room_sessions` (
	`sid_hash` text PRIMARY KEY NOT NULL,
	`room_id` text NOT NULL,
	FOREIGN KEY (`sid_hash`) REFERENCES `sessions`(`sid_hash`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`room_id`) REFERENCES `private_rooms`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `private_room_sessions_room_idx` ON `private_room_sessions` (`room_id`);--> statement-breakpoint
CREATE TABLE `private_rooms` (
	`id` text PRIMARY KEY NOT NULL,
	`code_hash` text NOT NULL,
	`last_active_at` integer NOT NULL,
	FOREIGN KEY (`id`) REFERENCES `room`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `private_rooms_code_hash_unique` ON `private_rooms` (`code_hash`);--> statement-breakpoint
CREATE INDEX `private_rooms_activity_idx` ON `private_rooms` (`last_active_at`);