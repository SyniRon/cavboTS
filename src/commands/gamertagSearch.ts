import { escapeMarkdown, SlashCommandBuilder } from "discord.js";
import {
	getMilpacByGamertag,
	type LookupMiss,
	type Milpac,
	profileUrl,
} from "../cavApi.ts";
import { failureReplies } from "./milpac.ts";
import type { Command } from "./types.ts";

// A gamertag is member input, so markdown in it shows as typed.
const shown = (gamertag: string) => `**${escapeMarkdown(gamertag)}**`;

export const gamertagNotFound = (gamertag: string) =>
	`❌ No trooper has the gamertag ${shown(gamertag)}. Check the spelling and try again.`;

function replyText(lookup: Milpac | LookupMiss, gamertag: string) {
	if (lookup === "not_found") return gamertagNotFound(gamertag);
	if (typeof lookup === "string") return failureReplies[lookup];
	const trooper = escapeMarkdown(
		`${lookup.rank.rankShort} ${lookup.user.username}`,
	);
	const url = profileUrl(lookup);
	return `✅ Found user for gamertag ${shown(gamertag)}: ${url ? `[${trooper}](${url})` : trooper}`;
}

// The reply to /gamertag_search for what the lookup of `gamertag` found.
export const gamertagReply = (
	lookup: Milpac | LookupMiss,
	gamertag: string,
) => ({
	content: replyText(lookup, gamertag),
	// The reply repeats member input, which must not ping anyone.
	allowedMentions: { parse: [] },
});

export default {
	data: new SlashCommandBuilder()
		.setName("gamertag_search")
		.setDescription("Search for a user by gamertag")
		.addStringOption((option) =>
			option
				.setName("gamertag")
				.setDescription("Gamertag to search for.")
				.setRequired(true),
		),

	async execute(interaction) {
		await interaction.deferReply();
		const gamertag = interaction.options.getString("gamertag", true);
		const lookup = await getMilpacByGamertag(gamertag);
		await interaction.editReply(gamertagReply(lookup, gamertag));
	},
} satisfies Command;
