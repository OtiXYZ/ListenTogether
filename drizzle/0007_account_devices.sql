CREATE TABLE `account_devices` (
	`username` text NOT NULL,
	`client_hash` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `account_devices_username_client_idx` ON `account_devices` (`username`,`client_hash`);