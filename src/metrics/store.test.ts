import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { asc } from "drizzle-orm";
import type { Database } from "../db/index.ts";
import {
	metricMemberEvents,
	metricMessages,
	metricVoiceSessions,
	metricWeeks,
} from "../db/schema.ts";
import { testDatabase } from "../db/testing.ts";
import { dayMs } from "../time.ts";
import type { Presence } from "./core.ts";
import {
	pruneMetrics,
	recordMemberEvent,
	recordMessages,
	rollUpWeeks,
	syncVoice,
} from "./store.ts";

const hour = dayMs / 24;
const monday = Date.UTC(2026, 9, 5);
// Days and hours after the Monday.
const at = (days: number, hours = 0) =>
	new Date(monday + days * dayMs + hours * hour);

const inChannel = (
	userId: string,
	channelId: string,
	categoryId = "",
	roleIds: string[] = [],
): Presence => ({ userId, channelId, categoryId, roleIds });

async function session(db: Database, p: Presence, start: Date, end?: Date) {
	await syncVoice(db, [p], start, p.userId);
	if (end) await syncVoice(db, [], end, p.userId);
}

const message = (
	messageId: string,
	userId: string,
	sentAt: Date,
	categoryId = "",
) => ({ messageId, userId, sentAt, categoryId, addressedIds: [] });

// Each session as "user channel start-end", in hours after the Monday.
async function sessions(db: Database) {
	const rows = await db
		.select()
		.from(metricVoiceSessions)
		.orderBy(asc(metricVoiceSessions.userId), asc(metricVoiceSessions.id));
	const hours = (time: Date) => (+time - monday) / hour;
	return rows.map(
		(s) =>
			`${s.userId} ${s.channelId} ${hours(s.startedAt)}-${s.endedAt ? hours(s.endedAt) : "open"}`,
	);
}

describe("voice sessions", () => {
	const ch1 = [inChannel("u", "ch1")];
	const ch2 = [inChannel("u", "ch2")];
	for (const [what, steps, want] of [
		[
			"the same channel keeps the session",
			[
				[ch1, 0],
				[ch1, 1],
			],
			["u ch1 0-open"],
		],
		[
			"a move ends one and opens the next",
			[
				[ch1, 0],
				[ch2, 1],
			],
			["u ch1 0-1", "u ch2 1-open"],
		],
		[
			"leaving ends it",
			[
				[ch1, 0],
				[[], 1],
			],
			["u ch1 0-1"],
		],
		[
			"a clock set back ends it at its start",
			[
				[ch1, 1],
				[[], 0],
			],
			["u ch1 1-1"],
		],
	] satisfies [string, [Presence[], number][], string[]][])
		it(what, async () => {
			const db = await testDatabase();
			for (const [present, hours] of steps)
				await syncVoice(db, present, at(0, hours), "u");
			assert.deepEqual(await sessions(db), want);
		});

	it("one member's change leaves the others, and a sync of everyone doesn't", async () => {
		const db = await testDatabase();
		for (const [user, ch] of [
			["a", "ch1"],
			["b", "ch1"],
			["c", "ch2"],
		] as const)
			await session(db, inChannel(user, ch), at(0));
		await syncVoice(
			db,
			[inChannel("a", "ch1"), inChannel("b", "ch2"), inChannel("d", "ch3")],
			at(0, 1),
		);
		assert.deepEqual(await sessions(db), [
			"a ch1 0-open",
			"b ch1 0-1",
			"b ch2 1-open",
			"c ch2 0-1",
			"d ch3 1-open",
		]);
	});
});

it("stores a message once, as first recorded", async () => {
	const db = await testDatabase();
	await recordMessages(db, [message("m1", "u1", at(0), "cat-a")]);
	await recordMessages(db, [
		message("m1", "u1", at(0), "cat-b"),
		message("m2", "u2", at(0)),
	]);
	const rows = await db
		.select()
		.from(metricMessages)
		.orderBy(asc(metricMessages.messageId));
	assert.deepEqual(
		rows.map((m) => [m.messageId, m.categoryId]),
		[
			["m1", "cat-a"],
			["m2", ""],
		],
	);
});

