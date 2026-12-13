import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import {
	type ButtonInteraction,
	type InteractionReplyOptions,
	MessageFlags,
	MessageFlagsBitField,
} from "discord.js";
import { testDatabase } from "../db/testing.ts";
import { log } from "../log.ts";
import {
	expiredNote,
	paginate,
	readList,
	saveList,
	turnPage,
} from "./pagedList.ts";

const day = 86_400_000;
const ranAt = new Date("2026-05-15T12:00:00Z");
const pages = [
	{ title: "a", description: "one", footer: "" },
	{ title: "b", description: "two", footer: "" },
];

describe("saved lists", () => {
	it("reads a saved run back until 30 days after it ran", async () => {
		const db = await testDatabase();
		const key = await saveList(db, { runnerId: "1", ranAt, pages });
		assert.deepEqual(await readList(db, key, new Date(+ranAt + 29 * day)), {
			key,
			runnerId: "1",
			ranAt,
			pages,
		});
		assert.equal(
			await readList(db, key, new Date(+ranAt + 31 * day)),
			undefined,
		);
	});

	it("deletes runs past retention when it saves another", async () => {
		const db = await testDatabase();
		const old = await saveList(db, { runnerId: "1", ranAt, pages });
		const later = new Date(+ranAt + 31 * day);
		await saveList(db, { runnerId: "1", ranAt: later, pages });
		// Read as if no time had passed, so only the delete can hide it.
		assert.equal(await readList(db, old, ranAt), undefined);
	});
});

describe("paginate", () => {
	it("keeps each page under Discord's caps and opens a continued section with its heading", () => {
		const row = "x".repeat(990);
		const lines = [
			...Array.from({ length: 5 }, () => ({ heading: "Red", text: row })),
			{ heading: "Blue", text: "short" },
		];
		const out = paginate(lines, 2000);
		// 6000 - 2000 leaves 4000, so four lines of 991 fit on the first page.
		assert.equal(out.length, 2);
		assert.ok(out.every((page) => page.length <= 4000));
		assert.equal(out[1], `Red\n${row}\n\nBlue\nshort`);
	});
});

// Mocks log, not stdout: the test runner reads its results from stdout, and
// a slow test that mocks it drops the results before it.
const quiet = (t: TestContext) => t.mock.method(log, "info", () => {});

type Answer = { via: "reply" | "update"; ephemeral: boolean; title?: string };

function press(customId: string, userId: string, messageFlags = 0) {
	const answers: (Answer & { content?: string })[] = [];
	const answer =
		(via: Answer["via"]) => async (options: InteractionReplyOptions) => {
			const [embed] = options.embeds ?? [];
			answers.push({
				via,
				ephemeral: options.flags === MessageFlags.Ephemeral,
				...(options.content && { content: options.content }),
				...(embed && "toJSON" in embed && { title: embed.toJSON().title }),
			});
		};
	const interaction = {
		customId,
		user: { id: userId },
		message: { flags: new MessageFlagsBitField(messageFlags) },
		reply: answer("reply"),
		update: answer("update"),
	};
	return { interaction: interaction as unknown as ButtonInteraction, answers };
}

describe("turnPage", () => {
	it("turns the runner's message, and gives anyone else a private copy they turn in place", async (t) => {
		quiet(t);
		const db = await testDatabase();
		const key = await saveList(db, { runnerId: "1", ranAt, pages });
		const now = new Date(+ranAt + day);

		const runner = press(`page:${key}:1`, "1");
		await turnPage(runner.interaction, db, now);
		const other = press(`page:${key}:1`, "2");
		await turnPage(other.interaction, db, now);
		const copy = press(`page:${key}:0`, "2", MessageFlags.Ephemeral);
		await turnPage(copy.interaction, db, now);

		assert.deepEqual(
			[...runner.answers, ...other.answers, ...copy.answers],
			[
				{ via: "update", ephemeral: false, title: "b" },
				{ via: "reply", ephemeral: true, title: "b" },
				{ via: "update", ephemeral: false, title: "a" },
			],
		);
	});

	it("answers a press on a list past retention with the expired note", async (t) => {
		quiet(t);
		const db = await testDatabase();
		const key = await saveList(db, { runnerId: "1", ranAt, pages });
		const { interaction, answers } = press(`page:${key}:1`, "1");
		await turnPage(interaction, db, new Date(+ranAt + 31 * day));
		assert.deepEqual(answers, [
			{ via: "reply", ephemeral: true, content: expiredNote },
		]);
	});
});
