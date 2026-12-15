import { sql } from "drizzle-orm";
import {
	boolean,
	check,
	integer,
	jsonb,
	pgSchema,
	primaryKey,
	text,
	timestamp,
	uuid,
} from "drizzle-orm/pg-core";
import type {
	ActionKind,
	FoxholeRole,
	Names,
	ReportMember,
} from "../foxhole/core.ts";
import type { RankRoles } from "../rankLadder.ts";

// Every table of the bot is in this Postgres schema. The Go bot's tables stay
// in public until cutover, so the two never share a name.
export const bot = pgSchema("bot");

export type Page = { title: string; description: string; footer: string };

// The pages of a long list reply, one row per run, so its ◀ ▶ buttons can
// show any page later. The key is what the buttons name.
export const pagedLists = bot.table("paged_lists", {
	key: uuid().primaryKey().defaultRandom(),
	runnerId: text("runner_id").notNull(),
	ranAt: timestamp("ran_at", { withTimezone: true }).notNull(),
	pages: jsonb().$type<Page[]>().notNull(),
});

// One row per /warn. The bot serves one guild, so a row names no guild.
export const warnings = bot.table("warnings", {
	id: integer().primaryKey().generatedAlwaysAsIdentity(),
	memberId: text("member_id").notNull(),
	moderatorId: text("moderator_id").notNull(),
	// Where /warn ran, and so where its public notice is.
	channelId: text("channel_id").notNull(),
	// The notice's message, null until the notice is posted and recorded.
	messageId: text("message_id"),
	reason: text().notNull(),
	createdAt: timestamp("created_at", { withTimezone: true })
		.notNull()
		.defaultNow(),
});

// The immune roles (GLOSSARY.md), in one row that the panel's first save
// writes. No row is no immune roles at version 0. A save names the version
// its form loaded at, so a save from a stale form changes nothing.
export const immuneRoles = bot.table(
	"immune_roles",
	{
		one: boolean().primaryKey().default(true),
		roleIds: jsonb("role_ids").$type<string[]>().notNull(),
		version: integer().notNull(),
	},
	(table) => [check("immune_roles_one_row", sql`${table.one}`)],
);

// The rank roles and the Discharged role (GLOSSARY.md), in one row that the
// panel's first save writes. No row is the role IDs in code at version 0. A
// null Discharged role is none.
export const rankRoles = bot.table(
	"rank_roles",
	{
		one: boolean().primaryKey().default(true),
		ranks: jsonb().$type<RankRoles>().notNull(),
		dischargedRoleId: text("discharged_role_id"),
		version: integer().notNull(),
	},
	(table) => [check("rank_roles_one_row", sql`${table.one}`)],
);

export type Change = { before: unknown; after: unknown };

// One row per panel save (GLOSSARY.md, Change log), written in the save's
// transaction. The diff is keyed by field, as the Go panel's was.
export const changeLog = bot.table("change_log", {
	id: integer().primaryKey().generatedAlwaysAsIdentity(),
	forumUserId: integer("forum_user_id").notNull(),
	forumUsername: text("forum_username").notNull(),
	at: timestamp({ withTimezone: true }).notNull().defaultNow(),
	action: text()
		.$type<"immune_roles" | "rank_roles" | "foxhole_group">()
		.notNull(),
	diff: jsonb().$type<Record<string, Change>>().notNull(),
});

// The Foxhole group (GLOSSARY.md), in one row that the panel's first save
// writes. No row is group 323 at version 0.
export const foxholeGroup = bot.table(
	"foxhole_group",
	{
		one: boolean().primaryKey().default(true),
		groupId: integer("group_id").notNull(),
		version: integer().notNull(),
	},
	(table) => [check("foxhole_group_one_row", sql`${table.one}`)],
);

// A member's note and approvals (GLOSSARY.md), under the names last seen on
// a write. A row exists only while it holds a note or an approval, and
// outlives the member's roles and their leaving the server.
export const foxholeRecords = bot.table(
	"foxhole_records",
	{
		memberId: text("member_id").primaryKey(),
		note: text().notNull().default(""),
		approvedInternal: boolean("approved_internal").notNull().default(false),
		approvedExternal: boolean("approved_external").notNull().default(false),
		displayName: text("display_name").notNull(),
		username: text().notNull(),
		updatedAt: timestamp("updated_at", { withTimezone: true })
			.notNull()
			.defaultNow(),
	},
	(table) => [
		check(
			"foxhole_records_not_empty",
			sql`${table.note} <> '' or ${table.approvedInternal} or ${table.approvedExternal}`,
		),
	],
);

export type LoggedMember = Names & { id: string; roles?: FoxholeRole[] };

// One row per note or approvals save on the Foxhole page. Reports are the
// Foxhole actions' entries, and the page merges the two by time.
export const foxholeLog = bot.table("foxhole_log", {
	id: integer().primaryKey().generatedAlwaysAsIdentity(),
	forumUserId: integer("forum_user_id").notNull(),
	forumUsername: text("forum_username").notNull(),
	at: timestamp({ withTimezone: true }).notNull().defaultNow(),
	action: text().$type<"note" | "approve" | "clear_approval">().notNull(),
	members: jsonb().$type<LoggedMember[]>().notNull(),
	note: jsonb().$type<{ before: string; after: string }>(),
});

// One row per Foxhole action, its report (GLOSSARY.md). A row with no
// ended_at that is not the action running now was cut off by a restart.
export const foxholeReports = bot.table("foxhole_reports", {
	id: integer().primaryKey().generatedAlwaysAsIdentity(),
	kind: text().$type<ActionKind>().notNull(),
	roles: text().$type<FoxholeRole>().array().notNull(),
	unit: text(),
	retryOf: integer("retry_of"),
	forumUserId: integer("forum_user_id").notNull(),
	forumUsername: text("forum_username").notNull(),
	startedAt: timestamp("started_at", { withTimezone: true })
		.notNull()
		.defaultNow(),
	endedAt: timestamp("ended_at", { withTimezone: true }),
	outcome: text().$type<"done" | "stopped">(),
	// The forum username of who pressed Stop.
	stoppedBy: text("stopped_by"),
	members: jsonb().$type<ReportMember[]>().notNull(),
});

// The winged aviators (GLOSSARY.md), one row per member and Winged Aviator
// role. The bot serves one guild, so a row names no guild.
export const wingedAviators = bot.table(
	"winged_aviators",
	{
		roleId: text("role_id").notNull(),
		memberId: text("member_id").notNull(),
	},
	(table) => [primaryKey({ columns: [table.roleId, table.memberId] })],
);
