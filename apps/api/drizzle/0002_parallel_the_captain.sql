CREATE TABLE `migration_jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`file_id` text NOT NULL,
	`source_account_id` text NOT NULL,
	`destination_account_id` text NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`bytes_copied` integer DEFAULT 0 NOT NULL,
	`total_bytes` integer NOT NULL,
	`dest_upload_id` text,
	`dest_provider_file_id` text,
	`delete_source_after_verify` integer DEFAULT true NOT NULL,
	`error_message` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`file_id`) REFERENCES `files`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`source_account_id`) REFERENCES `storage_accounts`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`destination_account_id`) REFERENCES `storage_accounts`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `migration_jobs_user_status_idx` ON `migration_jobs` (`user_id`,`status`);--> statement-breakpoint
CREATE TABLE `routing_rules` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`priority` integer DEFAULT 100 NOT NULL,
	`is_enabled` integer DEFAULT true NOT NULL,
	`match_folder_id` text,
	`match_mime_prefix` text,
	`match_extension` text,
	`min_size_bytes` integer,
	`max_size_bytes` integer,
	`target_account_id` text,
	`policy_override` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`match_folder_id`) REFERENCES `folders`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`target_account_id`) REFERENCES `storage_accounts`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `routing_rules_user_priority_idx` ON `routing_rules` (`user_id`,`priority`);--> statement-breakpoint
CREATE TABLE `webhook_deliveries` (
	`id` text PRIMARY KEY NOT NULL,
	`webhook_id` text NOT NULL,
	`event` text NOT NULL,
	`status` text NOT NULL,
	`response_code` integer,
	`error_message` text,
	`duration_ms` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`webhook_id`) REFERENCES `webhooks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `webhook_deliveries_webhook_created_idx` ON `webhook_deliveries` (`webhook_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `webhooks` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`name` text NOT NULL,
	`url` text NOT NULL,
	`secret_encrypted` text NOT NULL,
	`events_json` text DEFAULT '[]' NOT NULL,
	`is_enabled` integer DEFAULT true NOT NULL,
	`last_status_code` integer,
	`last_delivered_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `webhooks_user_idx` ON `webhooks` (`user_id`);--> statement-breakpoint
ALTER TABLE `api_keys` ADD `scopes_json` text DEFAULT '["files:write"]' NOT NULL;--> statement-breakpoint
ALTER TABLE `api_keys` ADD `scoped_folder_id` text REFERENCES folders(id);--> statement-breakpoint
ALTER TABLE `shares` ADD `mode` text DEFAULT 'view' NOT NULL;--> statement-breakpoint
ALTER TABLE `shares` ADD `max_file_size_bytes` integer;--> statement-breakpoint
ALTER TABLE `shares` ADD `max_total_bytes` integer;--> statement-breakpoint
ALTER TABLE `shares` ADD `uploaded_total_bytes` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `shares` ADD `max_downloads` integer;--> statement-breakpoint
ALTER TABLE `shares` ADD `access_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `shares` ADD `last_accessed_at` integer;--> statement-breakpoint
ALTER TABLE `storage_accounts` ADD `low_space_alert_pct` integer DEFAULT 90 NOT NULL;--> statement-breakpoint
ALTER TABLE `storage_accounts` ADD `last_alerted_at` integer;--> statement-breakpoint
CREATE INDEX `files_user_checksum_size_idx` ON `files` (`user_id`,`checksum`,`size_bytes`);