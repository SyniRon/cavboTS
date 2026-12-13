import { jsonb, pgSchema, text, timestamp, uuid } from "drizzle-orm/pg-core";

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
