CREATE TABLE `room_recap_tracks` (
	`room_id` text NOT NULL,
	`sequence` integer NOT NULL,
	`session_started_at` integer NOT NULL,
	`session_id` integer NOT NULL,
	`ordinal` integer NOT NULL,
	`started_at` integer NOT NULL,
	`track_json` text NOT NULL,
	PRIMARY KEY(`room_id`, `sequence`),
	FOREIGN KEY (`room_id`) REFERENCES `private_rooms`(`id`) ON UPDATE no action ON DELETE cascade
);
