CREATE TABLE `allocations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`payment_id` integer NOT NULL,
	`charge_id` integer NOT NULL,
	`amount` real NOT NULL,
	FOREIGN KEY (`payment_id`) REFERENCES `payments`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`charge_id`) REFERENCES `charges`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ix_allocations_payment` ON `allocations` (`payment_id`);--> statement-breakpoint
CREATE TABLE `audit_entries` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`entity_type` text NOT NULL,
	`entity_id` text NOT NULL,
	`action` text NOT NULL,
	`summary` text NOT NULL,
	`changes` text NOT NULL,
	`actor` text NOT NULL,
	`occurred_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `ix_audit_entries_entity` ON `audit_entries` (`entity_type`,`entity_id`);--> statement-breakpoint
CREATE INDEX `ix_audit_entries_occurred_at` ON `audit_entries` (`occurred_at`);--> statement-breakpoint
CREATE TABLE `charges` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`version` integer NOT NULL,
	`member_id` integer NOT NULL,
	`membership_id` integer,
	`kind` text NOT NULL,
	`description` text NOT NULL,
	`amount` real NOT NULL,
	`paid` real NOT NULL,
	`charged_on` text NOT NULL,
	`due_on` text NOT NULL,
	`period_from` text,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`membership_id`) REFERENCES `memberships`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_charges_period` ON `charges` (`membership_id`,`period_from`);--> statement-breakpoint
CREATE INDEX `ix_charges_member` ON `charges` (`member_id`);--> statement-breakpoint
CREATE TABLE `freezes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`membership_id` integer NOT NULL,
	`from_date` text NOT NULL,
	`until_date` text NOT NULL,
	`is_over` integer NOT NULL,
	FOREIGN KEY (`membership_id`) REFERENCES `memberships`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ix_freezes_membership` ON `freezes` (`membership_id`);--> statement-breakpoint
CREATE TABLE `members` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`version` integer NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`email` text NOT NULL,
	`added_on` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_members_code` ON `members` (`code`);--> statement-breakpoint
CREATE UNIQUE INDEX `ux_members_email` ON `members` (`email`);--> statement-breakpoint
CREATE TABLE `memberships` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`version` integer NOT NULL,
	`member_id` integer NOT NULL,
	`plan_id` integer NOT NULL,
	`status` text NOT NULL,
	`starts_on` text NOT NULL,
	`period_from` text,
	`renews_on` text NOT NULL,
	`period_days` integer NOT NULL,
	`period_price` real NOT NULL,
	`billing_day` integer NOT NULL,
	`notice_until` text,
	`cancel_reason` text,
	`ended_on` text,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`plan_id`) REFERENCES `plans`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ix_memberships_member` ON `memberships` (`member_id`);--> statement-breakpoint
CREATE INDEX `ix_memberships_status` ON `memberships` (`status`,`renews_on`);--> statement-breakpoint
CREATE TABLE `payments` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`version` integer NOT NULL,
	`member_id` integer NOT NULL,
	`kind` text NOT NULL,
	`description` text NOT NULL,
	`amount` real NOT NULL,
	`remaining` real NOT NULL,
	`received_on` text NOT NULL,
	`reversed_on` text,
	`reversal_reason` text,
	FOREIGN KEY (`member_id`) REFERENCES `members`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `ix_payments_member` ON `payments` (`member_id`);--> statement-breakpoint
CREATE TABLE `plans` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`version` integer NOT NULL,
	`code` text NOT NULL,
	`name` text NOT NULL,
	`price` real NOT NULL,
	`billing_months` integer NOT NULL,
	`joining_fee` real NOT NULL,
	`grace_days` integer NOT NULL,
	`notice_days` integer NOT NULL,
	`freeze_days_per_year` integer NOT NULL,
	`is_active` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ux_plans_code` ON `plans` (`code`);