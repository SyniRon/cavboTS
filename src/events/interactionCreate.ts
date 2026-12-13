import {
	type ChatInputCommandInteraction,
	Events,
	type Interaction,
	MessageFlags,
} from "discord.js";
import { commands } from "../commands/index.ts";
import type { Command } from "../commands/types.ts";
import { log } from "../log.ts";
import type { Event } from "./types.ts";

export const errorReply = "❌ Something went wrong running this command.";

const byName = new Map(commands.map((command) => [command.data.name, command]));

// Runs the slash command an interaction names. Every command gets its log
// lines and its error reply here, so a command file holds only its own work.
export async function dispatch(
	interaction: Interaction,
	registry: ReadonlyMap<string, Command>,
) {
	if (!interaction.isChatInputCommand()) return;
	const command = registry.get(interaction.commandName);
	if (!command) return;

	const who = {
		command: interaction.commandName,
		discord_id: interaction.user.id,
		username: interaction.user.username,
	};
	log.info("command_started", who);
	const started = performance.now();
	try {
		await command.execute(interaction);
	} catch (err) {
		log.error("command_failed", { ...who, err });
		await replyError(interaction);
	} finally {
		// The metrics contract (ADR 0011): one line per run with these four keys.
		log.info("command_invoked", {
			command: who.command,
			latency_ms: Math.trunc(performance.now() - started),
			discord_id: who.discord_id,
			username: who.username,
		});
	}
}

async function replyError(interaction: ChatInputCommandInteraction) {
	const reply = { content: errorReply, flags: MessageFlags.Ephemeral } as const;
	try {
		if (interaction.replied || interaction.deferred)
			await interaction.followUp(reply);
		else await interaction.reply(reply);
	} catch (err) {
		log.error("error_reply_failed", { command: interaction.commandName, err });
	}
}

export default {
	name: Events.InteractionCreate,
	execute: (interaction) => dispatch(interaction, byName),
} satisfies Event;
