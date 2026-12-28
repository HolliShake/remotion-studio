CREATE TABLE `mcp_token` (
	`user_id` text PRIMARY KEY NOT NULL,
	`token` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_token_token_unique` ON `mcp_token` (`token`);--> statement-breakpoint
CREATE TABLE `provider_config` (
	`user_id` text PRIMARY KEY NOT NULL,
	`provider` text NOT NULL,
	`api_key_encrypted` text NOT NULL,
	`model` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `project` ADD `prompt` text;