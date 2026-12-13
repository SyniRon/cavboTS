import { Events } from "discord.js";
import { dispatch } from "../commands/dispatch.ts";
import { commands } from "../commands/index.ts";
import { turnPage } from "../commands/pagedList.ts";
import { removeId, removeWarning } from "../commands/warn.ts";
import { db } from "../db/index.ts";
import type { Event } from "./types.ts";

const byName = new Map(commands.map((command) => [command.data.name, command]));

export default {
	name: Events.InteractionCreate,
	// The bot's buttons are a warning notice's Remove and a long list's ◀ ▶.
	execute: (interaction) =>
		!interaction.isButton()
			? dispatch(interaction, byName)
			: removeId.test(interaction.customId)
				? removeWarning(interaction, db)
				: turnPage(interaction, db),
} satisfies Event;
