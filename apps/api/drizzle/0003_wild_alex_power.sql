CREATE INDEX `files_folder_status_idx` ON `files` (`folder_id`,`status`);--> statement-breakpoint
CREATE INDEX `files_status_purge_idx` ON `files` (`status`,`purge_after_at`);--> statement-breakpoint
CREATE INDEX `folders_deleted_at_idx` ON `folders` (`deleted_at`);--> statement-breakpoint
CREATE INDEX `migration_jobs_file_status_idx` ON `migration_jobs` (`file_id`,`status`);--> statement-breakpoint
CREATE INDEX `password_reset_tokens_expires_at_idx` ON `password_reset_tokens` (`expires_at`);--> statement-breakpoint
CREATE INDEX `permissions_invited_by_idx` ON `permissions` (`invited_by_id`);--> statement-breakpoint
CREATE INDEX `permissions_folder_grantee_idx` ON `permissions` (`folder_id`,`grantee_user_id`);--> statement-breakpoint
CREATE INDEX `permissions_file_grantee_idx` ON `permissions` (`file_id`,`grantee_user_id`);--> statement-breakpoint
CREATE INDEX `sessions_expires_at_idx` ON `sessions` (`expires_at`);--> statement-breakpoint
CREATE INDEX `uploads_status_expires_idx` ON `uploads` (`status`,`expires_at`);