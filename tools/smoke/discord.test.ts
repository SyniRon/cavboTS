import assert from "node:assert/strict";
import { it } from "node:test";
import { checkTestGuild } from "./discord.ts";

// Answers the two calls the check makes, for a guild of the given size.
const discord = (members: number) => async (url: string) =>
	Response.json(
		url.includes("/users/@me")
			? { username: "testbot" }
			: { name: "test guild", approximate_member_count: members },
	);

it("refuses a guild the size of a live server", async () => {
	await assert.rejects(checkTestGuild("token", "1", discord(4000)));
	await assert.rejects(checkTestGuild("token", "1", discord(101)));
	assert.match(
		await checkTestGuild("token", "1", discord(8)),
		/testbot.*test guild/,
	);
});
