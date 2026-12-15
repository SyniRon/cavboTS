import { Events } from "discord.js";
import { dispatch } from "../commands/dispatch.ts";
import { commands } from "../commands/index.ts";
import { turnPage } from "../commands/pagedList.ts";
import { renameToSuggestion } from "../commands/voiceRename.ts";
import { removeId, removeWarning } from "../commands/warn.ts";
import { db } from "../db/index.ts";
import { tempVoice } from "../tempVoice/discord.ts";
import { suggestionId } from "../tempVoice/names.ts";
import type { Event } from "./types.ts";

const byName = new Map(commands.map((command) => [command.data.name, command]));

export default {
	name: Events.InteractionCreate,
	// The bot's buttons are a warning notice's Remove, an ownership notice's
	// names and a long list's ◀ ▶.
	execute(interaction) {
		if (!interaction.isButton()) return dispatch(interaction, byName);
		if (removeId.test(interaction.customId))
			return removeWarning(interaction, db);
		if (suggestionId.test(interaction.customId))
			return renameToSuggestion(interaction, tempVoice);
		return turnPage(interaction, db);
	},
} satisfies Event;
