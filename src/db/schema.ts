import {
	integer,
	jsonb,
	pgSchema,
	text,
	timestamp,
	uuid,
} from "drizzle-orm/pg-core";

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
