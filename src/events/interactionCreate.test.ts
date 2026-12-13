import assert from "node:assert/strict";
import { describe, it, type TestContext } from "node:test";
import {
	type Interaction,
	type InteractionReplyOptions,
	MessageFlags,
} from "discord.js";
import type { Command } from "../commands/types.ts";
import { dispatch, errorReply } from "./interactionCreate.ts";

function fakeInteraction(
	state: { replied?: boolean; deferred?: boolean } = {},
) {
	const sent: {
		via: "reply" | "followUp";
		options: InteractionReplyOptions;
	}[] = [];
	const interaction = {
		commandName: "test",
		user: { id: "123", username: "trooper.j" },
		replied: state.replied ?? false,
		deferred: state.deferred ?? false,
		isChatInputCommand: () => true,
		reply: async (options: InteractionReplyOptions) =>
			sent.push({ via: "reply", options }),
		followUp: async (options: InteractionReplyOptions) =>
			sent.push({ via: "followUp", options }),
	};
	return { interaction: interaction as unknown as Interaction, sent };
}

function registryOf(execute: Command["execute"]) {
	return new Map<string, Command>([
		[
			"test",
			{
				data: {
					name: "test",
					toJSON: () => ({ name: "test", description: "" }),
				},
				execute,
			},
		],
	]);
}

// The logfmt lines dispatch writes, as key/value maps.
function captureLog(t: TestContext) {
	const lines: Map<string, string>[] = [];
	t.mock.method(process.stdout, "write", (chunk: string) => {
		const pairs = chunk.trim().matchAll(/(\w+)=("(?:[^"\\]|\\.)*"|\S*)/g);
		lines.push(
			new Map([...pairs].map(([, key = "", value = ""]) => [key, value])),
		);
		return true;
	});
	return lines;
}

describe("dispatch", () => {
	it("logs one command_invoked line with the metrics contract keys", async (t) => {
		const lines = captureLog(t);
		const { interaction } = fakeInteraction();

		await dispatch(
			interaction,
			registryOf(async () => {}),
		);

		const invoked = lines.filter(
			(line) => line.get("msg") === "command_invoked",
		);
		assert.equal(invoked.length, 1);
		const line = invoked[0];
		assert.equal(line?.get("command"), "test");
		assert.match(line?.get("latency_ms") ?? "", /^\d+$/);
		assert.equal(line?.get("discord_id"), "123");
		assert.equal(line?.get("username"), "trooper.j");
	});

	for (const { state, via } of [
		{ state: {}, via: "reply" },
		{ state: { deferred: true }, via: "followUp" },
		{ state: { replied: true }, via: "followUp" },
	] as const) {
		it(`answers a failed command with an ephemeral ${via} when ${JSON.stringify(state)}`, async (t) => {
			const lines = captureLog(t);
			const { interaction, sent } = fakeInteraction(state);

			await dispatch(
				interaction,
				registryOf(async () => {
					throw new Error("boom");
				}),
			);

			assert.equal(sent.length, 1);
			assert.equal(sent[0]?.via, via);
			assert.equal(sent[0]?.options.content, errorReply);
			assert.equal(sent[0]?.options.flags, MessageFlags.Ephemeral);
			assert.ok(lines.some((line) => line.get("msg") === "command_invoked"));
		});
	}
});
