ALTER TABLE `playlist_import_jobs` ADD `refresh_on_open` integer;--> statement-breakpoint
ALTER TABLE `user_playlists` ADD `refresh_on_open` integer DEFAULT false NOT NULL;