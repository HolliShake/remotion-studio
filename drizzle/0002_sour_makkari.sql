ALTER TABLE `asset` ADD `waveform` text;--> statement-breakpoint
ALTER TABLE `track` ADD `volume` integer DEFAULT 100 NOT NULL;--> statement-breakpoint
ALTER TABLE `track` ADD `solo` integer DEFAULT false NOT NULL;