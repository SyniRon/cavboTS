import { Events } from "discord.js";
import { dispatch } from "../commands/dispatch.ts";
import { commands } from "../commands/index.ts";
import type { Event } from "./types.ts";

const byName = new Map(commands.map((command) => [command.data.name, command]));

export default {
	name: Events.InteractionCreate,
	execute: (interaction) => dispatch(interaction, byName),
} satisfies Event;