// One fixture for every attribution rule, so a total that takes a row it
// shouldn't shows.
it("rolls weeks up by section and for the server", async () => {
	const db = await testDatabase();
	// Counts for both of the member's role sections, whatever the channel.
	await session(
		db,
		inChannel("u1", "ops", "cat-ops", ["r-a", "r-b"]),
		at(1, 20),
		at(1, 21),
	);
	// In a role section's channel without its role: the server's alone.
	await session(db, inChannel("u2", "a", "cat-a"), at(2, 20), at(2, 20.5));
	// Across Sunday midnight: an hour in each week.
	await session(db, inChannel("u3", "ops", "cat-ops"), at(6, 23), at(7, 1));
	// Still open: counts to the week's end.
	await session(db, inChannel("u5", "ops", "cat-ops"), at(13, 23));
	await recordMessages(db, [
		message("m1", "u1", at(0, 9), "cat-a"),
		message("m2", "u1", at(3, 9), "cat-a"),
		message("m3", "u2", at(6, 23.9), "cat-a"),
		message("m4", "u4", at(4, 9)),
		message("m5", "u1", at(7), "cat-b"),
	]);
	const old = { messages: 5, voiceSeconds: 5, voicePeople: 5, active: 5 };
	await db.insert(metricWeeks).values([
		{ week: "2026-09-28", categoryId: "", ...old },
		{ week: "2026-10-05", categoryId: "", ...old },
		{ week: "2026-10-05", categoryId: "cat-gone", ...old },
	]);

	await rollUpWeeks(db, at(0), at(14), [
		{ categoryId: "cat-a", roleIds: ["r-a"] },
		{ categoryId: "cat-b", roleIds: ["r-b"] },
		{ categoryId: "cat-ops", roleIds: [] },
	]);

	const weeks = await db
		.select()
		.from(metricWeeks)
		.orderBy(asc(metricWeeks.week), asc(metricWeeks.categoryId));
	// Week, section, messages, voice seconds, voice people, active.
	assert.deepEqual(
		weeks.map((w) => Object.values(w)),
		[
			["2026-09-28", "", 5, 5, 5, 5],
			["2026-10-05", "", 4, 9000, 3, 4],
			["2026-10-05", "cat-a", 3, 3600, 1, 2],
			["2026-10-05", "cat-b", 0, 3600, 1, 0],
			["2026-10-05", "cat-gone", 5, 5, 5, 5],
			["2026-10-05", "cat-ops", 0, 7200, 2, 2],
			["2026-10-12", "", 1, 7200, 2, 3],
			["2026-10-12", "cat-b", 1, 0, 0, 1],
			["2026-10-12", "cat-ops", 0, 7200, 2, 2],
		],
	);
});

it("prunes old rows, and keeps open sessions and weekly totals", async () => {
	const db = await testDatabase();
	await recordMessages(db, [
		message("old", "u", at(0, -1)),
		message("recent", "u", at(0, 1)),
	]);
	await session(db, inChannel("old", "ch"), at(0, -2), at(0, -1));
	await session(db, inChannel("across", "ch"), at(0, -1), at(0, 1));
	await session(db, inChannel("open", "ch"), at(-200));
	for (const [userId, hours] of [
		["old", -1],
		["recent", 1],
	] as const)
		await recordMemberEvent(db, { userId, kind: "join", at: at(0, hours) });
	await db.insert(metricWeeks).values({
		week: "2026-01-05",
		categoryId: "",
		messages: 1,
		voiceSeconds: 0,
		voicePeople: 0,
		active: 1,
	});

	await pruneMetrics(db, at(0));

	const messages = await db.select().from(metricMessages);
	const voice = await db
		.select()
		.from(metricVoiceSessions)
		.orderBy(asc(metricVoiceSessions.userId));
	const events = await db.select().from(metricMemberEvents);
	assert.deepEqual(
		messages.map((m) => m.messageId),
		["recent"],
	);
	assert.deepEqual(
		voice.map((s) => s.userId),
		["across", "open"],
	);
	assert.deepEqual(
		events.map((e) => e.userId),
		["recent"],
	);
	assert.equal(await db.$count(metricWeeks), 1);
});
