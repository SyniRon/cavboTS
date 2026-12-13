import { Events } from "discord.js";
import { dispatch } from "../commands/dispatch.ts";
import { commands } from "../commands/index.ts";
import { turnPage } from "../commands/pagedList.ts";
import { db } from "../db/index.ts";
import type { Event } from "./types.ts";

const byName = new Map(commands.map((command) => [command.data.name, command]));

export default {
	name: Events.InteractionCreate,
	// The bot's only buttons are a long list's ◀ ▶.
	execute: (interaction) =>
		interaction.isButton()
			? turnPage(interaction, db)
			: dispatch(interaction, byName),
} satisfies Event;
