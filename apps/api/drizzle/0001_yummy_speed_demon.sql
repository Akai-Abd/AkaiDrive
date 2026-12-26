DROP INDEX `files_storage_provider_id_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `files_storage_provider_id_idx` ON `files` (`storage_account_id`,`provider_file_id`);