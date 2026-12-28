CREATE TABLE `copilot_connection` (
	`user_id` text PRIMARY KEY NOT NULL,
	`token_encrypted` text NOT NULL,
	`login` text NOT NULL,
	`model_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `track` ADD `transition` text;--> statement-breakpoint
ALTER TABLE `track_item` ADD `effects` text DEFAULT '[]' NOT NULL;